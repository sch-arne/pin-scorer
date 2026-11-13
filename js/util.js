// Kleine, view-übergreifende Helfer.

// HTML-escapen fuer sichere String-Interpolation in Templates (Spielernamen etc.).
export function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// „vor 3 Min" statt eines Zeitstempels.
//
// Gebraucht überall, wo es um ein Lebenszeichen geht: die Geräte des Kontos (views/login.js)
// und die Erkenner einer Anlage (views/anlagen.js). Bei solchen Angaben zählt der ABSTAND,
// nicht der Zeitpunkt — „vor 3 Min" beantwortet „läuft das noch?", „18:42" nicht. Erst ab
// einem Monat wird daraus ein Datum, weil ein Abstand dann nichts mehr sagt.
export function relZeit(iso) {
  const t = Date.parse(iso);
  if (!t) return '–';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'gerade eben';
  const min = Math.floor(s / 60);
  if (min < 60) return `vor ${min} Min`;
  const std = Math.floor(min / 60);
  if (std < 24) return `vor ${std} Std`;
  const tage = Math.floor(std / 24);
  if (tage < 30) return `vor ${tage} Tag${tage === 1 ? '' : 'en'}`;
  return new Date(t).toLocaleDateString('de-DE');
}

// Lesbare Kurzfassung eines Fehlers fuer Toast/Statuszeile.
//
// Supabase/PostgREST liefert kein Error-Objekt mit sprechendem message-Feld allein, sondern
// { message, details, hint, code }. Frueher zeigten die Sync-Views pauschal
// "fehlgeschlagen — online?" — dahinter verschwanden fehlende Anmeldung, RLS-Ablehnung und
// eine noch nicht eingespielte SQL-Migration ununterscheidbar. Genau die drei muss man aber
// auseinanderhalten koennen, ohne die Konsole zu oeffnen.
export function fehlerText(e, fallback = 'unbekannter Fehler') {
  if (!e) return fallback;
  const teile = [e.message, e.details, e.hint]
    .map((t) => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean);
  const text = teile.length ? teile[0] : (typeof e === 'string' ? e.trim() : '');
  const code = e.code ? ` (${e.code})` : '';
  // Kein verwertbarer Text (z. B. ein leeres Fehlerobjekt): den Fallback zeigen statt
  // "[object Object]" — der Code bleibt trotzdem dran, er ist oft der einzige Hinweis.
  return (text || fallback) + code;
}
