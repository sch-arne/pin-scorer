// Transport der erkannten Würfe: aus der Tabelle `erkannter_wurf` in die App — und die
// Verwaltung der Erkenner selbst (anlegen, umbenennen, Bahnen setzen, Kopplungscodes).
//
// Die Verwaltung steht hier und nicht in der Ansicht, weil sie dieselbe Leitung benutzt und
// dieselben Fallen hat. Zwei davon lohnen eine Notiz:
//   * ANGELEGT wird über eine Edge-Function, nicht über PostgREST. Die ZEILE in `erkenner`
//     dürfte die App selbst schreiben; der LOGIN des Geräts nicht — dafür braucht es den
//     geheimen Schlüssel, und der darf nicht in den Browser.
//   * Die CODES liegen in `erkenner_code`, einer eigenen Tabelle. Zeilen-Sicherheit kennt
//     keine Spalten, und `erkenner` darf jedes Gerät auf der Anlage lesen (es braucht die
//     Stammdaten, um eine Wurfzeile zu deuten) — als Spalten hätte jeder Mitspieler den
//     Aufkleber-Code mitgelesen.
//
// Wird nur LAZY geladen (dynamic import), wie der ganze Sync — ohne Verbindung läuft die
// App vollständig weiter, nur eben ohne Erkennung.
//
// Diese Datei holt und schreibt, sie entscheidet nichts. Die Entscheidungen liegen in
// `logic/erkennung-zuordnung.js` (welcher Wurf gehört wohin) und `logic/erkennung-strom.js`
// (Reihenfolge, Puffer, Modus); die Wurferfassung schreibt über `addWurfAn`. So bleibt der
// Teil, der Regeln kennt, ohne Netz prüfbar.
//
// ZWEI DINGE, DIE HIER WICHTIG SIND:
//
// 1. **Das Tafelbild wird NIE in einer Liste mitgeladen.** `board_jpeg` ist ein Base64-JPEG
//    von rund 5 KB je Wurf; bei 2000 Würfen am Spieltag wären das 9 MB, die über die
//    Leitung gingen, nur um eine Wurfliste zu zeigen. Es gibt deshalb eine eigene Funktion
//    für den einen Wurf, den jemand ansieht.
// 2. **Kein `select()` nach dem Einfügen** — das betrifft hier nur den Erkenner, aber der
//    Grund lohnt die Notiz: Ein `insert ... returning` verlangt zusätzlich das Leserecht
//    auf die neue Zeile. Beim Zuordnen (update) brauchen wir die Rückgabe dagegen, denn
//    `0 Zeilen` ist die Antwort der Datenbank auf „die gehört dir nicht".

import { supabase, SUPABASE_URL } from './supabase.js';
import { kontoId } from './geraet.js';

// Die Projektadresse wird WEITERGEREICHT, weil die Oberfläche sie anzeigen muss: Der
// Kopplungscode allein sagt nicht, zu welchem Projekt er gehört, und Test- und
// Produktionsdatenbank sind zwei verschiedene. Wer am Bahnrechner die falsche Adresse
// angibt, bekommt „der Code gilt nicht" — und sucht den Fehler beim Code.
export { SUPABASE_URL };
import { WURF_SELECT, erkennerAusZeile, nurGemessenes } from '../logic/erkennung-zeilen.js';

// Die Spaltenliste und die Zeilen-Umformungen stehen in logic/erkennung-zeilen.js — sie
// sind ohne Netz pruefbar, und an der Spaltenliste haengt, ob versehentlich die Tafelbilder
// mitgeladen werden. Hier nur weitergereicht, damit Aufrufer eine Anlaufstelle haben.
export { WURF_SELECT, erkennerAusZeile, nurGemessenes };

// Die Spalten eines Erkenners, die die App braucht. `erkenner_code` ist NICHT dabei und
// kann es auch nicht sein — die Codes liegen in einer eigenen Tabelle, die nur der
// Verwalter lesen darf (siehe `codeLesen` unten und die Begründung in schema.sql).
const ERK_SELECT = 'id, name, aktiv, art, anlage_id, bahnen, bahn_zuordnung, gesehen_am, '
  + 'bahn:bahn_id(nummer)';

export async function erkennerFuerAnlage(anlageId) {
  if (!anlageId) return [];
  const { data, error } = await supabase
    .from('erkenner')
    .select(ERK_SELECT)
    .eq('anlage_id', anlageId)
    .eq('aktiv', true);
  if (error) throw error;
  return (data || []).map(erkennerAusZeile);
}

// Meine eigenen MOBILEN Erkenner — die, die ich mitbringe.
//
// Sie hängen bewusst an keiner Anlage (`anlage_id is null`): Ein Telefon wandert, auch in
// fremde Hallen, und `erkenner_insert` erlaubt eine fremde Anlage ohnehin nicht. Gefunden
// werden sie deshalb nicht über die Anlage des Spiels, sondern über den Besitzer — und
// gesehen werden ihre Würfe über `pins_erkenner_verwalter`, den ersten Zweig von
// `pins_wurf_lesbar`.
export async function meineErkenner() {
  const uid = await kontoId();
  if (!uid) return [];
  const { data, error } = await supabase
    .from('erkenner')
    .select(ERK_SELECT)
    .eq('besitzer', uid)
    .eq('art', 'mobil')
    .eq('aktiv', true)
    .order('name', { ascending: true });
  if (error) throw error;
  return (data || []).map(erkennerAusZeile);
}

// Alle Erkenner einer Anlage — auch die abgeschalteten. Für die Verwaltung, wo `aktiv`
// umschaltbar sein muss; die Erfassung nimmt `erkennerFuerAnlage` und sieht nur die aktiven.
export async function erkennerVerwalten(anlageId) {
  if (!anlageId) return [];
  const { data, error } = await supabase
    .from('erkenner')
    .select(ERK_SELECT)
    .eq('anlage_id', anlageId)
    .order('name', { ascending: true });
  if (error) throw error;
  return (data || []).map(erkennerAusZeile);
}

// Lebenszeichen: läuft das Gerät, und von welchen Bahnen hört man es?
//
// Über eine RPC und nicht über `erkannter_wurf`, weil die Tabelle hinter `pins_wurf_lesbar`
// liegt und das ein laufendes Spiel an genau dieser Bahn verlangt. Der Besitzer einer Anlage
// sähe den Zustand seiner eigenen Geräte sonst nur, während er selbst spielt.
//
// `bahnen_zuletzt` ist das Mittel gegen den Fehler, der am Spieltag nicht zu finden ist:
// Steht dort 1,2,3,4, während die Anlage die Bahnen 2–5 hat, fehlt `bahn_zuordnung`.
export async function erkennerPuls(ids) {
  const liste = (ids || []).filter(Boolean);
  if (!liste.length) return {};
  const { data, error } = await supabase.rpc('erkenner_puls', { p_ids: liste });
  if (error) throw error;
  const aus = {};
  (data || []).forEach((z) => {
    aus[z.id] = {
      gesehenAm: z.gesehen_am || null,
      bahnen: Array.isArray(z.bahnen_zuletzt) ? z.bahnen_zuletzt : [],
      zeilen1h: z.zeilen_1h || 0,
    };
  });
  return aus;
}

// --- Verwaltung --------------------------------------------------------------

// Einen Erkenner anlegen. Geht NUR über die Edge-Function: Die Zeile dürfte die App selbst
// schreiben, den LOGIN des Geräts nicht — dafür braucht es den geheimen Schlüssel, und der
// darf nicht in den Browser (siehe functions/erkenner-anlegen/index.ts).
//
// Zurück kommt die Zeile plus der KOPPLUNGSCODE. Er ist das Einzige, was danach noch zum
// Gerät muss; ein Passwort gibt es an dieser Stelle gar nicht, es entsteht erst beim
// Einlösen.
export async function erkennerAnlegen({ anlageId, name, art = 'fest', bahnen = [], bahnZuordnung = {} }) {
  const { data, error } = await supabase.functions.invoke('erkenner-anlegen', {
    body: {
      anlage_id: art === 'mobil' ? null : anlageId,
      name,
      art,
      bahnen,
      bahn_zuordnung: bahnZuordnung,
    },
  });
  if (error) throw new Error(await functionMeldung(error, 'Der Erkenner konnte nicht angelegt werden.'));
  return data;
}

// Die Meldung einer Edge-Function auspacken. supabase-js legt sie nicht in `error.message`,
// sondern lässt die Antwort im `context` stehen — ohne dieses Auspacken steht in der
// Oberfläche „FunctionsHttpError" statt „Diese Anlage gehört einem anderen Konto".
async function functionMeldung(error, ersatz) {
  try {
    const text = (await error.context?.json())?.error;
    if (text) return String(text);
  } catch { /* kein JSON-Body */ }
  return ersatz;
}

// Name, Umfang, Übersetzung, aktiv — alles, was ein Mensch an einem eingetragenen Gerät
// ändert. Über PostgREST und damit durch die Policies: `erkenner_update` lässt nur den
// Besitzer ran (supabase/policies.sql).
export async function erkennerAendern(id, felder) {
  const row = {};
  if ('name' in felder) row.name = String(felder.name || '').trim().slice(0, 80);
  if ('aktiv' in felder) row.aktiv = !!felder.aktiv;
  if ('bahnen' in felder) {
    row.bahnen = [...new Set((felder.bahnen || []).map(Number))]
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99)
      .sort((a, b) => a - b);
  }
  if ('bahnZuordnung' in felder) row.bahn_zuordnung = felder.bahnZuordnung || {};
  if (!Object.keys(row).length) return null;
  const { data, error } = await supabase
    .from('erkenner').update(row).eq('id', id).select(ERK_SELECT).maybeSingle();
  if (error) throw error;
  return data ? erkennerAusZeile(data) : null;
}

// Einen Erkenner löschen. `erkannter_wurf` hängt mit `on delete cascade` daran — die Würfe
// gehen also mit, Tafelbilder eingeschlossen. Genau dafür ist es gedacht (siehe die
// Begründung von `pins_erkenner_verwalter` in policies.sql); die Oberfläche muss es sagen.
//
// Der Geräte-Login in `auth.users` bleibt stehen: Löschen darf ihn nur der geheime
// Schlüssel. Er ist danach wirkungslos — ohne Zeile in `erkenner` erlaubt ihm
// `erkannter_wurf_insert` nichts mehr.
export async function erkennerLoeschen(id) {
  const { error } = await supabase.from('erkenner').delete().eq('id', id);
  if (error) throw error;
  return true;
}

// --- Codes -------------------------------------------------------------------

// Alphabet und Form wie in `functions/erkenner-anlegen/index.ts`: ohne 0/O und 1/I/L, weil
// der Code vorgelesen, abgetippt und von Bildschirmfotos abgelesen wird.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_MINUTEN = 15;

function wuerfelCode(laenge = 8) {
  const roh = new Uint8Array(laenge);
  crypto.getRandomValues(roh);
  return Array.from(roh, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

// Den Stand der Codes eines Erkenners lesen. Nur der Verwalter bekommt hier etwas
// (`erkenner_code_select`); für jeden anderen ist die Antwort leer, und das ist kein Fehler.
export async function codeLesen(erkennerId) {
  const { data, error } = await supabase
    .from('erkenner_code')
    .select('erkenner_id, kopplungs_code, code_gueltig_bis, tag_code')
    .eq('erkenner_id', erkennerId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// Einen neuen Kopplungscode erzeugen — der Weg beim Gerätetausch.
//
// WARUM HIER UND NICHT IN DER FUNCTION: Für den Code braucht es keinen geheimen Schlüssel,
// nur das Schreibrecht auf `erkenner_code`, und das hat der Verwalter. Die Function ist nur
// nötig, wo ein Auth-Benutzer entsteht.
//
// Das alte Gerät verliert dadurch NICHTS — seine Anmeldung läuft weiter, bis jemand den
// neuen Code einlöst (dann wird das Passwort neu gesetzt). Wer ein Gerät wirklich
// abschalten will, nimmt `aktiv = false`: ohne `aktiv` darf es nicht einfügen.
export async function codeNeu(erkennerId) {
  const code = wuerfelCode();
  const gueltigBis = new Date(Date.now() + CODE_MINUTEN * 60_000).toISOString();
  const { error } = await supabase
    .from('erkenner_code')
    .upsert({
      erkenner_id: erkennerId,
      kopplungs_code: code,
      code_gueltig_bis: gueltigBis,
      code_versuche: 0,
    }, { onConflict: 'erkenner_id' });
  if (error) throw error;
  return { code, gueltigBis };
}

// Der Aufkleber-Code: einmal erzeugt, bleibt er stehen — er klebt an der Bahn. Ein zweiter
// Aufruf ersetzt ihn (neuer Aufkleber, alter wird wertlos).
export async function tagCodeNeu(erkennerId) {
  const code = wuerfelCode(10);
  const { error } = await supabase
    .from('erkenner_code')
    .upsert({ erkenner_id: erkennerId, tag_code: code }, { onConflict: 'erkenner_id' });
  if (error) throw error;
  return code;
}

// Welcher Erkenner klebt hinter diesem Aufkleber-Code? Über die RPC, weil der Erfasser des
// Abends die Code-Tabelle nicht lesen darf — dort ist der Besitz des Codes die
// Berechtigung (siehe `erkenner_per_tag` in policies.sql).
export async function erkennerPerTag(code) {
  const { data, error } = await supabase.rpc('erkenner_per_tag', { p_code: code });
  if (error) throw error;
  const zeile = Array.isArray(data) ? data[0] : data;
  return zeile ? erkennerAusZeile(zeile) : null;
}

// Die noch offenen Würfe dieser Erkenner. `seitId` ist der Stand aus
// `erkennung-strom.js` (`gesehenBis`): die id steigt beim Einfügen, also ist alles
// darunter abgearbeitet.
//
// Sortiert wird hier nach `id`, nicht nach `recorded_at` — absichtlich: Es geht nur darum,
// den Schwung zu begrenzen und keine Zeile zu überspringen. Die fachliche Reihenfolge stellt
// `sortiereZeilen` im Strom her, und die ist eine andere (nachgelieferte Würfe tragen eine
// neue id, aber ihre alte Zeit).
// `seitZeit` (ISO) ist für den ORTSNACHWEIS da und nur dafür: Dort wird auf eine Zeile
// gewartet, die in den letzten Minuten entstanden ist, und ohne diese Grenze könnten 200
// alte, nie zugeordnete Zeilen sie aus dem Fenster schieben — `limit` schneidet von hinten.
export async function offeneWuerfe({ erkennerIds, seitId = 0, seitZeit = null, limit = 200 }) {
  if (!erkennerIds || !erkennerIds.length) return [];
  let q = supabase
    .from('erkannter_wurf')
    .select(WURF_SELECT)
    .in('erkenner_id', erkennerIds)
    .is('satz_block_id', null)
    .is('verworfen_grund', null)
    .gt('id', seitId);
  if (seitZeit) q = q.gte('recorded_at', seitZeit);
  const { data, error } = await q.order('id', { ascending: true }).limit(limit);
  if (error) throw error;
  return data || [];
}

// Neue Würfe, während gespielt wird. Ein Kanal, ein Abo je Erkenner — die Filter von
// Realtime kennen nur einfache Vergleiche, und `eq` je Erkenner ist eindeutiger als eine
// Liste. `onNeu` bekommt die eingefügte Zeile; sie enthält alle Spalten der Tabelle,
// also AUCH das Tafelbild. Deshalb reicht der Transport nur die gemessenen Felder weiter:
// sonst hinge am Live-Pfad unbemerkt ein Megabyte je Minute.
export function abonniereWuerfe({ erkennerIds, onNeu }) {
  if (!erkennerIds || !erkennerIds.length) return () => {};
  const kanal = supabase.channel('erk:' + Math.random().toString(36).slice(2, 7));
  erkennerIds.forEach((id) => {
    kanal.on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'erkannter_wurf', filter: `erkenner_id=eq.${id}` },
      ({ new: zeile }) => onNeu && onNeu(nurGemessenes(zeile)));
  });
  kanal.subscribe();
  return () => { supabase.removeChannel(kanal); };
}

// Die id der Satz-Zeile, an die ein Wurf gebunden wird.
//
// WARUM EINE EIGENE ABFRAGE: Die App kennt ihre Blöcke als `bloecke[sp][st]` — eine
// Position im Array, keine Datenbank-id. Geschrieben werden sie mit einem `upsert` auf
// (spieler_id, satz), das nichts zurückgibt. Für `erkannter_wurf.satz_block_id` braucht es
// aber genau diese id: sie ist der Verweis vom erkannten Wurf auf den Wurf im Satz, und
// damit der ganze Zweck der Anbindung.
//
// Der Aufrufer merkt sich das Ergebnis je (Spieler, Satz) — es ändert sich nicht mehr,
// sobald die Zeile einmal existiert. Gibt es sie noch nicht (der erste Wurf ist gerade
// hochgeschrieben worden, die Antwort steht noch aus), kommt `null` zurück; dann wird der
// Wurf eben beim nächsten Mal gebunden. Dass der Wurf im Satz steht, hängt nicht daran.
export async function satzBlockId({ spielId, spielerId, satz }) {
  if (!spielId || !spielerId || satz == null) return null;
  const { data, error } = await supabase
    .from('satz_block')
    .select('id')
    .eq('spiel_id', spielId)
    .eq('spieler_id', spielerId)
    .eq('satz', satz)
    .maybeSingle();
  if (error) throw error;
  return (data && data.id) || null;
}

// Einen erkannten Wurf an seine Stelle im Satz binden. Rückgabe false = die Datenbank hat
// es verweigert (fremde Bahn, fremdes Spiel) oder jemand war schneller. Das ist kein
// Fehlerfall, sondern die normale Antwort auf „die Zeile gehört dir nicht" — deshalb eine
// Rückgabe und keine Ausnahme.
export async function zuordnen(wurfId, { spielId, satzBlockId, wurfIndex }) {
  const { data, error } = await supabase
    .from('erkannter_wurf')
    .update({
      spiel_id: spielId,
      satz_block_id: satzBlockId,
      wurf_index: wurfIndex,
      uebernommen_am: new Date().toISOString(),
    })
    .eq('id', wurfId)
    .is('satz_block_id', null)          // nicht überschreiben, was schon zugeordnet ist
    .select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

// Einen Wurf als bewusst nicht übernommen vermerken. NUR für Befunde, die für jedes Gerät
// gelten (`merken` in der Zuordnung) — eine fremde Bahn ist nur für mich keine Bahn, und
// ein Vermerk nähme dem anderen Spiel den Wurf weg.
export async function verwerfen(wurfId, grund) {
  const { data, error } = await supabase
    .from('erkannter_wurf')
    .update({ verworfen_grund: String(grund || 'verworfen').slice(0, 300) })
    .eq('id', wurfId)
    .is('satz_block_id', null)
    .select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

// Einen Wurf, der SCHON zugeordnet war, wieder freigeben und als verworfen vermerken.
//
// Der Weg dafür ist „Erkannte Würfe dieses Satzes verwerfen": Die Kamera lief schon beim
// Einspielen, ihre Würfe stehen im Satz, und sie sollen alle wieder heraus. `verwerfen`
// kann das nicht — es lässt eine zugeordnete Zeile bewusst in Ruhe, damit niemand einen
// fremden Verweis überschreibt. Hier ist das Gegenteil gewollt: Der Verweis MUSS weg, sonst
// zeigt er auf einen Wurf, den es im Satz nicht mehr gibt.
//
// `wurf_index` und `uebernommen_am` werden mitgeräumt — eine Zeile, die auf nichts mehr
// zeigt, soll auch nicht behaupten, sie sei um 19:42 übernommen worden.
export async function freigeben(wurfId, grund) {
  const { data, error } = await supabase
    .from('erkannter_wurf')
    .update({
      spiel_id: null,
      satz_block_id: null,
      wurf_index: null,
      uebernommen_am: null,
      verworfen_grund: String(grund || 'verworfen').slice(0, 300),
    })
    .eq('id', wurfId)
    .select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

// Das Tafelbild eines einzelnen Wurfs — der Beleg, wenn jemand einen Wert anzweifelt.
// Bewusst eine eigene Abfrage: siehe Kopf dieser Datei.
export async function tafelbild(wurfId) {
  const { data, error } = await supabase
    .from('erkannter_wurf')
    .select('id, board_jpeg, board_before_jpeg, displayed_pin_count, displayed_throw_number, '
            + 'displayed_foul_count, displayed_total')
    .eq('id', wurfId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}
