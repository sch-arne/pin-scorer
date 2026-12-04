"""Die Kopplung: einen Einmal-Code gegen den eigenen Zugang tauschen.

Schwerpunkt ist dasselbe wie beim Versand -- die ZUGANGSFRAGE. Der Rechner
steht offen an der Bahn, und was hier hereinkommt, landet in seiner `.env`.
Geprueft wird deshalb vor allem, was NICHT durchkommen darf: ein geheimer
Schluessel, eine unvollstaendige Antwort, eine erkenner_id, die keine ist.

Dazu die Eigenschaft, an der eine Kopplung in der Praxis scheitert: Der Code
wird vorgelesen, abgetippt und von einem Bildschirmfoto abgelesen. Beide
Seiten muessen ihn gleich normieren -- sonst ist ein richtig abgetippter Code
falsch.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

import pytest

from kegel_cv.sinks import kopplung as kp

URL = "https://testprojekt.supabase.co"
ERKENNER = "7a1f9c3e-5b2d-4e8a-9f10-2c3d4e5f6a7b"

VOLLSTAENDIG = {
    "url": URL,
    "anon_key": "sb_publishable_testwert",
    "erkenner_id": ERKENNER,
    "email": "erkennung-bahn2@example.org",
    "passwort": "frisch-vergeben-beim-einloesen",
}


class Antwort:
    """Minimale Antwort, wie `urlopen` sie als Kontext liefert."""

    def __init__(self, koerper: bytes) -> None:
        self.status = 200
        self._koerper = koerper

    def read(self) -> bytes:
        return self._koerper

    def __enter__(self) -> "Antwort":
        return self

    def __exit__(self, *_: object) -> None:
        return None


@pytest.fixture
def antwortet(monkeypatch):
    """Laesst `urlopen` eine vorgegebene Antwort liefern und merkt die Anfrage."""
    gesehen: dict[str, object] = {}

    def baue(daten: dict) -> None:
        def falsch(anfrage, timeout=None):  # noqa: ANN001 -- Signatur von urlopen
            gesehen["url"] = anfrage.full_url
            gesehen["koerper"] = json.loads(anfrage.data.decode("utf-8"))
            gesehen["kopfzeilen"] = dict(anfrage.headers)
            return Antwort(json.dumps(daten).encode("utf-8"))
        monkeypatch.setattr(urllib.request, "urlopen", falsch)

    baue.gesehen = gesehen  # type: ignore[attr-defined]
    return baue


# --- Der Normalfall ---------------------------------------------------------

class TestEinloesen:
    def test_liefert_die_env_namen_des_versands(self, antwortet):
        """Die Werte muessen so heissen, wie `pins_scorer.py` sie sucht.

        Sonst schreibt das Werkzeug eine `.env`, die vollstaendig aussieht und
        aus der der Versand nichts liest -- stumm, und das ist der eine Fehler,
        der einen ganzen Spieltag kostet.
        """
        antwortet(VOLLSTAENDIG)
        werte = kp.einloesen(URL, "ABCD-EFGH")
        assert werte == {
            "PINS_SCORER_URL": URL,
            "PINS_SCORER_KEY": "sb_publishable_testwert",
            "PINS_SCORER_ERKENNER": ERKENNER,
            "PINS_SCORER_EMAIL": "erkennung-bahn2@example.org",
            "PINS_SCORER_PASSWORT": "frisch-vergeben-beim-einloesen",
        }

    def test_schickt_den_normierten_code_an_die_function(self, antwortet):
        antwortet(VOLLSTAENDIG)
        kp.einloesen(URL + "/", " abcd-efgh ")
        gesehen = antwortet.gesehen
        assert gesehen["url"] == URL + "/functions/v1/erkenner-koppeln"
        assert gesehen["koerper"] == {"code": "ABCDEFGH"}

    def test_schickt_keinen_schluessel_mit(self, antwortet):
        """Ein Geraet ohne Zugang HAT keinen Schluessel -- genau darum geht es.

        Die Function laeuft deshalb mit `verify_jwt = false`. Wuerde hier ein
        `apikey` erwartet, waere die Kopplung unmoeglich: Man braeuchte den
        Zugang, um den Zugang zu holen.
        """
        antwortet(VOLLSTAENDIG)
        kp.einloesen(URL, "ABCDEFGH")
        kopfzeilen = {k.lower() for k in antwortet.gesehen["kopfzeilen"]}
        assert "apikey" not in kopfzeilen
        assert "authorization" not in kopfzeilen


# --- Was nicht durchkommen darf ---------------------------------------------

class TestAbgelehnt:
    @pytest.mark.parametrize("fehlt", sorted(VOLLSTAENDIG))
    def test_unvollstaendige_antwort(self, antwortet, fehlt):
        antwortet({k: v for k, v in VOLLSTAENDIG.items() if k != fehlt})
        with pytest.raises(kp.KopplungsFehler, match=fehlt):
            kp.einloesen(URL, "ABCDEFGH")

    @pytest.mark.parametrize("schluessel", [
        "sb_secret_abc123",
        "eyJhbGciOiJIUzI1NiJ9.service_role.xyz",
    ])
    def test_geheimer_schluessel(self, antwortet, schluessel):
        """Er umgeht JEDE Zeilen-Sicherheit -- auf einem Rechner an der Bahn
        waere er ein Generalschluessel im Schuhkasten."""
        antwortet({**VOLLSTAENDIG, "anon_key": schluessel})
        with pytest.raises(kp.KopplungsFehler, match="geheimen"):
            kp.einloesen(URL, "ABCDEFGH")

    def test_erkenner_id_muss_eine_uuid_sein(self, antwortet):
        antwortet({**VOLLSTAENDIG, "erkenner_id": "bahn-2"})
        with pytest.raises(kp.KopplungsFehler, match="uuid"):
            kp.einloesen(URL, "ABCDEFGH")

    def test_zu_kurzer_code_geht_nicht_erst_ans_netz(self, monkeypatch):
        def nie(*_a, **_k):
            raise AssertionError("haette nicht senden duerfen")
        monkeypatch.setattr(urllib.request, "urlopen", nie)
        with pytest.raises(kp.KopplungsFehler, match="zu kurz"):
            kp.einloesen(URL, "AB-CD")

    @pytest.mark.parametrize("adresse", ["", "testprojekt.supabase.co", "http://unverschluesselt"])
    def test_adresse_muss_https_sein(self, monkeypatch, adresse):
        def nie(*_a, **_k):
            raise AssertionError("haette nicht senden duerfen")
        monkeypatch.setattr(urllib.request, "urlopen", nie)
        with pytest.raises(kp.KopplungsFehler):
            kp.einloesen(adresse, "ABCDEFGH")

    def test_meldung_der_function_wird_weitergegeben(self, monkeypatch):
        """Die Gegenseite antwortet auf JEDEN Fehlschlag gleich -- und genau
        diesen Satz soll der Mensch am Bahnrechner lesen, nicht 'HTTP 403'."""
        koerper = json.dumps({"error": "Der Code gilt nicht (mehr)."}).encode("utf-8")

        def abgelehnt(*_a, **_k):
            raise urllib.error.HTTPError(URL, 403, "Forbidden", {},  # type: ignore[arg-type]
                                         __import__("io").BytesIO(koerper))
        monkeypatch.setattr(urllib.request, "urlopen", abgelehnt)
        with pytest.raises(kp.KopplungsFehler, match="gilt nicht"):
            kp.einloesen(URL, "ABCDEFGH")

    def test_unerreichbar_sagt_das_auch(self, monkeypatch):
        def weg(*_a, **_k):
            raise urllib.error.URLError("Name oder Dienst nicht bekannt")
        monkeypatch.setattr(urllib.request, "urlopen", weg)
        with pytest.raises(kp.KopplungsFehler, match="nicht erreichbar"):
            kp.einloesen(URL, "ABCDEFGH")


# --- Normierung -------------------------------------------------------------

@pytest.mark.parametrize("eingabe", ["ABCDEFGH", "abcdefgh", "ABCD-EFGH", "abcd efgh", " ABCD--EFGH "])
def test_normiere_faengt_jede_schreibweise(eingabe):
    """SPIEGELT `normiere` in supabase/functions/erkenner-koppeln/index.ts.

    Liefen die beiden auseinander, waere ein richtig abgetippter Code falsch --
    und der Mensch an der Bahn haette keine Moeglichkeit, das zu erkennen.
    """
    assert kp.normiere(eingabe) == "ABCDEFGH"
