// Der Ortsnachweis: beweisen, dass man an der Bahn steht — reine Logik, kein DOM, kein Netz.
//
// WOZU ÜBERHAUPT EIN NACHWEIS
// ---------------------------
// Ein Erkenner hat keinen Ein- und keinen Ausgang. Er hängt an der Decke oder steht auf
// einem Stativ, und niemand kann an ihm etwas drücken. Trotzdem soll die App erst dann
// anfangen, seine Würfe in den Satz zu schreiben, wenn klar ist: Dieses Gerät gehört zu
// DIESER Bahn, es läuft, und der Mensch, der es scharf schaltet, steht davor.
//
// Der Nachweis nutzt das Einzige, was der Erkenner kann — hinsehen. Die App gibt ein
// zufälliges Kegelbild vor; wer vor Ort ist, stellt es am Bedienpult (oder wirft einmal),
// und die Kamera meldet es. Außerhalb der Halle kann das niemand.
//
// DREI DINGE IN EINEM ZUG, und das ist der eigentliche Gewinn:
//   1. jemand ist vor Ort,
//   2. der Erkenner läuft überhaupt,
//   3. die BAHNZUORDNUNG stimmt. Das ist der Fehler, der am Spieltag nicht zu finden ist:
//      Kegel_CV zählt die Tafeln von links (1…4), auf den Bahnen 2–5 sitzt dann jede
//      Zuordnung um eins daneben, und auffallen würde es erst beim Vergleich der
//      Ergebnisse — nach dem Spiel. Hier fällt es in der ersten Minute auf.
//
// WAS DER NACHWEIS NICHT IST: ein Schloss. Gesperrt wird in der Datenbank
// (`pins_wurf_lesbar` in supabase/policies.sql gibt die Zeilen einer Bahn nur frei, wenn sie
// zu einem laufenden Spiel gehört, in dem ich Mitglied bin). Dieser Nachweis FÜHRT — er
// stellt sicher, dass die Erkennung nicht blind eingeschaltet wird.
//
// EINMAL JE ERKENNER, NICHT JE BAHN. Wer vor Ort steht, steht vor der ganzen Anlage: Ein
// Nachweis an einer Bahn verbindet das Gerät für alle Bahnen des Spiels, die es liest. Die
// Oberfläche merkt sich dafür, an welcher Bahn geprüft wurde — getestet ist die Zuordnung
// nur dort, und wer später einen Verdacht hat, wiederholt den Nachweis an einer anderen.
//
// WAS HIER BEWUSST OFFEN BLEIBT: Ob ein am Bedienpult GESTELLTES Kegelbild überhaupt eine
// Zeile erzeugt, hängt an der Bahnsteuerung. Kegel_CV bucht einen Wurf erst nach einem
// vollständigen Grün-Zyklus (`erkennung/src/kegel_cv/detection/state_machine.py`), und ob
// das Stellen diesen Zyklus auslöst, ist nicht gemessen. Deshalb nimmt `pruefeZeile` JEDE
// Zeile der Bahn an und sagt nur, wie gut sie passt — trifft das Bild, ist die Zuordnung
// mitbewiesen; kommt eine andere Zeile, ist wenigstens das Lebenszeichen da. Die
// Oberfläche entscheidet daraus, was sie anbietet.

// Wie viele Kegel die Aufgabe nennt. Drei bis sechs: Zwei Kegel sind am Bedienpult schnell
// gestellt, aber auch schnell zufällig getroffen; sieben oder acht sind kaum noch von einem
// normalen Volle-Wurf zu unterscheiden. Nie 0 und nie 9 — beides ist der Alltag an der Bahn
// (leer stehen oder frisch aufgestellt) und würde sich von selbst „erfüllen".
export const KEGEL_MIN = 3;
export const KEGEL_MAX = 6;

// Wie lange eine Aufgabe gilt. Fünf Minuten sind der Weg vom Erfassungsgerät zur Bahn, das
// Stellen und der Weg zurück — mit Luft. Länger wäre kein besserer Nachweis, sondern nur
// eine Aufgabe, die noch gilt, wenn schon gespielt wird.
export const FENSTER_MS = 5 * 60 * 1000;

// Alle neun Kegel. Die Nummerierung ist die der Raute in `KEGEL_LAYOUT`
// (js/views/spiel-laufend.js) und die, die der Erkenner meldet — dass beide gleich zählen,
// ist Teil der Einrichtung des Erkenners und nicht Sache dieser Datei.
const ALLE = [1, 2, 3, 4, 5, 6, 7, 8, 9];

// Die Kegel, die NICHT in der Liste stehen.
//
// Gebraucht, weil beide Seiten dasselbe Bild von zwei Seiten beschreiben: Die Aufgabe nennt
// die Kegel, die STEHEN sollen (so stellt man sie am Pult), der Erkenner meldet die, die
// GEFALLEN sind. Geht eine Bahn von „alle neun" auf das gestellte Bild, ist das Gefallene
// genau das Komplement.
export function komplement(kegel) {
  const drin = new Set((kegel || []).map(Number));
  return ALLE.filter((k) => !drin.has(k));
}

// Zwei Kegellisten vergleichen, ohne auf Reihenfolge oder Doppelte zu achten.
function gleich(a, b) {
  const x = [...new Set((a || []).map(Number))].sort((p, q) => p - q);
  const y = [...new Set((b || []).map(Number))].sort((p, q) => p - q);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// Eine neue Aufgabe für eine Bahn.
//
// `zufall` ist herausgezogen, damit ein Test eine bestimmte Aufgabe erzwingen kann — ohne
// das wäre genau der Teil nicht prüfbar, der die Aufgabe ausmacht.
export function erzeugeAufgabe({ bahn, jetzt = Date.now(), zufall = Math.random } = {}) {
  const anzahl = KEGEL_MIN + Math.floor(zufall() * (KEGEL_MAX - KEGEL_MIN + 1));
  const topf = ALLE.slice();
  const kegel = [];
  // Fisher-Yates, aber nur so weit wie nötig: zieht `anzahl` verschiedene Kegel.
  for (let i = 0; i < Math.min(anzahl, topf.length); i += 1) {
    const j = i + Math.floor(zufall() * (topf.length - i));
    [topf[i], topf[j]] = [topf[j], topf[i]];
    kegel.push(topf[i]);
  }
  kegel.sort((a, b) => a - b);
  return {
    bahn: Number(bahn),
    kegel,
    gestellt: new Date(jetzt).toISOString(),
    gueltigBis: new Date(jetzt + FENSTER_MS).toISOString(),
  };
}

export function istAbgelaufen(aufgabe, jetzt = Date.now()) {
  if (!aufgabe || !aufgabe.gueltigBis) return true;
  return Date.parse(aufgabe.gueltigBis) < jetzt;
}

export function restSekunden(aufgabe, jetzt = Date.now()) {
  if (!aufgabe || !aufgabe.gueltigBis) return 0;
  return Math.max(0, Math.round((Date.parse(aufgabe.gueltigBis) - jetzt) / 1000));
}

// Wie gut passt diese Zeile zur Aufgabe?
//
// `zeile` ist eine Zeile aus `erkannter_wurf`, bereits auf ihre Bahn übersetzt (Feld `bahn`,
// wie `erkVerarbeite` sie baut) — die Übersetzung gehört nicht hierher, sie ist
// Erkenner-Wissen (`bahnFuerLane`).
//
// Die Fälle in der Reihenfolge, in der sie entschieden werden:
//   'fremde-bahn' — gehört zu einer anderen Bahn. Zählt nicht, auch nicht als Lebenszeichen:
//                   Bei einer falschen Bahnzuordnung ist genau das das Fehlerbild.
//   'zu-frueh'    — vor dem Stellen der Aufgabe aufgezeichnet. Das sind die Einspielwürfe,
//                   die ohnehin dort herumliegen; sie beweisen nichts.
//   'abgelaufen'  — nach dem Fenster.
//   'treffer'     — das Bild stimmt (als gefallene ODER als stehende Kegel, siehe
//                   `komplement`). Damit ist auch die Bahnzuordnung bestätigt.
//   'anzahl'      — der Erkenner hat keine Kegelnummern gemeldet (`pins` leer), aber die
//                   ANZAHL passt. Das kommt vor: `pins_count` ist die gemessene Wahrheit,
//                   die Nummern sind es nicht immer. Ein schwächerer, aber echter Treffer.
//   'andere'      — eine Zeile dieser Bahn, aber ein anderes Bild. Der Erkenner liefert
//                   also; mehr sagt sie nicht.
export function pruefeZeile(aufgabe, zeile, jetzt = Date.now()) {
  const leer = { ergebnis: 'fremde-bahn', gefallen: [], anzahl: 0 };
  if (!aufgabe || !zeile) return leer;

  const gefallen = Array.isArray(zeile.pins) ? zeile.pins.map(Number).filter(Number.isInteger) : [];
  const anzahl = Number.isInteger(zeile.pins_count) ? zeile.pins_count : gefallen.length;
  const befund = (ergebnis) => ({ ergebnis, gefallen, anzahl });

  if (Number(zeile.bahn) !== Number(aufgabe.bahn)) return befund('fremde-bahn');

  const zeit = Date.parse(zeile.recorded_at);
  if (Number.isFinite(zeit)) {
    if (zeit < Date.parse(aufgabe.gestellt)) return befund('zu-frueh');
    if (zeit > Date.parse(aufgabe.gueltigBis)) return befund('abgelaufen');
  } else if (istAbgelaufen(aufgabe, jetzt)) {
    // Ohne brauchbaren Zeitstempel bleibt nur die Uhr des Geräts. Sie entscheidet dann
    // allein darüber, ob das Fenster noch offen ist.
    return befund('abgelaufen');
  }

  const gesucht = aufgabe.kegel || [];
  if (gefallen.length) {
    if (gleich(gefallen, gesucht) || gleich(gefallen, komplement(gesucht))) {
      return befund('treffer');
    }
    return befund('andere');
  }
  if (anzahl === gesucht.length || anzahl === 9 - gesucht.length) return befund('anzahl');
  return befund('andere');
}

// Die erste Zeile eines Schwungs, die die Aufgabe erfüllt — und sonst der beste Befund.
//
// Der Aufrufer bekommt Zeilen in Schüben (Realtime, Nachladen) und will EINE Antwort: Steht
// die Verbindung, oder was war das Beste, was kam? Die Rangfolge ist die Güte des Nachweises,
// nicht die Zeit — eine spätere, passende Zeile ist mehr wert als eine frühere, unpassende.
const RANG = { treffer: 4, anzahl: 3, andere: 2, abgelaufen: 1, 'zu-frueh': 0, 'fremde-bahn': 0 };

export function besterBefund(aufgabe, zeilen, jetzt = Date.now()) {
  let bester = null;
  (zeilen || []).forEach((z) => {
    const b = { ...pruefeZeile(aufgabe, z, jetzt), zeile: z };
    if (!bester || RANG[b.ergebnis] > RANG[bester.ergebnis]) bester = b;
  });
  return bester;
}

// Kegelnummern lesbar machen: „2 · 5 · 8". Hier und nicht in der View, weil dieselbe Liste
// in Aufgabe, Hinweis und Protokoll auftaucht und überall gleich aussehen soll.
export function kegelText(liste) {
  const k = [...new Set((liste || []).map(Number))].filter(Number.isInteger).sort((a, b) => a - b);
  return k.length ? k.join(' · ') : '—';
}

// ── Weitergeben an den nächsten Durchgang ──────────────────────────────────────
//
// Ein Wettkampf besteht aus mehreren Durchgängen, und jeder ist ein eigenes Spiel mit
// eigenem Zustand. Den Nachweis in jedem einzeln zu führen hieße bei vier Durchgängen und
// vier Mitspielern sechzehnmal ein Kegelbild stellen — an der Bahn, wo die Zeit fehlt.
//
// WARUM DAS DEN NACHWEIS NICHT AUFWEICHT: Er sagt „dieses GERÄT war an dieser Anlage", und
// das bleibt über den Nachmittag wahr. Er wird deshalb weitergereicht, aber nur unter drei
// Bedingungen, und jede verhindert einen anderen Missbrauch:
//
//   1. NUR AUF DIESEM GERÄT. Die Verbindung liegt im lokalen Speicher, nicht im geteilten
//      Wettkampf. Sonst erbte das Telefon eines Mitspielers einen Nachweis, den es nie
//      geführt hat — das Gegenteil dessen, wofür er da ist.
//   2. NUR INNERHALB DESSELBEN WETTKAMPFS. Ein Einzelspiel erbt nichts, und ein Wettkampf
//      erbt nichts von einem anderen: Sonst gälte ein Nachweis aus Osnabrück in Greven
//      weiter, wo dieselbe Kamera-id nie gehangen hat.
//   3. NUR HEUTE. Ein Wettkampf, der nach zwei Wochen fortgesetzt wird, verlangt einen
//      neuen Nachweis — in der Zwischenzeit kann die Kamera verstellt worden sein, und
//      genau das ist der Fehler, den der Nachweis fangen soll (24.11.2026).
//
// Was NICHT mitgeerbt wird, ist das Scharfschalten: Ein Durchgang, der die Verbindung erbt,
// startet auf AUS. Eingeschaltet wird beim Anspiel, und erst das setzt den Stichtag —
// sonst nähme der neue Durchgang die Einspielwürfe mit (siehe `erkSetzeModus`).
export const VERBINDUNG_GILT_MS = 14 * 60 * 60 * 1000; // ein Spieltag, nicht länger

export function verbindungGilt(eintrag, { wettkampfId = null, jetzt = Date.now() } = {}) {
  if (!eintrag || !eintrag.zeit) return false;
  if (!wettkampfId || eintrag.wettkampfId !== wettkampfId) return false;
  const alter = jetzt - Date.parse(eintrag.zeit);
  return Number.isFinite(alter) && alter >= 0 && alter <= VERBINDUNG_GILT_MS;
}
