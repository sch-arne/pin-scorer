// Schlanker Service-Worker für Pin-Scorer.
// Zweck: saubere Installierbarkeit auf Android + Robustheit bei kurzen
// Verbindungsaussetzern. Cache-first für die App-Shell, Netzwerk-Fallback.
// Bei Änderungen an den App-Dateien CACHE hochzählen (v1 -> v2 ...).

const CACHE = 'pin-scorer-v70';

// Relative Pfade -> funktionieren auch unter GitHub-Pages-Unterpfad /<repo>/
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/router.js',
  './js/store.js',
  './js/backend/supabase.js',
  './js/backend/geraet.js',
  './js/backend/erkennung.js',
  './js/backend/sync.js',
  './js/backend/auth.js',
  './js/backend/sw-bruecke.js',
  './js/backend/sw-web.js',
  './js/backend/anlagen.js',
  './js/data/standardbilder-default.js',
  './js/util.js',
  './js/reveal-code.js',
  './js/wakelock.js',
  './js/logic/teilsaetze.js',
  './js/logic/abraeumen.js',
  './js/logic/holz.js',
  './js/logic/bahnwechsel.js',
  './js/logic/statistik.js',
  './js/logic/historie.js',
  './js/logic/ergebnis-snapshot.js',
  './js/logic/loeschen.js',
  './js/logic/papierkorb.js',
  './js/logic/wurfprotokoll.js',
  './js/logic/wurf-csv.js',
  './js/logic/wurf-csv-import.js',
  './js/logic/mannschaft-export.js',
  './js/logic/wettkampf.js',
  './js/logic/wettkampf-build.js',
  './js/logic/wettkampf-wertung.js',
  './js/logic/erkennung-zeilen.js',
  './js/logic/erkennung-strom.js',
  './js/logic/erkennung-zuordnung.js',
  './js/logic/erkenner-freigabe.js',
  './js/logic/ergebnis-grafik.js',
  './js/logic/grafik-zeichnen.js',
  './js/logic/spieler-grafik.js',
  './js/logic/spieler-zeichnen.js',
  './js/logic/roster-import.js',
  './js/logic/sw-web-import.js',
  './js/logic/sportwinner-ergebnis.js',
  './js/logic/sportwinner-konflikte.js',
  './js/logic/sportkegeln-presets.js',
  './js/logic/spielarten.js',
  './js/logic/hausnummern.js',
  './js/logic/spieler-identitaet.js',
  './js/logic/profil-match.js',
  './js/logic/mannschaft-statistik.js',
  './js/logic/db-spalten.js',
  './js/views/menu.js',
  './js/views/neues-spiel.js',
  './js/views/import-sportwinner.js',
  './js/views/import-sw-web.js',
  './js/views/import-wurfdaten.js',
  './js/views/beitreten.js',
  './js/views/login.js',
  './js/views/setup-wk.js',
  './js/views/setup-hausnummern.js',
  './js/views/hausnummern-spiel.js',
  './js/views/setup-wettkampf.js',
  './js/views/wettkampf-hub.js',
  './js/views/wettkampf-teams.js',
  './js/views/wettkampf-auswertung.js',
  './js/views/loeschen.js',
  './js/views/papierkorb.js',
  './js/views/anlagen.js',
  './js/views/anlagen-erkenner.js',
  './js/views/erkenner-tag.js',
  './js/views/spiel-laufend.js',
  './js/views/statistiken.js',
  './js/views/spiel-zuordnung.js',
  './js/views/overlay.js',
  './js/views/beamer.js',
  './js/views/grafik-panel.js',
  './js/views/livestream-einstellungen.js',
  './js/views/sportwinner-konflikt-panel.js',
  './assets/icon-192.png',
  './assets/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // Einzelne fehlende Datei soll die Installation nicht sprengen.
      // `cache: 'reload'` umgeht den HTTP-Cache des Browsers: ohne Cache-Control-Header
      // (lokaler Dev-Server, GitHub Pages) würde sonst per Heuristik eine veraltete Datei
      // vorgeladen und ein Update bliebe trotz hochgezähltem CACHE hängen.
      .then((cache) => Promise.allSettled(
        SHELL.map((url) => fetch(new Request(url, { cache: 'reload' }))
          .then((res) => { if (res && res.ok) return cache.put(url, res); }))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Supabase-API (REST/Auth/Realtime) NIE cachen — immer frisch übers Netz,
  // sonst würden Live-Daten veralten. Der SW fasst diese Requests gar nicht an.
  if (url.hostname.endsWith('.supabase.co')) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          // Erfolgreiche GETs cachen: eigene App-Shell + das Supabase-JS vom CDN
          // (esm.sh) für Folgestarts/Offline.
          if (res && res.ok && (url.origin === self.location.origin || url.hostname === 'esm.sh')) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => {
          // Offline und nicht im Cache: für Navigationsanfragen die App-Shell liefern
          if (req.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        });
    })
  );
});
