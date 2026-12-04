import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KEGEL_MIN, KEGEL_MAX, FENSTER_MS,
  erzeugeAufgabe, komplement, istAbgelaufen, restSekunden,
  pruefeZeile, besterBefund, kegelText,
  verbindungGilt, VERBINDUNG_GILT_MS,
} from '../js/logic/erkenner-freigabe.js';

// Ein Zufall, der der Reihe nach vorgegebene Werte liefert — damit eine BESTIMMTE Aufgabe
// erzwingbar ist. Ohne das wäre genau der Teil nicht prüfbar, der die Aufgabe ausmacht.
const folge = (...werte) => {
  let i = 0;
  return () => werte[Math.min(i++, werte.length - 1)];
};

const T0 = Date.parse('2026-11-13T18:00:00.000Z');
const zeile = (f = {}) => ({
  id: 1, bahn: 3, pins: [1, 2], pins_count: 2,
  recorded_at: new Date(T0 + 30_000).toISOString(), ...f,
});

// ── Die Aufgabe ──────────────────────────────────────────────────────────────

test('Die Aufgabe nennt zwischen drei und sechs verschiedene Kegel', () => {
  // Nie 0 und nie 9: Beides ist der Alltag an der Bahn (leer oder frisch aufgestellt) und
  // würde sich von selbst erfüllen — der Nachweis wäre keiner.
  for (let i = 0; i < 200; i += 1) {
    const a = erzeugeAufgabe({ bahn: 3, jetzt: T0 });
    assert.ok(a.kegel.length >= KEGEL_MIN && a.kegel.length <= KEGEL_MAX,
      `${a.kegel.length} Kegel`);
    assert.equal(new Set(a.kegel).size, a.kegel.length, 'keine Doppelten');
    a.kegel.forEach((k) => assert.ok(k >= 1 && k <= 9, `Kegel ${k}`));
    assert.deepEqual(a.kegel, [...a.kegel].sort((x, y) => x - y), 'aufsteigend');
  }
});

test('Das Fenster hängt am Zeitpunkt des Stellens, nicht an der Uhr beim Prüfen', () => {
  const a = erzeugeAufgabe({ bahn: 3, jetzt: T0 });
  assert.equal(Date.parse(a.gestellt), T0);
  assert.equal(Date.parse(a.gueltigBis), T0 + FENSTER_MS);
  assert.equal(istAbgelaufen(a, T0 + FENSTER_MS - 1), false);
  assert.equal(istAbgelaufen(a, T0 + FENSTER_MS + 1), true);
  assert.equal(restSekunden(a, T0), FENSTER_MS / 1000);
  assert.equal(restSekunden(a, T0 + FENSTER_MS + 99_000), 0, 'nie negativ');
});

test('Eine Aufgabe ohne Gültigkeit gilt als abgelaufen, nicht als ewig', () => {
  // Der sichere Fehlerfall: Lieber einmal neu nachweisen als unbemerkt dauerhaft verbunden.
  assert.equal(istAbgelaufen(null), true);
  assert.equal(istAbgelaufen({ bahn: 3, kegel: [1] }), true);
});

test('komplement ist die andere Seite desselben Bildes', () => {
  // Die Aufgabe nennt die STEHENDEN Kegel (so stellt man sie am Pult), der Erkenner meldet
  // die GEFALLENEN. Ohne diese Umrechnung würde kein einziger ehrlicher Nachweis passen.
  assert.deepEqual(komplement([1, 2, 3]), [4, 5, 6, 7, 8, 9]);
  assert.deepEqual(komplement([]), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(komplement([9, 1, 1]), [2, 3, 4, 5, 6, 7, 8]);
});

// ── Die Prüfung einer Zeile ──────────────────────────────────────────────────

test('Das gestellte Bild trifft — als gefallene wie als stehende Kegel', () => {
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  assert.equal(pruefeZeile(a, zeile({ pins: [1, 2, 3], pins_count: 3 })).ergebnis, 'treffer');
  assert.equal(pruefeZeile(a, zeile({ pins: [9, 8, 7, 6, 5, 4], pins_count: 6 })).ergebnis,
    'treffer', 'Komplement');
  // Reihenfolge ist keine Eigenschaft des Bildes.
  assert.equal(pruefeZeile(a, zeile({ pins: [3, 1, 2], pins_count: 3 })).ergebnis, 'treffer');
});

test('Eine fremde Bahn zählt nicht, auch nicht als Lebenszeichen', () => {
  // Das ist der Kern: Bei einer falschen Bahnzuordnung ist genau das das Fehlerbild. Würde
  // eine Zeile von Bahn 4 den Nachweis für Bahn 3 tragen, wäre der Fehler durchgewinkt.
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  assert.equal(pruefeZeile(a, zeile({ bahn: 4, pins: [1, 2, 3] })).ergebnis, 'fremde-bahn');
});

test('Was vor dem Stellen aufgezeichnet wurde, beweist nichts', () => {
  // Einspielwürfe liegen dort ohnehin herum — und ein Treffer daraus wäre reiner Zufall,
  // den niemand verursacht hat.
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  const alt = zeile({ pins: [1, 2, 3], recorded_at: new Date(T0 - 1000).toISOString() });
  assert.equal(pruefeZeile(a, alt).ergebnis, 'zu-frueh');
});

test('Nach dem Fenster ist auch ein Treffer keiner mehr', () => {
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  const spaet = zeile({ pins: [1, 2, 3], recorded_at: new Date(T0 + FENSTER_MS + 1).toISOString() });
  assert.equal(pruefeZeile(a, spaet).ergebnis, 'abgelaufen');
});

test('Ohne Kegelnummern zählt die Anzahl — schwächer, aber echt', () => {
  // `pins_count` ist die gemessene Wahrheit, die Nummern sind es nicht immer (siehe
  // throw_analyzer.py: Lampen sind die Hauptquelle, Ziffern nur Gegenprobe). Eine Zeile ohne
  // Nummern wegzuwerfen hieße, den häufigeren Fall nicht zu bedienen.
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  assert.equal(pruefeZeile(a, zeile({ pins: null, pins_count: 3 })).ergebnis, 'anzahl');
  assert.equal(pruefeZeile(a, zeile({ pins: null, pins_count: 6 })).ergebnis, 'anzahl');
  assert.equal(pruefeZeile(a, zeile({ pins: null, pins_count: 4 })).ergebnis, 'andere');
});

test('Eine andere Zeile derselben Bahn heißt: der Erkenner liefert', () => {
  // Der Weg für einen geworfenen Ball — welche Kegel fallen, bestimmt niemand. Die
  // Oberfläche bietet darauf „trotzdem verbinden" an, weil das Lebenszeichen echt ist.
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  const b = pruefeZeile(a, zeile({ pins: [5, 7], pins_count: 2 }));
  assert.equal(b.ergebnis, 'andere');
  assert.deepEqual(b.gefallen, [5, 7], 'der Befund trägt, was gemeldet wurde');
  assert.equal(b.anzahl, 2);
});

// ── Der beste Befund eines Schwungs ──────────────────────────────────────────

test('Der Treffer gewinnt, auch wenn er zuletzt kommt', () => {
  // Zeilen kommen in Schüben (Realtime, Nachladen). Entscheidend ist die GÜTE des
  // Nachweises, nicht die Reihenfolge — sonst würde ein Einspielwurf den echten Nachweis
  // verdecken, der zwei Sekunden später eintrifft.
  const a = { bahn: 3, kegel: [1, 2, 3], gestellt: new Date(T0).toISOString(),
    gueltigBis: new Date(T0 + FENSTER_MS).toISOString() };
  const b = besterBefund(a, [
    zeile({ id: 1, pins: [5, 7], pins_count: 2 }),
    zeile({ id: 2, bahn: 4, pins: [1, 2, 3] }),
    zeile({ id: 3, pins: [1, 2, 3], pins_count: 3 }),
  ]);
  assert.equal(b.ergebnis, 'treffer');
  assert.equal(b.zeile.id, 3);
});

test('Ohne Zeilen gibt es keinen Befund (und keinen erfundenen)', () => {
  const a = erzeugeAufgabe({ bahn: 3, jetzt: T0 });
  assert.equal(besterBefund(a, []), null);
  assert.equal(besterBefund(a, null), null);
});

test('Eine erzeugte Aufgabe erkennt ihr eigenes Komplement wieder', () => {
  // Rundlauf: erzeugen → stellen → melden. Gegen ein zukünftiges Umdrehen der Semantik auf
  // einer der beiden Seiten.
  const a = erzeugeAufgabe({ bahn: 2, jetzt: T0, zufall: folge(0, 0, 0, 0, 0, 0, 0) });
  const gefallen = komplement(a.kegel);
  const b = pruefeZeile(a, {
    bahn: 2, pins: gefallen, pins_count: gefallen.length,
    recorded_at: new Date(T0 + 1000).toISOString(),
  });
  assert.equal(b.ergebnis, 'treffer');
});

test('kegelText bleibt überall gleich lesbar', () => {
  assert.equal(kegelText([3, 1, 2]), '1 · 2 · 3');
  assert.equal(kegelText([]), '—');
  assert.equal(kegelText(null), '—');
});

// ── Weitergeben an den naechsten Durchgang ───────────────────────────────────
// Die drei Bedingungen aus `verbindungGilt` einzeln festgehalten: Jede verhindert einen
// anderen Missbrauch, und wer eine davon streicht, soll hier scheitern.

const nachweis = (f = {}) => ({
  zeit: new Date(T0).toISOString(), weg: 'bild', bahn: 3, wettkampfId: 'wk-1', ...f,
});

test('verbindungGilt: derselbe Wettkampf, am selben Tag -- gilt', () => {
  assert.equal(verbindungGilt(nachweis(), { wettkampfId: 'wk-1', jetzt: T0 + 3_600_000 }), true);
});

test('verbindungGilt: ein EINZELSPIEL erbt nichts', () => {
  // Ohne Wettkampf-id gibt es keine Klammer, innerhalb derer der Nachweis weitergilt.
  assert.equal(verbindungGilt(nachweis(), { wettkampfId: null, jetzt: T0 }), false);
  assert.equal(verbindungGilt(nachweis({ wettkampfId: null }), { wettkampfId: null }), false);
});

test('verbindungGilt: ein ANDERER Wettkampf erbt nichts', () => {
  // Sonst gaelte ein Nachweis aus Osnabrueck in Greven weiter.
  assert.equal(verbindungGilt(nachweis(), { wettkampfId: 'wk-2', jetzt: T0 }), false);
});

test('verbindungGilt: nach einem Spieltag ist Schluss', () => {
  const knapp = VERBINDUNG_GILT_MS - 1000;
  assert.equal(verbindungGilt(nachweis(), { wettkampfId: 'wk-1', jetzt: T0 + knapp }), true);
  assert.equal(verbindungGilt(nachweis(), { wettkampfId: 'wk-1', jetzt: T0 + VERBINDUNG_GILT_MS + 1000 }), false);
});

test('verbindungGilt: eine Zeit in der ZUKUNFT gilt nicht', () => {
  // Eine verstellte Uhr soll den Nachweis nicht unbegrenzt verlaengern.
  assert.equal(verbindungGilt(nachweis(), { wettkampfId: 'wk-1', jetzt: T0 - 60_000 }), false);
});

test('verbindungGilt: ohne Eintrag oder ohne Zeit -- nein', () => {
  assert.equal(verbindungGilt(null, { wettkampfId: 'wk-1' }), false);
  assert.equal(verbindungGilt({ weg: 'bild' }, { wettkampfId: 'wk-1' }), false);
  assert.equal(verbindungGilt(nachweis({ zeit: 'keine Zeit' }), { wettkampfId: 'wk-1' }), false);
});
