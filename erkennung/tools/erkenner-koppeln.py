"""Koppelt DIESEN Rechner als Erkenner an den Pin Scorer -- mit dem Code aus der App.

    python tools/erkenner-koppeln.py ABCD-EFGH --url https://<projekt>.supabase.co

Danach steht der Zugang in `.env` und der naechste Analyselauf sendet. Pruefen
ohne auf ein Spiel zu warten:

    python tools/pins_scorer_pruefen.py

WAS ES ERSETZT: Bisher wurden fuenf Werte von Hand in die `.env` geschrieben --
Projekt-URL, oeffentlicher Schluessel, `erkenner_id`, E-Mail, Passwort. Drei
davon sind uuids beziehungsweise Schluessel, und passt einer nicht zum anderen,
sagt die Datenbank nur "row-level security": die Meldung, die am Spieltag
niemand aufloest. Der Code aus der App traegt alle fuenf.

WARUM DIE URL TROTZDEM MITMUSS: Der Code sagt nicht, zu WELCHEM Projekt er
gehoert, und Test- und Produktionsdatenbank sind zwei verschiedene. Die App
zeigt den vollstaendigen Aufruf samt Adresse an -- steht dort die Test-DB, ist
auch dieser Rechner danach an der Test-DB.

WAS ES NICHT TUT: den Erkenner anlegen. Der entsteht in der App unter
"Anlagen -> Erkenner" (dort faellt auch der Code), weil dafuer ein Login in
`auth.users` gebraucht wird und damit der geheime Schluessel -- der bleibt am
Server (`supabase/functions/erkenner-anlegen`).
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

# Der Kopplungs-Weg liegt im Paket und nicht hier: Dasselbe muss das Telefon
# tun (Chaquopy fuehrt denselben Python-Kern aus), und eine Kopie in einem
# Werkzeug waere in einem Monat eine zweite Fassung mit eigenen Fehlern.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from kegel_cv.sinks.kopplung import KopplungsFehler, einloesen, normiere  # noqa: E402


def env_schreiben(pfad: Path, werte: dict[str, str]) -> list[str]:
    """Traegt die Werte in die `.env` ein -- bestehende Zeilen ersetzt, Rest bleibt.

    Nicht einfach ueberschreiben: In der Datei koennen weitere Einstellungen
    stehen (`PINS_SCORER_TABELLE`, die `SUPABASE_*` des Urhebers, Kommentare).
    Sie wegzuwerfen, weil ein Geraet neu gekoppelt wird, waere ein Verlust, den
    niemand bemerkt, bis etwas anderes fehlt.
    """
    zeilen = pfad.read_text(encoding="utf-8").splitlines() if pfad.is_file() else []
    offen = dict(werte)
    offen.setdefault("PINS_SCORER", "1")        # ohne diesen Schalter sendet der Versand nicht
    neu: list[str] = []
    ersetzt: list[str] = []
    for zeile in zeilen:
        name = zeile.split("=", 1)[0].strip() if "=" in zeile else ""
        if name in offen:
            neu.append(f"{name}={offen.pop(name)}")
            ersetzt.append(name)
        else:
            neu.append(zeile)
    for name, wert in offen.items():
        neu.append(f"{name}={wert}")
    pfad.write_text("\n".join(neu) + "\n", encoding="utf-8")
    return ersetzt


def main() -> int:
    z = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    z.add_argument("code", help="Der Kopplungscode aus der App (Striche sind egal)")
    z.add_argument("--url", required=True,
                   help="Projektadresse, https://<projekt>.supabase.co "
                        "(die App zeigt sie im Kopplungs-Fenster an)")
    z.add_argument("--env", default=".env",
                   help="Zieldatei im Projektordner (Vorgabe: .env)")
    a = z.parse_args()

    wurzel = Path(__file__).resolve().parents[1]
    ziel = (wurzel / a.env) if not Path(a.env).is_absolute() else Path(a.env)

    print(f"Loese Code {normiere(a.code)} bei {a.url.rstrip('/')} ein ...")
    try:
        werte = einloesen(a.url, a.code)
    except KopplungsFehler as exc:
        print(f"ABBRUCH: {exc}")
        print()
        print("  Der Code gilt 15 Minuten und laesst sich genau einmal einloesen.")
        print("  In der App unter 'Anlagen -> Erkenner -> Kopplungscode' einen neuen")
        print("  erzeugen. Steht dort die Test-Datenbank, muss --url auch dorthin zeigen.")
        return 1

    ersetzt = env_schreiben(ziel, werte)
    print()
    print(f"  Gekoppelt als {werte['PINS_SCORER_EMAIL']}")
    print(f"  Erkenner:     {werte['PINS_SCORER_ERKENNER']}")
    print(f"  Geschrieben:  {ziel}")
    if ersetzt:
        print(f"  Ersetzt:      {', '.join(ersetzt)}")
    print()
    print("  Pruefen:      python tools/pins_scorer_pruefen.py")
    print("  Starten:      'Kegel_CV starten.bat'")
    print()
    print("  In der App ist das Geraet jetzt sichtbar. Zum Mitschreiben fehlt noch der")
    print("  Ortsnachweis: In der Erfassung 'Verbinden' druecken und das vorgegebene")
    print("  Kegelbild an der Bahn stellen -- das prueft zugleich die Bahnzuordnung.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
