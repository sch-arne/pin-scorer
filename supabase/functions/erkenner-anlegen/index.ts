// Einen Erkenner anlegen — Geräte-Login inklusive.
//
// WARUM ES DIESE FUNKTION ÜBERHAUPT GIBT
// --------------------------------------
// Die Zeile in `erkenner` darf die App selbst schreiben (`erkenner_insert` in
// policies.sql). Was sie nicht kann, ist der LOGIN des Geräts: einen Benutzer in `auth.users`
// anzulegen, geht nur mit dem geheimen Schlüssel, und der darf nicht in den Browser. Bis
// hierher war das deshalb ein Gang ins Dashboard plus `tools/erkenner-eintragen.py` — drei
// uuids abschreiben, und bei einem Zahlendreher sagt die Datenbank am Spieltag nur
// „row-level security".
//
// Diese Funktion macht daraus einen Knopf: Login anlegen, Zeile schreiben, KOPPLUNGSCODE
// zurückgeben. Das Passwort verlässt sie nicht — es entsteht erst beim Einlösen des Codes
// neu (`erkenner-koppeln`). Damit gibt es nirgends ein gespeichertes Gerätepasswort, auch
// nicht in der Datenbank.
//
// WAS SIE SELBST PRÜFEN MUSS
// --------------------------
// Sie arbeitet mit `service_role` und umgeht damit JEDE Zeilen-Sicherheit. Die Bedingung,
// die `erkenner_insert` sonst durchsetzt, steht deshalb hier im Code — und zwar genau
// dieselbe:
//
//   fest   → `anlage_id` gesetzt, und die Anlage gehört dem Aufrufer.
//   mobil  → `anlage_id` bleibt LEER, Besitzer ist der Aufrufer.
//
// Dass ein mobiler Erkenner keiner Anlage gehört, ist kein Mangel: Er wird mitgebracht, auch
// in fremde Hallen, und seine Würfe sieht ohnehin nur sein Verwalter (`pins_wurf_lesbar`,
// erster Zweig). Welche Bahn er liest, entscheidet das Spiel und steht in `bahnen` — die App
// setzt es beim Koppeln an die Bahn.
//
// DIE E-MAIL IST KEIN POSTFACH
// ----------------------------
// `erkenner-<kurz>@erkenner.invalid` — `.invalid` ist dafür reserviert (RFC 2606) und
// absichtlich nicht erreichbar. Ein Geräte-Login braucht keine Post: bestätigt wird er beim
// Anlegen (`email_confirm`), und das Passwort wird nicht „zurückgesetzt", sondern beim
// nächsten Koppeln neu vergeben. Eine echte Adresse hier wäre eine, an die niemand liest.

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

const fehler = (origin: string | null, status: number, meldung: string) =>
  antwort(origin, status, { error: meldung });

// Das Alphabet des Kopplungscodes: ohne 0/O, 1/I/L — er wird vorgelesen, abgetippt und
// manchmal von einem Bildschirmfoto abgelesen. 32^8 ≈ 1,1 Billionen Möglichkeiten, bei 15
// Minuten Gültigkeit und gedeckelten Versuchen reicht das reichlich.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LAENGE = 8;
const CODE_MINUTEN = 15;

function code(): string {
  const roh = new Uint8Array(CODE_LAENGE);
  crypto.getRandomValues(roh);
  // Modulo auf 31 Zeichen verzerrt die Verteilung minimal (256 = 8*31 + 8). Das ist hier
  // ohne Belang: der Code ist 15 Minuten gültig, nicht ein Schlüssel auf Dauer.
  return Array.from(roh, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

function passwort(): string {
  const roh = new Uint8Array(24);
  crypto.getRandomValues(roh);
  return Array.from(roh, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Bahnnummern säubern: ganze Zahlen 1…99, aufsteigend, ohne Doppelte. Alles andere fällt
// weg — eine „Bahn 0" oder eine 4000 wäre ein Tippfehler, und sie stünde als Umfang in der
// Datenbank, wo niemand sie wieder findet.
function bahnen(rohwert: unknown): number[] {
  if (!Array.isArray(rohwert)) return [];
  const menge = new Set<number>();
  for (const x of rohwert) {
    const n = Number(x);
    if (Number.isInteger(n) && n >= 1 && n <= 99) menge.add(n);
  }
  return [...menge].sort((a, b) => a - b);
}

// Die Übersetzungstabelle gemeldete Tafelnummer -> unsere Bahnnummer ({"1":2,...}).
function zuordnung(rohwert: unknown): Record<string, number> {
  if (!rohwert || typeof rohwert !== 'object' || Array.isArray(rohwert)) return {};
  const aus: Record<string, number> = {};
  for (const [k, v] of Object.entries(rohwert as Record<string, unknown>)) {
    const lane = Number(k);
    const nummer = Number(v);
    if (!Number.isInteger(lane) || lane < 1 || lane > 99) continue;
    if (!Number.isInteger(nummer) || nummer < 1 || nummer > 99) continue;
    aus[String(lane)] = nummer;
  }
  return aus;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) });
  if (req.method !== 'POST') return fehler(origin, 405, 'Nur POST.');

  const url = Deno.env.get('SUPABASE_URL') || '';
  const geheim = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !geheim) return fehler(origin, 500, 'Function ist nicht eingerichtet.');

  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return fehler(origin, 401, 'Nicht angemeldet.');

  let eingabe: Record<string, unknown>;
  try {
    eingabe = await req.json();
  } catch {
    return fehler(origin, 400, 'Kein gültiges JSON.');
  }

  const art = eingabe.art === 'mobil' ? 'mobil' : 'fest';
  const name = String(eingabe.name || '').trim().slice(0, 80)
    || (art === 'mobil' ? 'Telefon' : 'Bahn-Rechner');
  const anlageId = eingabe.anlage_id ? String(eingabe.anlage_id) : null;
  const liste = bahnen(eingabe.bahnen);
  const uebersetzung = zuordnung(eingabe.bahn_zuordnung);

  const db = createClient(url, geheim, { auth: { persistSession: false } });

  // Wer ruft? Die Signatur prüft die Plattform (verify_jwt), die Identität holen wir hier —
  // sie entscheidet über die Berechtigung und wird als `besitzer` eingetragen.
  const { data: wer, error: werFehler } = await db.auth.getUser(jwt);
  const uid = wer?.user?.id;
  if (werFehler || !uid) return fehler(origin, 401, 'Nicht angemeldet.');

  // Dieselbe Bedingung wie `erkenner_insert` in policies.sql — hier von Hand, weil
  // `service_role` die Policy nicht fragt.
  if (art === 'fest') {
    if (!anlageId) return fehler(origin, 400, 'Ein fester Erkenner braucht eine Anlage.');
    const { data: anlage, error } = await db
      .from('anlage').select('id, besitzer').eq('id', anlageId).maybeSingle();
    if (error) return fehler(origin, 500, 'Anlage konnte nicht geprüft werden.');
    if (!anlage || anlage.besitzer !== uid) {
      return fehler(origin, 403, 'Diese Anlage gehört einem anderen Konto.');
    }
    if (!liste.length) return fehler(origin, 400, 'Mindestens eine Bahn angeben.');
  }

  // --- Login des Geräts ------------------------------------------------------
  const kurz = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  const email = `erkenner-${kurz}@erkenner.invalid`;
  const { data: neu, error: loginFehler } = await db.auth.admin.createUser({
    email,
    password: passwort(),
    email_confirm: true,
    user_metadata: { erkenner: true, name },
  });
  const konto = neu?.user?.id;
  if (loginFehler || !konto) {
    console.error('erkenner-anlegen: Login nicht angelegt', loginFehler?.message);
    return fehler(origin, 500, 'Der Geräte-Login konnte nicht angelegt werden.');
  }

  // --- Die Zeile -------------------------------------------------------------
  const { data: zeile, error: zeilenFehler } = await db
    .from('erkenner')
    .insert({
      name,
      art,
      anlage_id: art === 'mobil' ? null : anlageId,
      bahnen: liste,
      bahn_zuordnung: uebersetzung,
      konto,
      besitzer: uid,
      aktiv: true,
    })
    .select('id, name, art, bahnen, bahn_zuordnung, anlage_id')
    .maybeSingle();

  if (zeilenFehler || !zeile) {
    // Den gerade angelegten Login nicht als Waise zurücklassen: Er könnte sich anmelden und
    // hätte keine Zeile, zu der er gehört — unauffindbar und für immer da.
    await db.auth.admin.deleteUser(konto).catch(() => {});
    console.error('erkenner-anlegen: Zeile nicht geschrieben', zeilenFehler?.message);
    return fehler(origin, 500, 'Der Erkenner konnte nicht eingetragen werden.');
  }

  // --- Der Kopplungscode -----------------------------------------------------
  const kopplung = code();
  const gueltigBis = new Date(Date.now() + CODE_MINUTEN * 60_000).toISOString();
  const { error: codeFehler } = await db
    .from('erkenner_code')
    .upsert({
      erkenner_id: zeile.id,
      kopplungs_code: kopplung,
      code_gueltig_bis: gueltigBis,
      code_versuche: 0,
    }, { onConflict: 'erkenner_id' });

  if (codeFehler) {
    // Die Zeile bleibt stehen — sie ist brauchbar, nur ohne Code. Die Oberfläche hat dafür
    // „neuen Code erzeugen"; ein Rückbau wäre hier der größere Schaden.
    console.error('erkenner-anlegen: Code nicht geschrieben', codeFehler.message);
    return antwort(origin, 200, { ...zeile, code: null, code_gueltig_bis: null });
  }

  return antwort(origin, 200, { ...zeile, code: kopplung, code_gueltig_bis: gueltigBis });
});
