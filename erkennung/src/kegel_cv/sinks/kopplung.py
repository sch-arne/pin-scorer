"""Kopplung an den Pin Scorer: einen Einmal-Code gegen den eigenen Zugang tauschen.

WARUM ES DAS GIBT
-----------------
Bis hierher wurde der Zugang des Erkenners von Hand in die `.env` geschrieben:
Projekt-URL, oeffentlicher Schluessel, `erkenner_id`, E-Mail, Passwort. Fuenf
Werte, von denen drei uuids beziehungsweise Schluessel sind, und wenn einer
davon nicht zum anderen passt, sagt die Datenbank nur "row-level security" --
die Meldung, die am Spieltag niemand aufloest.

Jetzt legt der Pin Scorer den Erkenner an und zeigt einen CODE. Das Geraet
loest ihn hier ein und bekommt alle fuenf Werte in einem Zug.

WAS DER CODE WERT IST, und warum das reicht: Er gilt 15 Minuten, laesst sich
genau einmal einloesen, und die Gegenseite deckelt das Durchprobieren
(`supabase/functions/erkenner-koppeln/index.ts`). Der Weg zum Geraet an der
Bahn fuehrt ueber Zuruf, Zettel oder Bildschirmfoto -- ein Dauergeheimnis
duerfte diesen Weg nicht nehmen, ein Code dieser Art schon.

DAS PASSWORT ENTSTEHT BEIM EINLOESEN, nicht beim Anlegen. Es liegt deshalb
nirgends gespeichert: nicht in der Datenbank, nicht in der Antwort des
Anlegens. Wer den Code nicht hat, hat nichts.

OHNE SCHLUESSEL ERREICHBAR, und das ist notwendig: Ein Geraet ohne Zugang kann
sich nicht anmelden, um einen zu bekommen. Die Function laeuft deshalb mit
`verify_jwt = false`; der Code ist die Berechtigung.

Kein Fremdpaket -- `urllib` wie im uebrigen Versand (siehe `supabase.py`). Das
hat hier einen zweiten Grund: Derselbe Code laeuft auf dem Telefon unter
Chaquopy, und dort ist jedes zusaetzliche Rad ein eigenes Problem.
"""

from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request

log = logging.getLogger(__name__)

PFAD = "/functions/v1/erkenner-koppeln"

# Die Werte, die das Geraet danach braucht -- und die Namen, unter denen der
# Versand sie erwartet (`pins_scorer.py`).
ENV_NAMEN = {
    "url": "PINS_SCORER_URL",
    "anon_key": "PINS_SCORER_KEY",
    "erkenner_id": "PINS_SCORER_ERKENNER",
    "email": "PINS_SCORER_EMAIL",
    "passwort": "PINS_SCORER_PASSWORT",
}

_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


class KopplungsFehler(RuntimeError):
    """Der Code wurde nicht angenommen, oder die Antwort war unbrauchbar."""


def normiere(code: str) -> str:
    """So, wie der Mensch ihn eintippt: Gross/klein, Striche und Leerzeichen egal.

    Die Oberflaeche zeigt ihn als `ABCD-EFGH`, vorgelesen wird er ohne Strich,
    und auf einem Zettel steht er mit Leerzeichen. Die Gegenseite normiert
    genauso (`normiere` in index.ts) -- beide Seiten muessen das gleich tun,
    sonst scheitert ein richtig abgetippter Code.
    """
    return re.sub(r"[^A-Z0-9]", "", (code or "").upper())


def einloesen(projekt_url: str, code: str, timeout_s: float = 15.0) -> dict[str, str]:
    """Tauscht den Code gegen den Zugang. Wirft `KopplungsFehler`.

    `projekt_url` ist die Supabase-Projektadresse (`https://<ref>.supabase.co`).
    Sie muss mitgegeben werden: Der Code allein sagt nicht, zu WELCHEM Projekt
    er gehoert, und Test- und Produktionsdatenbank sind zwei verschiedene.
    """
    kurz = normiere(code)
    if len(kurz) < 6:
        raise KopplungsFehler("Der Code ist zu kurz -- bitte noch einmal ansehen.")
    basis = (projekt_url or "").rstrip("/")
    if not basis.startswith("https://"):
        raise KopplungsFehler(f"Keine brauchbare Projektadresse: {projekt_url!r}")

    anfrage = urllib.request.Request(
        basis + PFAD,
        data=json.dumps({"code": kurz}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(anfrage, timeout=timeout_s) as antwort:
            roh = antwort.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        # Die Function schickt ihre Meldung im Koerper. Sie lautet bei JEDEM
        # Fehlschlag gleich -- das ist Absicht und keine Unfreundlichkeit:
        # Eine Antwort, die "abgelaufen" von "kenne ich nicht" unterscheidet,
        # verraet beim Durchprobieren, welche Codes existieren.
        text = ""
        try:
            text = json.loads(exc.read().decode("utf-8", "replace")).get("error", "")
        except (ValueError, OSError) as leseFehler:
            # Kein JSON im Koerper (etwa eine HTML-Seite des Gateways). Das ist kein
            # eigener Fehlerfall -- der HTTP-Status unten sagt genug --, aber still
            # darf es nicht bleiben: Regel 6 des Projekts, und beim Suchen ist genau
            # diese Zeile der Unterschied zwischen "abgelehnt" und "falsche Adresse".
            log.debug("Fehlerkoerper der Kopplung nicht lesbar: %s", leseFehler)
        raise KopplungsFehler(text or f"Die Kopplung wurde abgelehnt (HTTP {exc.code}).") from exc
    except urllib.error.URLError as exc:
        raise KopplungsFehler(f"Die Kopplungsstelle ist nicht erreichbar: {exc.reason}") from exc

    try:
        daten = json.loads(roh)
    except json.JSONDecodeError as exc:
        raise KopplungsFehler("Die Antwort war kein JSON.") from exc

    fehlt = [k for k in ENV_NAMEN if not daten.get(k)]
    if fehlt:
        raise KopplungsFehler("Die Antwort ist unvollstaendig, es fehlt: " + ", ".join(fehlt))
    if not _UUID.match(str(daten["erkenner_id"])):
        raise KopplungsFehler("Die gelieferte erkenner_id ist keine uuid.")
    # Ein GEHEIMER Schluessel darf hier nicht herauskommen -- er umgeht jede
    # Zeilen-Sicherheit, und auf einem Rechner an der Bahn waere er ein
    # Generalschluessel im Schuhkasten. Der Versand weist ihn ebenfalls ab
    # (`aus_umgebung` in pins_scorer.py); dass es hier noch einmal steht, ist
    # bewusst doppelt: Diese Pruefung sitzt am Eingang, jene am Ausgang.
    schluessel = str(daten["anon_key"])
    if schluessel.startswith("sb_secret_") or "service_role" in schluessel:
        raise KopplungsFehler("Die Antwort enthaelt einen geheimen Schluessel -- abgelehnt.")

    return {name: str(daten[feld]) for feld, name in ENV_NAMEN.items()}
