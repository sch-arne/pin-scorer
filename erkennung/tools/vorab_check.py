"""Sitzt die Kalibrierung noch? Eine Minute, ohne etwas zu aendern.

WARUM ES DIESES WERKZEUG GIBT -- der teuerste Abend des Projekts, 2026-11-24:
Die Hallenkamera war seit dem 2026-09-08 verstellt worden. Die Kalibrierung
sass daneben, die ROI der gruenen Lampe lag auf drei von vier Bahnen neben der
Tafel, und `run_analysis` lief ZWOELF MINUTEN mit "0 Wuerfe | 0 Gruenzyklen",
waehrend drei Leute spielten. Der erste Satz war danach nicht mehr
aufzuzeichnen. Das Protokoll sah harmlos aus; der einzige Hinweis war eine
Zeile "Tafel ab Frame N verdeckt (Gruen-Score 0.0, Schwelle 0.0)".

Der Fehler war also nicht, dass die Erkennung schlecht war -- sie war STUMM,
und Stummheit sieht aus wie Ruhe. Dieses Werkzeug macht sie laut: Es misst
dieselben zwei Groessen, mit denen `fit_lane_quads.py` eine Kalibrierung
bewertet, und sagt je Bahn ein Urteil. Vor dem Spiel, nicht danach.

    python tools/vorab_check.py --calibration data/calibrations/Halle.json \
        --source "rtsp://…/h265Preview_02_main"

DIE UNTERSCHEIDUNG, DIE GESTERN GEFEHLT HAT. Ein Gruen-Score von null hat zwei
voellig verschiedene Ursachen, und sie brauchen entgegengesetzte Handlungen:

    Ziffern lesbar, Lampe dunkel  -> Die Tafel SITZT. Die Anlage ist nur nicht
                                     bereit (niemand an der Bahn, Maschine
                                     aus). Nichts zu tun, nur einschalten.
    Ziffern unlesbar, Lampe dunkel -> Die Tafel sitzt NICHT. Nachfuehren.

Ohne diese Unterscheidung heisst "gruen = 0" entweder Panik oder Achselzucken,
und gestern war es Achselzucken.

DIE ZWEITE FRAGE, die das Werkzeug mitbeantwortet: WELCHE BAHN ist Tafel 1?
Kegel_CV zaehlt die Tafeln von links (1…4); auf den Bahnen 2-5 sitzt dann jede
Zuordnung um eins daneben, und auffallen wuerde das sonst erst beim Vergleich
der Ergebnisse -- nach dem Spiel. Deshalb steht die Zuordnung hier oben, gross,
und nicht in einer Fussnote. Der Beweis, dass sie stimmt, ist sie nicht: Das
leistet erst der Ortsnachweis in der App (ein vorgegebenes Kegelbild stellen).
Dieses Werkzeug zeigt nur, was die Kalibrierung BEHAUPTET.

WAS ES NICHT PRUEFT: die Anbindung an den Pin Scorer (Anmeldung, Tabelle,
Rechte). Das ist `tools/pins_scorer_pruefen.py`, und beide gehoeren vor jeden
Spieltag -- dieses hier zuerst, denn eine stumme Kamera schickt auch mit
tadellosem Zugang nichts.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fit_lane_quads import stichproben                              # noqa: E402

from kegel_cv.calibration import Calibration                        # noqa: E402
from kegel_cv.calibration.geometry import norm_rect_to_frame_bbox   # noqa: E402
from kegel_cv.config import load_config                             # noqa: E402
from kegel_cv.detection.digit_reader import CalibratedDigitReader    # noqa: E402
from kegel_cv.detection.lamp_detectors import HsvGreenDetector       # noqa: E402

# Die Felder, deren fuehrende Stelle auf dieser Tafel IMMER null ist
# (Wurfnummern 001-030, Summen 0000-0270). Eine Lesung, bei der sie nicht null
# ist, ist nachweislich falsch -- ohne dass man den wahren Wert kennen muss.
# Dasselbe Mass benutzt fit_lane_quads.py, damit Pruefung und Anpassung nicht
# verschiedene Dinge "gut" nennen.
FELDER = ("throw_number", "total_b")

# Die gruene Lampe taugt NICHT als erstes Kriterium, und das ist in den eigenen
# Messungen dieses Werkzeugs sichtbar geworden. Gemessen an derselben Halle:
#
#     ROI gar nicht auf der Tafel      Spitze 0 bis 8   (2026-11-24, daneben)
#     ROI auf dem Gehaeuse, Lampe AUS  Spitze 17 bis 24 (docs/SPIELTAG.md)
#     ROI sitzt, Lampe AUS             Spitze unter 5   (2026-11-24, sitzend!)
#     Lampe AN                         Spitze 90 bis 96 (2026-11-24, sitzend)
#
# Die dritte Zeile widerlegt die zweite: Bei der NACHWEISLICH richtig sitzenden
# Kalibrierung lagen die fuenf Stichproben mit dunkler Lampe unter 5 -- genau
# dort, wo auch eine Tafel liegt, die gar nicht im Bild ist. Die 17 bis 24
# stammen aus einer anderen Lampen-ROI (vor `shrink_lamps`). Ein Urteil, das
# an der gruenen Lampe haengt, haette also eine Bahn, auf der gerade niemand
# spielt, als "Tafel sitzt nicht" gemeldet -- der Fehlalarm, der eine Pruefung
# unglaubwuerdig macht und sie damit wertlos.
#
# DESHALB ENTSCHEIDEN DIE ZIFFERN. Sie stehen immer da, auch bei einer eben
# zurueckgesetzten Tafel ("000" und "0000"), und ihre fuehrende Stelle ist
# nachweislich null. Ob gespielt wird, ist ihnen gleich. Die gruene Lampe sagt
# danach nur noch, ob die Anlage bereit war -- eine Auskunft, kein Urteil.
GRUEN_AN_MIN = 50.0      # darueber leuchtet sie, gemessen 90 bis 96

ZIFFERN_GUT = 0.80     # darunter stimmt etwas nicht
ZIFFERN_SCHLECHT = 0.50  # darunter sitzt die Tafel sicher falsch
DICHTE_MIN = 0.30      # Anteil der Felder, die ueberhaupt lesbar waren


def messe(lane, bilder, leser, gruen) -> dict:
    """Die Rohzahlen einer Bahn -- ohne Urteil, das faellt der Aufrufer."""
    tf = lane.transform(bilder[0].shape[1], bilder[0].shape[0])
    g_roi = lane.get_roi("green_lamp")

    gruenwerte: list[float] = []
    lesbar = plausibel = versuche = 0
    letzte: dict[str, str] = {}

    for bild in bilder:
        if g_roi is not None:
            bx, by, bw, bh = norm_rect_to_frame_bbox(tf, g_roi.rect, bild.shape)
            if bw > 0 and bh > 0:
                gruenwerte.append(float(gruen.score(bild[by:by + bh, bx:bx + bw])))
        for feld in FELDER:
            zellen = lane.digit_rois(feld)
            if len(zellen) < 2:
                continue
            versuche += 1
            stuecke = []
            for z in zellen:
                bx, by, bw, bh = norm_rect_to_frame_bbox(tf, z.rect, bild.shape)
                stuecke.append(bild[by:by + bh, bx:bx + bw])
            lesung = leser.read_field(stuecke)
            if not lesung.is_readable:
                continue
            lesbar += 1
            letzte[feld] = lesung.text
            if lesung.text[0] == "0":
                plausibel += 1

    g = np.array(gruenwerte) if gruenwerte else np.zeros(0)
    return {
        "gruen_werte": g,
        "gruen_an": int((g >= GRUEN_AN_MIN).sum()),
        "gruen_bilder": int(g.size),
        "gruen_max": float(g.max()) if g.size else 0.0,
        "gruen_streuung": float(g.std()) if g.size else 0.0,
        "lesbar": lesbar,
        "versuche": versuche,
        "ziffern": plausibel / lesbar if lesbar else 0.0,
        "dichte": lesbar / versuche if versuche else 0.0,
        "gelesen": letzte,
    }


def urteile(m: dict) -> tuple[str, str]:
    """(Urteil, Begruendung). Urteil ist 'GUT', 'WARNUNG' oder 'FEHLER'.

    Die Reihenfolge ist die Begruendung: ERST die Ziffern (sitzt die Tafel?),
    DANN die Lampe (war die Anlage bereit?). Andersherum meldet eine Bahn, auf
    der gerade niemand spielt, einen Kalibrierungsfehler -- siehe oben.
    """
    if m["versuche"] == 0:
        return "FEHLER", "Die Kalibrierung hat fuer diese Bahn keine Ziffernfelder."

    sitzt = m["dichte"] >= DICHTE_MIN and m["ziffern"] >= ZIFFERN_GUT
    daneben = m["dichte"] < DICHTE_MIN or m["ziffern"] < ZIFFERN_SCHLECHT

    if daneben:
        if m["gruen_an"]:
            return ("FEHLER",
                    f"Die gruene Lampe wird gesehen (Spitze {m['gruen_max']:.0f}), "
                    f"die Ziffern aber nicht ({m['ziffern']:.0%} plausibel, "
                    f"{m['lesbar']}/{m['versuche']} lesbar): Die Tafel sitzt "
                    "ungefaehr richtig, die Ziffernfelder liegen daneben. "
                    "Nachfuehren.")
        return ("FEHLER",
                f"Weder lesbare Ziffern ({m['ziffern']:.0%} plausibel) noch eine "
                f"brennende Lampe (Spitze {m['gruen_max']:.0f}): Die Tafel sitzt "
                "nicht da, wo die Kalibrierung sie vermutet. Nachfuehren.")

    if not sitzt:
        return ("WARNUNG",
                f"Nur {m['ziffern']:.0%} der Lesungen sind plausibel "
                f"({m['lesbar']}/{m['versuche']} Felder lesbar). Es laeuft, aber "
                "die Wurfnummer wird unzuverlaessig gelesen -- und die ist das, "
                "was einen verpassten Wurf wieder geraderueckt.")

    # Die Tafel sitzt. Bleibt die Auskunft ueber die Anlage.
    if not m["gruen_an"]:
        return ("WARNUNG",
                f"Die Tafel SITZT (Ziffern {m['ziffern']:.0%} plausibel), aber "
                f"die gruene Lampe war in keiner Stichprobe an (Spitze "
                f"{m['gruen_max']:.0f}). Die Anlage war nicht bereit, oder es "
                "wurde gerade nicht gespielt. An der Kalibrierung ist nichts zu "
                "tun -- erneut pruefen, wenn jemand an der Bahn steht.")

    return "GUT", ""


def main() -> int:
    p = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--calibration", required=True, type=Path)
    p.add_argument("--source", required=True, help="Datei ODER Stream-URL")
    p.add_argument("--anzahl", type=int, default=12,
                   help="Zahl der Stichproben")
    p.add_argument("--abstand", type=float, default=6.0,
                   help="Sekunden dazwischen; sie muessen mehrere "
                        "Gruenzyklen abdecken")
    a = p.parse_args()

    cal = Calibration.load(a.calibration)
    cfg = load_config()
    leser = CalibratedDigitReader(cfg.detection.digits)
    gruen = HsvGreenDetector(cfg.detection.green)

    bilder = stichproben(a.source, anzahl=a.anzahl, abstand=a.abstand)
    print(f"\n{len(bilder)} Stichproben, {bilder[0].shape[1]}x{bilder[0].shape[0]}")
    print(f"Kalibrierung: {a.calibration.name}\n")

    schlimmstes = "GUT"
    for lane in cal.lanes:
        m = messe(lane, bilder, leser, gruen)
        u, warum = urteile(m)
        if u == "FEHLER" or (u == "WARNUNG" and schlimmstes == "GUT"):
            schlimmstes = u

        zeichen = {"GUT": "OK   ", "WARNUNG": "ACHT ", "FEHLER": "FEHLER"}[u]
        print(f"{zeichen}  Tafel {lane.lane_id}  ->  BAHN {lane.display_number}")
        print(f"         Gruenlampe   {m['gruen_an']}/{m['gruen_bilder']} an, "
              f"Spitze {m['gruen_max']:.0f}, Streuung "
              f"{m['gruen_streuung']:.0f}")
        print(f"         Ziffern      {m['ziffern']:.0%} plausibel "
              f"({m['lesbar']}/{m['versuche']} Felder lesbar)")
        if m["gelesen"]:
            print("         gelesen      "
                  + "   ".join(f"{k}={v}" for k, v in sorted(m["gelesen"].items())))
        if warum:
            print(f"         -> {warum}")
        print()

    print("=" * 72)
    if schlimmstes == "GUT":
        print("ALLES GUT. Die Kalibrierung sitzt.")
        print("Als Naechstes: tools/pins_scorer_pruefen.py (die Anbindung).")
        return 0

    if schlimmstes == "WARNUNG":
        print("MIT EINSCHRAENKUNG BRAUCHBAR -- die Hinweise oben lesen.")
        return 0

    print("SO NICHT STARTEN. Mindestens eine Tafel sitzt nicht.")
    print("\nNachfuehren, in dieser Reihenfolge:\n")
    print(f'  python tools/fit_lane_quads.py --source "{a.source}" \\')
    print(f"      --calibration {a.calibration} \\")
    print(f"      --out {a.calibration.with_name(a.calibration.stem + '_neu.json')}")
    print("\n  # dann erneut pruefen; sitzt danach EINE Tafel gut, finden sich")
    print("  # die uebrigen von ihr aus (ein Mitschnitt ist dafuer noetig,")
    print("  # eine laufende Aufzeichnung taugt nicht -- siehe das Werkzeug):")
    print("  python tools/schneide_stream_mit.py --minuten 0.75 "
          "--out C:/Kegel_Mitschnitt/kalib_probe.mp4")
    print("  python tools/kalibriere_automatisch.py "
          "--source C:/Kegel_Mitschnitt/kalib_probe.mp4 \\")
    print("      --calibration <die_nachgefuehrte.json> --vorlage-bahn <gute Bahn> \\")
    print("      --out data/calibrations/<heute>.json")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
