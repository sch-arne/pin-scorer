// Was beim Sync-Pull am Spiel bleiben MUSS.
//
// Hintergrund (04.12.2026): `spielZuGame` in backend/sync.js baut `erfassung` bei jedem Pull
// neu aus den Server-Daten. Ortsnachweis, Schalter und Stichtag der Erkennung stehen aber
// nirgends auf dem Server -- sie gehoeren dem Geraet. Ohne Uebernahme war ein im Durchgang
// gefuehrter Ortsnachweis nach einem Blick in den Wettkampf-Hub wieder weg.
import test from 'node:test';
import assert from 'node:assert/strict';
import { erkennungLokal, ERK_LOKALE_FELDER } from '../js/logic/erkennung-strom.js';

test('erkennungLokal nimmt Nachweis, Schalter und Stichtag mit', () => {
  const erf = {
    aktiverSpieler: 1,
    bloecke: [[], []],
    erkVerbindung: { e1: { zeit: '2026-12-04T14:00:00.000Z', weg: 'bild', bahn: 2 } },
    erkModus: { 2: 'automatik' },
    erkAb: { 2: '2026-12-04T14:00:00.000Z' },
  };
  const raus = erkennungLokal(erf);
  assert.deepEqual(Object.keys(raus).sort(), [...ERK_LOKALE_FELDER].sort());
  assert.equal(raus.erkVerbindung.e1.bahn, 2);
  assert.equal(raus.erkModus[2], 'automatik');
});

test('erkennungLokal laesst die Wuerfe und den Rest liegen', () => {
  const raus = erkennungLokal({ aktiverSpieler: 3, aktiverSatz: 2, bloecke: [[1, 2, 3]] });
  assert.deepEqual(raus, {});
});

test('erkennungLokal vertraegt fehlende und kaputte Felder', () => {
  assert.deepEqual(erkennungLokal(null), {});
  assert.deepEqual(erkennungLokal(undefined), {});
  // Ein Altbestand mit einem Skalar statt eines Objekts darf nichts mitschleppen.
  assert.deepEqual(erkennungLokal({ erkModus: 'automatik', erkAb: null }), {});
});
