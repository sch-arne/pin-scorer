# Plan: automatische Wurfbild-Erkennung an die App andocken

Stand: 13.11.2026 · Status: Erkennung läuft und ist gegen die Test-Datenbank gefahren. Die
Anbindung (fest an der Anlage / mobil, Ortsnachweis, Kopplung per Code) ist gebaut — Abschnitt
9 —, aber **noch nicht eingespielt**: `schema.sql`, `policies.sql` und die beiden Edge
Functions fehlen auf der Test-DB.

> ## Was seit dem 01.09. daraus geworden ist
>
> Der Plan unten ist weiter gültig, mit drei Abweichungen — jede davon, weil sich die
> Annahme als falsch oder überholt erwiesen hat:
>
> **1. Die Erkennung ist nicht extern, sie liegt im Repo.** [Kegel_CV](https://github.com/ni5080/Kegel_CV)
> ist als `erkennung/` kopiert und schreibt in UNSERE Datenbank, Tabelle `erkannter_wurf`
> (Einrichtung: [`erkennung/docs/PINS_SCORER.md`](../erkennung/docs/PINS_SCORER.md),
> Herkunft: [`erkennung/HERKUNFT.md`](../erkennung/HERKUNFT.md)). Damit entfällt die
> Transportfrage aus Abschnitt 2: es ist Variante B, aber ohne fremdes Projekt — der
> Erkenner hat einen eigenen Login und darf ausschließlich Rohzeilen einfügen.
>
> **2. Der Kontrakt sieht anders aus als in Abschnitt 1.** Gesendet werden die GEFALLENEN
> Kegel, nicht die stehenden, und es gibt weder `bildVor` noch `seq` noch `konfidenz` —
> der Erkenner schickt Bahn, Anzahl, Kegelnummern, Zeit und vier nullbare Ablesungen der
> Tafel. Die Drift-Erkennung aus Abschnitt 4 kann sich deshalb nicht auf einen gemeldeten
> Vorzustand stützen; sie hängt allein an der Abräum-Kette. Die Anforderungen 2, 3, 5 und 6
> sind damit gegenstandslos. Anforderung 1 (Wurf-Trigger auch bei 0 Holz) ist erfüllt —
> gemessen, 0-Holz-Würfe stehen in den Daten.
>
> **3. Phasen 1 und 2 sind gebaut** — alles, was ohne Oberfläche geht:
>
> | Stück | Datei | Tests |
> |---|---|---|
> | Zuordnung eines Wurfs | [`js/logic/erkennung-zuordnung.js`](../js/logic/erkennung-zuordnung.js) | 25 |
> | Reihenfolge, Entdopplung, Puffer je Bahn, Betriebsmodus | [`js/logic/erkennung-strom.js`](../js/logic/erkennung-strom.js) | 19 |
> | Wurf an ein explizites Ziel schreiben (`addWurfAn`) | `js/views/spiel-laufend.js` | E2E |
>
> Darunter ein Durchlauf gegen eine echte Aufzeichnung (65 Würfe, 08.09.2026): 60 sauber
> zuordenbar, 5 angemahnt, und jeder Abräum-Wurf, der die Kette bricht, ist auch angemahnt
> worden.
>
> Beim Bauen des Stroms kam heraus, was Abschnitt 4 nicht bedacht hatte: **Der Puffer muss
> JE BAHN sperren.** Wartet ein Wurf, muss alles dahinter auf derselben Bahn ebenfalls
> warten — sonst nimmt der spätere Wurf den Platz des früheren, und aus 9-8-4 wird 9-4-8.
> Ebenso darf es nur EINEN offenen Vorschlag je Platz geben; weil der erste Wurf eines
> leeren Satzes immer nur vorgeschlagen wird (Einspielwürfe), stapelten sich sonst am
> Satzanfang beliebig viele Vorschläge für denselben Wurf.
>
> **4. Die Oberfläche ist anders ausgefallen als Abschnitt 3 sie plante: es gibt KEINE
> Vorschlagsliste.** Die Entscheidung fiel am 12.11.2026 — ein erkannter Wurf geht direkt
> in den Satz, korrigiert wird er wie jeder getippte. Damit trägt der Automatik-Betrieb
> auch das ein, was die Zuordnung nur „vorschlagen" wollte; der Grund wird zum HINWEIS an
> der Bahn statt zur Rückfrage. Nur ein Wurf, den die Erfassung selbst ablehnt („mehr
> Holz als Kegel standen"), bleibt draußen — und wird sofort aufgegeben, statt die Bahn
> 15 Minuten lang zu sperren: Eine Fehlerkennung darf nicht den Rest des Satzes stilllegen.
>
> Sichtbar wird die Erkennung an genau drei Stellen: ein Zeichen im Bahn-Tab (👁 läuft,
> ⚠ Hinweise), ein 👁 im Wurf-Chip (dieser Wurf kam von der Kamera, beim Bearbeiten mit
> Knopf zum Tafelbild), und der Abschnitt „Erkennung" in der Bahneinstellung (Schalter
> Aus/Automatik je Bahn, „erkannte Würfe dieses Satzes verwerfen", Hinweisliste).
>
> Gegen die Einspielwürfe — die für die Kamera aussehen wie Würfe — steht ein
> **Stichtag je Bahn**: Nur was NACH dem Einschalten aufgezeichnet wurde, zählt. Wer beim
> Anspiel einschaltet, hat das Problem nicht; das Verwerfen ist das Netz darunter.
>
> **5. Was der erste Durchlauf in der Oberfläche zutage förderte** — vier Dinge, die
> keine Unit- und keine E2E-Prüfung gefunden hätte:
>
> | Fund | Wo | Warum es niemandem auffiel |
> |---|---|---|
> | Die Policies prüften `status = 'laufend'` | `supabase/policies.sql` | Ein geteiltes Spiel steht in der Datenbank auf `setup` — der lokale Status springt beim ersten Wurf (store.js), der entfernte wird erst beim Beenden geschrieben. In der Test-DB: 47 Spiele auf `setup`, **kein einziges** auf `laufend`. |
> | `erkannt` überlebte kein Neuladen | `normalizeErfassung` | Die Funktion baut jeden Block aus FESTEN Feldern neu auf. In der Datenbank stand die Herkunft noch, lokal war sie weg. Gleiches galt für Schalterstellung, Stichtag und Hinweise. |
> | Das Teilen startete die Erkennung nicht | `shareGame` | `initErkennung` lief nur beim Öffnen des Spiels — wer während des Spiels teilte, bekam sie bis zum nächsten Öffnen nicht. |
> | Verworfene Würfe behielten ihren Verweis | `verwerfen` | Es schützt mit `satz_block_id is null` davor, Zugeordnetes zu überschreiben — beim Verwerfen ist aber genau das gewollt. Dafür gibt es jetzt `freigeben`. |
>
> Gefahren wurde der Durchlauf gegen die Test-Datenbank, mit echten Zeilen des Erkenners
> über HTTP: vier Würfe automatisch im Satz, Reihenfolge richtig, widersprüchliches
> Kegelbild verworfen, Verweise (`satz_block_id` + `wurf_index`) gesetzt, Tafelbild
> angezeigt, Schalter und Stichtag geprüft, danach restlos aufgeräumt.

Ausgangslage: Eine externe Erkennung (Kamera/Sensorik an der Bahn) liefert **nur erkannte
Wurfbilder plus die Bahn**. Sie kennt weder Spieler noch Satz, Teilsatz oder Teilsatzmodus.

## 0. Kernidee

Die App weiß alles, was der Erkenner nicht weiß. Aus der Bahn folgt der Rest deterministisch:

```
Bahn --(computeBahnState)--> Spieler --(.pos)--> physischer Satz
     --(blk.wuerfe.length)--> Wurfindex --(rangeOfThrow)--> Teilsatz + Modus
```

* `computeBahnState` (`js/logic/bahnwechsel.js`) belegt jede Bahn mit genau einem Spieler,
  inklusive Bahnwechsel-Gating und Duo-Tausch.
* `rangeOfThrow` (`js/logic/abraeumen.js`) liefert zum Wurfindex den Teilsatz und damit den Modus.

Der Erkenner darf Teilsatz/Modus/Spieler also **nicht** kennen — sonst gäbe es zwei Wahrheiten.

## 1. Kontrakt (Phase 0 — zuerst festzurren)

Ein Event je Wurf, je Bahn:

```json
{
  "eventId": "uuid",
  "anlage": "…", "bahn": 3,
  "seq": 147,
  "ts": "2026-09-01T18:22:31.402Z",
  "art": "wurf",
  "bildVor":  [1,2,3,4,5,6,7,8,9],
  "bildNach": [5,7],
  "konfidenz": 0.97
}
```

Sieben nicht verhandelbare Anforderungen an die Erkennungsseite:

1. **Wurf-Trigger auch bei 0 Holz.** Ein Fehlwurf ändert das Bild nicht. Ohne ein Signal
   „hier wurde geworfen" (Kugellauf, Bewegung, Lichtschranke) gehen Fehlwürfe verloren —
   dann stimmt die Wurfzahl im Teilsatz nicht mehr (Mismatch-Warnung in `teilsatzStats`).
   **Das ist der Knackpunkt: kann die Erkennung das nicht, ist realistisch nur der
   Vorschlagsmodus möglich, keine Automatik.** Vor Phase 1 klären.
2. **Absolute Standbilder statt Deltas.** `bildNach` = Menge der stehenden Kegel.
   Selbstkorrigierend: ein verpasstes Event wird beim nächsten Wurf sichtbar, statt
   fortgeschrieben zu werden.
3. **`bildVor` mitschicken**, obwohl die App es selbst berechnen kann — genau deshalb:
   erwarteter vs. gemeldeter Vorzustand = Drift-Erkennung (siehe 4.).
4. **Aufstellvorgang als eigenes Event** (`art: "aufstellung"`), nicht als Wurf mit 9 Stehenden.
5. **`seq` + `eventId`** für Idempotenz und Reihenfolge, plus Abruf „alles ab seq N" nach Reconnect.
6. **Konfidenz je Event** (idealerweise je Kegel) — unter Schwelle: Vorschlag statt Automatik.
7. **Kalibrierte Kegelnummerierung je Bahn**, identisch zur Raute in `KEGEL_LAYOUT`
   (`js/views/spiel-laufend.js`). Achtung Spiegelung von der Kameraseite; bei Bohle/Schere je
   Bahn prüfen. Ein Kalibrier-Screen je Bahn ist Pflicht — klassischer Feldfehler.

**Vor der ersten Zeile Code:** echte Aufzeichnung einer kompletten Serie (Volle + Abräumen,
mit Fehlwurf und Kranz) als JSON-Fixture. Ohne die baut man die Zuordnung gegen Vermutungen.

## 2. Transport

|                | A: lokale Brücke                 | B: Supabase `wurf_event`          |
| -------------- | -------------------------------- | --------------------------------- |
| Muster         | existiert: `js/backend/sw-bruecke.js` | existiert: Realtime in `js/backend/sync.js` |
| Aufwand        | klein, keine Migration           | Tabelle + RLS + Erkenner-Auth     |
| Reichweite     | nur Gerät am selben PC/LAN       | jedes Tablet an der Bahn          |

**A zuerst, B nachrüsten** — hinter einer gemeinsamen Schnittstelle in `js/backend/erkennung.js`:

```
subscribeErkennung({ bahnen, seitSeq, onEvent }) -> unsubscribe
```

Wichtig für B: Der Erkenner schreibt **nie** in `satz_block`, nur Rohevents. Die App übersetzt
sie. Damit bleibt die Single-Writer-Regel der RLS unangetastet (nur das Gerät mit
`besitzer_geraet` schreibt Würfe) — die Eigenschaft, die den Mehrgeräte-Sync trivial hält.

## 3. Neue Module

* **`js/logic/erkennung-zuordnung.js`** — reine Funktion, kein DOM/Netz:
  `ordneEvent(event, { config, ranges, bloecke, bahnState, besitz })`
  → `{ aktion: 'setzen'|'vorschlag'|'puffern'|'verwerfen', ziel:{sp,st,idx}, pins, kegel, koenigFlag, grund }`
  Unit-testbar mit `node --test` wie `tests/abraeumen.test.js`.
* **`js/logic/erkennung-strom.js`** — Dedupe nach `eventId`, Lücken über `seq`, Puffer je Bahn,
  Entprellung.
* **`js/backend/erkennung.js`** — Transport (siehe 2.).
* **Refactor in `js/views/spiel-laufend.js`:** `addWurf(pins, koenigFlag)` arbeitet implizit auf
  `state.aktiverSpieler/aktiverSatz` (UI-Zustand). Die Erkennung braucht ein explizites Ziel:
  `addWurfAn({ sp, st, pins, kegel, koenigFlag, quelle })`, `addWurf` ruft es mit dem aktiven
  Ziel auf. Alle bestehenden Guards (Satz voll, `blk.done`, `frontSatz`, Bahnwechsel-Gate,
  `guardEdit`) bleiben in Kraft — die Erkennung geht durch dieselbe Tür, nicht daran vorbei.

## 4. Zuordnungsregeln

**Satzwahl:** `bahnState[sp].pos`, **nicht** `state.aktiverSatz` (das ist reiner UI-Zustand).

**Modus-Übersetzung:**

* *Volle*: gefallen = `9 ohne bildNach`, Holz = Anzahl. Kranz ergibt sich über `volleKranz`.
* *Abräumen*: gefallen = `bildVor ohne bildNach`; erwarteter Vorzustand aus `abraeumStateBefore`.
  Bonus: wo die Handerfassung nur `count` kennt (`exact:false`), liefert die Kamera das exakte
  Bild — die Erkennung macht den Datenbestand besser, nicht nur schneller.
* *Kranz-Abräumen*: steht die 5 in `bildNach` und sind die Kegel bekannt, `kegel[idx]` exakt
  setzen, `koenig`-Flag bleibt false — Semantik von `koenigKegelFor`.
* *Neuaufstellung*: keine Sonderbehandlung nötig, `runCleared`/`freshRun` erledigen das im
  Modell. Das `aufstellung`-Event dient nur als Plausibilitätsanker.

**Drift-Erkennung (wichtigster Sicherheitsmechanismus):** Weicht `event.bildVor` vom erwarteten
Vorzustand ab, wurde ein Wurf verpasst oder falsch zugeordnet. Dann nicht setzen, sondern die
Bahn in den Vorschlagsmodus zwingen und ein Banner zeigen — Muster vorhanden in
`js/views/sportwinner-konflikt-panel.js` / `js/logic/sportwinner-konflikte.js`.

**Vier Fälle, die kein „Verwerfen" verdienen, sondern einen Puffer je Bahn:**

1. Spieler wartet auf Bahnwechsel (`waiting`), wirft physisch schon → puffern, nachziehen
   sobald `pos` vorrückt.
2. Satz voll / `blk.done` → puffern, als Korrekturvorschlag anbieten.
3. Spieler gehört einem anderen Gerät (`canEdit === false`) → hier ist Verwerfen richtig,
   sonst schreiben zwei Geräte.
4. Erster Wurf eines noch leeren Satzes → Vorschlag statt Automatik, sonst zählen
   Einspielwürfe mit („Satz auf Bahn 3 starten?" einmal bestätigen).

## 5. Betriebsmodi (Einstellung je Spiel)

* **Aus** (Default)
* **Vorschlag** — Erkennung füllt nur das Kegelbild-Popup vor, der Erfasser bestätigt.
  Einstieg im Feldtest.
* **Automatik** — setzt den Wurf; alles unter Konfidenzschwelle, mit Drift oder aus Puffer (4.)
  landet trotzdem als Vorschlag in der Warteschlange.

Erkannte Würfe optional als `blk.quelle[idx] = 'auto'|'hand'` markieren. Das Blockformat wandert
1:1 durch `satz_block.block_json`; ein zusätzliches Array ist unkritisch (`normalizeErfassung`
muss es tolerieren), CSV und Protokoll bleiben unberührt. Nutzen: Korrekturquote messbar — die
einzige harte Zahl zur Erkennungsqualität.

## 6. Phasen

| Phase | Inhalt | Ergebnis |
| ----- | ------ | -------- |
| 0 | Kontrakt + echte Fixture-Aufzeichnung | Grundlage |
| 1 | `erkennung-zuordnung.js` + Tests (Volle, Abräumen, Kranz, Fehlwurf, Drift, unbekannte Bahn, Satz voll, Warten) | Logik steht, ohne UI/Netz |
| 2 | `erkennung.js` (Variante A) + Abspiel-Skript für die Fixture | gegen Testspiel verifizierbar |
| 3 | UI: `addWurfAn`-Refactor, Statusbadge (wie `sw-dot`), Modus-Umschalter im ⚙, Vorschlags-Panel, Kennzeichnung erkannter Würfe | benutzbar an der Bahn |
| 4 | Variante B: `wurf_event` + RLS + Realtime | Tablets ohne PC-Nähe |
| 5 | Feldtest, Korrekturquote auswerten, Schwellen nachziehen | Automatik freischalten |

Phasen 0–2 sind unabhängig von der Erkennungssoftware testbar — dafür reicht die Aufzeichnung.

## 7. Selbst ausprobieren — ohne Kamera

Zum Üben braucht es weder Bahn-Rechner noch Kegel_CV: `tools/erkennung-wuerfe-senden.py`
meldet sich mit dem Erkenner-Login aus `erkennung/.env` an und schreibt über PostgREST in
`erkannter_wurf` — denselben Weg, den der Rechner an der Bahn nimmt. Jeder Lauf prüft damit
auch die Rechte mit, nicht nur die Oberfläche; ein SQL-Editor täte das nicht, dort sitzt man
als Eigentümer.

**Drei Dinge müssen stimmen, sonst passiert gar nichts** (`erkMoeglich` in
`js/views/spiel-laufend.js`):

1. Die App läuft gegen die Test-Datenbank — `js/backend/config.local.js`, `npm run dev`.
2. Das Spiel hat eine **Anlage**, und zwar die, an der der Erkenner hängt.
3. Das Spiel ist **geteilt**. Ohne geteiltes Spiel gibt es keinen Verweis zurück in die
   Datenbank, und ohne ihn stünde nach einem Neuladen jeder Wurf doppelt.

Dann:

```
npm run dev                                   # http://localhost:5173
# Spiel anlegen (Anlage wählen!), teilen, Erfassung öffnen
python tools/erkennung-wuerfe-senden.py . 1 9 8 7 --pause 2
```

Die Würfe erscheinen einzeln im Satz, jeder mit 👁 im Chip. `--pause` ist zum Zusehen da —
ohne sie kommen sie schneller, als Realtime sie ausliefert, und man sieht nur das Ergebnis.

Was sich damit vorführen lässt:

| Zu sehen | Aufruf |
| --- | --- |
| Kegelbild (welche Kegel fielen) | `… . 1 9:1,2,3,4,5,6,7,8,9` |
| Tafelbild am bearbeiteten Wurf (🖼) | `… . 1 7:bild` |
| Widerspruch Bild ⇄ Holz → Holz zählt, Bild fällt weg | erst `9:1,2,3,4,5,6,7,8,9`, dann `8:1,2` |
| Hinweis an der Bahn, Wurf bleibt draußen | mehr Holz schicken, als noch steht |
| Stichtag: Einspielwürfe bleiben draußen | Würfe schicken, **dann** erst in der Bahneinstellung einschalten |

Aufräumen: `python tools/erkennung-wuerfe-senden.py . --aufraeumen` (löschen darf nur der
Verwalter, nicht der Erkenner — das geht deshalb über `supabase/.db-test.env`). Was die App
schon übernommen hat, steht danach weiter im Satz; dafür gibt es in der Bahneinstellung
„erkannte Würfe dieses Satzes verwerfen".

## 8. Die Wurfnummer der Tafel bestimmt den Platz (12.11.2026)

**Das ist eine Kehrtwende gegenüber Abschnitt 0 und 4.** Dort stand, die von der Tafel
gelesene Wurfnummer werde bewusst NICHT benutzt — im Ursprungsprojekt der Erkennung hatte
sie 28 % der Würfe gelöscht. Der Grund dafür bleibt richtig; die Schlussfolgerung war zu
weit. Die Nummer darf jetzt mitreden, aber sie darf **nie einen Wurf kosten**:

| Lage | Was passiert |
| --- | --- |
| keine Nummer gelesen | nächster freier Platz — wie vorher |
| Nummer passt zum Platz | nichts Besonderes, kein Hinweis |
| Nummer liegt auf einem belegten Platz | der Wurf dort wird **ersetzt**, mit Hinweis |
| Nummer liegt weiter vorn (bis `MAX_LUECKE` = 5) | die Plätze dazwischen bleiben als **offene Würfe** stehen (`? ✎`, 0 Holz) |
| Nummer liegt weiter als 5 Plätze vorn | Nummer gilt als verlesen → ans Ende, mit Hinweis |
| Nummer außerhalb 1…Würfe-pro-Satz | dito |

**Wozu das gut ist:** Lehnt die Erfassung einen Wurf ab — und sie gibt ihn sofort auf,
siehe Abweichung 4 —, sitzt ohne die Nummer **jeder folgende Wurf einen Platz zu früh**,
bis zum Satzende. Gemessen am Mitschnitt vom 08.09.: Nach vier abgelehnten Würfen landete
der nächste auf Platz 19 statt auf 23. Mit der Nummer sitzt er auf 23, und die vier
offenen Plätze stehen sichtbar als `? ✎` da.

**Warum 0 Holz für einen offenen Platz:** Die Wurfliste ist ein dichtes Array; `null` darin
hätte 149 Fundstellen in 22 Dateien zu tragen gehabt (Summen, Statistik, CSV, Sportwinner,
Overlay). 0 Holz hält die Satzsumme richtig (0 addiert nichts) und heißt beim Abräumen
„nichts fiel" — die harmloseste Annahme. Das eigene Feld `blk.luecke` je Wurf unterscheidet
den offenen Platz vom gewollten Fehlwurf; ohne es wären beide dieselbe 0.

**Warum `MAX_LUECKE`:** Eine verlesene Ziffer ist der häufigste Fehler der Tafelerkennung —
aus „7" wird „17". Ohne Deckel stünden zehn erfundene Fehlwürfe im Satz, bei 30 Würfen je
Satz womöglich bis zum automatischen Satzende. Vier bis fünf verpasste Würfe am Stück sind
dagegen real: genau das ist beim Abspielen passiert.

**Was der Durchlauf hier fand:** Der Ablehnungsgrund in der Datenbank war falsch. In
`erkUebernehmen` setzte `melde` den Grund nur, wenn noch keiner dastand (`e.grund || txt`) —
stand dort schon der Hinweis zur Platzierung, landete DER als `verworfen_grund`. In der
Datenbank stand dann „Tafel zeigte Wurf 20, hier war erst Platz 19", obwohl die Erfassung
den Wurf wegen „8 Holz, aber es stand nur 1 Kegel" nicht annahm. Eine Ablehnung schlägt
jetzt jeden Hinweis.

Nachgewiesen gegen die Test-Datenbank mit dem Mitschnitt vom 08.09. (23 Würfe, jede 7.
Tafelnummer absichtlich weggelassen): **17 von 17 gelesenen Nummern sitzen auf ihrem
eigenen Platz**, die drei ohne Nummer am nächsten freien, vier von der Erfassung abgelehnt
(mit dem richtigen Grund), vier offene Plätze als `? ✎` — und sie überleben das Neuladen.

## 9. Fest an der Anlage und mobil — und erst verbinden, dann starten (13.11.2026)

Bis hierher war die Erkennung gebaut, aber der Weg zu ihr war eine Werkstatt-Angelegenheit:
Ein Erkenner entstand nur im SQL-Editor plus `tools/erkenner-eintragen.py`, und stand in der
Erfassung „kein Erkenner eingetragen", wusste niemand, ob keiner existiert, keiner läuft oder
die Bahnzuordnung danebenliegt. Es gibt jetzt **zwei Arten**, beide in der App bedienbar:

| | fest | mobil |
|---|---|---|
| gehört | der Anlage (`anlage_id`) | mir (`besitzer`, `anlage_id` leer) |
| Umfang | eine oder mehrere Bahnen (`bahnen`) | die eine Bahn, vor der es steht |
| wer sieht die Würfe | wer auf der Anlage erfasst (`pins_wurf_lesbar`) | nur sein Verwalter |
| angelegt in | Anlagen → Erkenner | Bahneinstellung → „📱 Telefon als Erkenner" |

Ein mobiler Erkenner hängt bewusst an **keiner** Anlage: Ein Telefon wandert, auch in fremde
Hallen, und `erkenner_insert` erlaubt eine fremde Anlage ohnehin nicht. Technisch sind beide
identisch — dieselben Zeilen, dieselbe Zuordnung. Der Unterschied ist, wie sie gefunden
werden, und die Erwartung: Ein festes Gerät, das schweigt, ist ein Störfall; ein mobiles ist
dann meistens eingepackt.

### Der Ortsnachweis — die eigentliche Neuerung

Ein Erkenner hat keinen Ein- und keinen Ausgang; niemand kann an ihm etwas drücken. Also
beweist man vor dem Start, dass man an der Bahn steht: **Die App gibt ein zufälliges
Kegelbild vor** (3–6 Kegel), wer vor Ort ist stellt es am Bedienpult — oder wirft einmal —
und die Kamera meldet es zurück (`js/logic/erkenner-freigabe.js`, 14 Tests).

Das war die Idee des Nutzers und sie ist besser als die erste Fassung („wirf einmal"): Ein
Wurf ist ein Lebenszeichen, ein **vorgegebenes** Bild ist eine Challenge. Und sie prüft drei
Dinge in einem Zug statt einem:

1. jemand ist tatsächlich vor Ort,
2. das Gerät läuft überhaupt,
3. **die Bahnzuordnung stimmt** — der Fehler, der am Spieltag nicht zu finden ist. Zählt
   Kegel_CV die Tafeln von links, sitzt auf den Bahnen 2–5 jede Zuordnung um eins daneben,
   und auffallen würde es sonst erst beim Vergleich der Ergebnisse, also nach dem Spiel.

| Was zurückkommt | Befund | Folge |
|---|---|---|
| das vorgegebene Bild (als gefallene **oder** stehende Kegel) | `treffer` | verbunden, Bahnzuordnung bestätigt |
| nur die Anzahl passt (`pins` leer) | `anzahl` | verbunden, schwächer |
| eine andere Zeile DIESER Bahn | `andere` | „Trotzdem verbinden" wird angeboten |
| eine Zeile einer anderen Bahn | `fremde-bahn` | zählt nicht — genau das ist das Fehlerbild |
| etwas von vor dem Stellen | `zu-frueh` | zählt nicht (Einspielwürfe liegen dort ohnehin) |
| nichts | — | „Läuft Kegel_CV? Zeigt die Kamera auf diese Tafel?" |

**Beide Richtungen werden angenommen**, weil beide Seiten dasselbe Bild von zwei Seiten
beschreiben: Die Aufgabe nennt die Kegel, die STEHEN sollen (so stellt man sie am Pult), der
Erkenner meldet die GEFALLENEN. Ohne diese Umrechnung passte kein ehrlicher Nachweis.

**Die Verbindung gilt je ERKENNER, nicht je Bahn** — Entscheidung des Nutzers, und sie ist
richtig: Wer vor Ort steht, steht vor der ganzen Anlage. Ein Nachweis an Bahn 3 verbindet das
Gerät auch für Bahn 4; das Panel zeigt dann „geprüft an Bahn 3", denn getestet ist die
Zuordnung nur dort. Wer später einen Verdacht hat, löst die Verbindung und weist an einer
anderen Bahn neu nach.

**Was der Nachweis NICHT ist: ein Schloss.** Gesperrt wird weiter in der Datenbank —
`pins_wurf_lesbar` gibt die Zeilen einer Bahn nur frei, wenn sie zu einem laufenden Spiel
gehört, in dem ich Mitglied bin. Der Nachweis FÜHRT. Das war eine bewusste Wahl: Ein echtes
Schloss hätte die Rechteregeln angefasst, die gerade erst gegen die Test-DB gemessen wurden.

**Die Abkürzung:** ein NFC- oder QR-Aufkleber an der Bahn (`#/erkenner?code=…`,
`js/views/erkenner-tag.js`). Nützlich, wenn vor dem ersten Wurf gestartet werden soll. Web
NFC (`NDEFReader`) kommt dabei NICHT vor und muss es nicht: Es gibt es nur in Chrome auf
Android, während ein NFC-Aufkleber, auf dem eine URL steht, von iPhone und Android von selbst
geöffnet wird — derselbe Aufkleber funktioniert als QR-Code. Seine Grenze ist, dass sein
Geheimnis statisch ist; deshalb ist er die Abkürzung und nicht der Hauptweg, und deshalb
merkt sich die App, auf welchem Weg eine Verbindung entstanden ist.

### Was offen blieb, weil es gemessen werden muss

**Ob ein am Bedienpult GESTELLTES Kegelbild überhaupt eine Zeile erzeugt, ist nicht
gemessen.** Kegel_CV bucht einen Wurf erst nach einem vollständigen Grün-Zyklus
(`GREEN_ON → GREEN_OFF → Analyse → THROW_CONFIRMED`,
`erkennung/src/kegel_cv/detection/state_machine.py`); ob das Stellen diesen Zyklus auslöst,
entscheidet die Bahnsteuerung. Der Nachweis ist deshalb so gebaut, dass er in beiden Fällen
trägt — trifft das Bild, ist die Zuordnung mitbewiesen; kommt irgendeine Zeile, ist wenigstens
das Lebenszeichen da; kommt keine, sagt der Text, dass ein Wurf der sichere Weg ist. **Das
Ergebnis der ersten Messung an der Bahn gehört hierher.**

### Die Kopplung: ein Code statt fünf Werte in einer `.env`

Bisher wurden Projekt-URL, öffentlicher Schlüssel, `erkenner_id`, E-Mail und Passwort von Hand
in `erkennung/.env` geschrieben. Drei davon sind uuids beziehungsweise Schlüssel, und passt
einer nicht zum anderen, sagt die Datenbank nur „row-level security".

Jetzt legt die App den Erkenner an — Login inklusive — und zeigt einen **Einmal-Code**:

```
python tools/erkenner-koppeln.py ABCD-EFGH --url https://<projekt>.supabase.co
```

Die Adresse muss mit, weil der Code nicht sagt, zu welchem Projekt er gehört; die App zeigt
den vollständigen Aufruf samt Adresse ihrer eigenen Konfiguration an. Zwei Edge Functions
stecken dahinter (`supabase/functions/erkenner-anlegen`, `…/erkenner-koppeln`), und zwei
Eigenschaften lohnen die Notiz:

* **Das Passwort entsteht beim EINLÖSEN, nicht beim Anlegen.** Es liegt deshalb nirgends
  gespeichert — nicht in der Datenbank, nicht in der Antwort des Anlegens. Wer den Code nicht
  hat, hat nichts.
* **`erkenner-koppeln` läuft mit `verify_jwt = false`, und das ist notwendig:** Ein Gerät ohne
  Zugang kann sich nicht anmelden, um einen zu bekommen. Der Code ist die Berechtigung — 15
  Minuten, einmal einlösbar, gedeckelte Versuche, und bei jedem Fehlschlag dieselbe Antwort
  (eine, die „abgelaufen" von „kenne ich nicht" unterscheidet, verrät beim Durchprobieren,
  welche Codes existieren).

### Ein Leck, bevor es eines wurde

Die Codes liegen in einer **eigenen Tabelle** `erkenner_code`, nicht als Spalten an
`erkenner`. Der Grund fiel beim Schreiben der Policies auf: `erkenner_select` lässt auch
Mitspieler auf der Anlage die Stammdaten lesen — sie brauchen sie, um eine Wurfzeile überhaupt
zu deuten —, und Zeilen-Sicherheit kennt **keine Spalten**. Als Spalte an `erkenner` hätte
jeder Mitspieler den Aufkleber-Code mitgelesen, ohne je in der Halle gewesen zu sein. Genau
das soll der Aufkleber ausschließen.

### Keine Migration

Entgegen der ersten Planung braucht es **keine** nummerierte Migration: `bahnen = '{}'`
bedeutet genau das Verhalten von vorher, es ist also kein Altbestand umzubauen. Die neuen
Spalten stehen deshalb in `schema.sql` (so wurde `bahn_zuordnung` eingeführt), der Trigger für
`gesehen_am` und die RPCs in `schema.sql`/`policies.sql`. Beide Dateien bleiben idempotent und
werden wie immer komplett eingespielt — **erst Test-DB, dann Prod.**

### Dazugekommen

| Stück | Datei | Prüfung |
|---|---|---|
| Ortsnachweis (Aufgabe erzeugen, Zeile prüfen) | `js/logic/erkenner-freigabe.js` | 14 Unit-Tests |
| Umfang `bahnen` in der Übersetzung | `js/logic/erkennung-zuordnung.js` | 12 Unit-Tests |
| Erkenner-Verwaltung | `js/views/anlagen-erkenner.js` | offen: gegen die Test-DB |
| Vier Zustände in der Bahneinstellung | `js/views/spiel-laufend.js` | 1 E2E (der lokale Fall) |
| Aufkleber-Route | `js/views/erkenner-tag.js` | Route und View geprüft, RPC offen |
| Kopplung am Bahnrechner | `erkennung/src/kegel_cv/sinks/kopplung.py` | 22 Unit-Tests |
| Lebenszeichen | Trigger + `erkenner_puls` | offen: gegen die Test-DB |

---

## 10. Auf Prod — der Übergang (04.12.2026)

Gemessener Stand, nicht erinnerter: Die **Test-DB ist vollständig**
(`supabase/pruefe_wurferkennung.sql` sagt 25 von 25), die Erkennung schreibt
dort echte Würfe, und am 24.11. stimmten nach dem Nachführen der Kalibrierung
**alle drei Bahnen des letzten Satzes aufs Holz** mit den Tafeln überein
(210/191/202). Auf Prod steht von der Erkennung dagegen **noch nichts**.

### Was NICHT dazugehört — zwei vermeintliche Blocker

* **Keine Migration.** Siehe oben („Keine Migration"): Die Erkennung bringt
  keine Datenänderung mit, nur Tabellen, Spalten und Policies. Die stehen in
  `schema.sql`/`policies.sql`, beide sind idempotent und werden komplett
  eingespielt. Eine nummerierte Datei unter `supabase/migrations/` wäre hier
  falsch — dort gehören **einmalige Datenänderungen** hin.
* **Die Edge Functions sind kein Blocker.** `erkenner-anlegen` und
  `erkenner-koppeln` sind nirgends deployt (404), und ohne eine Supabase-CLI
  auf dem Rechner geht das nur über das Dashboard. Gebraucht werden sie für
  den *bequemen* Weg (Erkenner in der App anlegen, Kopplungscode). Der
  **Notweg steht daneben und ist dokumentiert**: Login im Dashboard,
  `erkenner`-Zeile per SQL, fünf Werte in die `.env`. Für den ersten Spieltag
  reicht das.

### Schritt 0, und der wichtigste: den App-Weg prüfen — ohne Kamera

**Das ist der Test, der noch nie gelaufen ist, und er braucht weder Kamera noch
Bahn.** Er geht am Küchentisch, gegen die **Test-DB**, wo Anlage, Erkenner und
Zugang schon stehen. `tools/erkennung-wuerfe-senden.py` meldet sich als der
echte Erkenner an und schreibt echte Zeilen — den ganzen Rest macht die App.

1. `python tools/devserver.py 5173`, dann `localhost:5173`. **Anmelden**
   (ohne Konto kein `linked`, und ohne das keine Erkennung).
2. Spiel anlegen, **Anlage wählen**, **teilen** (ohne Teilen keine Erkennung),
   Erfassung öffnen.
3. Bahneinstellung → Erkennung → **„Verbinden (Bahn N)"**. Die App zeigt ein
   Kegelbild und nennt die Kegel, die **stehen bleiben** sollen, etwa
   `2 · 5 · 7 · 8`.
4. Genau die schicken — `pruefeZeile` nimmt die Liste als gefallene **oder**
   als stehende Kegel, die einfachere Richtung ist also die vorgegebene:

   ```
   python tools/erkennung-wuerfe-senden.py . 3 4:2,5,7,8
   ```

   Erwartet: Die App verbindet von selbst, Meldung
   **„Erkenner verbunden (Bahn 3) — Bahnzuordnung bestätigt"**.
5. Jetzt der eigentliche Punkt — Würfe, die in den Satz laufen sollen:

   ```
   python tools/erkennung-wuerfe-senden.py . 3 9 8 7 6 --pause 2
   ```

   Erwartet: Vier Würfe erscheinen im Satz, ohne dass jemand tippt.
6. Hinterher: `python tools/erkennung-wuerfe-senden.py . --aufraeumen`

**Geht Schritt 5 nicht, geht morgen an der Bahn auch nichts** — und dort fehlt
die Ruhe, es herauszufinden. Geht er, ist die Kamerahälfte die einzige
Unbekannte, und die hat am 24.11. nach dem Nachführen auf allen drei Bahnen
aufs Holz gestimmt.

### Dann auf Prod, zu Hause

1. **Prod-DB füllen.** Im SQL-Editor des Prod-Projekts (`bajiihfyvupvsdsxwdkj`)
   erst `supabase/schema.sql`, dann `supabase/policies.sql` — komplett.
   Danach die Gegenprobe `supabase/pruefe_wurferkennung.sql`: **jede der 25
   Zeilen muss „ja" sagen.** Die Abfrage ändert nichts und ist in beide
   Richtungen geprüft (sie meldet auch, wenn etwas fehlt).
2. **Login für den Erkenner** anlegen: Dashboard → Authentication → Add user,
   *Auto Confirm* an. **Nicht per SQL** — die GoTrue-Fallen
   (`auth.identities`, leere Zeichenketten statt `NULL`) stehen in
   `erkennung/docs/PINS_SCORER.md` und haben schon einmal einen Anlauf
   gekostet.
3. **Anlage auf Prod prüfen.** Ohne Anlage gibt es keinen Erkenner, und ohne
   Anlage bleibt ein Spiel rein lokal.
4. **`erkenner`-Zeile anlegen** — das SQL steht in `PINS_SCORER.md` unter
   „Erkenner eintragen". Der `returning id` ist die `PINS_SCORER_ERKENNER`.
   `bahn_id` bleibt **leer** (eine Kamera liest alle vier Tafeln), und
   `bahn_zuordnung` bleibt **leer**: Die Kalibrierung trägt
   `real_lane_number` 2–5, `throw_analyzer` schickt `display_number`, also
   steht die echte Bahnnummer schon in der Zeile. Das ist im Code
   nachgesehen, nicht geraten.
5. **App deployen:** PR #33 nach `main`.
6. **`erkennung/.env` auf Prod umstellen** — siehe die Falle darunter. Erst
   jetzt, nicht vorher: Schritt 0 braucht sie auf Test.
7. **Anbindung prüfen:**
   `.venv/Scripts/python.exe tools/pins_scorer_pruefen.py --wurf`. Die
   Probezeile steht auf Bahn 0 und geht wieder weg mit
   `delete from erkannter_wurf where video_id = 'pruefung';`
8. **Schritt 0 gegen Prod wiederholen** — dieselben sechs Handgriffe, jetzt
   mit dem Prod-Erkenner. Dauert zehn Minuten und prüft die Rechte dort.

### An der Bahn, vor dem Anspiel

9. **Kamera finden.** Die IP wandert (dokumentiert war `10.0.0.8`, am 24.11.
   lag sie auf `172.17.0.108`). Finden statt raten: Ping-Sweep über das
   Subnetz, dann auf **Port 554 UND 9000** prüfen. Kanal **02** ist die
   Bahnansicht; **Kanal 01 ist eine andere Perspektive** und zeigt die Decke.
10. **`tools/vorab_check.py`** gegen den Livestream. Endet es mit „SO NICHT
    STARTEN", nennt es den Befehl zum Nachführen. Das ist der Schritt, der am
    24.11. gefehlt hat.
11. **Rohmitschnitt starten** (`tools/schneide_stream_mit.py`, ~49 MB/min).
    Solange die Erkennung nicht lange trägt, ist er das Wichtigste am Tag: Er
    lässt sich hinterher vollständig neu auswerten.
12. **`tools/run_analysis.py --send`** starten. **Mit
    `.venv/Scripts/python.exe`** — im System-Python ist `kegel_cv` nicht
    importierbar, und das Werkzeug legt `src` nicht selbst in den Pfad.
13. **Ortsnachweis mit einem echten Ball**, dann einen Wurf gegen die Tafel
    prüfen. Hier ist zum ersten Mal die Kamera im Spiel — alles davor ist
    schon bewiesen.

### Die Falle beim Umstellen der `.env`

`load_env_file` **überschreibt keine bereits gesetzte Umgebungsvariable** — mit
Absicht, und der Docstring warnt davor. Steht `PINS_SCORER_URL` also aus einem
früheren `setx` in der Benutzerumgebung, bleibt jede Änderung an der Datei
**wirkungslos**, und die Erkennung schreibt den ganzen Spieltag in die
Test-Datenbank, ohne dass etwas auffällt. Nachgesehen am 04.12.2026: In der
Benutzer- und Maschinenumgebung dieses Rechners steht **keine** der sechs
`PINS_SCORER_*`-Variablen, die Falle ist also nicht scharf. Trotzdem gilt: Die
erste Zeile des Protokolls nennt die Zieladresse, und **die ist zu lesen**:

```
Erkannte Wuerfe gehen an https://<projekt>.supabase.co/rest/v1/erkannter_wurf als Erkenner ...
```

**Umgestellt wird mit einer Kopie**, und `.env.test` bleibt daneben stehen:

```
Copy-Item erkennung\.env.prod erkennung\.env -Force
```

`erkennung/.env.test` ist seit dem 04.12. die Sicherung des Test-Zugangs — und
mehr als das: Die Werkzeuge in `tools/` nehmen für ihr Test-Ziel **zuerst**
`.env.test` und nur ersatzweise `.env`. Ohne das hieße „Ziel TEST" nach dem
Umstellen still PROD, und ein Probewurf landete im laufenden Spiel. Gegen Prod
proben geht seitdem mit `--prod` (am Ende der Befehlszeile), ohne irgendeine
Konfigurationsdatei anzufassen.

### Was Schritt 0 gefunden hat (04.12.2026) — zwei Uhren

Der Probelauf am Küchentisch lief durch: Erkennerliste sichtbar, Puls gelesen,
Ortsnachweis gestellt (3 stehende Kegel), per gesendeter Zeile erfüllt,
Verbindung automatisch („Bahnzuordnung bestätigt"), vier gesendete Würfe
standen von allein im Satz, mit Rückverweis in der Datenbank. Der Weg, der
nie gelaufen war, läuft.

**Und dann das Neuladen.** Vorher standen vier Würfe im Satz, nachher fünf —
der fünfte war der Nachweis-Wurf. Der Riegel, der ihn vorher draußen hielt,
war nicht der Stichtag, sondern `erkGesehenBis`, und das lebt nur im
Speicher. Nach dem Neuladen fängt es wieder bei 0 an.

Warum der Stichtag nicht hielt, ist der eigentliche Fund:

**Der Stichtag vergleicht zwei verschiedene Uhren.** `state.erkAb` ist eine
Zeit DIESES Geräts, `recorded_at` eine Zeit der DATENBANK. Gemessen am
04.12.2026 gegen die Test-Datenbank, dreimal: der Postgres-Server läuft
**5,9 Sekunden vor** diesem Rechner (5,863 / 5,863 / 5,883 s). `w32tm /query
/status` sagt auch, warum: Quelle „Local CMOS Clock", „nicht synchronisiert",
nie eine erfolgreiche Synchronisierung. Die Uhr des Bahnrechners läuft frei.

Die harmlose Richtung hat es gezeigt (ein Nachweis-Wurf zu viel). Die
gefährliche ist die andere: Geht die eigene Uhr VOR, liegen die ersten echten
Würfe nach dem Einschalten rechnerisch vor dem Stichtag und werden **still
verschluckt**. An der Bahn sieht das aus wie „die Erkennung kommt nicht", und
man sucht bei der Kamera.

Drei Dinge daraus, alle am 04.12. umgesetzt und zweimal über ein Neuladen
nachgemessen:

1. **Der Nachweis-Wurf wird in der Datenbank vermerkt**, nicht per Stichtag
   ausgesiebt: `erkVerbinde` setzt `verworfen_grund = 'Ortsnachweis, kein Wurf
   des Spiels'`. Eine id vergleicht keine Uhren, und der Vermerk gilt für
   jedes Gerät — genau richtig, denn dieser Ball ist für niemanden ein Wurf
   des Spiels. Nur die EINE passende Zeile, nicht das ganze Zeitfenster: Auf
   derselben Anlage kann parallel ein anderes Spiel laufen, dessen Würfe
   derselbe Erkenner meldet.
2. **Der Stichtag bekommt Kulanz** (`ERK_UHR_KULANZ_MS`, 15 s). Das deckt
   üblichen Uhrendrift in der gefährlichen Richtung ab und kostet nur, was in
   den letzten Sekunden vor dem Verbinden geworfen wurde.
3. **`erkVerbinde` setzt den Stichtag neu**, für alle Bahnen dieses
   Erkenners. Der Kommentar im Code behauptete, das erledige das Einschalten
   des Schalters — das stimmte nicht: `erkModus()` liefert Automatik schon,
   wenn die Verbindung steht und nichts anderes gespeichert ist, also kommt
   `erkSetzeModus` auf dem normalen Weg nie vorbei.

**Vor dem Spieltag: die Uhr des Bahnrechners stellen.** Als Administrator

    w32tm /resync /force

Das ist keine Kosmetik — es ist die Voraussetzung dafür, dass der Stichtag
überhaupt etwas bedeutet.

### Was weiterhin ungeprüft ist, und das ehrlich

**Mit der KAMERA ist der Weg in die App nie gelaufen.** Am 24.11. lief nur
Kamera → Erkennung → `erkannter_wurf`. Die App-Seite —
`backend/erkennung.js` holt und abonniert, `erkVerarbeite` ordnet zu,
`addWurfAn` schreibt in den Satz — hat **kein einziges Mal echte Kamerazeilen
verarbeitet**: Der Ortsnachweis fehlte, und ohne ihn liefert `erkModus()`
immer AUS. Die 180 Würfe am Ende wurden per SQL eingetragen und haben genau
diesen Code umgangen. Seit dem 04.12. ist dieser Code geprüft — aber mit
gesendeten Zeilen, nicht mit Kamerazeilen. Was weiter offen ist: ob die
Erkennung an der Bahn Zeilen liefert, die gut genug sind, und ob der
Ortsnachweis mit einem echten Ball durchgeht.

**Und genau deshalb steht Schritt 0 oben.** Dieser Weg braucht keine Kamera:
`tools/erkennung-wuerfe-senden.py` meldet sich als der echte Erkenner an und
schreibt echte Zeilen, und alles danach ist dieselbe App-Logik wie am
Spieltag. Der Test gehört also NICHT an die Bahn, wo die Zeit fehlt und drei
Leute warten — er gehört an den Küchentisch, am Abend vorher.

Und die Messung, die oben unter „Was offen blieb" steht, ist weiter offen:
**ob ein am Bedienpult gestelltes Kegelbild überhaupt eine Zeile erzeugt.**
Der Nachweis trägt in beiden Fällen — ein geworfener Ball meldet sich sicher,
und bei einem Lebenszeichen ohne passendes Bild bietet die Oberfläche
„Trotzdem verbinden" an. Das Ergebnis der ersten echten Messung gehört
hierher.
