// Einstiegspunkt: registriert Views beim Router und startet ihn.

import { register, start } from './router.js';
import { keepAwake } from './wakelock.js';
import { menuView } from './views/menu.js';
import { neuesSpielView } from './views/neues-spiel.js';
import { statistikenView } from './views/statistiken.js';
import { setupWkView } from './views/setup-wk.js';
import { setupWettkampfView } from './views/setup-wettkampf.js';
import { wettkampfHubView } from './views/wettkampf-hub.js';
import { spielLaufendView } from './views/spiel-laufend.js';
import { setupHausnummernView } from './views/setup-hausnummern.js';
import { hausnummernSpielView } from './views/hausnummern-spiel.js';
import { beitretenView } from './views/beitreten.js';
import { spielerView } from './views/login.js';
import { anlagenView } from './views/anlagen.js';
import { importSportwinnerView } from './views/import-sportwinner.js';
import { importSwWebView } from './views/import-sw-web.js';
import { importWurfdatenView } from './views/import-wurfdaten.js';
import { overlayView } from './views/overlay.js';
import { beamerView } from './views/beamer.js';
import { erkennerTagView } from './views/erkenner-tag.js';

register('/menu', menuView);
register('/neues-spiel', neuesSpielView);
register('/statistiken', statistikenView);
register('/setup/sportkegler-wk', setupWkView);
register('/setup/wettkampf', setupWettkampfView);
register('/wettkampf', wettkampfHubView);
// Setup eines Wettkampf-Durchgangs = dieselbe Maske wie Training, nur im Wettkampf-Modus.
register('/setup/wettkampf-durchgang', () => setupWkView({ wettkampf: true }));
register('/spiel-laufend', spielLaufendView);
// Hausnummern: eigener Spiel-Typ mit eigener Erfassung (Ziffernfolge statt Holzsumme).
register('/setup/hausnummern', setupHausnummernView);
register('/hausnummern', hausnummernSpielView);
register('/beitreten', beitretenView);
register('/spieler', spielerView);
register('/anlagen', anlagenView);
register('/import/sportwinner', importSportwinnerView);
// Zweiter Import-Weg: ein GESPIELTES Spiel aus dem oeffentlichen Ergebnisdienst holen
// (ohne Bruecke, rein per Webabfrage ueber das Relay).
register('/import/sportwinner-web', importSwWebView);
// Wurfdaten-CSV der Bahnanlage (eine Datei je Spieler, Spalten je Bahn) in ein offenes
// Spiel einlesen: #/import/wurfdaten (optional ?game=<id>, sonst das aktive Spiel).
register('/import/wurfdaten', importWurfdatenView);
// OBS-Livestream-Overlay (transparent, per Beitritts-Code): #/overlay?code=XXXX
register('/overlay', overlayView);
// Beamer-Ergebnistafel fuer die Leinwand im Saal: #/beamer?code=XXXX (zweites Geraet am
// Beamer; am eigenen Geraet geht es ohne URL ueber den Vollbild-Knopf im Grafik-Panel).
register('/beamer', beamerView);
// Der NFC-/QR-Aufkleber an der Bahn: #/erkenner?code=XXXX. Loest den Code auf und
// hinterlegt den Ortsnachweis fuer die Erfassung (js/views/erkenner-tag.js).
register('/erkenner', erkennerTagView);

start({ mount: '#app', notFound: menuView });

// Bildschirm wach halten, solange die App offen ist.
keepAwake();
