// Erkannte Würfe den Würfen im Satz zuordnen — reine Logik, kein DOM, kein Netz, kein Store.
//
// Die Bilderkennung (erkennung/, siehe erkennung/docs/PINS_SCORER.md) liefert je Wurf genau
// vier Dinge: BAHN, Anzahl gefallener Kegel, WELCHE Kegel, und wann. Sie kennt weder Spieler
// noch Satz, Teilsatz oder Programm — und soll sie nicht kennen. Diese Datei ist die Stelle,
// die den Rest ableitet:
//
//   Bahn --(computeBahnState)--> Spieler --(.pos)--> Satz
//        --(blk.wuerfe.length)--> Wurfindex --(rangeOfThrow)--> Teilsatz + Modus
//
// Warum das hier und nicht im Erkenner: Beide Seiten KÖNNTEN Spieler und Satz herleiten, und
// sobald beide es tun, laufen sie auseinander. Im Ursprungsprojekt der Erkennung ist genau das
// passiert — die von der Tafel gelesene Wurfnummer löschte 28 % der Würfe, die Spielerkennung
// nach 30 Würfen traf den Bahnwechsel nicht, die laufende Summe driftete ab. Deshalb gilt:
// gemessen wird dort, abgeleitet wird hier.
//
// Die Funktion ENTSCHEIDET nicht über den Betriebsmodus. Sie sagt, was die Daten hergeben:
// `setzen` heißt "sauber zuordenbar", nicht "bitte sofort eintragen". Ein Betrieb im
// Vorschlagsmodus stuft jedes `setzen` zu `vorschlag` herab — das ist Sache des Aufrufers.
// Ebenso die Entdopplung: eine Zeile zweimal zu verarbeiten verhindert die id, nicht diese
// Datei.
//
// Und umgekehrt: Im AUTOMATIK-Betrieb trägt der Aufrufer auch ein `vorschlag` ein (die App
// hat keine Vorschlagsliste — erkannte Würfe landen direkt im Satz, Korrektur wie bei jedem
// getippten Wurf). `grund` wird dann zum HINWEIS am Wurf, nicht zur Rückfrage. Damit das
// möglich ist, muss jedes `vorschlag` einen Platz (`ziel`) tragen, wo einer feststeht, und
// sagen, ob dem Kegelbild zu glauben ist — dafür `bildStrittig`.

import { computeBahnState, laneOf } from './bahnwechsel.js';
import { teilsatzRanges } from './teilsaetze.js';
import { rangeOfThrow, isAbraeumMode, abraeumStateBefore } from './abraeumen.js';

export const AKTION = {
  SETZEN: 'setzen',        // sauber zuordenbar
  VORSCHLAG: 'vorschlag',  // zuordenbar, aber jemand muss hinsehen
  PUFFERN: 'puffern',      // gehört ins Spiel, nur noch nicht hierhin — später erneut prüfen
  VERWERFEN: 'verwerfen',  // gehört nicht in dieses Spiel
};

// Welche Bahnnummer meint die vom Erkenner gemeldete `lane`?
//
// SPIEGELT pins_erkenner_bahn in supabase/policies.sql — dort entscheidet dieselbe Regel, wer
// eine Zeile überhaupt sehen darf. Vier Fälle in dieser Reihenfolge:
//   1) Der Erkenner ist an genau eine Bahn gekoppelt -> die gilt, die Tafel ist unerheblich.
//   2) Sein UMFANG (`bahnen`) ist genau EINE Bahn -> dasselbe Argument: Ein Telefon auf dem
//      Stativ vor einer Tafel liest nur sie, egal welche Nummer darauf steht.
//   3) `bahn_zuordnung` übersetzt sie: Kegel_CV liest die Bahnnummer von der Anzeigetafel;
//      sind dort keine Nummern kalibriert, zählt es die Tafeln von links (1…4) — auf den
//      Bahnen 2–5 wäre dann jede Zuordnung um eins verschoben, ohne dass es auffällt.
//   4) Sonst IST die gemeldete Zahl die Bahnnummer.
// `erkenner` ist die Zeile aus der Tabelle `erkenner` (bahn_nummer = die Nummer der
// gekoppelten Bahn, von der App mitgelesen).
export function bahnFuerLane(erkenner, lane) {
  if (!erkenner) return lane;
  if (erkenner.bahn_nummer != null) return erkenner.bahn_nummer;
  if (Array.isArray(erkenner.bahnen) && erkenner.bahnen.length === 1) return erkenner.bahnen[0];
  const z = erkenner.bahn_zuordnung;
  if (z && z[String(lane)] != null) {
    const n = Number(z[String(lane)]);
    if (Number.isInteger(n)) return n;
  }
  return lane;
}

// Die Umkehrung von `bahnFuerLane`: Welcher Erkenner liest BAHN n?
//
// Gebraucht wird sie für die Oberfläche — an einer Bahn ohne Kamera gibt es keinen Schalter
// zu zeigen. Die Umkehrung ist nicht eindeutig, deshalb steht sie hier und nicht in der
// Ansicht: Ein Erkenner ohne Umfang, ohne gekoppelte Bahn und ohne Zuordnung meldet die
// Bahnnummer so, wie die Tafel sie zeigt — er KÖNNTE also jede Bahn der Anlage liefern.
// Die Fälle in derselben Reihenfolge wie dort:
//   1) an genau diese Bahn gekoppelt   -> eindeutig er
//   2) sein Umfang nennt die Bahn      -> eindeutig er
//   3) seine Zuordnung nennt die Bahn  -> eindeutig er
//   4) nichts davon hinterlegt         -> er kommt in Frage (letzte Wahl)
// Gibt es mehrere, gewinnt der eindeutigere; unter Gleichen der erste.
//
// EIN HINTERLEGTER UMFANG SCHLIESST AUS. Steht in `bahnen` 3 und 4, kommt dieses Gerät für
// Bahn 5 nicht in Frage — auch nicht über Fall 4. Ohne diese Sperre fiele ein Erkenner mit
// Umfang in die letzte Wahl und bekäme an einer Bahn einen Schalter, von der er nie etwas
// meldet; die Datenbank gibt seine Zeilen für diese Bahn ohnehin nicht frei
// (`pins_wurf_lesbar`), der Schalter wäre also einer ins Leere.
export function erkennerFuerBahn(liste, bahn) {
  const alle = (Array.isArray(liste) ? liste : []).filter((e) => {
    if (!e) return false;
    const umfang = Array.isArray(e.bahnen) ? e.bahnen : [];
    return !umfang.length || umfang.includes(bahn);
  });
  const gekoppelt = alle.find((e) => e.bahn_nummer === bahn);
  if (gekoppelt) return gekoppelt;
  const imUmfang = alle.find((e) => e.bahn_nummer == null
    && Array.isArray(e.bahnen) && e.bahnen.includes(bahn));
  if (imUmfang) return imUmfang;
  const zugeordnet = alle.find((e) => e.bahn_nummer == null
    && Object.values(e.bahn_zuordnung || {}).some((n) => Number(n) === bahn));
  if (zugeordnet) return zugeordnet;
  return alle.find((e) => e.bahn_nummer == null
    && !Object.keys(e.bahn_zuordnung || {}).length) || null;
}

// Die Bahn-Belegung des Spiels: je Spieler { pos, lane, waiting, fertig }.
// Genau dieselbe Rechnung wie in der Erfassung (views/spiel-laufend.js) — eine Wahrheit.
export function bahnBelegung(config, bloecke) {
  return computeBahnState({
    n: config.spielerListe.length,
    saetze: config.saetze,
    doneMatrix: bloecke.map((arr) => arr.map((b) => b.done)),
    laneOf: (sp, st) => laneOf(config, sp, st),
  });
}

const ergebnis = (aktion, grund, extra = {}) => ({
  aktion, grund, ziel: null, holz: null, kegel: null, koenigFlag: false,
  // Darf dieser Befund in `erkannter_wurf.verworfen_grund` geschrieben werden?
  // Nur wenn er für JEDES Gerät gilt. „Gehört einem anderen Gerät" gilt eben nicht: für das
  // andere Gerät ist derselbe Wurf richtig, und ein dort hingeschriebenes „verworfen" nähme
  // ihm den Wurf weg.
  merken: true,
  // Woran lag es? Bisher nur fuer einen Fall gebraucht, aber als FELD und nicht als
  // Textvergleich: Wer den Grund am Wortlaut erkennen muesste, haette beim naechsten
  // Umformulieren stillschweigend etwas anderes.
  art: null,
  // Widerspricht das Kegelbild sich selbst oder dem Abräum-Lauf? Dann ist die Holzzahl die
  // gemessene Größe und das Bild fällt weg. Wer im Automatik-Betrieb eintraegt, darf dieses
  // Bild NICHT übernehmen — sonst stünde im Satz ein Bild, von dem schon hier bekannt ist,
  // dass es nicht stimmen kann.
  bildStrittig: false,
  // Was die Tafel als Wurfnummer zeigte (1-basiert), und was daraus folgte:
  //   nummer   = die gelesene Nummer, oder null (keine gelesen / unbrauchbar)
  //   ersetzt  = der Platz war belegt, der dortige Wurf wird ueberschrieben
  //   luecke   = so viele Plaetze davor sind leer und werden als Fehlwurf vorbelegt
  nummer: null,
  ersetzt: false,
  luecke: 0,
  ...extra,
});

// Wie viele leere Plaetze die Tafelnummer hoechstens aufreissen darf.
//
// Eine verlesene Ziffer ist der haeufigste Fehler der Tafelerkennung -- aus "7" wird "17",
// und schon staenden zehn erfundene Fehlwuerfe im Satz, die bei 30 Wuerfen je Satz auch
// noch das automatische Satzende ausloesen koennten. Vier bis fuenf verpasste Wuerfe
// hintereinander sind dagegen real: Genau das ist am 12.11.2026 beim Abspielen der
// Aufzeichnung passiert, als die Erfassung vier Wuerfe in Folge ablehnte.
// Darueber hinaus gilt die Nummer als verlesen; der Wurf kommt ans Ende und sagt es.
export const MAX_LUECKE = 5;

// Die Wurfnummer der Tafel in einen Index uebersetzen -- oder null, wenn sie nichts taugt.
//
// Sie zaehlt die Wuerfe INNERHALB des Satzes, so wie `blk.wuerfe`. Alles ausserhalb
// 1..wuerfeProSatz ist ein Lesefehler und wird verworfen, nicht geraten: Eine Nummer, die
// es im Satz gar nicht gibt, sagt nichts darueber aus, wohin der Wurf gehoert.
function nummerAusZeile(zeile, config) {
  const n = zeile.displayed_throw_number;
  if (n == null) return { idx: null, befund: null };
  if (!Number.isInteger(n) || n < 1 || n > config.wuerfeProSatz) {
    return { idx: null, befund: `Tafel zeigte Wurf ${n} — das gibt es im Satz nicht` };
  }
  return { idx: n - 1, befund: null };
}

// Ein Kegelbild aus dem Erkenner prüfen. Rückgabe { kegel, befund }:
//   kegel  = sortierte Liste der gefallenen Kegel, oder null (unbrauchbar -> Holz zählt)
//   befund = Text, wenn etwas nicht stimmt
// Die Erkennung liefert das Bild der GEFALLENEN Kegel, und die Anzahl stimmt mit der Holzzahl
// überein — ausnahmslos, gemessen an der Aufzeichnung vom 29.08.2026 (4 Bahnen, 48 Sätze).
// Stimmt sie doch nicht, ist nicht entscheidbar, ob die Zahl oder das Bild falsch ist. Dann
// zählt die Zahl (sie ist die gemessene Größe) und das Bild fällt weg.
function pruefeBild(pins, holz) {
  if (pins == null) return { kegel: null, befund: null };
  if (!Array.isArray(pins)) return { kegel: null, befund: 'Kegelbild ist keine Liste' };
  if (pins.some((p) => !Number.isInteger(p) || p < 1 || p > 9)) {
    return { kegel: null, befund: `Kegelnummer außerhalb 1–9 (${pins.join(' ')})` };
  }
  if (new Set(pins).size !== pins.length) {
    return { kegel: null, befund: `derselbe Kegel mehrfach im Bild (${pins.join(' ')})` };
  }
  if (pins.length !== holz) {
    return { kegel: null, befund: `${holz} Holz, aber ${pins.length} Kegel im Bild (${pins.join(' ')})` };
  }
  return { kegel: pins.slice().sort((a, b) => a - b), befund: null };
}

// Einen erkannten Wurf einordnen.
//
// `zeile`  — eine Zeile aus `erkannter_wurf`: { lane, pins_count, pins,
//            displayed_throw_number }. Die Wurfnummer der Tafel bestimmt den PLATZ im Satz
//            (siehe 5b) und ist damit seit dem 12.11.2026 Eingabe, nicht mehr nur Beleg.
//            Die uebrigen Spalten (recorded_at, video_time_s, die anderen displayed_*,
//            board_jpeg) spielen hier keine Rolle.
// `ctx`    — { config, bloecke, erkenner?, darfSchreiben?, ranges? }
//            config/bloecke wie in der Erfassung; `erkenner` nur, wenn die Bahn noch
//            übersetzt werden muss; `darfSchreiben(sp)` = hält DIESES Gerät den Spieler
//            (canEdit); `ranges` optional vorberechnet.
//
// Rückgabe { aktion, grund, bahn, ziel:{sp,st,idx}, holz, kegel, koenigFlag, merken }.
// `ziel` ist gesetzt, sobald ein Platz im Satz feststeht (auch bei `vorschlag`).
export function ordneEvent(zeile, ctx) {
  const { config, bloecke, erkenner = null, darfSchreiben = () => true } = ctx;
  const ranges = ctx.ranges || teilsatzRanges(config);
  const bahn = zeile.bahn != null ? zeile.bahn : bahnFuerLane(erkenner, zeile.lane);
  const holz = zeile.pins_count;

  // 1) Ist die Zeile in sich brauchbar? Eine Holzzahl außerhalb 0–9 ist kein Wurf, sondern
  //    ein Lesefehler — den trägt niemand ein, auch nicht als Vorschlag.
  if (!Number.isInteger(holz) || holz < 0 || holz > 9) {
    return ergebnis(AKTION.VERWERFEN, `Holz ${holz} liegt nicht zwischen 0 und 9`, { bahn });
  }
  const bild = pruefeBild(zeile.pins, holz);

  // 2) Welcher Spieler steht auf dieser Bahn? Das ist die einzige Frage, die der Erkenner
  //    nicht beantworten kann und die App exakt beantworten muss.
  const belegung = bahnBelegung(config, bloecke);
  const sp = belegung.findIndex((b) => b.lane === bahn);
  if (sp < 0) {
    // Entweder eine Bahn eines PARALLELEN Spiels auf derselben Anlage (das ist vorgesehen),
    // oder eine falsch übersetzte Bahnnummer. Beides ist hier richtig verworfen — aber nicht
    // gemerkt: für das Gerät des anderen Spiels ist dieselbe Zeile gültig.
    return ergebnis(AKTION.VERWERFEN, `Bahn ${bahn} gehört nicht zu diesem Spiel`,
                    { bahn, merken: false });
  }
  const stand = belegung[sp];

  // 3) Gehört der Spieler einem anderen Gerät? Dann Finger weg. Würden beide Geräte schreiben,
  //    gäbe es zwei Fassungen desselben Satzes — die RLS verhindert es ohnehin (nur das Gerät
  //    mit dem Lock darf satz_block schreiben), aber es soll gar nicht erst versucht werden.
  if (!darfSchreiben(sp)) {
    return ergebnis(AKTION.VERWERFEN, `Spieler ${sp + 1} wird von einem anderen Gerät erfasst`,
                    { bahn, merken: false });
  }

  // 4) Wartet er auf den Bahnwechsel, ist sein Satz fertig und die nächste Bahn noch besetzt.
  //    Was jetzt auf dieser Bahn erkannt wird, gehört niemandem — PUFFERN statt raten: sobald
  //    `pos` vorrückt, wird die Zeile erneut geprüft und landet dann richtig.
  if (stand.waiting) {
    return ergebnis(AKTION.PUFFERN, `Spieler ${sp + 1} wartet auf den Bahnwechsel`, { bahn });
  }
  if (stand.fertig) {
    return ergebnis(AKTION.VERWERFEN, `Spieler ${sp + 1} ist fertig`, { bahn });
  }

  const st = stand.pos;                      // der SATZ, nicht state.aktiverSatz (nur UI)
  const blk = bloecke[sp] && bloecke[sp][st];
  if (!blk) {
    return ergebnis(AKTION.VERWERFEN, `Satz ${st + 1} von Spieler ${sp + 1} gibt es nicht`, { bahn });
  }

  // 5) Satz voll oder abgeschlossen: PUFFERN, nicht verwerfen. Das ist der Fall, in dem ein
  //    Wurf am Satzende verpasst wurde — der Satz hat 29 statt 30 Würfe, und der nächste
  //    erkannte Wurf gehört in Wahrheit noch hierher. Als Korrekturvorschlag ist er brauchbar,
  //    als stiller Eintrag wäre er falsch.
  if (blk.done || blk.wuerfe.length >= config.wuerfeProSatz) {
    return ergebnis(AKTION.PUFFERN, `Satz ${st + 1} von Spieler ${sp + 1} ist voll`,
                    { bahn, ziel: { sp, st, idx: blk.wuerfe.length } });
  }

  // 5b) WOHIN im Satz? Bis zum 12.11.2026 immer ans Ende; seitdem bestimmt die Wurfnummer
  //     der Tafel den Platz, wo sie gelesen wurde. Drei Faelle, und keiner wirft den Wurf weg:
  //       Nummer fehlt        -> naechster freier Platz, wie bisher
  //       Nummer ist belegt   -> der Wurf ersetzt den dortigen, mit Hinweis
  //       Nummer liegt weiter -> die Plaetze dazwischen bleiben als Fehlwurf offen
  //     Das heilt den Bruch, der sonst JEDEN folgenden Wurf verschiebt: Lehnt die Erfassung
  //     einen Wurf ab (und sie gibt ihn sofort auf, siehe erkennung-strom.js), sitzt ohne die
  //     Nummer alles Weitere einen Platz zu frueh -- und bleibt es bis zum Satzende.
  const belegt = blk.wuerfe.length;
  const ausTafel = nummerAusZeile(zeile, config);
  let idx = belegt;
  let ersetzt = false;
  let luecke = 0;
  let nummerBefund = ausTafel.befund;
  if (ausTafel.idx != null) {
    if (ausTafel.idx < belegt) { idx = ausTafel.idx; ersetzt = true; }
    else if (ausTafel.idx - belegt <= MAX_LUECKE) { idx = ausTafel.idx; luecke = idx - belegt; }
    else {
      nummerBefund = `Tafel zeigte Wurf ${ausTafel.idx + 1}, hier ist erst Platz `
        + `${belegt + 1} — Nummer verworfen`;
    }
  }

  const range = rangeOfThrow(ranges, idx);
  if (!range) {
    return ergebnis(AKTION.PUFFERN, `Wurf ${idx + 1} liegt in keinem Teilsatz`,
                    { bahn, ziel: { sp, st, idx } });
  }

  const ziel = { sp, st, idx };
  const daten = { bahn, ziel, holz, kegel: bild.kegel, koenigFlag: false,
                  nummer: ausTafel.idx != null ? ausTafel.idx + 1 : null, ersetzt, luecke };

  // 6) Beim Abräumen trifft jeder Wurf nur die zuvor stehengebliebenen Kegel. Das ist der
  //    wichtigste Sicherheitsmechanismus der ganzen Anbindung: Fällt ein Kegel, der schon lag,
  //    oder fallen mehr Kegel als standen, dann wurde entweder ein Wurf GAR NICHT erkannt oder
  //    einer nur TEILWEISE. Beides ist an der Abräum-Kette zu sehen und sonst nirgends — eine
  //    Teilerkennung (eine 9, gemeldet als „2") zählt als Wurf und ist allein an der Zahl nicht
  //    von einem echten Wurf zu unterscheiden.
  //    Der Erkenner liefert kein Bild des Vorzustands, mit dem sich das direkt vergleichen
  //    ließe; diese Kette ist der Ersatz dafür.
  //    Mit einer LUECKE davor ist die Kette nicht aussagekraeftig: Was auf den offenen
  //    Plaetzen fiel, weiss niemand. Dann wird nicht geprueft, sondern die Luecke gemeldet.
  if (isAbraeumMode(range.modus) && !luecke) {
    const vor = abraeumStateBefore(blk, range, idx);
    if (holz > vor.count) {
      return ergebnis(AKTION.VORSCHLAG,
        `${holz} Holz, aber es ${vor.count === 1 ? 'stand' : 'standen'} nur ${vor.count} Kegel`,
        daten);
    }
    if (bild.kegel && vor.exact) {
      const lagen = bild.kegel.filter((p) => !vor.standing.includes(p));
      if (lagen.length) {
        return ergebnis(AKTION.VORSCHLAG,
          `Kegel ${lagen.join(', ')} ${lagen.length === 1 ? 'stand' : 'standen'} nicht mehr`,
          { ...daten, bildStrittig: true });
      }
    }
  }

  // 7) Ein unbrauchbares Kegelbild macht den Wurf nicht unbrauchbar — die Holzzahl bleibt die
  //    gemessene Größe. Aber eintragen soll das ein Mensch.
  if (bild.befund) {
    return ergebnis(AKTION.VORSCHLAG, `Wurf ${idx + 1}: ${bild.befund}`,
                    { ...daten, bildStrittig: true });
  }

  // 8) Der erste Wurf eines noch leeren Satzes wird nur vorgeschlagen. Grund: Einspielwürfe.
  //    Sie finden auf derselben Bahn statt, sehen genauso aus und würden sonst stillschweigend
  //    als Wurf 1 gezählt. In der Aufzeichnung vom 29.08. standen auf einer Bahn 20
  //    Probewürfe vor dem ersten Satz, einmal ohne eigene Spalte — die Erkennung trennt das
  //    nicht zuverlässig, ein Mensch mit einem Blick auf die Bahn schon.
  // 7b) Was die Nummer bewirkt hat, wird gesagt -- aber nicht zur Rueckfrage: Im Automatik-
  //     Betrieb traegt der Aufrufer auch ein `vorschlag` ein, und genau das ist hier gewollt.
  //     Der Hinweis steht danach an der Bahn, der Wurf steht im Satz.
  if (nummerBefund) {
    return ergebnis(AKTION.VORSCHLAG, nummerBefund, { ...daten, art: 'nummer-unbrauchbar' });
  }
  if (ersetzt) {
    return ergebnis(AKTION.VORSCHLAG,
      `Tafel zeigte Wurf ${idx + 1} — der dort stehende Wurf wurde ersetzt`,
      { ...daten, art: 'nummer-ersetzt' });
  }
  if (luecke) {
    return ergebnis(AKTION.VORSCHLAG,
      `Tafel zeigte Wurf ${idx + 1}, hier war erst Platz ${belegt + 1} — `
      + `${luecke} ${luecke === 1 ? 'Wurf' : 'Würfe'} nachzutragen`,
      { ...daten, art: 'nummer-luecke' });
  }

  if (idx === 0) {
    return ergebnis(AKTION.VORSCHLAG,
      `Erster Wurf in Satz ${st + 1} von Spieler ${sp + 1} — Einspielwürfe?`,
      { ...daten, art: 'satzanfang' });
  }

  return ergebnis(AKTION.SETZEN, null, daten);
}
