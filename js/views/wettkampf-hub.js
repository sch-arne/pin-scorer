// Wettkampf-Hub — Übersicht eines Wettkampfs: die (aus dem Setup erzeugten) Durchgänge
// erfassen, die Aufstellung (Spielernamen je Mannschaft) füllen und die zusammengeführte
// Rangliste (Einzel + Mannschaft) sehen.

import { navigate, UNMOUNT_EVENT } from '../router.js';
import {
  getActiveWettkampf, getWettkampf, getWettkampfGames, saveWettkampf,
  getGame, saveGame, saveErfassung, setActiveGame, deleteGame, setActiveWettkampf, deleteWettkampf,
  getErkVerbindungen,
} from '../store.js';
import { computeWettkampfStats, durchgangStatusList, wettkampfBaseStatus } from '../logic/wettkampf.js';
import { computeWertung, assignEwp } from '../logic/wettkampf-wertung.js';
import { buildSportwinnerPush } from '../logic/sportwinner-ergebnis.js';
import { adoptAufstellung } from '../logic/sportwinner-konflikte.js';
import { istWebImport, bloeckeNachBahn } from '../logic/sw-web-import.js';
import { createKonfliktPanel } from './sportwinner-konflikt-panel.js';
import {
  getBruecke, pushErgebnis, holeStatus, holeSportwinnerLive, brueckeStatusInfo, brueckePushText,
} from '../backend/sw-bruecke.js';
import { lanePlan } from '../logic/bahnwechsel.js';
import { MODUS, modusFuerBahn } from '../logic/erkennung-strom.js';
import { erkennerFuerBahn } from '../logic/erkennung-zuordnung.js';
import { verbindungGilt } from '../logic/erkenner-freigabe.js';
import { wettkampfLoeschen } from './loeschen.js';
import { loeschart, VERBERGEN, NUR_HIER } from '../logic/loeschen.js';
import { teamUebersichtSection } from './wettkampf-teams.js';
import { oeffneGrafikMenue } from './grafik-panel.js';
import { mannschaftAuswertungSection, leererAuswertungFilter } from './wettkampf-auswertung.js';
import {
  buildMannschaftProtokollHTML, buildMannschaftCSV, mannschaftCsvDateiname, mannschaftExportInfo,
} from '../logic/mannschaft-export.js';
import { printProtokollHTML } from '../logic/wurfprotokoll.js';
import { downloadCSV } from '../logic/wurf-csv.js';
import { istLizenzWettkampf, mergeSpielerNamen } from '../logic/spieler-identitaet.js';
import { esc, fehlerText, relZeit } from '../util.js';
import { revealCodeHtml, wireRevealCodes } from '../reveal-code.js';

const STATUS_LBL = { vorbereitung: 'Vorbereitung', laufend: 'Läuft', offen: 'Offen', fertig: 'Fertig' };
const STATUS_CTA = { fertig: 'Ansehen', laufend: 'Fortsetzen', vorbereitung: 'Erfassen', offen: 'Erfassen' };

export function wettkampfHubView() {
  const root = document.createElement('div');
  root.className = 'view view-page';

  // Desktop-PC (breiter Bildschirm) → Kontrollzentrum-Layout automatisch. Passt sich bei
  // Größenänderung live an (Listener unten, Aufräumen in teardown()). Passt zum CSS-Breakpoint.
  const kzMedia = window.matchMedia('(min-width: 900px)');
  const istDesktop = () => kzMedia.matches;

  // ── Mehrgeräte-Sync ──────────────────────────────────────────────────────────
  let syncMod = null;      // lazy geladenes backend/sync.js
  let unsub = null;        // Realtime abmelden
  let reloadTimer = null;  // entprellt das Neuladen bei Remote-Änderungen
  let subscribedIds = '';  // Signatur der aktuell abonnierten Durchgang-Remote-IDs
  let syncMsg = '';        // Statuszeile der Mehrgeräte-Sektion
  let zpollTimer = null;   // Zuschauer-Polling-Intervall (nur-lesen)
  let zpollSig = '';       // letzter Snapshot-Fingerabdruck (Flicker/Scroll-Reset vermeiden)
  let meKonto = null;      // eigener Account (auth.uid()) — fuer die "Das bin ich"-Markierung

  // ── Erkennung: Kamera der Anlage, quer über alle Durchgänge ─────────────────
  // Der Hub ist die einzige Stelle, die den Wettkampf als Ganzes sieht. Die Erfassung zeigt
  // immer nur IHREN Durchgang — wer wissen will, ob die Kamera überhaupt lebt und ob gerade
  // mitgeschrieben wird, müsste sonst jeden Durchgang einzeln öffnen.
  let erkMod = null;       // lazy geladenes backend/erkennung.js
  let erkListe = [];       // Erkenner dieser Anlage
  let erkPuls = {};        // Lebenszeichen je Erkenner-id
  let erkMsg = '';         // Statuszeile der Erkennungs-Sektion
  let erkFuerAnlage = '';  // Anlage, für die zuletzt geladen wurde (einmal je Anlage)

  // ── Hauptbereich: Durchgänge ODER Mannschafts-Auswertung ────────────────────
  // Unter der Mannschafts-Übersicht schaltet eine Leiste zwischen den Durchgängen (Erfassen)
  // und der Auswertung (Statistik / Wurf-Bild) um — beides zugleich würde die Seite unnötig
  // lang machen. Start ist immer 'durchgaenge': das ist die Arbeitsansicht.
  // Reiner Anzeige-Zustand (Ansicht + die drei Filter), nicht gespeichert und nicht gesynct —
  // jedes Gerät wählt für sich. Ein Klick setzt den Wert und rendert neu.
  let hubAnsicht = 'durchgaenge';           // 'durchgaenge' | 'statistik' | 'wurfbild'
  let auswertungFilter = leererAuswertungFilter(); // { bahn, satz, teil, bild }

  // Wettkampf + Spiele des letzten Renders — Quelle für die Ergebnis-Grafik (🖼 im Kopf).
  let aktuelleDaten = null;

  // ── Anlage nachtragen ────────────────────────────────────────────────────────
  // Ein Wettkampf ohne Anlage bleibt lokal. Zum Teilen (Mehrgeräte, OBS-Overlay) braucht er
  // eine — die wird hier nachgetragen. Die Liste wird lazy geladen (Konto nötig); offline
  // bleibt sie leer und die Sektion sagt das.
  let anlagenListe = [];
  let anlagenGeladen = false;
  let anlageMsg = '';

  // ── Sportwinner-Rückschreiben (nur Vereins-PC) ───────────────────────────────
  // Ist der Wettkampf aus Sportwinner importiert UND wurde die App von der Brücke mit
  // `?push=…` geöffnet, rechnet der Hub die Ergebnisse (Volle/Abräumen/Fehler je Slot/Bahn)
  // und schickt sie an die lokale Brücke, die sie per DLL nach Sportwinner schreibt.
  let pushTimer = null;
  let lastPushJson = '';   // zuletzt gesendeter Auftrag — verhindert redundante Übertragungen
  let statusTimer = null;  // pollt den echten Schnittstellen-Status der Brücke
  // Zuletzt bekannter Brücken-Status als View-State — ein Re-Render (z. B. Realtime-Update)
  // behält so den Status und überschreibt eine frische Push-Bestätigung nicht mit „Prüfe …".
  let swBadge = { state: 'checking', label: 'Prüfe …' };
  let swMsg = 'Status wird geprüft …';

  // ── Sportwinner-Konflikte (Sportwinner ⇄ App) ────────────────────────────────
  // Die App pollt den Sportwinner-Live-Stand; der gemeinsame Controller zeigt Abweichungen
  // (Ergebnisse/Aufstellung) und wickelt die Entscheidungen ab. Offene Ergebnis-Konflikte
  // frieren ihre Zelle im Rückschreiben ein (activeKeys -> excludeKeys), damit die Brücke den
  // Sportwinner-Eintrag nicht überschreibt, bevor der Nutzer entschieden hat.
  let swLiveTimer = null;
  const konfliktPanel = createKonfliktPanel(() => root.querySelector('[data-sw-konflikte]'), {
    getData: () => {
      const w = getWettkampf(getActiveWettkampf());
      return { wettkampf: w, games: w ? getWettkampfGames(w.id) : [] };
    },
    onAdoptErgebnis: (k, block) => {
      const game = getGame(k.gameId);
      if (!game) return;
      const erfassung = game.erfassung && Array.isArray(game.erfassung.bloecke)
        ? game.erfassung : { bloecke: (game.config.spielerListe || []).map(() => []) };
      if (!Array.isArray(erfassung.bloecke[k.spielerIdx])) erfassung.bloecke[k.spielerIdx] = [];
      erfassung.bloecke[k.spielerIdx][k.satz] = block;
      saveErfassung(k.gameId, erfassung);
      // Auf andere Geräte spiegeln (best effort; der Vereins-PC ist ohnehin die Quelle für SW).
      const sid = game.spielerOwners && game.spielerOwners[k.spielerIdx] && game.spielerOwners[k.spielerIdx].id;
      if (game.remoteId && syncMod && sid) syncMod.pushBlock(game.remoteId, sid, k.satz, block).catch(() => {});
    },
    onKeepErgebnis: () => {
      // App behalten -> Zelle ist nicht mehr gefroren -> Push schreibt sie nach Sportwinner.
      const w = getWettkampf(getActiveWettkampf());
      if (w) pushToBruecke(w, getWettkampfGames(w.id));
    },
    onAdoptAufstellung: (k) => {
      const w = getWettkampf(getActiveWettkampf());
      const game = getGame(k.gameId);
      if (!w || !game) return;
      const { wettkampf: w2, game: g2 } = adoptAufstellung(w, game, k);
      saveWettkampf(w2);
      saveGame(g2);
      // Die Übernahme ändert BEIDES: den Spielernamen im Durchgang (spiel.config) UND
      // Pass/extId in der Sportwinner-Zuordnung des Wettkampfs (wettkampf.config.sportwinner).
      // Beide müssen zum Server — sonst überschreibt der Realtime-Reload (pullWettkampf) die
      // Übernahme mit den alten Pässen aus config_json und die Abweichung taucht wieder auf.
      if (g2.remoteId && syncMod) {
        syncMod.pushConfig(g2.remoteId, g2.config, { namenBehalten: namenStehenFest(g2) })
          .catch(() => {});
      }
      pushWettkampfConfigNow(w2);
      render();
    },
    onKeepAufstellung: () => { render(); },
  });

  async function pollKonflikte() {
    if (!getBruecke()) return;
    const w = getWettkampf(getActiveWettkampf());
    if (!w || !w.sportwinner) return;
    const live = await holeSportwinnerLive();
    if (live) konfliktPanel.update(live);
  }

  // Status-Badge + Hinweis-Zeile aus dem View-State ins DOM malen (nach jedem Render).
  function paintSw() {
    const badge = root.querySelector('[data-bruecke-status]');
    if (badge) { badge.textContent = swBadge.label; badge.className = 'sw-status is-' + swBadge.state; }
    const msg = root.querySelector('[data-bruecke-msg]');
    if (msg) msg.textContent = swMsg;
  }

  // Live-Status der Brücke abfragen. So sieht man in der App, ob die Sportwinner-Schnittstelle
  // wirklich offen ist (SpielCount>0) — statt pauschal „aktiv". Badge immer aktualisieren; die
  // Hinweis-Zeile nur, wenn gerade keine frische Push-Bestätigung stehen soll.
  async function pollBrueckeStatus({ msgToo = true } = {}) {
    if (!getBruecke()) return;
    const info = brueckeStatusInfo(await holeStatus());
    swBadge = { state: info.state, label: info.label };
    if (msgToo) swMsg = info.hint;
    paintSw();
  }

  function setSyncMsg(m) {
    syncMsg = m || '';
    const el = root.querySelector('[data-sync-msg]');
    if (el) el.textContent = syncMsg;
  }

  // ── Erkennung: laden, lesen, schalten ───────────────────────────────────────

  // Einmal je Anlage nachsehen, welche Kameras es gibt und wann sie zuletzt etwas gemeldet
  // haben. Scheitert es (offline, keine Rechte), bleibt die Sektion einfach leer — sie ist
  // eine Auskunft, kein Arbeitsschritt, und darf den Hub nicht aufhalten.
  async function ladeErkennung(anlageId) {
    if (!anlageId || erkFuerAnlage === anlageId) return;
    erkFuerAnlage = anlageId;
    try {
      if (!erkMod) erkMod = await import('../backend/erkennung.js');
      erkListe = await erkMod.erkennerFuerAnlage(anlageId);
      if (erkListe.length) {
        erkPuls = (await erkMod.erkennerPuls(erkListe.map((e) => e.id))) || {};
      }
      render();
    } catch (e) {
      erkListe = [];
    }
  }

  // Welche Durchgänge der Schalter im Hub anfasst: der aktuelle und alle laufenden.
  //
  // NICHT die späteren. Der Stichtag hängt am Einschalten („ab jetzt zählt, was
  // aufgezeichnet wird"), und ein Durchgang, der erst in einer Stunde gespielt wird, bekäme
  // hier einen Stichtag von jetzt — er liefe dann vom Anspiel an mit und nähme die
  // Einspielwürfe mit. Eingeschaltet wird, was gespielt wird.
  function erkDurchgaenge(wettkampf, games) {
    const aktiv = new Set(['laufend', 'vorbereitung']);
    const byId = {};
    games.forEach((g) => { byId[g.id] = g; });
    return durchgangStatusList(wettkampf, games)
      .filter((d) => aktiv.has(d.status) && byId[d.gameId])
      .map((d) => ({ nr: d.nr, game: byId[d.gameId] }));
  }

  // Uhrzeit eines Nachweises, kurz. Dieselbe Form wie in der Erfassung (`erkUhr`).
  function erkZeit(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? '—' : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }

  // Die Bahnen eines Durchgangs, die dieser Erkenner liest.
  function erkBahnenVon(game, erkenner) {
    const bahnen = (game.config && game.config.bahnListe) || [];
    return bahnen.filter((b) => {
      const f = erkennerFuerBahn(erkListe, b);
      return f && f.id === erkenner.id;
    });
  }

  // Schreibt den Schalter in die Durchgänge. `saveErfassung` und nicht der Sync-Weg: Modus
  // und Stichtag gehören dem GERÄT (siehe `persistLocalOnly` in der Erfassung) und haben in
  // der geteilten Fassung nichts zu suchen.
  function erkSchalte(wettkampf, games, erkennerId, modus) {
    const e = erkListe.find((x) => x.id === erkennerId);
    if (!e) return;
    const jetzt = new Date().toISOString();
    let betroffen = 0;
    erkDurchgaenge(wettkampf, games).forEach(({ game: g }) => {
      const erf = g.erfassung || {};
      if (!erf.erkModus || typeof erf.erkModus !== 'object') erf.erkModus = {};
      if (!erf.erkAb || typeof erf.erkAb !== 'object') erf.erkAb = {};
      const bahnen = erkBahnenVon(g, e);
      if (!bahnen.length) return;
      bahnen.forEach((b) => {
        erf.erkModus[String(b)] = modus;
        // Einschalten setzt den Stichtag neu — genau wie an der Bahn. Ausschalten rührt ihn
        // nicht an: Wer wieder einschaltet, soll einen frischen bekommen, keinen alten.
        if (modus !== MODUS.AUS) erf.erkAb[String(b)] = jetzt;
      });
      saveErfassung(g.id, erf);
      betroffen += 1;
    });
    erkMsg = betroffen
      ? (modus === MODUS.AUS
        ? `Erkennung aus (${betroffen} ${betroffen === 1 ? 'Durchgang' : 'Durchgänge'})`
        : `Erkennung an — gezählt wird, was ab jetzt aufgezeichnet wird (${betroffen} ${betroffen === 1 ? 'Durchgang' : 'Durchgänge'})`)
      : 'Kein Durchgang, auf den der Schalter wirkt';
    render();
  }

  // Die Sektion im Hub: lebt die Kamera, steht der Nachweis, schreibt sie gerade mit?
  function erkennungSection(wettkampf, games) {
    if (!wettkampf.anlageId || !erkListe.length) return '';
    const gespeicherte = getErkVerbindungen();
    const dg = erkDurchgaenge(wettkampf, games);
    const karten = erkListe.map((e) => {
      const gesehen = e.gesehen_am || (erkPuls[e.id] || {}).gesehenAm || null;
      const puls = gesehen
        ? `<span class="erf-erk-puls is-on">🟢 zuletzt ${esc(relZeit(gesehen))}</span>`
        : '<span class="erf-erk-puls">⚪ noch kein Wurf</span>';

      // Verbunden gilt, wenn der geräteweite Nachweis trägt ODER ein Durchgang seinen
      // eigenen hat (so fängt die Sektion auch Durchgänge von vor dieser Änderung ein).
      const v = gespeicherte[e.id];
      const weit = verbindungGilt(v, { wettkampfId: wettkampf.id });
      let anBahnen = 0;
      let gesamtBahnen = 0;
      const laufen = [];
      dg.forEach(({ nr, game: g }) => {
        const erf = g.erfassung || {};
        const eigen = !!((erf.erkVerbindung || {})[e.id]);
        const bahnen = erkBahnenVon(g, e);
        let anHier = 0;
        bahnen.forEach((b) => {
          gesamtBahnen += 1;
          const abgelegt = (erf.erkModus || {})[String(b)];
          const m = modusFuerBahn({
            erkenner: e,
            verbunden: weit || eigen,
            // Dieselbe Vorgabe wie in der Erfassung (`erkVerbindungErben`): Ein GEERBTER
            // Nachweis -- der Durchgang hat noch keinen eigenen -- faengt ausgeschaltet an.
            // Ohne diese Zeile meldete der Hub am 04.12.2026 "schreibt mit" fuer einen
            // Durchgang, der beim Oeffnen sofort auf Aus sprang.
            gespeichert: abgelegt == null && !eigen ? MODUS.AUS : abgelegt,
          });
          if (m !== MODUS.AUS) { anBahnen += 1; anHier += 1; }
        });
        if (anHier) laufen.push(`Durchgang ${nr} (${anHier} ${anHier === 1 ? 'Bahn' : 'Bahnen'})`);
      });
      const verbunden = weit
        || dg.some(({ game: g }) => ((g.erfassung || {}).erkVerbindung || {})[e.id]);

      const stand = !verbunden
        ? '<p class="field-hint">Nicht verbunden. Der Ortsnachweis wird einmal an der Bahn geführt — im Durchgang unter ⚙ an der Bahn. Danach gilt er hier für alle weiteren Durchgänge dieses Wettkampfs.</p>'
        : (anBahnen
          ? `<p class="field-hint">✍️ Schreibt gerade mit: ${esc(laufen.join(' · '))}.</p>`
          : `<p class="field-hint">Verbunden${weit && v ? ` (nachgewiesen an Bahn ${esc(String(v.bahn))} um ${esc(erkZeit(v.zeit))})` : ''}, aber ausgeschaltet — es geht nichts in den Satz.</p>`);

      const schalter = verbunden ? `
        <div class="erf-erk-switch" role="group" aria-label="Erkennung ${esc(e.name || 'Kamera')}">
          <button type="button" class="erf-btn${anBahnen ? '' : ' is-on'}"
            data-erk-schalt="aus" data-erk-id="${esc(e.id)}">Aus</button>
          <button type="button" class="erf-btn${anBahnen ? ' is-on' : ''}"
            data-erk-schalt="automatik" data-erk-id="${esc(e.id)}">Automatik</button>
        </div>
        <p class="field-hint">Der Schalter gilt für den aktuellen und alle laufenden Durchgänge auf DIESEM Gerät${gesamtBahnen ? '' : ' — gerade ist keiner dabei'}. Einschalten setzt den Stichtag auf jetzt: Was vorher aufgezeichnet wurde (Einspielwürfe), bleibt draußen.</p>` : '';

      return `
        <div class="erf-erk-head">
          <span class="erf-erk-title">👁 ${esc(e.name || 'Kamera')}</span>
          ${puls}
        </div>
        ${stand}
        ${schalter}`;
    }).join('');

    return `
      <section class="field">
        <label class="field-label">Erkennung</label>
        ${karten}
        <p class="join-msg" data-erk-msg role="status">${esc(erkMsg || '')}</p>
      </section>`;
  }

  function pushToBruecke(wettkampf, games) {
    if (!wettkampf || !wettkampf.sportwinner || !getBruecke()) return;
    // Offene Ergebnis-Konflikte einfrieren: diese Zellen NICHT nach Sportwinner schreiben,
    // bis der Nutzer entschieden hat (sonst überschriebe die Brücke den Sportwinner-Eintrag).
    const payload = buildSportwinnerPush(wettkampf, games, { excludeKeys: konfliktPanel.activeKeys() });
    if (!payload || !payload.updates.length) return;
    const json = JSON.stringify(payload);
    if (json === lastPushJson) return; // nichts Neues
    clearTimeout(pushTimer);
    pushTimer = setTimeout(async () => {
      const res = await pushErgebnis(payload);
      if (res) lastPushJson = json;
      swMsg = res ? brueckePushText(res) : 'Brücke nicht erreichbar — läuft die Brücke auf diesem PC?';
      paintSw();
      pollBrueckeStatus({ msgToo: false }); // Badge frisch ziehen, Bestätigung stehen lassen
    }, 600);
  }

  // Wettkampf-Status an die Durchgänge angleichen (Sicherheitsnetz, u. a. wenn ein beigetretenes
  // Gerät den letzten Durchgang beendet hat): sind alle Durchgänge beendet, gilt auch der
  // Wettkampf als beendet — sonst wieder 'laufend'. Lokal spiegeln und als Ersteller zum Server
  // pushen (pushWettkampfStatus ist laut RLS Ersteller-only; auf anderen Geräten still no-op,
  // der lokale Status stimmt dann trotzdem für die Anzeige).
  function reconcileWettkampfStatus(wettkampf, games) {
    const alleFertig = wettkampfBaseStatus(wettkampf, games) === 'beendet';
    let next = null;
    if (alleFertig && wettkampf.status !== 'beendet') next = 'beendet';
    else if (!alleFertig && wettkampf.status === 'beendet') next = 'laufend';
    if (!next) return;
    wettkampf.status = next;
    saveWettkampf(wettkampf);
    if (wettkampf.remoteId && syncMod) syncMod.pushWettkampfStatus(wettkampf.remoteId, next).catch(() => {});
  }

  function render() {
    const wettkampf = getWettkampf(getActiveWettkampf());
    if (!wettkampf) {
      root.innerHTML = `
        <header class="page-header">
          <a class="back-btn" href="#/neues-spiel" aria-label="Zurück">←</a>
          <h1 class="page-title">Kein Wettkampf</h1>
        </header>
        <div class="placeholder"><p class="placeholder-text">Kein aktiver Wettkampf gefunden.</p></div>`;
      return;
    }
    const games = getWettkampfGames(wettkampf.id);
    // Stand des letzten Renders für die Ergebnis-Grafik festhalten. NICHT im Panel selbst
    // neu aus dem Speicher lesen: im Zuschauer-Modus kommen Wettkampf und Spiele aus dem
    // Poll-Schnappschuss, der lokale Speicher ist dort leer.
    aktuelleDaten = { wettkampf, games };
    const stats = computeWettkampfStats(wettkampf, games);
    const wertung = computeWertung(wettkampf, stats, games); // Spielpunkte (Duell/EWP) oder null
    // Einzelwertungspunkte für die Aufstellung immer bereitstellen — computeWertung vergibt sie
    // nur bei aktiver Duell/EWP-Wertung, hier zeigen wir sie unabhängig von der Punktvergabe.
    // Für die Anzeige skaliert der Beste auf die volle Feldgröße (Spieler je Mannschaft × Anzahl
    // Mannschaften), nicht nur auf die Zahl der aktuell Spielenden.
    const feldGroesse = (wettkampf.spielerJeMannschaft || 0) * (wettkampf.mannschaften || []).length;
    assignEwp(stats.einzel, (wettkampf.mannschaften || [])[0]?.id,
      wettkampf.wertung?.ewp?.minHolz ?? 1, feldGroesse);
    // Desktop-PC → Kontrollzentrum: breites, mehrspaltiges Layout. Auf schmalen Schirmen
    // (Handy/Tablet hochkant) bleibt der Hub mobil-first — automatisch per Bildschirmbreite.
    const kz = istDesktop();
    // Zuschauer-Modus: der Wettkampf wurde per Zuschauer-Code geöffnet (sync.zuschauerWettkampf).
    // Alles wird live gezeigt, aber keine Bearbeitung (kein Teilen, kein Durchgang +/−, keine
    // Aufstellungs-/Logo-Änderung); Durchgänge öffnen read-only. Aktualisiert per Polling.
    const zuschauer = !!wettkampf.zuschauer;
    if (!zuschauer) reconcileWettkampfStatus(wettkampf, games);
    root.classList.toggle('view-kontrollzentrum', kz);
    root.classList.toggle('is-zuschauer', zuschauer);
    root.innerHTML = template(wettkampf, games, stats, wertung, syncMsg, kz, zuschauer,
      ichSlotOf(wettkampf, games), { ...auswertungFilter, tab: hubAnsicht },
      { anlagen: anlagenListe, msg: anlageMsg }, meKonto,
      zuschauer ? '' : erkennungSection(wettkampf, games));
    wire(wettkampf, games, zuschauer);
    // Fehlt die Anlage, brauchen wir die Auswahlliste — einmalig nachladen.
    if (!zuschauer && !wettkampf.anlageId) ladeAnlagen();
    // Die Kameras der Anlage einmal nachsehen (Name, Lebenszeichen) — zeichnet neu, wenn da.
    if (!zuschauer && wettkampf.anlageId) ladeErkennung(wettkampf.anlageId);
    paintSw(); // gehaltenen Brücken-Status ins frisch gerenderte DOM malen
    konfliktPanel.paint(); // offene Konflikte ins frisch gerenderte DOM malen
    if (!zuschauer) pushToBruecke(wettkampf, games);
    scheduleFit(); // Zahlen in den Ergebnistabellen an ihre Spaltenbreite anpassen
  }

  // Zahlen in den Ergebnistabellen, die für ihre (fixe) Spaltenbreite zu breit sind, kleiner
  // setzen statt sie mit „…" abzuschneiden. Läuft nach jedem Render und bei Größenänderung —
  // gemessen wird erst im nächsten Frame, wenn die Tabelle im DOM hängt und ihre Breite kennt.
  let fitRaf = 0;
  function scheduleFit() {
    cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(fitTableNumbers);
  }
  function fitTableNumbers() {
    root.querySelectorAll('.wk-tbl td, .wk-tbl th').forEach((cell) => {
      cell.style.fontSize = ''; // erst zurücksetzen (Neu-Messung bei Resize)
      if (cell.querySelector('input, select')) return; // Eingabefelder nicht verkleinern
      const base = parseFloat(getComputedStyle(cell).fontSize);
      if (!base) return;
      let size = base;
      // Nur eine SANFTE Anpassung (bis 85 %) als Sicherheitsnetz für ungewöhnlich lange Werte —
      // die eigentliche Lesbarkeit sichert die Mindest-Spaltenbreite (min-width der Tabelle, siehe
      // ergebnisTabelle): reicht der Platz nicht, werden die Spalten breiter und die Tabelle scrollt,
      // statt die Zahlen klein zu schrumpfen.
      while (cell.scrollWidth > cell.clientWidth + 1 && size > base * 0.85) {
        size -= 0.5;
        cell.style.fontSize = `${size}px`;
      }
    });
  }

  // ── „Das bin ich" ───────────────────────────────────────────────────────────
  // Welcher Wettkampf-Slot ("<mannschaftId>|<teamPos>") ist als eigener markiert?
  // Zwei Quellen, beide gleichwertig:
  //   * wettkampf.ichSlot — rein lokal, beim Sportwinner-Import aus der eigenen LizenzID erkannt,
  //   * spiel_spieler.profil_id — serverseitig, gilt GERÄTEÜBERGREIFEND und ist der Weg, über
  //     den sich ein Mitspieler selbst markiert, der den Wettkampf nur per Code betreten hat.
  function ichSlotOf(wettkampf, games) {
    if (wettkampf && wettkampf.ichSlot) return wettkampf.ichSlot;
    if (!meKonto) return null;
    for (const g of games || []) {
      const owners = g.spielerOwners || {};
      for (const pos of Object.keys(owners)) {
        if (!owners[pos] || owners[pos].profil !== meKonto) continue;
        const sp = (g.config?.spielerListe || [])[pos];
        if (sp && sp.mannschaftId && sp.teamPos) return `${sp.mannschaftId}|${sp.teamPos}`;
      }
    }
    return null;
  }

  // Markierung für (Mannschaft, Position) umschalten. Sie gilt für den ganzen Wettkampf, wird
  // aber je Durchgang-Spiel einzeln gesetzt — im Paarkreuz sitzt derselbe Spieler in jedem
  // Durchgang auf einem anderen Index. Die RPC schreibt ausschließlich das eigene Konto.
  async function toggleIch(wettkampf, games, teamId, teamPos) {
    if (istLizenzWettkampf(wettkampf)) {
      setSyncMsg('In einem Sportwinner-Wettkampf erfolgt die Zuordnung über die LizenzID.');
      return;
    }
    if (!syncMod) { setSyncMsg('Nur mit Verbindung möglich.'); return; }
    if (!meKonto) { try { meKonto = await syncMod.kontoId(); } catch (e) { /* egal */ } }
    const slot = `${teamId}|${teamPos}`;
    const an = ichSlotOf(wettkampf, games) !== slot; // an = jetzt markieren, sonst lösen
    let belegt = false;
    for (const g of games || []) {
      const idx = (g.config?.spielerListe || [])
        .findIndex((p) => p.mannschaftId === teamId && p.teamPos === teamPos);
      const spielerId = idx >= 0 && g.spielerOwners && g.spielerOwners[idx] && g.spielerOwners[idx].id;
      if (!spielerId) continue;
      try {
        if (an) { if (!(await syncMod.spielerBinIch(spielerId))) belegt = true; }
        else await syncMod.spielerBinIchLoesen(spielerId);
      } catch (e) { setSyncMsg('Markierung fehlgeschlagen — online?'); return; }
    }
    // Die lokale Import-Markierung mitziehen, damit beide Quellen nicht auseinanderlaufen.
    const w = getWettkampf(wettkampf.id);
    if (w) { w.ichSlot = an ? slot : null; saveWettkampf(w); }
    setSyncMsg(belegt
      ? 'Diese Position ist bereits einem anderen Konto zugeordnet.'
      : (an ? '★ Als eigener Spieler markiert — deine Ergebnisse zählen in deine Statistik.'
            : 'Markierung entfernt.'));
    await reload();
  }

  // Spielernamen der Aufstellung (Mannschaft + Position) im richtigen Durchgang-Spiel setzen.
  function editName(games, teamId, teamPos, value) {
    for (const g of games) {
      const idx = (g.config?.spielerListe || []).findIndex((p) => p.mannschaftId === teamId && p.teamPos === teamPos);
      if (idx >= 0) {
        const game = getGame(g.id);
        if (game) { game.config.spielerListe[idx].name = value; saveGame(game); }
        return;
      }
    }
  }

  // Startbahn eines Spielers ändern — nur innerhalb der Team-Bahnen. Belegt ein anderer Spieler
  // desselben Durchgangs die Zielbahn, tauschen die beiden (bleibt in den Team-Bahnen). Danach
  // den Bahnplan des Durchgangs neu berechnen.
  //
  // Beim WEB-IMPORT wandern die Ergebnisse mit: dort nennt der Ergebnisdienst je Spieler vier
  // BAHN-Spalten, welcher Satz das war, folgt erst aus der Startbahn (logic/sw-web-import.js).
  // Genau deshalb lässt sich die Startbahn eines importierten Spiels hier überhaupt noch ändern,
  // obwohl schon Ergebnisse dranstehen — Sportwinner verrät sie nicht, sie wird nachgetragen.
  // Bei selbst erfassten Spielen bleibt jedes Ergebnis an seinem Satz: dort wurden die Würfe in
  // dieser Reihenfolge geworfen, die Bahn ist nur ihr Etikett.
  function editLane(wettkampf, games, teamId, teamPos, newLane) {
    for (const g of games) {
      const list = g.config?.spielerListe || [];
      const idx = list.findIndex((p) => p.mannschaftId === teamId && p.teamPos === teamPos);
      if (idx < 0) continue;
      const game = getGame(g.id);
      if (!game) return;
      const spl = game.config.spielerListe;
      const old = spl[idx].startBahn;
      const other = spl.findIndex((p, j) => j !== idx && p.startBahn === newLane);
      if (other >= 0) spl[other].startBahn = old;
      spl[idx].startBahn = newLane;
      const altPlan = (game.config.bahnplan || []).map((z) => (Array.isArray(z) ? z.slice() : z));
      game.config.bahnplan = lanePlan({
        bahnListe: game.config.bahnListe, saetze: game.config.saetze,
        bahnwechsel: game.config.bahnwechsel, spielerData: spl,
      });
      // Die Herkunft steht am WETTKAMPF, nicht am Durchgang: ein geteilter Wettkampf wird nach
      // dem Teilen aus der DB zurückgeholt, und `swWeb` reist nur an seiner Config mit.
      const bloecke = game.erfassung && game.erfassung.bloecke;
      if (istWebImport(wettkampf) && Array.isArray(bloecke)) {
        [idx, other].forEach((i) => {
          if (i < 0 || !Array.isArray(bloecke[i])) return;
          bloecke[i] = bloeckeNachBahn(bloecke[i], altPlan[i], game.config.bahnplan[i]);
        });
      }
      saveGame(game);
      pushConfig(game);
      pushEigenesErgebnis(game);
      return;
    }
  }

  // Liegt in der Datenbank NUR die eigene Ergebniszeile?
  //
  // Genau dann, wenn der Wettkampf aus dem Ergebnisdienst stammt und (noch) nicht geteilt ist:
  // der Import hat dann je Durchgang ein eingedampftes Ein-Spieler-Spiel angelegt
  // (sync.linkEigenesErgebnis, Platzhalter statt Name), die volle Aufstellung liegt lokal.
  // Wird der Wettkampf geteilt, gilt wieder der normale Weg über die Wettkampf-Durchgänge.
  function nurEigenesErgebnis(game) {
    const w = getWettkampf(game && game.wettkampfId);
    return istWebImport(w) && !(w && w.linked);
  }

  // Stehen die Namen dieses Durchgangs serverseitig schon fest?
  //
  // Sobald ein Durchgang auf `beendet` steht, hat der Server die Aufstellung anonymisiert
  // (Anzeigename des Profils bzw. neutraler Platzhalter). Lokal stehen hier weiter die
  // Klarnamen — die Geräte, die dabei waren, behalten sie (mergeSpielerNamen). In die
  // Datenbank gehören sie dann aber nicht mehr, auch nicht für einen Augenblick: ein
  // Config-Push (Startbahn!) schickt deshalb nur noch die Namen mit, die dort ohnehin stehen.
  function namenStehenFest(game) {
    return !!(game && (game.anonymisiertAm || (game.status || '') === 'beendet'));
  }

  // Config eines (verknüpften) Durchgang-Spiels zum Server spiegeln. Nur der Ersteller
  // darf das laut RLS — bei anderen Geräten schlägt es still fehl (lokale Anzeige bleibt).
  //
  // NIE bei einem ungeteilten Web-Import: dessen Remote-Zeile ist auf EINEN Spieler eingedampft
  // (siehe nurEigenesErgebnis). Ein Push würde sie mit der vollen Aufstellung überschreiben und
  // damit die Klarnamen aller Mit- und Gegenspieler in die Datenbank tragen, obwohl der Nutzer
  // den Wettkampf gar nicht geteilt hat.
  function pushConfig(game) {
    if (!game || !game.remoteId || !syncMod || nurEigenesErgebnis(game)) return;
    syncMod.pushConfig(game.remoteId, game.config, { namenBehalten: namenStehenFest(game) })
      .catch(() => {});
  }

  // Ungeteilter Web-Import: die EIGENE Ergebniszeile in der Datenbank nachziehen, wenn sich
  // lokal etwas an ihr geändert hat (Startbahn -> Bahnplan und Reihenfolge der Sätze). Ohne das
  // stünde auf einem zweiten Gerät weiter die alte Zuordnung. Übertragen wird nur die eigene
  // Zeile und nur das, was sie ohnehin schon enthält — keine Namen (siehe pushConfig).
  function pushEigenesErgebnis(game) {
    if (!game || !game.remoteId || !syncMod || !nurEigenesErgebnis(game)) return;
    // Den Wettkampf hier aus dem Speicher holen: editLane kennt nur die Spiele.
    const slot = (getWettkampf(game.wettkampfId) || {}).ichSlot;
    if (!slot) return;
    const pos = (game.config?.spielerListe || [])
      .findIndex((sp) => `${sp.mannschaftId}|${sp.teamPos}` === slot);
    if (pos < 0) return;
    syncMod.pushEigenesErgebnis(game, pos).catch(() => {});
  }

  // Das Durchgang-Spiel finden, in dem (Mannschaft, Position) sitzt, und dessen Config pushen.
  function pushConfigOfTeamPos(games, teamId, teamPos) {
    for (const g of games) {
      const idx = (g.config?.spielerListe || []).findIndex((p) => p.mannschaftId === teamId && p.teamPos === teamPos);
      if (idx >= 0) { pushConfig(getGame(g.id)); return; }
    }
  }

  function removeDurchgang(wettkampf, gameId, nr) {
    if (!window.confirm(`Durchgang ${nr} wirklich löschen?`)) return;
    deleteGame(gameId);
    wettkampf.durchgaenge = (wettkampf.durchgaenge || []).filter((x) => x.gameId !== gameId);
    saveWettkampf(wettkampf);
    render();
  }

  // Frischen Remote-Stand ziehen und lokal spiegeln (Durchgang-Spiele + Wettkampf).
  // IDs sind stabil aus den Remote-IDs abgeleitet -> saveGame überschreibt vorhandene;
  // remote gelöschte Durchgänge werden lokal entfernt.
  async function reload() {
    const w = getWettkampf(getActiveWettkampf());
    if (!w || !w.remoteId || !syncMod) return;
    const { wettkampf: fresh, games } = await syncMod.pullWettkampf(w.remoteId);
    const keep = new Set(games.map((g) => g.id));
    getWettkampfGames(fresh.id).forEach((g) => { if (!keep.has(g.id)) deleteGame(g.id); });
    games.forEach((g) => saveGame(g));
    saveWettkampf(fresh);
    render();
  }

  // Manuell (lokal) ergänzte Durchgänge eines bereits verknüpften Wettkampfs nachträglich
  // hochladen. Die lokale Temp-Kopie wird danach entfernt (reload holt die 'r-'-Version).
  async function reconcileUnlinked(w) {
    const locals = getWettkampfGames(w.id).filter((g) => !g.remoteId);
    for (const g of locals) {
      const ident = await syncMod.spielerIdentitaet(g, w);
      await syncMod.linkGame(g, { wettkampfRemoteId: w.remoteId, ...ident });
      deleteGame(g.id);
    }
  }

  function subscribeNow() {
    if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
    const w = getWettkampf(getActiveWettkampf());
    if (!w || !w.remoteId || !syncMod) return;
    const ids = getWettkampfGames(w.id).map((g) => g.remoteId).filter(Boolean);
    subscribedIds = ids.join(',');
    unsub = syncMod.subscribeWettkampf(w.remoteId, ids, { onChange: onRemoteChange });
  }

  function onRemoteChange() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(async () => {
      if (!root.isConnected) { teardown(); return; }
      try { await reload(); } catch (e) { return; }
      // Durchgang-Menge könnte sich geändert haben -> Subscription auffrischen.
      const w = getWettkampf(getActiveWettkampf());
      const ids = w ? getWettkampfGames(w.id).map((g) => g.remoteId).filter(Boolean).join(',') : '';
      if (ids !== subscribedIds) subscribeNow();
    }, 400);
  }

  // Beim Öffnen eines bereits verknüpften Wettkampfs: frisch laden + Realtime abonnieren.
  // Fällt still auf lokal zurück, wenn offline.
  async function initSync() {
    const w = getWettkampf(getActiveWettkampf());
    if (w && w.zuschauer) { initZuschauerPoll(); return; }
    if (!w || !w.linked || !w.remoteId) return;
    try {
      syncMod = await import('../backend/sync.js');
      try { meKonto = await syncMod.kontoId(); } catch (e) { meKonto = null; }
      await reconcileUnlinked(w);
      await reload();
      subscribeNow();
    } catch (e) { /* offline -> lokal weiterarbeiten */ }
  }

  // Zuschauer-Modus: statt Realtime (braucht Mitgliedschaft) den anonymen Wettkampf-Snapshot
  // pollen und lokal spiegeln. Nur neu rendern, wenn sich der Snapshot geändert hat — sonst
  // springt das Layout (Scroll) alle paar Sekunden.
  async function initZuschauerPoll() {
    const w0 = getWettkampf(getActiveWettkampf());
    if (!w0 || !w0.zuschauer || !w0.zuschauerCode) return;
    const code = w0.zuschauerCode;
    try { syncMod = await import('../backend/sync.js'); } catch (e) { return; }
    const poll = async () => {
      if (!root.isConnected) { teardown(); return; }
      try {
        const { wettkampf: fresh, games: freshGames } = await syncMod.zuschauerWettkampf(code);
        const sig = JSON.stringify({
          s: fresh.status,
          g: freshGames.map((g) => [g.id, g.status, g.erfassung && g.erfassung.bloecke]),
        });
        if (sig === zpollSig) return;
        zpollSig = sig;
        const keep = new Set(freshGames.map((g) => g.id));
        getWettkampfGames(fresh.id).forEach((g) => { if (!keep.has(g.id)) deleteGame(g.id); });
        freshGames.forEach((g) => saveGame(g));
        saveWettkampf(fresh);
        render();
      } catch (e) { /* offline -> letzten Stand stehen lassen */ }
    };
    await poll();
    zpollTimer = setInterval(poll, 2500);
  }

  // Wettkampf teilen: in Supabase spiegeln, lokale (unverknüpfte) Kopie durch die
  // remote-gespiegelte ersetzen, ab jetzt verknüpft + Realtime.
  //
  // WEB-IMPORT: dort liegt die eigene Ergebniszeile schon als eingedampftes Ein-Spieler-Spiel
  // in der DB (sync.linkEigenesErgebnis). Beim Teilen entsteht daneben der vollständige
  // Durchgang — also muss die alte Zeile weichen, sonst zählte dasselbe Spiel zweimal in der
  // Konto-Statistik (sie liest genau spiel_ergebnis). Zwei Schritte, in dieser Reihenfolge:
  //
  //   1) VOR dem Teilen die Verknüpfung an den lokalen Durchgängen kappen. linkWettkampf legt
  //      ohnehin neue Zeilen an; stehen bliebe nur die falsche Auskunft von spielerIdentitaet,
  //      die über game.remoteId die EINE Zeile des alten Spiels liest und deren LizenzID dann
  //      der Position 0 der vollen Aufstellung zuschriebe — also einem fremden Spieler.
  //   2) NACH erfolgreichem Teilen die alten Spiele bei mir verbergen (dieselbe Mechanik wie
  //      beim Löschen, logic/loeschen.js): sie verschwinden aus Historie und Statistik, die
  //      Zuordnung „das war ich" wird gelöst. Scheitert das Teilen, bleibt alles wie es war.
  async function shareWettkampf() {
    const w = getWettkampf(getActiveWettkampf());
    if (!w || w.linked) return;
    // Ohne Anlage gibt es keinen gemeinsamen Bezugspunkt für die Bahnen — andere Geräte und
    // das Overlay könnten die Bahnnummern keiner realen Halle zuordnen. Deshalb erst zuweisen.
    if (!w.anlageId) {
      setSyncMsg('Zum Teilen braucht der Wettkampf eine Anlage — unten zuweisen.');
      return;
    }
    setSyncMsg('Teile Wettkampf …');
    try {
      if (!syncMod) syncMod = await import('../backend/sync.js');
      const games = getWettkampfGames(w.id);
      // Schritt 1 (siehe oben) — nur beim Web-Import gibt es solche Einzel-Ergebniszeilen.
      const alteErgebnisse = istWebImport(w) ? games.map((g) => g.remoteId).filter(Boolean) : [];
      if (alteErgebnisse.length) games.forEach((g) => { g.remoteId = null; g.linked = false; });
      const { remoteId } = await syncMod.linkWettkampf(w, games);
      const { wettkampf: fresh, games: freshGames } = await syncMod.pullWettkampf(remoteId);
      // Die „Das bin ich"-Markierung reist bewusst nicht über die DB (wettkampfConfigFuerDb)
      // und ginge sonst beim Austausch der lokalen Kopie verloren — samt der eigenen Zeile in
      // Rangliste und Statistik. Wie beim Sportwinner-Import: nach dem Pull wieder ansetzen.
      if (w.ichSlot) fresh.ichSlot = w.ichSlot;
      // Ein beim Teilen schon FERTIGER Durchgang eines BEENDETEN Wettkampfs geht ohne Klarnamen
      // in die DB (linkGame fügt ihn mit Platzhaltern ein, der Trigger setzt danach die
      // Anzeigenamen) — der Pull bringt also nicht die Namen zurück, die hier stehen. (Läuft der
      // Wettkampf noch, reisen die Namen mit: das Overlay braucht sie, siehe linkGame.)
      // Für die eigene Kopie gilt dieselbe Regel
      // wie für jedes Gerät, das während des Spiels dabei war: die Klarnamen bleiben HIER
      // stehen, sie kommen ja von hier. In der Datenbank und bei allen, die später beitreten,
      // steht die anonyme Fassung. Bei einem noch laufenden Durchgang ist der Merge folgenlos:
      // dort hat der Server genau die Namen, die wir eben hochgeschrieben haben.
      const namenJeDurchgang = {};
      games.forEach((g) => { namenJeDurchgang[g.durchgangNr] = (g.config || {}).spielerListe; });
      deleteWettkampf(w.id);            // alten (lokalen) WK + alte 'g'-Durchgänge entfernen
      freshGames.forEach((g) => {
        const lokal = namenJeDurchgang[g.durchgangNr];
        if (lokal) {
          g.config = { ...g.config, spielerListe: mergeSpielerNamen(g.config.spielerListe, lokal) };
        }
        saveGame(g);
      });
      saveWettkampf(fresh);
      setActiveWettkampf(fresh.id);
      render();
      subscribeNow();
      // Schritt 2 — best effort: der Wettkampf ist geteilt, daran darf ein Fehler hier nichts
      // mehr ändern. Die Doppelzählung wäre dann sichtbar und lässt sich über „entfernen" an
      // der Spielkarte selbst beheben.
      for (const id of alteErgebnisse) {
        try { await syncMod.verbergeSpiel(id); } catch (e) {
          console.error('[teilen] alte Ergebniszeile nicht verborgen', e);
        }
      }
      setSyncMsg('Geteilt · Code ' + (fresh.beitrittsCode || ''));
    } catch (e) {
      // Die echte Ursache zeigen statt pauschal "online sein": RLS-Ablehnung und eine noch
      // nicht eingespielte SQL-Migration sind sonst nicht von einem Netzproblem zu trennen.
      console.error('[teilen] Wettkampf teilen fehlgeschlagen', e);
      const m = (e && e.message) || '';
      setSyncMsg(/angemeldet|login|auth/i.test(m)
        ? 'Zum Teilen anmelden (Menü → Spieler).'
        : 'Teilen fehlgeschlagen: ' + fehlerText(e, 'online sein und erneut versuchen'));
    }
  }

  // Anlagen-Auswahl lazy nachladen (nur wenn der Wettkampf noch keine Anlage hat).
  async function ladeAnlagen() {
    if (anlagenGeladen) return;
    anlagenGeladen = true;
    try {
      const mod = await import('../backend/anlagen.js');
      anlagenListe = (await mod.listAnlagen()) || [];
    } catch (e) {
      anlagenListe = [];
      anlageMsg = 'Anlagen konnten nicht geladen werden (offline oder nicht angemeldet).';
    }
    render();
  }

  // Eine Anlage nachträglich zuweisen. Bedingung: die Anlage muss Bahnen mit GENAU den
  // Nummern haben, auf denen bereits gespielt wird — sonst müssten wir Bahnen umnummerieren
  // und damit Bahnplan, Aufstellung und bereits erfasste Sätze verschieben. Passt es nicht,
  // sagen wir welche Bahn fehlt; dann legt man sie unter „Anlagen" an.
  async function zuweiseAnlage(anlageId) {
    const w = getWettkampf(getActiveWettkampf());
    if (!w || !anlageId) return;
    anlageMsg = 'Prüfe Anlage …';
    render();
    let bahnen = [];
    try {
      const mod = await import('../backend/anlagen.js');
      bahnen = (await mod.listBahnen(anlageId)) || [];
    } catch (e) {
      anlageMsg = 'Bahnen der Anlage konnten nicht geladen werden: ' + fehlerText(e, 'online sein');
      render();
      return;
    }
    const nummern = new Set(bahnen.map((b) => b.nummer));
    const gespielt = (w.playedLanes || []).slice().sort((a, b) => a - b);
    const fehlend = gespielt.filter((n) => !nummern.has(n));
    if (fehlend.length) {
      anlageMsg = `Diese Anlage hat die bespielte${fehlend.length === 1 ? ' Bahn' : 'n Bahnen'} `
        + `${fehlend.join(', ')} nicht. Bitte die Bahn(en) unter „Anlagen" anlegen oder eine `
        + 'passende Anlage wählen.';
      render();
      return;
    }
    const anlage = anlagenListe.find((a) => a.id === anlageId);
    const zuordnung = {};
    gespielt.forEach((n) => {
      const b = bahnen.find((x) => x.nummer === n);
      if (b) zuordnung[n] = { id: b.id, bahnart: b.bahnart || null };
    });
    w.anlageId = anlageId;
    w.anlageName = anlage ? anlage.name : '';
    if (w.programm) w.programm.anlageId = anlageId;
    saveWettkampf(w);
    // Dieselbe Zuordnung in jedes Durchgang-Spiel, damit Satz -> Bahn -> reale Bahn zeigt.
    getWettkampfGames(w.id).forEach((g) => {
      if (!g.config) return;
      g.config.anlageId = anlageId;
      g.config.anlageName = w.anlageName;
      g.config.bahnZuordnung = zuordnung;
      saveGame(g);
    });
    anlageMsg = 'Anlage übernommen — der Wettkampf lässt sich jetzt teilen.';
    render();
  }

  function teardown() {
    clearTimeout(reloadTimer);
    clearInterval(zpollTimer);
    clearTimeout(pushTimer);
    clearInterval(statusTimer);
    clearInterval(swLiveTimer);
    if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
    cancelAnimationFrame(fitRaf);
    kzMedia.removeEventListener('change', render);
    window.removeEventListener('resize', scheduleFit);
    window.removeEventListener(UNMOUNT_EVENT, teardown);
  }

  function wire(wettkampf, games, zuschauer) {
    wireRevealCodes(root); // verdeckte Codes (Eingabe-Code) aufdeckbar machen
    // Durchgänge öffnen (read-only bei Zuschauer, da die geöffneten Spiele zuschauer:true tragen)
    // ist immer aktiv — auch im Zuschauer-Modus.
    root.querySelectorAll('[data-open]').forEach((b) =>
      b.addEventListener('click', () => { setActiveGame(b.dataset.open); navigate('/spiel-laufend'); }));
    // Ansichts-Leiste (Durchgänge / Statistik / Wurf-Bild) und die drei Auswertungs-Filter.
    // Reine Anzeige — deshalb VOR dem Zuschauer-Abbruch verdrahtet; ein Zuschauer darf genauso
    // umschalten und filtern. 'alle' bleibt Zeichenkette, Bahn/Satz werden zu Zahlen (so liegen
    // sie in den Statistik-Daten). Ein Klick setzt nur den View-State und rendert neu.
    const wert = (v) => (v === 'alle' ? 'alle' : parseInt(v, 10));
    const setFilter = (patch) => { auswertungFilter = { ...auswertungFilter, ...patch }; render(); };
    root.querySelectorAll('[data-hubansicht]').forEach((b) =>
      b.addEventListener('click', () => { hubAnsicht = b.dataset.hubansicht; render(); }));
    root.querySelectorAll('[data-mb-bahn]').forEach((b) =>
      b.addEventListener('click', () => setFilter({ bahn: wert(b.dataset.mbBahn) })));
    root.querySelectorAll('[data-mb-satz]').forEach((b) =>
      b.addEventListener('click', () => setFilter({ satz: wert(b.dataset.mbSatz) })));
    root.querySelectorAll('[data-mb-teil]').forEach((b) =>
      b.addEventListener('click', () => setFilter({ teil: b.dataset.mbTeil })));
    // „Bild": im Wurf-Bild zwischen allen Würfen und nur denen auf das volle Bild umschalten.
    root.querySelectorAll('[data-mb-bild]').forEach((b) =>
      b.addEventListener('click', () => setFilter({ bild: b.dataset.mbBild })));

    // Mannschafts-Export (PDF/CSV). Reine Ausgabe der ohnehin sichtbaren Daten — deshalb wie die
    // Ansichts-Filter VOR dem Zuschauer-Abbruch verdrahtet: wer zusehen darf, darf auch drucken.
    root.querySelectorAll('[data-export-team-pdf]').forEach((b) =>
      b.addEventListener('click', () => exportTeamPdf(wettkampf, games, b.dataset.exportTeamPdf)));
    root.querySelectorAll('[data-export-team-csv]').forEach((b) =>
      b.addEventListener('click', () => exportTeamCsv(wettkampf, games, b.dataset.exportTeamCsv)));
    // Ergebnis-Grafik (🖼 im Kopf) — wie die Exporte reine Ausgabe, also auch für Zuschauer.
    const gfx = root.querySelector('[data-act="grafik"]');
    if (gfx) gfx.addEventListener('click', () => oeffneGrafikMenue({
      datenFn: () => aktuelleDaten,
      // Der Livestream-Reiter (Logos, Akzentfarben, OBS-URL) sitzt im Grafik-Panel und ist der
      // EINZIGE Ort dafuer. Er schreibt direkt in den Wettkampf — danach rendert der Hub neu
      // (die Mannschafts-Uebersicht zeigt die Logos) und spiegelt die Config zum Server.
      livestream: zuschauer ? null : { onChange: render, onPush: pushWettkampfConfigNow },
    }));

    // Zuschauer-Modus: keine Bearbeitungs-Handler binden; Aufstellungs-Felder sperren.
    if (zuschauer) {
      root.querySelectorAll('.roster-name, .roster-lane').forEach((el) => { el.disabled = true; });
      return;
    }
    const add = root.querySelector('[data-action="add-durchgang"]');
    if (add) add.addEventListener('click', () => navigate('/setup/wettkampf-durchgang'));
    root.querySelectorAll('[data-del-durchgang]').forEach((b) =>
      b.addEventListener('click', () => removeDurchgang(wettkampf, b.dataset.delDurchgang, b.dataset.nr)));

    // Aufstellung: Namen live in die jeweiligen Durchgang-Spiele schreiben. Während des Tippens
    // nur speichern (Fokus halten); beim Verlassen des Feldes neu rendern (Rangliste-Namen).
    root.querySelectorAll('.roster-name').forEach((inp) => {
      inp.addEventListener('input', () => editName(games, inp.dataset.team, parseInt(inp.dataset.pos, 10), inp.value));
      inp.addEventListener('change', () => {
        pushConfigOfTeamPos(games, inp.dataset.team, parseInt(inp.dataset.pos, 10));
        render();
      });
    });
    // „Das bin ich": jeder, der den Wettkampf sehen darf, markiert hier SICH SELBST — auch ein
    // Mitspieler, der nur per Code beigetreten ist und nichts erfasst. Nur diese Position
    // bekommt später die eigene profil_id (siehe RPC spieler_bin_ich).
    root.querySelectorAll('[data-ich-team]').forEach((b) =>
      b.addEventListener('click', () =>
        toggleIch(wettkampf, games, b.dataset.ichTeam, parseInt(b.dataset.ichPos, 10))));

    // Startbahn eines Spielers (nur Team-Bahnen).
    root.querySelectorAll('.roster-lane').forEach((sel) =>
      sel.addEventListener('change', () => {
        editLane(wettkampf, games, sel.dataset.team, parseInt(sel.dataset.pos, 10), parseInt(sel.value, 10));
        render();
      }));

    root.querySelectorAll('[data-erk-schalt]').forEach((b) => b.addEventListener('click',
      () => erkSchalte(wettkampf, games, b.dataset.erkId, b.dataset.erkSchalt)));
    const share = root.querySelector('[data-action="share"]');
    if (share && !share.disabled) share.addEventListener('click', shareWettkampf);

    // Wettkampf löschen — der Lebenszyklus gehört in den Hub: „Neues Spiel" listet nur noch
    // die laufenden, ein beendeter Wettkampf wird über die Statistiken hierher geöffnet.
    const delWk = root.querySelector('[data-action="del-wettkampf"]');
    if (delWk) delWk.addEventListener('click', async () => {
      if (await wettkampfLoeschen(wettkampf.id, { konto: meKonto })) navigate('/statistiken');
    });

    // Anlage nachtragen (nur ohne Anlage sichtbar).
    const assign = root.querySelector('[data-action="assign-anlage"]');
    if (assign) assign.addEventListener('click', () => {
      const sel = root.querySelector('[data-field="hub-anlage"]');
      const id = sel && sel.value;
      if (!id) { anlageMsg = 'Bitte zuerst eine Anlage auswählen.'; render(); return; }
      zuweiseAnlage(id);
    });
  }

  // ── Mannschafts-Export ─────────────────────────────────────────────────────
  // Hinweiszeile der Export-Sektion (Erfolg/Fehler). Sie ersetzt den erklärenden Text erst,
  // wenn wirklich etwas passiert ist — der nächste Render setzt ihn wieder her.
  function setExportMsg(m) {
    const el = root.querySelector('[data-export-msg]');
    if (el && m) el.textContent = m;
  }

  // Alle Wurfprotokolle einer Mannschaft drucken (der Nutzer wählt im Druckdialog „Als PDF
  // speichern"). Ein Dokument mit einem Blatt je Spieler und Durchgang.
  function exportTeamPdf(wettkampf, games, mannschaftId) {
    try {
      const html = buildMannschaftProtokollHTML(wettkampf, games, mannschaftId);
      if (!html) { setExportMsg('Für diese Mannschaft ist noch nichts erfasst.'); return; }
      printProtokollHTML(html);
    } catch (e) {
      console.error('[export] Wurfprotokolle fehlgeschlagen', e);
      setExportMsg('Wurfprotokolle konnten nicht erstellt werden.');
    }
  }

  // Alle Wurfdaten einer Mannschaft als eine CSV-Datei herunterladen.
  function exportTeamCsv(wettkampf, games, mannschaftId) {
    try {
      const text = buildMannschaftCSV(wettkampf, games, mannschaftId);
      if (!text) { setExportMsg('Für diese Mannschaft ist noch nichts erfasst.'); return; }
      const datei = mannschaftCsvDateiname(wettkampf, mannschaftId);
      downloadCSV(datei, text);
      setExportMsg('Gespeichert: ' + datei);
    } catch (e) {
      console.error('[export] Wurfdaten-CSV fehlgeschlagen', e);
      setExportMsg('CSV konnte nicht erstellt werden.');
    }
  }

  // Wettkampf-Config (Mannschaften/Logos …) zum Server spiegeln — dieselbe Form wie
  // linkWettkampf (ohne Remote-/Laufzeit-Felder). Nur der Ersteller darf das laut RLS;
  // sonst still fehlschlagen (lokale Anzeige bleibt).
  function pushWettkampfConfigNow(wettkampf) {
    if (!wettkampf.remoteId || !syncMod) return;
    // Das Aussortieren der Remote-/Laufzeit-Felder UND der Personendaten im sportwinner-Block
    // erledigt sync.pushWettkampfConfig (wettkampfConfigFuerDb) — eine Quelle der Wahrheit.
    syncMod.pushWettkampfConfig(wettkampf.remoteId, wettkampf).catch(() => {});
  }

  render();
  window.addEventListener(UNMOUNT_EVENT, teardown);
  window.addEventListener('resize', scheduleFit); // Zahlen bei Größenänderung neu einpassen
  kzMedia.addEventListener('change', render); // Desktop⇄Handy live umschalten
  initSync();
  if (getBruecke()) {
    pollBrueckeStatus();
    statusTimer = setInterval(pollBrueckeStatus, 3000);
    pollKonflikte();
    swLiveTimer = setInterval(pollKonflikte, 3000);
  }
  return root;
}

// Ersetzt die Mehrgeräte-Sektion im Zuschauer-Modus: nur ein Hinweis, keine Codes/Teilen.
function zuschauerSection() {
  return `
    <section class="field">
      <label class="field-label">👁 Zuschauer-Modus</label>
      <p class="field-hint">Du verfolgst diesen Wettkampf über einen Zuschauer-Code und siehst den Stand live. Eingaben und Änderungen sind nicht möglich.</p>
    </section>`;
}

// Anlagen-Auswahl zum Nachtragen — nur solange der Wettkampf keine Anlage hat.
// `ui` = { anlagen, msg }.
function anlageNachtragSection(wettkampf, ui) {
  if (wettkampf.anlageId) return '';
  const bahnen = (wettkampf.playedLanes || []).join(', ');
  const auswahl = ui.anlagen.length
    ? `<select class="select-full" data-field="hub-anlage">
         <option value="">— Anlage wählen —</option>
         ${ui.anlagen.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.ort ? ` (${esc(a.ort)})` : ''}</option>`).join('')}
       </select>
       <button type="button" class="erf-btn" data-action="assign-anlage">Anlage übernehmen</button>`
    : '<p class="field-hint">Keine Anlagen verfügbar.</p>';
  return `
    <section class="field">
      <label class="field-label">📍 Anlage nachtragen</label>
      <p class="field-hint">Dieser Wettkampf läuft <strong>ohne Anlage</strong> und bleibt damit auf
        diesem Gerät. Zum Teilen (Mehrgeräte-Erfassung, OBS-Overlay) braucht er eine Anlage, die die
        bespielten Bahnen ${esc(bahnen)} enthält.</p>
      ${auswahl}
      <p class="field-hint">Noch keine passende Anlage? Unter <a href="#/anlagen">Anlagen</a> anlegen
        (Konto nötig) und dann hierher zurückkommen.</p>
      <p class="join-msg" data-anlage-msg role="status">${esc(ui.msg || '')}</p>
    </section>`;
}

function mehrgeraeteSection(wettkampf, syncMsg, anlageUi, konto) {
  const linked = !!(wettkampf.linked && wettkampf.remoteId);
  const ohneAnlage = !wettkampf.anlageId;
  // Aus dem Ergebnisdienst importiert: teilbar wie jeder andere Wettkampf, aber der Hinweis
  // sagt vorher, was dabei in die Datenbank geht — die Ergebnisse aller Spieler, die Namen
  // dagegen nur aus einem noch laufenden Durchgang (die Betroffenen kennen diese App nicht).
  const webImport = istWebImport(wettkampf);
  const code = wettkampf.beitrittsCode || '';
  const zcode = wettkampf.zuschauerCode || '';
  const body = linked
    ? `<div class="field-row">
         <span class="erf-setting-label">Eingabe-Code</span>
         ${revealCodeHtml(code)}
       </div>
       ${zcode ? `<div class="field-row">
         <span class="erf-setting-label">👁 Zuschauer-Code</span>
         <span class="erf-share-code">${esc(zcode)}</span>
       </div>` : ''}
       <p class="field-hint">Der <b>Eingabe-Code</b> ist zum Mit-Erfassen (Durchgänge parallel, Rangliste läuft live zusammen) — aus Schutz standardmäßig verdeckt, zum Ablesen antippen. Der <b>Zuschauer-Code</b> zeigt alles live, aber nur zum Ansehen. Beide unter „Spiel beitreten" eingeben.</p>`
    : `<button type="button" class="erf-btn done" data-action="share"${ohneAnlage ? ' disabled' : ''}>🔗 Wettkampf teilen</button>
       <p class="field-hint">${ohneAnlage
         ? 'Erst eine Anlage zuweisen (siehe unten) — ohne sie lassen sich die Bahnen auf anderen Geräten und im Overlay keiner Halle zuordnen.'
         : 'Teilt den Wettkampf geräteübergreifend — andere erfassen Durchgänge parallel mit. Konto nötig.'}</p>
       ${webImport ? `<p class="field-hint">ℹ️ Aus dem Ergebnisdienst importiert: mit dem Teilen
         gehen die Ergebnisse aller Mit- und Gegenspieler in die Datenbank und über Codes und
         Overlay an alle, die den Wettkampf sehen. Die <b>Namen</b> bleiben auf diesem Gerät —
         beendete Durchgänge werden mit Anzeigename bzw. Platzhalter abgelegt. Nur ein noch
         laufender Durchgang nimmt sie mit, weil die Live-Anzeige sie braucht; am
         Wettkampfende ersetzt der Server auch sie. Dein bereits übertragenes Einzelergebnis
         wird durch den vollständigen Durchgang ersetzt.</p>` : ''}`;
  return `
    <section class="field">
      <label class="field-label">Mehrgeräte</label>
      ${body}
      <p class="join-msg" data-sync-msg role="status">${esc(syncMsg || '')}</p>
      ${brueckeRow(wettkampf)}
      <div data-sw-konflikte></div>
    </section>
    ${anlageNachtragSection(wettkampf, anlageUi)}
    ${entfernenSection(wettkampf, konto)}`;
}

// „Wettkampf entfernen" — was der Knopf tut, hängt davon ab, wo der Wettkampf liegt und wem
// er gehört (logic/loeschen.js). Bei einem fremden (beigetretenen) Wettkampf wird der Knopf
// gar nicht erst gezeigt: er dürfte ohnehin nichts.
function entfernenSection(wettkampf, konto) {
  // Der Hub zeigt immer einen lokal vorhandenen Wettkampf — GESPERRT kann hier nicht auftreten.
  const art = loeschart(wettkampf, { konto, lokal: true });
  const hinweis = {
    [VERBERGEN]: 'Nimmt den Wettkampf mit allen Durchgängen aus deiner Übersicht und deinen '
      + 'Statistiken — nur für dich. Die aufgezeichneten Daten bleiben in der Datenbank, der '
      + 'Freigabe-Link (Beitreten und OBS-Overlay) gilt weiter, und wer gerade mit erfasst, '
      + 'macht ungestört weiter.',
    [NUR_HIER]: 'Nimmt den Wettkampf von diesem Gerät. Er gehört einem anderen Konto — dort '
      + 'läuft er unverändert weiter, und du kannst jederzeit mit dem Code wieder beitreten.',
  }[art] || 'Entfernt den Wettkampf mit allen Durchgängen endgültig — er liegt nur auf diesem Gerät.';
  return `
    <section class="field">
      <label class="field-label">Wettkampf entfernen</label>
      <button type="button" class="link-btn is-danger" data-action="del-wettkampf">🗑 Wettkampf löschen</button>
      <p class="field-hint">${hinweis}</p>
    </section>`;
}

// Zeile für das Sportwinner-Rückschreiben — nur bei aus Sportwinner importierten Wettkämpfen.
// Auf dem Vereins-PC (App per Brücke mit `?push=…` geöffnet) ist das Rückschreiben aktiv;
// auf anderen Geräten wird nur der Hinweis gezeigt, dass es der Vereins-PC übernimmt.
function brueckeRow(wettkampf) {
  if (!wettkampf.sportwinner) return '';
  const aktiv = !!getBruecke();
  return `
    <div class="field-row field-row--wrap">
      <span class="erf-setting-label">🎳 Sportwinner-Rückschreiben</span>
      ${aktiv
        ? '<span class="sw-status is-checking" data-bruecke-status>Prüfe …</span>'
        : '<span class="erf-share-code">auf dem Vereins-PC</span>'}
    </div>
    <p class="field-hint" data-bruecke-msg role="status">${aktiv
      ? 'Status wird geprüft …'
      : 'Die Übertragung nach Sportwinner läuft über den Vereins-PC, der die Brücke ausführt.'}</p>`;
}

// ── Mannschafts-Export ───────────────────────────────────────────────────────
// Alles einer Mannschaft auf einmal: die Wurfprotokolle als druckfertiges PDF (ein Blatt je
// Spieler UND Durchgang) und die Wurfdaten als eine CSV (eine Zeile je Wurf, mit Durchgang-
// und Mannschafts-Spalte). Der Export je Spieler/Durchgang bleibt daneben in der Erfassung —
// hier geht es um den kompletten Wettkampf einer Mannschaft, ohne jeden Durchgang zu öffnen.
// Gebaut wird in logic/mannschaft-export.js; hier stehen nur Knöpfe und Stand.
function exportSection(wettkampf, games) {
  const teams = wettkampf.mannschaften || [];
  if (!teams.length) return '';
  const zahl = (n, ein, viele) => `${n} ${n === 1 ? ein : viele}`;
  const rows = teams.map((m) => {
    const info = mannschaftExportInfo(wettkampf, games, m.id);
    const leer = !info.blaetter;
    const stand = leer
      ? 'noch keine erfassten Würfe'
      : `${zahl(info.spieler, 'Spieler', 'Spieler')} · ${zahl(info.blaetter, 'Blatt', 'Blätter')} aus ${zahl(info.durchgaenge, 'Durchgang', 'Durchgängen')}`;
    const dis = leer ? ' disabled' : '';
    return `
      <div class="wk-export-row">
        <span class="wk-export-team">${esc(m.name)}<small>${esc(stand)}</small></span>
        <span class="wk-export-btns">
          <button type="button" class="btn-mini" data-export-team-pdf="${esc(m.id)}"${dis}
            title="Wurfprotokolle aller Spieler dieser Mannschaft drucken / als PDF speichern">🖨 PDF</button>
          <button type="button" class="btn-mini" data-export-team-csv="${esc(m.id)}"${dis}
            title="Wurfdaten aller Spieler dieser Mannschaft als CSV-Tabelle speichern">⤓ CSV</button>
        </span>
      </div>`;
  }).join('');
  return `
      <section class="field kz-export">
        <div class="field-row"><label class="field-label">📄 Mannschafts-Export</label></div>
        <div class="wk-export-list">${rows}</div>
        <p class="field-hint" data-export-msg role="status">PDF: ein Blatt je Spieler und Durchgang. CSV: eine Zeile je Wurf (Durchgang, Mannschaft, Spieler, Satz, Bahn, Teilsatz, Holz, Kegelbild) — Rohdaten für Excel/Calc.</p>
      </section>`;
}

function template(wettkampf, games, stats, wertung, syncMsg, kz, zuschauer, ichSlot, ansichtUi, anlageUi, konto, secErk) {
  const metaLine = [
    wettkampf.datum ? new Date(wettkampf.datum).toLocaleDateString('de-DE') : '',
    wettkampf.anlageName || '',
    `${(wettkampf.mannschaften || []).length} Mannschaften`,
  ].filter(Boolean).join(' · ');

  // Durchgänge als Statuskarten: Nummer, abgeleiteter Status (Vorbereitung/Läuft/Offen/Fertig)
  // und die passende Aktion — die Spielernamen stehen in der Aufstellung.
  const durchgaenge = durchgangStatusList(wettkampf, games).map((d) => {
    const status = d.status;
    const cta = STATUS_CTA[status] || 'Erfassen';
    return `
      <div class="wk-dg is-${status}">
        <button type="button" class="wk-dg-main" data-open="${esc(d.gameId)}">
          <span class="wk-dg-top">
            <span class="wk-dg-nr" aria-hidden="true">${d.nr}</span>
            <span class="wk-dg-label">Durchgang ${d.nr}</span>
          </span>
          <span class="wk-dg-bot">
            <span class="status-badge is-${status}">${STATUS_LBL[status] || status}</span>
            <span class="wk-dg-cta">${zuschauer ? 'Ansehen' : cta}</span>
          </span>
        </button>
        ${zuschauer ? '' : `<button type="button" class="wk-dg-del" data-del-durchgang="${esc(d.gameId)}" data-nr="${d.nr}" aria-label="Durchgang löschen">🗑</button>`}
      </div>`;
  }).join('');

  const durchgaengeSection = durchgaenge || '<p class="field-hint">Noch keine Durchgänge.</p>';

  const secMehr = zuschauer ? zuschauerSection() : mehrgeraeteSection(wettkampf, syncMsg, anlageUi, konto);
  const secDurch = `
      <section class="field kz-durchgaenge">
        <div class="field-row">
          <label class="field-label">Durchgänge</label>
          ${zuschauer ? '' : '<button type="button" class="btn-mini" data-action="add-durchgang">+ Durchgang</button>'}
        </div>
        <div class="wk-dg-list">${durchgaengeSection}</div>
      </section>`;
  // "Das bin ich": in einem Sportwinner-Wettkampf steht die Zuordnung ueber die amtliche LizenzID
  // fest. Sie wird dort weder umgeschaltet NOCH ANGEZEIGT — die Aufstellung bleibt die amtliche
  // Tafel, ohne Hervorhebung einzelner Personen. Nur manuell angelegte Wettkaempfe (ohne
  // LizenzIDen) lassen die Mitspieler sich selbst zuordnen; dort wird die Markierung gezeigt.
  const ichAus = zuschauer || istLizenzWettkampf(wettkampf);
  const secTeam = teamUebersichtSection(wettkampf, games, stats, wertung, kz, {
    ichSlot: ichAus ? null : ichSlot,
    ichEditable: !ichAus,
    ichHinweis: ichAus ? '' : '★ Tippe auf deine Startnummer, um dich als eigenen Spieler zu '
      + 'markieren — nur dieses Ergebnis zaehlt dann in deine Statistik.',
  });

  // Umschalter unter der Mannschafts-Übersicht: Durchgänge (Arbeitsansicht) ODER die
  // Auswertung — Kennzahlen + Wurf-Bild je Mannschaft, filterbar nach Bahn/Satz/Teilsatz.
  // Auch im Zuschauer-Modus nutzbar (reine Anzeige, nichts zu bearbeiten).
  const ansicht = ansichtUi.tab;
  const ansichtBtn = (id, label) =>
    `<button type="button" role="tab" aria-selected="${ansicht === id}" class="ueber-tab${ansicht === id ? ' is-active' : ''}" data-hubansicht="${id}">${label}</button>`;
  const secSwitch = `
      <div class="wk-hub-switch ueber-tabs" role="tablist" aria-label="Ansicht">
        ${ansichtBtn('durchgaenge', 'Durchgänge')}
        ${ansichtBtn('statistik', 'Statistik')}
        ${ansichtBtn('wurfbild', 'Wurf-Bild')}
      </div>`;
  const secAuswertung = ansicht === 'durchgaenge'
    ? '' : mannschaftAuswertungSection(wettkampf, stats, ansichtUi, kz);
  const secDurchAktiv = ansicht === 'durchgaenge' ? secDurch : '';

  // Kontrollzentrum (Vereins-PC): oben über die ganze Breite die Mannschafts-Übersicht — bei zwei
  // Mannschaften stehen sie sich gegenüber (Zahlen zur Mitte). Darunter der Arbeitsbereich: links
  // die kompakten Durchgänge, rechts Mehrgeräte/Sportwinner. Die Spalten-Wrapper lösen sich auf
  // schmalen Schirmen per CSS (display:contents) auf.
  //
  // Die Livestream-Einstellungen (Logos, Akzentfarben, OBS-URL) standen hier einmal als eigene
  // Sektion. Sie sind jetzt AUSSCHLIESSLICH im Grafik-Panel (🖼 in der Kopfzeile, Reiter
  // „Livestream") — dort stehen sie neben der Overlay-Vorschau, sind auch vom Handy und aus der
  // laufenden Erfassung erreichbar und machen den Hub nicht doppelt breit.
  // Mannschafts-Export (Wurfprotokolle + Wurfdaten einer ganzen Mannschaft) — in jeder Ansicht
  // sichtbar; im Kontrollzentrum unten in der Seitenspalte, mobil am Seitenende.
  const secExport = exportSection(wettkampf, games);
  // Im Kontrollzentrum bleibt die Spaltenaufteilung stabil: die Auswertung läuft (wie die
  // Mannschafts-Übersicht) über die ganze Breite, darunter der Arbeitsbereich. Der kz-main-
  // Wrapper steht auch leer im Raster, damit die Seitenspalte rechts bleibt und nicht nach
  // links rutscht.
  const inner = kz
    ? `${secTeam}${secSwitch}${secAuswertung}
       <div class="kz-main">${secDurchAktiv}</div>
       <div class="kz-side">${secErk || ''}${secMehr}${secExport}</div>`
    : `${secTeam}${secSwitch}${secAuswertung}${secDurchAktiv}${secErk || ''}${secMehr}${secExport}`;

  // Zurück dorthin, wo der Wettkampf gelistet ist: fertige stehen in der Historie
  // (Statistiken), noch laufende unter „Neues Spiel".
  const zurueck = wettkampfBaseStatus(wettkampf, games) === 'beendet' ? '#/statistiken' : '#/neues-spiel';
  return `
    <header class="page-header wk-hub-header">
      <a class="back-btn" href="${zurueck}" aria-label="Zurück">←</a>
      <div class="wk-hub-heading">
        <h1 class="page-title">${esc(wettkampf.name || 'Wettkampf')}</h1>
        ${metaLine ? `<p class="wk-hub-meta">${esc(metaLine)}</p>` : ''}
      </div>
      <button type="button" class="icon-btn wk-hub-gfx" data-act="grafik" aria-label="Ergebnis-Grafik">🖼</button>
    </header>

    <div class="setup">
      ${inner}
    </div>`;
}
