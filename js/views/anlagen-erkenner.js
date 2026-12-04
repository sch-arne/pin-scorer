// Erkenner einer Anlage verwalten — Teil der Anlagen-Ansicht, in einer eigenen Datei.
//
// WARUM ES HIERHER GEHÖRT: Ein fester Erkenner ist Inventar der Anlage, kein Zubehör eines
// Spiels — er hängt dort, auch wenn niemand spielt. Bis hierher entstand er nur im
// SQL-Editor plus `tools/erkenner-eintragen.py`: drei uuids abschreiben, und bei einem
// Zahlendreher sagt die Datenbank am Spieltag nur „row-level security".
//
// DREI DINGE, DIE DIESE SEITE ZEIGEN MUSS, weil sie sonst nirgends zu sehen sind:
//   1. Gibt es für eine Bahn überhaupt ein Gerät? In der Erfassung stand sonst nur
//      „kein Erkenner eingetragen" — ohne zu sagen, ob das heilbar ist.
//   2. LÄUFT es? `erkenner.gesehen_am` schrieb bis zum Trigger in schema.sql niemand.
//   3. Von welchen Bahnen hört man es? Das ist der Test auf den Fehler, der am Spieltag
//      nicht zu finden ist: Steht dort 1,2,3,4, während die Anlage die Bahnen 2–5 hat,
//      zählt das Gerät die Tafeln von links — und JEDE Zuordnung sitzt um eins daneben.
//
// Das Backend wird lazy geladen wie überall: ohne Verbindung bleibt die App benutzbar, nur
// eben ohne Erkenner-Verwaltung.

import { esc, relZeit, fehlerText } from '../util.js';

// `ctx` ist der Zustand der Anlagen-Ansicht ({ body, mod, auth }); `zurueck` bringt uns
// dorthin wieder. Beides wird übergeben, statt anlagen.js zu importieren — sonst
// importierten sich die beiden Dateien gegenseitig.
export async function renderErkenner(ctx, anlage, zurueck) {
  const { body } = ctx;
  body.innerHTML = `
    <h2 class="acc-section">👁 Erkenner — ${esc(anlage.name)}</h2>
    <p class="acc-hint">Geräte, die die Anzeigetafeln dieser Anlage lesen und die Würfe
      mitschreiben. Zugeordnet wird in der App — welcher Spieler, welcher Satz, welcher
      Teilsatz; das Gerät kennt nur Bahn und gefallene Kegel.</p>
    <div id="anl-erk-list"><p class="join-msg">Lade Erkenner …</p></div>
    <button type="button" id="anl-erk-new" class="acc-link">＋ Erkenner</button>
    <button type="button" id="anl-erk-back" class="acc-link">Zurück</button>
    <p id="anl-msg" class="join-msg" role="status"></p>`;

  const host = body.querySelector('#anl-erk-list');
  const msg = body.querySelector('#anl-msg');
  body.querySelector('#anl-erk-back').addEventListener('click', zurueck);

  let erk;
  try {
    erk = await import('../backend/erkennung.js');
  } catch (e) {
    host.innerHTML = '<p class="join-hint">Offline — Erkenner brauchen eine Verbindung.</p>';
    return;
  }

  let bahnen = [];
  try { bahnen = await ctx.mod.listBahnen(anlage.id); } catch (e) { /* ohne Bahnen: „alle" */ }
  const ekt = {
    ...ctx, erk, anlage, bahnen, host, msg, zurueck,
    neuZeichnen: () => renderErkenner(ctx, anlage, zurueck),
  };

  body.querySelector('#anl-erk-new').addEventListener('click', () => renderErkennerNeu(ekt));
  await zeichneListe(ekt);
}

// Die Liste. Der Puls kommt in EINER Abfrage für alle Geräte — nicht je Zeile, sonst wären
// es bei vier Bahnen vier Rundreisen für eine Angabe, die niemand einzeln liest.
async function zeichneListe(ekt) {
  const { erk, anlage, host } = ekt;
  let liste;
  try {
    liste = await erk.erkennerVerwalten(anlage.id);
  } catch (e) {
    host.innerHTML = `<p class="join-hint">Erkenner konnten nicht geladen werden:
      ${esc(fehlerText(e))}</p>`;
    return;
  }
  if (!liste.length) {
    host.innerHTML = `<p class="join-hint">Für diese Anlage ist kein Erkenner eingetragen.
      Mit „＋ Erkenner" entsteht einer samt Kopplungscode für das Gerät an der Bahn.</p>`;
    return;
  }

  let puls = {};
  try { puls = await erk.erkennerPuls(liste.map((e) => e.id)); } catch (e) { /* geht auch ohne */ }

  host.innerHTML = '<ul class="anl-erk-list"></ul>';
  const ul = host.querySelector('ul');
  liste.forEach((e) => ul.appendChild(zeile(ekt, e, puls[e.id])));
}

function zeile(ekt, e, puls) {
  const li = document.createElement('li');
  li.className = 'anl-erk-card' + (e.aktiv ? '' : ' is-off');

  const umfang = e.bahn_nummer != null
    ? `Bahn ${e.bahn_nummer}`
    : (e.bahnen.length ? `Bahn ${e.bahnen.join(', ')}` : 'alle Bahnen der Anlage');

  // Der Zustand in einem Satz. Ein festes Gerät, das schweigt, ist ein Störfall; ein mobiles
  // ist dann meistens eingepackt — deshalb steht die Art als Zeichen davor.
  const gesehen = e.gesehen_am || (puls && puls.gesehenAm) || null;
  const gehoert = puls && puls.bahnen && puls.bahnen.length
    ? ` · hört von Bahn ${puls.bahnen.join(', ')}`
    : '';
  const zustand = gesehen
    ? `🟢 zuletzt ${relZeit(gesehen)}${gehoert}`
    : '⚪ noch kein Wurf eingegangen';

  // Der Hinweis, um den es eigentlich geht: Hört das Gerät von Bahnen, die es auf dieser
  // Anlage nicht gibt, liest es die Tafelnummern nicht, sondern zählt die Tafeln von links.
  const echte = new Set(ekt.bahnen.map((b) => parseInt(b.nummer, 10)).filter(Number.isInteger));
  const fremd = (puls && puls.bahnen ? puls.bahnen : []).filter((n) => !echte.has(n));
  const warnung = fremd.length && echte.size
    ? `<p class="anl-erk-warn">⚠ Dieses Gerät meldet Bahn ${fremd.join(', ')} — die gibt es
         hier nicht. Dann zählt es die Tafeln von links, statt ihre Nummern zu lesen: Bitte
         unter „Bearbeiten" die Bahnzuordnung setzen, sonst sitzt jede Zuordnung daneben.</p>`
    : '';

  li.innerHTML = `
    <div class="anl-erk-main">
      <span class="anl-erk-name">${e.art === 'mobil' ? '📱' : '🎥'} ${esc(e.name)}</span>
      <span class="anl-meta">${esc(umfang)}${e.aktiv ? '' : ' · abgeschaltet'}</span>
      <span class="anl-meta">${zustand}</span>
    </div>
    ${warnung}
    <div class="anl-actions">
      <button type="button" class="acc-link" data-act="bearbeiten">Bearbeiten</button>
      <button type="button" class="acc-link" data-act="code">Kopplungscode</button>
      <button type="button" class="acc-link" data-act="aktiv">${e.aktiv ? 'Abschalten' : 'Einschalten'}</button>
      <button type="button" class="acc-link acc-link-danger" data-act="weg">Löschen</button>
    </div>
    <div class="anl-erk-detail" data-detail hidden></div>`;

  const detail = li.querySelector('[data-detail]');
  li.querySelector('[data-act="bearbeiten"]')
    .addEventListener('click', () => bearbeiten(ekt, e, detail));
  li.querySelector('[data-act="code"]')
    .addEventListener('click', () => codes(ekt, e, detail));

  li.querySelector('[data-act="aktiv"]').addEventListener('click', async () => {
    ekt.msg.textContent = 'Speichere …';
    try {
      await ekt.erk.erkennerAendern(e.id, { aktiv: !e.aktiv });
      // Abschalten ist der ECHTE Aus-Schalter: Ohne `aktiv` darf das Gerät nichts mehr
      // einfügen (`erkannter_wurf_insert` in policies.sql), unabhängig davon, ob es noch
      // angemeldet ist. Deshalb steht es hier und nicht nur als Anzeige.
      ekt.msg.textContent = e.aktiv
        ? `„${e.name}" ist abgeschaltet und darf keine Würfe mehr einfügen.`
        : `„${e.name}" ist eingeschaltet.`;
      await zeichneListe(ekt);
    } catch (err) { ekt.msg.textContent = 'Fehlgeschlagen: ' + fehlerText(err); }
  });

  li.querySelector('[data-act="weg"]').addEventListener('click', async () => {
    // Die Rückfrage nennt die FOLGE, nicht nur die Frage: An `erkenner` hängt
    // `erkannter_wurf` mit `on delete cascade`, die Tafelbilder eingeschlossen.
    const sicher = window.confirm(`„${e.name}" löschen?\n\n`
      + 'Damit gehen auch alle erkannten Würfe dieses Geräts samt Tafelbildern weg — auch '
      + 'die aus fertigen Spielen. Die Würfe IM Satz bleiben stehen, nur der Beleg dahinter '
      + 'verschwindet.\n\nWer das Gerät nur stilllegen will, nimmt „Abschalten".');
    if (!sicher) return;
    ekt.msg.textContent = 'Lösche …';
    try {
      await ekt.erk.erkennerLoeschen(e.id);
      ekt.msg.textContent = `„${e.name}" ist gelöscht.`;
      await zeichneListe(ekt);
    } catch (err) { ekt.msg.textContent = 'Löschen fehlgeschlagen: ' + fehlerText(err); }
  });

  return li;
}

// --- Bahnen ankreuzen --------------------------------------------------------
//
// Steht an zwei Stellen (anlegen, bearbeiten) und muss beide Male dasselbe heißen:
// ANGEKREUZT = diese Bahn liest das Gerät. Kein Kreuz = alle Bahnen der Anlage, das ist das
// Verhalten einer Kamera, die alle Tafeln sieht.
function bahnKreuze(bahnen, gewaehlt, praefix) {
  if (!bahnen.length) {
    return `<p class="acc-hint">Für diese Anlage sind noch keine Bahnen angelegt — ohne sie
      gilt „alle Bahnen".</p>`;
  }
  const drin = new Set((gewaehlt || []).map(Number));
  return `<div class="anl-erk-bahnen">${bahnen.map((b) => {
    const n = parseInt(b.nummer, 10);
    return `<label class="anl-erk-bahn"><input type="checkbox" value="${n}"
      data-bahn="${praefix}" ${drin.has(n) ? 'checked' : ''} /> Bahn ${n}</label>`;
  }).join('')}</div>`;
}

const leseKreuze = (wurzel, praefix) => [...wurzel.querySelectorAll(`[data-bahn="${praefix}"]`)]
  .filter((i) => i.checked).map((i) => parseInt(i.value, 10));

// Die Übersetzungstabelle als Text: „1=2, 2=3, 3=4, 4=5". Ein Textfeld und keine Matrix aus
// Auswahlfeldern, weil der Fall selten ist (Tafeln ohne kalibrierte Nummern) und die Matrix
// mehr Erklärung bräuchte als diese eine Zeile.
const zuordnungText = (z) => Object.entries(z || {}).map(([k, v]) => `${k}=${v}`).join(', ');

function leseZuordnung(text) {
  const aus = {};
  String(text || '').split(/[,;\s]+/).filter(Boolean).forEach((paar) => {
    const m = /^(\d{1,2})[=:](\d{1,2})$/.exec(paar.trim());
    if (m) aus[String(parseInt(m[1], 10))] = parseInt(m[2], 10);
  });
  return aus;
}

function bearbeiten(ekt, e, detail) {
  if (!detail.hidden && detail.dataset.modus === 'bearbeiten') { detail.hidden = true; return; }
  detail.dataset.modus = 'bearbeiten';
  detail.hidden = false;
  detail.innerHTML = `
    <label class="acc-label" for="erk-n-${e.id}">Name</label>
    <input id="erk-n-${e.id}" class="join-input acc-text" type="text" value="${esc(e.name)}" />
    <p class="acc-label">Welche Bahnen liest dieses Gerät?</p>
    ${bahnKreuze(ekt.bahnen, e.bahnen, 'edit')}
    <label class="acc-label" for="erk-z-${e.id}">Bahnzuordnung (nur wenn nötig)</label>
    <input id="erk-z-${e.id}" class="join-input acc-text" type="text"
      placeholder="z. B. 1=2, 2=3, 3=4, 4=5" value="${esc(zuordnungText(e.bahn_zuordnung))}" />
    <p class="acc-hint">Nur ausfüllen, wenn das Gerät andere Bahnnummern meldet als die
      echten. Es liest die Nummer von der Anzeigetafel; sind dort keine kalibriert, zählt es
      die Tafeln von links (1, 2, 3, 4). „1=2" heißt: Was es als Bahn 1 meldet, ist Bahn 2.</p>
    <button type="button" class="erf-btn done" data-act="erk-save">Speichern</button>`;

  detail.querySelector('[data-act="erk-save"]').addEventListener('click', async () => {
    ekt.msg.textContent = 'Speichere …';
    try {
      await ekt.erk.erkennerAendern(e.id, {
        name: detail.querySelector(`#erk-n-${e.id}`).value,
        bahnen: leseKreuze(detail, 'edit'),
        bahnZuordnung: leseZuordnung(detail.querySelector(`#erk-z-${e.id}`).value),
      });
      ekt.msg.textContent = 'Gespeichert.';
      await zeichneListe(ekt);
    } catch (err) { ekt.msg.textContent = 'Speichern fehlgeschlagen: ' + fehlerText(err); }
  });
}

// --- Codes -------------------------------------------------------------------

async function codes(ekt, e, detail) {
  if (!detail.hidden && detail.dataset.modus === 'code') { detail.hidden = true; return; }
  detail.dataset.modus = 'code';
  detail.hidden = false;
  detail.innerHTML = '<p class="join-msg">Lade …</p>';

  let stand = null;
  try { stand = await ekt.erk.codeLesen(e.id); } catch (err) { /* kein Stand: dann eben neu */ }
  const offen = !!(stand && stand.kopplungs_code
    && Date.parse(stand.code_gueltig_bis || 0) > Date.now());
  const bis = offen
    ? new Date(stand.code_gueltig_bis).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
    : '';

  detail.innerHTML = `
    ${offen
      ? `<p class="anl-erk-code">${codeLesbar(stand.kopplungs_code)}</p>
         <p class="acc-hint">Gültig bis ${bis}. Am Gerät eintragen — es holt sich damit
           seinen Zugang. Ein Passwort steht hier absichtlich nicht: Es entsteht erst beim
           Einlösen und liegt deshalb nirgends gespeichert.</p>
         ${kopplungsBefehl(ekt, stand.kopplungs_code)}`
      : `<p class="acc-hint">Kein gültiger Code offen. Für ein neues Gerät — oder nach einem
           Tausch — hier einen erzeugen; er gilt 15 Minuten und lässt sich einmal einlösen.</p>`}
    <button type="button" class="acc-link" data-act="code-neu">
      ${offen ? 'Neuen Code erzeugen' : 'Kopplungscode erzeugen'}</button>
    <hr class="anl-erk-hr" />
    <p class="acc-label">Aufkleber an der Bahn (optional)</p>
    <p class="acc-hint">Ein NFC- oder QR-Aufkleber ist die Abkürzung für den Ortsnachweis:
      antippen statt ein Kegelbild stellen. Nützlich, wenn vor dem ersten Wurf gestartet
      werden soll. Der Code bleibt stehen — er klebt dort.</p>
    ${stand && stand.tag_code
      ? `<p class="anl-erk-code anl-erk-code-klein">${codeLesbar(stand.tag_code)}</p>
         <p class="acc-hint">Auf den Aufkleber gehört diese Adresse:<br />
           <code class="anl-erk-url">${esc(tagUrl(stand.tag_code))}</code></p>`
      : ''}
    <button type="button" class="acc-link" data-act="tag-neu">
      ${stand && stand.tag_code ? 'Neuen Aufkleber-Code' : 'Aufkleber-Code erzeugen'}</button>`;

  detail.querySelector('[data-act="code-neu"]').addEventListener('click', async () => {
    ekt.msg.textContent = 'Erzeuge …';
    try {
      await ekt.erk.codeNeu(e.id);
      ekt.msg.textContent = 'Neuer Kopplungscode erzeugt.';
      detail.dataset.modus = '';
      await codes(ekt, e, detail);
    } catch (err) { ekt.msg.textContent = 'Fehlgeschlagen: ' + fehlerText(err); }
  });

  detail.querySelector('[data-act="tag-neu"]').addEventListener('click', async () => {
    // Ein neuer Aufkleber-Code macht den alten Aufkleber wertlos. Das muss VORHER dastehen,
    // sonst klebt an der Bahn ein Zettel, der ins Nichts zeigt.
    if (stand && stand.tag_code
      && !window.confirm('Neuen Aufkleber-Code erzeugen?\n\nDer alte Aufkleber an der Bahn '
        + 'funktioniert danach nicht mehr und muss ersetzt werden.')) return;
    ekt.msg.textContent = 'Erzeuge …';
    try {
      await ekt.erk.tagCodeNeu(e.id);
      ekt.msg.textContent = 'Aufkleber-Code erzeugt.';
      detail.dataset.modus = '';
      await codes(ekt, e, detail);
    } catch (err) { ekt.msg.textContent = 'Fehlgeschlagen: ' + fehlerText(err); }
  });
}

// Der vollständige Aufruf für den Bahnrechner — mit Adresse.
//
// WARUM DIE ADRESSE MITSTEHT und nicht nur „<Code> eintragen": Der Code sagt nicht, zu
// welchem Projekt er gehört, und Test- und Produktionsdatenbank sind zwei verschiedene. Wer
// gegen die Test-DB entwickelt und am Bahnrechner die Produktionsadresse angibt, bekommt
// „der Code gilt nicht" — und sucht den Fehler beim Code. Die Adresse kommt deshalb aus
// derselben Konfiguration, gegen die diese App gerade läuft.
function kopplungsBefehl(ekt, code) {
  const url = (ekt.erk && ekt.erk.SUPABASE_URL) || '';
  const befehl = `python tools/erkenner-koppeln.py ${String(code || '').toUpperCase()}`
    + (url ? ` --url ${url}` : '');
  return `<p class="acc-hint">Am Bahnrechner, im Ordner <code>erkennung/</code>:<br />
      <code class="anl-erk-url">${esc(befehl)}</code><br />
      Auf dem Telefon: in der Kegel_CV-App unter „Koppeln" eingeben.</p>`;
}

// `ABCD-EFGH` statt `ABCDEFGH`: Der Code wird vorgelesen und abgetippt, und in Gruppen
// verliert man dabei die Stelle nicht. Beim Einlösen wird ohnehin wieder normiert (siehe
// `normiere` in functions/erkenner-koppeln/index.ts).
function codeLesbar(code) {
  return esc(String(code || '').toUpperCase().replace(/(.{4})(?=.)/g, '$1-'));
}

// Die Adresse für den Aufkleber. Absichtlich aus der laufenden Seite gebaut und nicht fest
// eingetragen: Auf localhost soll der Testaufkleber auf localhost zeigen.
function tagUrl(code) {
  const basis = location.origin + location.pathname.replace(/[^/]*$/, '');
  return `${basis}#/erkenner?code=${code}`;
}

// --- Anlegen -----------------------------------------------------------------

function renderErkennerNeu(ekt) {
  const { body } = ekt;
  body.innerHTML = `
    <h2 class="acc-section">Neuer Erkenner — ${esc(ekt.anlage.name)}</h2>
    <label class="acc-label" for="erk-neu-name">Name</label>
    <input id="erk-neu-name" class="join-input acc-text" type="text"
      placeholder="z. B. Bahn-Rechner" value="Bahn-Rechner" />
    <p class="acc-label">Welche Bahnen liest dieses Gerät?</p>
    ${bahnKreuze(ekt.bahnen, ekt.bahnen.map((b) => parseInt(b.nummer, 10)), 'neu')}
    <p class="acc-hint">Eine Kamera, die alle Tafeln sieht, liest alle Bahnen — dann alle
      ankreuzen. Ein Gerät vor genau einer Tafel bekommt genau ein Kreuz; bei ihm ist die
      gemeldete Tafelnummer dann unerheblich.</p>
    <label class="acc-label" for="erk-neu-z">Bahnzuordnung (nur wenn nötig)</label>
    <input id="erk-neu-z" class="join-input acc-text" type="text"
      placeholder="z. B. 1=2, 2=3, 3=4, 4=5" />
    <p class="acc-hint">Leer lassen und später prüfen: Die Liste zeigt, von welchen Bahnen
      das Gerät tatsächlich meldet. Erst wenn dort Nummern stehen, die es hier nicht gibt,
      wird die Zuordnung gebraucht.</p>
    <button type="button" id="erk-neu-save" class="erf-btn done join-go">Anlegen</button>
    <button type="button" id="erk-neu-cancel" class="acc-link">Abbrechen</button>
    <p id="anl-msg" class="join-msg" role="status"></p>`;

  const msg = body.querySelector('#anl-msg');
  body.querySelector('#erk-neu-cancel').addEventListener('click', ekt.neuZeichnen);
  body.querySelector('#erk-neu-save').addEventListener('click', async () => {
    const name = body.querySelector('#erk-neu-name').value.trim();
    if (!name) { msg.textContent = 'Bitte einen Namen eingeben.'; return; }
    const bahnen = leseKreuze(body, 'neu');
    if (ekt.bahnen.length && !bahnen.length) {
      msg.textContent = 'Bitte mindestens eine Bahn ankreuzen.';
      return;
    }
    const btn = body.querySelector('#erk-neu-save');
    btn.disabled = true;
    msg.textContent = 'Lege an — dabei entsteht auch ein eigener Login für das Gerät …';
    try {
      const neu = await ekt.erk.erkennerAnlegen({
        anlageId: ekt.anlage.id,
        name,
        art: 'fest',
        bahnen,
        bahnZuordnung: leseZuordnung(body.querySelector('#erk-neu-z').value),
      });
      zeigeNeuenCode(ekt, neu);
    } catch (err) {
      btn.disabled = false;
      msg.textContent = 'Anlegen fehlgeschlagen: ' + fehlerText(err);
    }
  });
}

// Der Code direkt nach dem Anlegen, groß und allein auf der Seite.
//
// Als eigener Schritt und nicht als Zeile in der Liste: Er gilt 15 Minuten, und wer ihn
// jetzt nicht notiert oder eintippt, muss einen neuen erzeugen. Das soll man merken.
function zeigeNeuenCode(ekt, neu) {
  const { body } = ekt;
  body.innerHTML = `
    <h2 class="acc-section">👁 ${esc((neu && neu.name) || 'Erkenner')} ist eingetragen</h2>
    ${neu && neu.code
      ? `<p class="acc-hint">Diesen Code am Gerät an der Bahn eintragen. Er gilt 15 Minuten
           und lässt sich genau einmal einlösen — danach hat das Gerät seinen eigenen Zugang.</p>
         <p class="anl-erk-code">${codeLesbar(neu.code)}</p>
         ${kopplungsBefehl(ekt, neu.code)}`
      : `<p class="join-hint">Der Erkenner steht in der Liste, aber der Kopplungscode konnte
           nicht erzeugt werden. Unter „Kopplungscode" lässt sich einer nachholen.</p>`}
    <button type="button" id="erk-fertig" class="erf-btn done join-go">Fertig</button>`;
  body.querySelector('#erk-fertig').addEventListener('click', ekt.neuZeichnen);
}
