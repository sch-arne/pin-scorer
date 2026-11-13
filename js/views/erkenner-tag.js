// Der Aufkleber an der Bahn: `#/erkenner?code=XXXX`.
//
// WOZU: Der Ortsnachweis läuft normalerweise über ein Kegelbild, das die App vorgibt und die
// Kamera melden muss (js/logic/erkenner-freigabe.js). Das ist der bessere Nachweis — er
// prüft zugleich die Bahnzuordnung —, braucht aber ein Gerät, das gerade läuft, und eine
// halbe Minute Zeit. Für den Fall, dass vor dem ersten Wurf gestartet werden soll (etwa
// fürs Overlay), klebt an der Bahn ein NFC- oder QR-Aufkleber mit dieser Adresse.
//
// WARUM EIN AUFKLEBER AUCH EIN ORTSNACHWEIS IST, und wo seine Grenze liegt: Er klebt in der
// Halle, also war dort, wer ihn antippt. Sein Geheimnis ist allerdings STATISCH — wer einmal
// da war, hat es für immer, und ein abfotografierter QR-Code wirkt aus der Ferne. Deshalb
// ist er die Abkürzung und nicht der Hauptweg, und deshalb sagt die Bahneinstellung später
// auch dazu, auf welchem Weg eine Verbindung entstanden ist.
//
// WARUM WEB NFC HIER NICHT VORKOMMT: `NDEFReader` gibt es nur in Chrome auf Android — kein
// iPhone, kein Desktop. Ein NFC-Aufkleber, auf dem eine URL steht, wird dagegen von beiden
// Systemen von selbst geöffnet. Diese View braucht deshalb keine NFC-Schnittstelle, nur eine
// Adresse; derselbe Aufkleber funktioniert als QR-Code.
//
// WAS SIE TUT: Den Code auflösen, das Ergebnis für die Erfassung hinterlegen und dorthin
// zurückschicken. Sie schaltet selbst NICHTS scharf — das bleibt beim Schalter in der
// Bahneinstellung, wo auch der Stichtag gesetzt wird.

import { esc, fehlerText } from '../util.js';
import { navigate, currentQuery } from '../router.js';

// Der hinterlegte Nachweis. Kurz gültig und einmal verwendbar: Er soll den Weg vom
// Aufkleber zur Erfassung überbrücken, nicht beim nächsten Spiel noch gelten.
const SCHLUESSEL = 'pins-scorer:erk-tag';
const GILT_MS = 5 * 60 * 1000;

export function merkeTagNachweis(erkennerId, name) {
  try {
    localStorage.setItem(SCHLUESSEL, JSON.stringify({
      erkennerId, name, zeit: Date.now(),
    }));
  } catch (e) { /* privater Modus: dann eben über das Kegelbild */ }
}

// Den hinterlegten Nachweis holen UND verbrauchen. Die Erfassung ruft das beim Öffnen auf.
export function holeTagNachweis() {
  try {
    const roh = localStorage.getItem(SCHLUESSEL);
    if (!roh) return null;
    localStorage.removeItem(SCHLUESSEL);
    const e = JSON.parse(roh);
    if (!e || !e.erkennerId || typeof e.zeit !== 'number') return null;
    return Date.now() - e.zeit <= GILT_MS ? e : null;
  } catch (e) { return null; }
}

export function erkennerTagView() {
  const root = document.createElement('div');
  root.className = 'view view-page';
  root.innerHTML = `
    <header class="page-header">
      <a class="back-btn" href="#/menu" aria-label="Zurück">←</a>
      <h1 class="page-title">Erkenner</h1>
    </header>
    <div class="join-body" id="tag-body"><p class="join-msg">Prüfe den Code …</p></div>`;

  const body = root.querySelector('#tag-body');
  const code = (currentQuery().get('code') || '').trim();

  (async () => {
    if (!code) {
      body.innerHTML = `<p class="join-hint">In dieser Adresse steht kein Code. Ein
        Aufkleber an der Bahn sieht so aus: <code>…#/erkenner?code=ABCD1234</code></p>`;
      return;
    }
    let mod;
    try {
      mod = await import('../backend/erkennung.js');
    } catch (e) {
      body.innerHTML = '<p class="join-hint">Offline — für den Erkenner braucht es eine Verbindung.</p>';
      return;
    }
    let e;
    try {
      e = await mod.erkennerPerTag(code);
    } catch (err) {
      // Die Ursache ZEIGEN, nicht verdecken: Hinter einem Fehlschlag stecken drei ganz
      // verschiedene Dinge — nicht angemeldet, von der Datenbank abgelehnt, oder die RPC
      // ist noch nicht eingespielt. Eine pauschale Meldung schickt den Suchenden in zwei
      // von drei Fällen in die falsche Richtung (dieselbe Begründung wie bei `fehlerText`).
      body.innerHTML = `<p class="join-hint">Der Code konnte nicht geprüft werden:
        ${esc(fehlerText(err))}</p>
        <p class="join-hint">Angemeldet? <a class="anl-inline-link" href="#/spieler">Zum Konto →</a></p>`;
      return;
    }
    if (!e) {
      body.innerHTML = `<p class="join-hint">Zu diesem Code gehört kein aktiver Erkenner.
        Vielleicht wurde er ersetzt — dann klebt an der Bahn ein alter Aufkleber.</p>`;
      return;
    }

    merkeTagNachweis(e.id, e.name);
    const wo = e.bahnen && e.bahnen.length ? `Bahn ${e.bahnen.join(', ')}` : 'alle Bahnen';
    body.innerHTML = `
      <p class="join-msg">✓ <strong>${esc(e.name)}</strong> erkannt (${esc(wo)}).</p>
      <p class="join-hint">Der Nachweis gilt fünf Minuten. Öffne jetzt die Erfassung deines
        Spiels — in der Bahneinstellung ist der Erkenner dann verbunden, und du kannst die
        Erkennung starten.</p>
      <button type="button" id="tag-weiter" class="erf-btn done join-go">Zur Erfassung</button>
      <a class="acc-link" href="#/menu">Zum Menü</a>`;
    body.querySelector('#tag-weiter').addEventListener('click', () => navigate('/spiel-laufend'));
  })();

  return root;
}
