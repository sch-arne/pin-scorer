// Einen Kopplungscode einlösen — das Gerät holt sich damit seinen Zugang.
//
// Gegenstück zu `erkenner-anlegen`. Aufgerufen wird sie NICHT von der App, sondern vom
// Erkenner selbst: vom Rechner an der Bahn (`erkennung/`, einmalig beim Einrichten statt einer
// von Hand geschriebenen `.env`) oder von der Android-App auf dem Telefon.
//
// `verify_jwt = false` — und das ist der Punkt: Ein Gerät, das noch keinen Zugang hat, kann
// sich nicht anmelden, um einen zu bekommen. Der Code IST die Berechtigung. Deshalb hängt
// alles daran, dass er wenig wert ist:
//
//   * 15 Minuten gültig (gesetzt beim Anlegen),
//   * EINMAL einlösbar — danach ist er weg,
//   * gedeckelte Versuche je Code, dazu eine Bremse je Adresse,
//   * und JEDER Fehlschlag antwortet gleich. Eine Antwort, die „Code abgelaufen" von „Code
//     gibt es nicht" unterscheidet, verrät beim Durchprobieren, welche Codes existieren.
//
// DAS PASSWORT ENTSTEHT HIER, NICHT BEIM ANLEGEN
// ----------------------------------------------
// Beim Einlösen wird ein neues gesetzt und zurückgegeben. Es liegt also nirgends gespeichert:
// nicht in der Datenbank, nicht in der Antwort des Anlegens, nicht in einem Protokoll. Wer
// den Code nicht hat, hat nichts. Und ein Gerätetausch ist derselbe Weg — neuer Code, neues
// Passwort; das alte Gerät verliert damit nichts, weshalb der Weg, es wirklich abzuschalten,
// `erkenner.aktiv = false` bleibt (ohne `aktiv` darf es nicht einfügen, siehe policies.sql).
//
// Was das Gerät zurückbekommt, ist genau das, was in seine Umgebung gehört (siehe
// `erkennung/docs/PINS_SCORER.md`): Projekt-URL, ÖFFENTLICHER Schlüssel, seine `erkenner_id`
// und seine Anmeldedaten. Kein geheimer Schlüssel — der bleibt hier.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.112';

const cors = (origin: string | null) => ({
  'Access-Control-Allow-Origin': origin || '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
});

const antwort = (origin: string | null, status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

// Die EINE Antwort auf jeden Fehlschlag. Absichtlich wortgleich für „kenne ich nicht",
// „abgelaufen", „schon eingelöst" und „zu oft versucht".
const ABGELEHNT = 'Der Code gilt nicht (mehr). Lass in der App einen neuen erzeugen.';

const VERSUCHE_MAX = 10;          // je Code
const LIMIT_IP = 20;              // je Adresse und Fenster
const FENSTER_MS = 60_000;

// In-memory und damit je Instanz — als Bremse gegen Durchprobieren ausreichend, als
// Sicherheitsgrenze nicht gedacht. Die harte Grenze ist `code_versuche` in der Datenbank.
const treffer = new Map<string, { n: number; bis: number }>();

function zuSchnell(ip: string): boolean {
  const jetzt = Date.now();
  const stand = treffer.get(ip);
  if (!stand || stand.bis < jetzt) {
    treffer.set(ip, { n: 1, bis: jetzt + FENSTER_MS });
    if (treffer.size > 5000) {
      for (const [k, v] of treffer) if (v.bis < jetzt) treffer.delete(k);
    }
    return false;
  }
  stand.n += 1;
  return stand.n > LIMIT_IP;
}

// Wie der Mensch ihn eintippt, so soll er gelten: Kleinbuchstaben, Leerzeichen und
// Bindestriche (die Oberfläche zeigt ihn als `ABCD-EFGH`) sind egal.
function normiere(roh: unknown): string {
  return String(roh || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function passwort(): string {
  const roh = new Uint8Array(24);
  crypto.getRandomValues(roh);
  return Array.from(roh, (b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) });
  if (req.method !== 'POST') return antwort(origin, 405, { error: 'Nur POST.' });

  const url = Deno.env.get('SUPABASE_URL') || '';
  const oeffentlich = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const geheim = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !geheim || !oeffentlich) {
    return antwort(origin, 500, { error: 'Function ist nicht eingerichtet.' });
  }

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unbekannt';
  if (zuSchnell(ip)) return antwort(origin, 429, { error: ABGELEHNT });

  let eingabe: Record<string, unknown>;
  try {
    eingabe = await req.json();
  } catch {
    return antwort(origin, 400, { error: ABGELEHNT });
  }

  const eingetippt = normiere(eingabe.code);
  if (eingetippt.length < 6) return antwort(origin, 400, { error: ABGELEHNT });

  const db = createClient(url, geheim, { auth: { persistSession: false } });

  const { data: zeile, error } = await db
    .from('erkenner_code')
    .select('erkenner_id, code_gueltig_bis, code_versuche')
    .eq('kopplungs_code', eingetippt)
    .maybeSingle();

  if (error) {
    console.error('erkenner-koppeln: Abfrage fehlgeschlagen', error.message);
    return antwort(origin, 500, { error: 'Gerade nicht möglich. Bitte erneut versuchen.' });
  }
  if (!zeile) return antwort(origin, 403, { error: ABGELEHNT });

  // Jeder Versuch zählt, auch der erfolgreiche — und er zählt, BEVOR entschieden wird.
  // Sonst wäre ein abgelaufener Code beliebig oft abfragbar, ohne je den Zähler zu rühren.
  await db.from('erkenner_code')
    .update({ code_versuche: (zeile.code_versuche || 0) + 1 })
    .eq('erkenner_id', zeile.erkenner_id);

  const abgelaufen = !zeile.code_gueltig_bis
    || new Date(zeile.code_gueltig_bis).getTime() < Date.now();
  if (abgelaufen || (zeile.code_versuche || 0) >= VERSUCHE_MAX) {
    return antwort(origin, 403, { error: ABGELEHNT });
  }

  const { data: erkenner, error: erkFehler } = await db
    .from('erkenner')
    .select('id, name, konto, aktiv, bahnen, bahn_zuordnung')
    .eq('id', zeile.erkenner_id)
    .maybeSingle();
  if (erkFehler || !erkenner || !erkenner.aktiv || !erkenner.konto) {
    return antwort(origin, 403, { error: ABGELEHNT });
  }

  const { data: nutzer, error: nutzerFehler } = await db.auth.admin.getUserById(erkenner.konto);
  const email = nutzer?.user?.email;
  if (nutzerFehler || !email) {
    console.error('erkenner-koppeln: Login nicht gefunden', nutzerFehler?.message);
    return antwort(origin, 500, { error: 'Gerade nicht möglich. Bitte erneut versuchen.' });
  }

  const neuesPasswort = passwort();
  const { error: setzFehler } = await db.auth.admin.updateUserById(erkenner.konto, {
    password: neuesPasswort,
  });
  if (setzFehler) {
    console.error('erkenner-koppeln: Passwort nicht gesetzt', setzFehler.message);
    return antwort(origin, 500, { error: 'Gerade nicht möglich. Bitte erneut versuchen.' });
  }

  // Erst jetzt den Code löschen: Wäre er vorher weg und das Setzen scheiterte, stünde das
  // Gerät ohne Zugang und ohne Code da.
  await db.from('erkenner_code')
    .update({ kopplungs_code: null, code_gueltig_bis: null, code_versuche: 0 })
    .eq('erkenner_id', zeile.erkenner_id);

  return antwort(origin, 200, {
    url,
    anon_key: oeffentlich,
    erkenner_id: erkenner.id,
    name: erkenner.name,
    email,
    passwort: neuesPasswort,
    bahnen: erkenner.bahnen,
    bahn_zuordnung: erkenner.bahn_zuordnung,
  });
});
