# Spieltag — Kurzanleitung

Für den Einsatz vor Ort. Alles Weitere steht in `.claude/skills/ORCHESTRATION.md`.

---

## Zuerst: sitzt die Kalibrierung noch?

**Das ist der erste Handgriff des Tages, vor allem anderen.** Eine Minute, und
es wird nichts verändert:

```bash
python tools/vorab_check.py --calibration data/calibrations/Halle_2026-11-24_auto.json --source "rtsp://<kamera>/h265Preview_02_main"
```

Es sagt je Bahn ein Urteil und endet mit Rückgabewert 1, wenn eine Tafel nicht
sitzt. Steht dort **„SO NICHT STARTEN"**, nennt es den Befehl zum Nachführen.

**Warum das ganz oben steht — der 24.11.2026.** Die Kamera war seit dem
08.09. verstellt worden. Die Analyse lief **zwölf Minuten mit
„0 Würfe | 0 Grünzyklen", während drei Leute spielten**, und der erste Satz war
danach nicht mehr aufzuzeichnen. Im Protokoll sah das harmlos aus; der einzige
Hinweis war eine Zeile über eine „verdeckte" Tafel. Der Fehler war nicht, dass
die Erkennung schlecht war — sie war **stumm, und Stummheit sieht aus wie
Ruhe**. Eine Kalibrierung ist kein Besitz: Sie wandert mit der Kamera.

Danach die Anbindung, ebenfalls ohne auf ein Spiel zu warten:

```bash
python tools/pins_scorer_pruefen.py --wurf   # schreibt auf Bahn 0, siehe Datei
```

Und als Netz darunter, wenn die Erkennung noch nicht lange trägt: einen
**Rohmitschnitt** mitlaufen lassen. Er lässt sich hinterher mit einer guten
Kalibrierung vollständig neu auswerten, und die Erkennung nebenher kostet
nichts (beide liefen am 24.11. gleichzeitig mit Tempo 1,00x).

```bash
python tools/schneide_stream_mit.py --minuten 90 --out C:/Kegel_Mitschnitt/<datum>.mp4   # ~49 MB/min
```

---

## Ablauf

```bash
.venv/Scripts/python.exe -m kegel_cv.main
```

1. **Quelle wählen** — Videodatei oder Stream-Adresse (`.m3u8`, `rtsp://`).
   Bei einem Stream läuft das Bild während des Kalibrierens weiter.
2. **Kalibrieren** oder eine gespeicherte Kalibrierung laden.
3. **Analyse starten.** Ab hier geht jeder Wurf sofort an Supabase.

Die Analyse lässt sich **anhalten und fortsetzen**; der Versand lässt sich
getrennt stoppen. Ausgewertet und protokolliert wird immer.

---

## Was ein Lauf schreibt

```
debug/<quelle>/lauf_JJJJ-MM-TT_HH-MM-SS/
├── wuerfe.csv       jeder Wurf, sofort geschrieben
├── gruenspur.csv    Grün-Score je Frame und Bahn
└── lane_N/event_M/  Bilder je Ereignis
```

Der Ordnername enthält Quelle **und** Startzeit — mehrere Läufe an einem Tag
überschreiben sich nicht.

`wuerfe.csv` wird zeilenweise geschrieben und sofort geleert: Bricht der Lauf
ab, steht alles bis zum letzten Wurf trotzdem drin.

**Die drei Spalten, die beim Nachforschen am meisten helfen:**

| Spalte | wofür |
|---|---|
| `Zeit` | `mm:ss` im Video — eine strittige Zeile im Bild wiederfinden |
| `Herkunft` | `gruenzyklus` oder `fehlwurfzaehler` — ein Nullwurf ist kein Fehler |
| `Prüfungen` | die **gescheiterten** Gegenproben im Klartext |

---

## Kalibrieren an einem neuen Ort

Die Reihenfolge fragt alles ab: 9 Kegellampen, grüne Lampe, dann die Displays.
Danach die Ziffern **stellenweise** einrahmen — das Auswahlfeld erlaubt, nur
einzelne Felder nachzubessern.

**Der Fehlwurfzähler (linkes zweistelliges Display) muss dabei sein.** Er ist
die einzige Quelle für Würfe ohne Kegel: Fällt nichts, schaltet die Anlage die
grüne Lampe gar nicht aus, und der Wurf ist sonst unsichtbar. Auswahl
„nur Fehlwurfzähler (2)".

Ein Raster von 0,01 reicht beim Einrahmen **nicht** — bei rund 11 px
Ziffernbreite sind drei Pixel Versatz genug, damit der Leser die Segmente
verfehlt.

---

## Was zu prüfen ist, bevor es losgeht

- [ ] **Uhr des Rechners stellen** -- als Administrator `w32tm /resync /force`.
      Am 04.12.2026 ging diese Uhr **5,9 s nach** (Quelle "Local CMOS Clock",
      nie synchronisiert). Der Stichtag der App vergleicht die Uhr des Geraets
      mit der Uhr der Datenbank: Geht die eigene Uhr VOR, verschluckt die App
      die ersten Wuerfe nach dem Einschalten, und an der Bahn sieht es aus,
      als laege es an der Kamera.
- [ ] `tools/vorab_check.py` endet mit „ALLES GUT" (siehe oben)
- [ ] Vorschaubild zeigt das Overlay mit allen vier Tafeln
- [ ] Nach den ersten Würfen: Kegelzahl in der Tabelle stimmt mit der Tafel
- [ ] `wuerfe.csv` wächst mit
- [ ] Supabase: kommen Zeilen an? Sonst landen sie in
      `debug/versand_puffer.jsonl` und werden beim nächsten Start nachgeliefert
- [ ] Log auf `verdeckt` durchsehen (siehe unten)

---

## Wenn eine Bahn nichts meldet

Im Log nachsehen:

```
Bahn N: seit ... Frames verdeckt ... kommt hier nichts mehr, passt
womoeglich die Kalibrierung nicht zur Tafel
```

**Hintergrund:** Ein Grün-Score nahe null heißt nicht „Lampe aus", sondern
„keine Lampe im Bild" — die unbeleuchtete Lampe sitzt auf beigem Gehäuse mit
Grünanteil und liegt bei 17–24. Fällt der Score unter 2, friert die Bahn ein,
damit kein Wurf erfunden wird, wenn jemand davorsteht.

> **Die 17–24 gelten nicht überall, und darauf darf sich keine Prüfung
> stützen.** Gemessen am 24.11.2026 mit einer nachweislich richtig sitzenden
> Kalibrierung derselben Halle: Die Stichproben mit dunkler Lampe lagen
> **unter 5** — also genau dort, wo auch eine Tafel liegt, die gar nicht im
> Bild ist. Die 17–24 stammen aus einer größeren Lampen-ROI (vor
> `shrink_lamps`). Wer „grün = 0" als „Tafel sitzt falsch" liest, meldet
> deshalb jede ruhende Bahn als Fehler. `tools/vorab_check.py` urteilt
> darum nach den **Ziffern** und benutzt die Lampe nur als Auskunft: Die
> führende Stelle von Wurfnummer und Summe ist auf dieser Tafel immer null,
> und die Tafel zeigt sie auch im Ruhezustand („000", „0000").

Diese Schwelle ist **an einer einzigen Halle gemessen**. Passt sie zum neuen
Ort nicht, meldet die Bahn nie wieder etwas. Abhilfe:

```yaml
detection:
  green:
    occlusion_score: 2.0     # herabsetzen oder auf 0 zum Abschalten
```

---

## Die Stellschrauben, die vor Ort etwas bringen

Alle in `config/default.yaml`, jede mit ihrer Messung im Kommentar.

| Schlüssel | Bedeutung |
|---|---|
| `sampling.report_after_green_off` | Wartezeit bis zur Meldung (40 = 1,6 s). 0 stellt das alte Verhalten her |
| `detection.green.occlusion_score` | ab wann eine Tafel als verdeckt gilt |
| `scoring.detect_zero_throws` | Nullwürfe über den Fehlwurfzähler |
| `scoring.discard_unchanged_cycles` | Zyklen ohne Veränderung verwerfen |
| `output.supabase.enabled` | Versand |
| `debug.save_frames` | Bilder je Ereignis — kostet Platz, hilft beim Nachforschen |

---

## Stand der Erkennung

Gemessen gegen ein handgeführtes Wurfprotokoll (52 Minuten, 480 Würfe,
4 Bahnen): **480 von 480 richtig**, alle 16 Sätze aufs Kegel genau,
3224 Kegel gegen 3224.

Das ist **ein** Video, **eine** Kalibrierung, **ein** Abend. Als Eigenschaft
des Werkzeugs ist daraus nichts belegt — belegt ist, dass es auf diesem
Material vollständig stimmt. An einem neuen Ort gehören die Schwellen
nachgeprüft, allen voran die Verdeckungsschwelle und die Lampenhelligkeit.
