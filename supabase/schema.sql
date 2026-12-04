-- =============================================================================
-- Pins-Scorer — Supabase / Postgres Schema
-- =============================================================================
-- Im Supabase SQL-Editor ausführen (idempotent per IF NOT EXISTS, darf beliebig oft laufen).
-- Danach policies.sql ausführen (Row-Level-Security). EINMALIGE Datenänderungen gehören NICHT
-- hierher, sondern nach supabase/migrations/ — Reihenfolge siehe migrations/README.md.
--
-- Leitidee: Ein Spieler gehört zu jeder Zeit genau EINEM Gerät (ein Gerät darf
-- mehrere Spieler steuern). Deshalb ist die natürliche Partitionsgrenze der
-- Spieler, nicht der einzelne Wurf. Die Live-Erfassung liegt pro Spieler pro
-- Satz als eine Zeile (satz_block.block_json) — 1:1 wie die heutige lokale
-- Struktur erfassung.bloecke[spieler][satz].
--
-- Geräte-Identität ist ENTKOPPELT vom Account: jedes Gerät hat eine eigene, vom
-- Client erzeugte UUID (Tabelle `geraet`), unabhängig davon, wer eingeloggt ist.
--   * auth.uid()  = Person / Account  -> spiel.besitzer, profil, Statistik (profil_id),
--                                        Mitgliedschaft (spiel_geraet.konto) und Lock
--                                        (spiel_spieler.besitzer_konto) — hier hängen die RECHTE
--   * geraet.id   = dieses Gerät      -> nur ETIKETT: welches der eigenen Geräte gerade
--                                        einen Spieler erfasst (besitzer_geraet)
-- So können MEHRERE Geräte GLEICHZEITIG im selben Account erfassen (verschiedene
-- Geräte-IDs => die App trennt sie über besitzer_geraet/Heartbeat). Rechte vergibt die
-- RLS NIE über eine Geräte-ID: die ist clientseitig erzeugt und lässt sich an jedes Konto
-- binden (siehe migrations/001_rechte_am_konto.sql).
-- =============================================================================

-- Geräte-Register: bindet eine (client-seitig erzeugte) Geräte-ID an einen Account.
-- Primärschlüssel (id, konto): dasselbe Gerät kann über die Zeit an mehrere Accounts
-- gebunden sein (anonym -> Account, oder Kontowechsel auf demselben Browser).
create table if not exists geraet (
  id            uuid not null,               -- vom Client erzeugt (localStorage), NICHT auth.uid()
  konto         uuid not null references auth.users(id) on delete cascade,
  name          text,
  erstellt_am   timestamptz not null default now(),
  gesehen_am    timestamptz not null default now(),
  primary key (id, konto)
);
create index if not exists idx_geraet_konto on geraet(konto);

-- 1:1 zu auth.users. Wird erst im Account-Schritt befüllt (anon-Nutzer haben keins).
-- Nur `anzeigename` wird öffentlich (View profil_public, siehe policies.sql) und erscheint
-- im Livestream. Alle übrigen Felder sind privat (self-only RLS). vorname/nachname/verein
-- sind selbst eingegeben; passnummer (Sportwinner-SpielerID) dient dem späteren Abgleich.
create table if not exists profil (
  id            uuid primary key references auth.users(id) on delete cascade,
  anzeigename   text,
  vorname       text,
  nachname      text,
  verein        text,
  passnummer    text,
  erstellt_am   timestamptz not null default now()
);
-- Idempotent für bereits bestehende profil-Tabellen (ALTER ist ein No-op, wenn Spalte da).
alter table profil add column if not exists vorname    text;
alter table profil add column if not exists nachname   text;
alter table profil add column if not exists verein     text;
alter table profil add column if not exists passnummer text;

-- Kegel-Anlage (physischer Standort mit Bahnen). Jeder eingeloggte Account darf eine
-- Anlage anlegen (reale Daten sind im Formular Pflicht); alle dürfen Anlagen lesen und
-- darauf spielen (RLS: select = true). Ändern/Löschen nur der Besitzer. Erweiterte
-- Funktionen (Kontrollzentrum, Sportwinner, Livestream/OBS) sind späteren Etappen
-- vorbehalten und nur für freigeschaltete Accounts (Tabelle `freischaltung`).
create table if not exists anlage (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  ort           text,
  besitzer      uuid references auth.users(id) on delete set null,
  erstellt_am   timestamptz not null default now()
);
-- Idempotente Erweiterungen (No-op, wenn Spalte bereits existiert).
alter table anlage add column if not exists strasse         text;
alter table anlage add column if not exists plz             text;
alter table anlage add column if not exists anzahl_bahnen   int not null default 4;
alter table anlage add column if not exists aktualisiert_am timestamptz not null default now();
-- Weicher Duplikat-Index (nur zur Warnung im Formular; KEINE Unique-Constraint —
-- verschiedene Anlagen dürfen denselben Namen tragen).
create index if not exists idx_anlage_dupe on anlage(lower(name), plz);

-- Bahnen einer Anlage. Nummer je Anlage eindeutig; bahnart optional pro Bahn.
-- roi_json ist für die spätere OCR-Kalibrierung (FUNK-Display) reserviert.
create table if not exists bahn (
  id        uuid primary key default gen_random_uuid(),
  anlage_id uuid not null references anlage(id) on delete cascade,
  nummer    int  not null,
  bahnart   text,
  roi_json  jsonb,
  unique (anlage_id, nummer)
);
create index if not exists idx_bahn_anlage on bahn(anlage_id);

-- Hinweis: Bahngruppen (welche Bahnen zusammen bespielt werden) sind bewusst NICHT
-- Teil der Anlagen-Stammdaten. Sie werden später beim Spiel-Setup zusammengestellt
-- (Etappe 2), da die Zusammenstellung je Spiel unterschiedlich ist.

-- Freischaltung (Betreiber-Whitelist). Pflegt der Betreiber ausschließlich per SQL:
--   insert into freischaltung(konto) values ('<auth.users.id>');
-- Schaltet die erweiterten Anlagen-Funktionen für diesen Account frei. Clients dürfen
-- die Tabelle nur LESEN (eigene Zeile), niemals schreiben (siehe policies.sql).
create table if not exists freischaltung (
  konto       uuid primary key references auth.users(id) on delete cascade,
  stufe       text not null default 'erweitert',
  notiz       text,
  erstellt_am timestamptz not null default now()
);

-- Ein Spiel. config_json = das gesamte Setup-Objekt (bahnart, bahnen, ersteBahn,
-- spieler, bahnwechsel, saetze, wuerfeProSatz, teilsaetze[], bahnplan[][], ...).
-- Setup-Metadaten ändern sich selten und werden vom Ersteller verwaltet.
create table if not exists spiel (
  id             uuid primary key default gen_random_uuid(),
  besitzer       uuid references auth.users(id) on delete set null,
  spielart       text not null default 'sportkegler-wk',
  status         text not null default 'setup' check (status in ('setup','laufend','beendet')),
  config_json    jsonb not null default '{}'::jsonb,
  beitritts_code text unique default upper(substr(md5(random()::text), 1, 6)),
  anlage_id      uuid references anlage(id) on delete set null,
  erstellt_am    timestamptz not null default now(),
  aktualisiert_am timestamptz not null default now()
);

-- Mitgliedschaft: welches KONTO ist (über welches seiner Geräte) einem Spiel beigetreten.
-- Basis der RLS-Regeln ist `konto`; `geraet` ist nur das Etikett. Bestehende DBs bekommen
-- `konto` über migrations/001_rechte_am_konto.sql.
create table if not exists spiel_geraet (
  spiel_id       uuid not null references spiel(id) on delete cascade,
  geraet         uuid not null,
  konto          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  beigetreten_am timestamptz not null default now(),
  primary key (spiel_id, konto, geraet)
);

-- Teilnehmer eines Spiels (= Spieler-Index/Position). besitzer_geraet ist der Lock:
-- nur dieses Gerät darf die satz_block-Zeilen des Spielers schreiben.
create table if not exists spiel_spieler (
  id              uuid primary key default gen_random_uuid(),
  spiel_id        uuid not null references spiel(id) on delete cascade,
  position        int  not null,               -- 0-basiert, = Spieler-Index in der App
  name            text,
  start_bahn      int,
  profil_id       uuid references auth.users(id) on delete set null,  -- Stats-Verknüpfung
  besitzer_geraet uuid,                         -- aktuell steuerndes Gerät (NULL = frei)
  besitzer_seit   timestamptz,
  heartbeat_am    timestamptz,                  -- für stale-Erkennung / Übernahme
  unique (spiel_id, position)
);

-- Live-Erfassung: eine Zeile pro Spieler pro Satz.
-- block_json = { wuerfe:[], kegel:[[]], koenig:[], overrides:[], done:bool }
-- (exakt der heutige erfassung.bloecke[spieler][satz]).
create table if not exists satz_block (
  id              uuid primary key default gen_random_uuid(),
  spiel_id        uuid not null references spiel(id) on delete cascade,
  spieler_id      uuid not null references spiel_spieler(id) on delete cascade,
  satz            int  not null,
  block_json      jsonb not null default '{}'::jsonb,
  geraet          uuid,                         -- schreibendes Gerät (= besitzer_geraet)
  aktualisiert_am timestamptz not null default now(),
  unique (spieler_id, satz)
);

-- Ergebnis-Snapshot je Spieler bei Spielende. Für schnelle Historie/Statistik,
-- ohne jeden Wurf aggregieren zu müssen. Aus computeGameStats geschrieben.
create table if not exists spiel_ergebnis (
  id            uuid primary key default gen_random_uuid(),
  spiel_id      uuid not null references spiel(id) on delete cascade,
  spieler_id    uuid not null references spiel_spieler(id) on delete cascade,
  profil_id     uuid references auth.users(id) on delete set null,
  gesamt        int,
  schnitt_satz  numeric,
  schnitt_wurf  numeric,
  bester_satz   int,
  neuner        int,
  fehl          int,
  wurf_count    int,
  rang          int,
  erstellt_am   timestamptz not null default now(),
  unique (spiel_id, spieler_id)
);
-- LizenzID/Passnummer des Spielers (Sportwinner-SpielerID) am Ergebnis mitschreiben, damit ein
-- Spieler SEINE Ergebnisse auch in fremd erfassten Spielen (z.B. Vereins-PC) wiederfindet, ohne
-- dem Spiel beigetreten zu sein — Abgleich gegen profil.passnummer (siehe policies.sql). Idempotent.
alter table spiel_ergebnis add column if not exists passnummer text;
create index if not exists idx_spiel_ergebnis_passnummer on spiel_ergebnis(passnummer);

-- --- Wettkampf: Klammer über mehrere Durchgänge ------------------------------
-- Ein Wettkampf bündelt mehrere Durchgänge (jeder Durchgang = ein normales `spiel`,
-- verknüpft über spiel.wettkampf_id). Die gesamte lokale Wettkampf-Struktur
-- (Mannschaften inkl. Bahnen, Programm-Vorlage, spielerJeMannschaft, …) liegt in
-- config_json — genau wie spiel.config_json das Setup eines Spiels hält. Die
-- Durchgang-Liste wird NICHT aus config_json gelesen, sondern relational über die
-- `spiel`-Zeilen (wettkampf_id, durchgang_nr) rekonstruiert, damit später ergänzte
-- Durchgänge automatisch bei allen beigetretenen Geräten auftauchen.
create table if not exists wettkampf (
  id             uuid primary key default gen_random_uuid(),
  besitzer       uuid references auth.users(id) on delete set null,
  name           text,
  datum          date,
  anlage_id      uuid references anlage(id) on delete set null,
  status         text not null default 'setup' check (status in ('setup','laufend','beendet')),
  config_json    jsonb not null default '{}'::jsonb,
  beitritts_code text unique default upper(substr(md5(random()::text), 1, 6)),
  erstellt_am    timestamptz not null default now(),
  aktualisiert_am timestamptz not null default now()
);

-- Mitgliedschaft: welches KONTO ist (über welches Gerät) welchem Wettkampf beigetreten.
-- Analog zu spiel_geraet, aber auf Wettkampf-Ebene: die Mitgliedschaft öffnet den Lese-/
-- Schreibzugriff auf ALLE Durchgang-Spiele des Wettkampfs (siehe policies.sql:
-- pins_ist_mitglied prüft zusätzlich die Wettkampf-Mitgliedschaft).
create table if not exists wettkampf_geraet (
  wettkampf_id   uuid not null references wettkampf(id) on delete cascade,
  geraet         uuid not null,
  konto          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  beigetreten_am timestamptz not null default now(),
  primary key (wettkampf_id, konto, geraet)
);
create index if not exists idx_wettkampf_geraet_geraet on wettkampf_geraet(geraet);
create index if not exists idx_wettkampf_geraet_konto  on wettkampf_geraet(konto);

-- Ein Durchgang gehört zu genau einem Wettkampf (oder zu keinem = Einzelspiel).
-- ON DELETE CASCADE: einen Wettkampf löschen entfernt serverseitig seine Durchgänge
-- (spiegelt die lokale deleteWettkampf-Semantik). durchgang_nr = 1-basierte Reihenfolge.
alter table spiel add column if not exists wettkampf_id uuid references wettkampf(id) on delete cascade;
alter table spiel add column if not exists durchgang_nr int;
create index if not exists idx_spiel_wettkampf on spiel(wettkampf_id);

-- --- Zuschauer-Code: zweiter, NUR-LESEN-Code ---------------------------------
-- Neben dem beitritts_code (Eingabe/Erfassen) trägt jedes Spiel/jeder Wettkampf einen
-- SEPARATEN zuschauer_code. Wer ihn kennt, darf live ZUSEHEN — über die anonymen Snapshot-
-- RPCs spiel_zuschauer / wettkampf_zuschauer (policies.sql), die AUSSCHLIESSLICH lesbare
-- Ergebnisdaten liefern und WEDER Codes NOCH Besitz preisgeben. Ein Zuschauer wird KEIN
-- Gerät-Mitglied (kein Eintrag in spiel_geraet/wettkampf_geraet) und kann daher per
-- Konstruktion nichts schreiben und den Eingabe-Code nicht auslesen. So lässt sich ein
-- reiner Zuschauer-Link teilen, ohne Eingaberecht zu vergeben. Idempotent.
alter table spiel     add column if not exists zuschauer_code text;
alter table wettkampf add column if not exists zuschauer_code text;
-- Default für neue Zeilen. Das einmalige Befüllen der Altbestände steht inzwischen in
-- migrations/archiv_vor_2026-09.sql: hier gab es bei jedem Einspielen den per
-- *_verbindung_kappen bewusst entwerteten Spielen wieder einen Code.
alter table spiel     alter column zuschauer_code set default upper(substr(md5(random()::text), 1, 6));
alter table wettkampf alter column zuschauer_code set default upper(substr(md5(random()::text), 1, 6));
create unique index if not exists idx_spiel_zuschauer_code     on spiel(zuschauer_code);
create unique index if not exists idx_wettkampf_zuschauer_code on wettkampf(zuschauer_code);

-- --- Indizes ----------------------------------------------------------------
create index if not exists idx_spiel_geraet_geraet   on spiel_geraet(geraet);
create index if not exists idx_spiel_geraet_konto    on spiel_geraet(konto);
create index if not exists idx_spiel_spieler_spiel    on spiel_spieler(spiel_id);
create index if not exists idx_satz_block_spiel       on satz_block(spiel_id);
create index if not exists idx_satz_block_spieler     on satz_block(spieler_id);
create index if not exists idx_spiel_ergebnis_profil  on spiel_ergebnis(profil_id);
create index if not exists idx_spiel_ergebnis_spiel   on spiel_ergebnis(spiel_id);

-- --- aktualisiert_am automatisch pflegen ------------------------------------
create or replace function pins_touch_aktualisiert_am()
returns trigger language plpgsql as $$
begin
  new.aktualisiert_am := now();
  return new;
end;
$$;

drop trigger if exists trg_spiel_touch on spiel;
create trigger trg_spiel_touch before update on spiel
  for each row execute function pins_touch_aktualisiert_am();

drop trigger if exists trg_satz_block_touch on satz_block;
create trigger trg_satz_block_touch before update on satz_block
  for each row execute function pins_touch_aktualisiert_am();

drop trigger if exists trg_anlage_touch on anlage;
create trigger trg_anlage_touch before update on anlage
  for each row execute function pins_touch_aktualisiert_am();

drop trigger if exists trg_wettkampf_touch on wettkampf;
create trigger trg_wettkampf_touch before update on wettkampf
  for each row execute function pins_touch_aktualisiert_am();

-- --- LizenzID/Passnummer nur EINMAL setzbar ----------------------------------
-- Die Passnummer verknüpft den Account mit allen Spielen, in denen sie als Spieler geführt
-- wird (Statistik + Öffnen dieser Spiele). Damit niemand per nachträglicher Änderung fremde
-- Spiele „an sich zieht", ist sie einmalig: null -> Wert ist erlaubt, jede spätere Änderung
-- eines bereits gesetzten Werts (auch das Zurücksetzen auf null) wird serverseitig abgelehnt.
create or replace function pins_passnummer_set_once()
returns trigger language plpgsql as $$
begin
  if old.passnummer is not null and new.passnummer is distinct from old.passnummer then
    raise exception 'LizenzID kann nicht geändert werden (nur einmalig setzbar).'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profil_passnummer_once on profil;
create trigger trg_profil_passnummer_once before update on profil
  for each row execute function pins_passnummer_set_once();

-- --- Realtime: satz_block + spiel_spieler in die Realtime-Publication ---------
-- (Live-Sync der Würfe und des Besitz-Locks an alle beigetretenen Geräte.)
do $$
begin
  begin execute 'alter publication supabase_realtime add table satz_block';    exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table spiel_spieler';  exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table spiel';          exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table wettkampf';       exception when duplicate_object then null; end;
end $$;

-- --- Spieler-Identität: wer ist WER in einem Spiel? --------------------------
-- Bisher trug NUR spiel_ergebnis.passnummer die LizenzID — und die wird erst bei
-- Spielende geschrieben. Für die Anonymisierung (Trigger, siehe policies.sql) und für
-- die Zuordnung „dieser Slot bin ich" braucht die Aufstellung sie ab dem Anlegen.
--
-- WICHTIG (Datenschutz): spiel_spieler wird von KEINER Zuschauer-/Overlay-RPC
-- ausgeliefert (spiel_zuschauer/wettkampf_zuschauer geben nur id/position/name/start_bahn
-- zurück). Die LizenzID liegt damit ausschließlich hinter der RLS — anders als bisher,
-- wo sie über wettkampf.config_json.sportwinner an `anon` durchgereicht wurde.
alter table spiel_spieler add column if not exists passnummer text;
create index if not exists idx_spiel_spieler_passnummer on spiel_spieler(passnummer);

-- Welches KONTO hält den Spieler gerade (Erfassungs-Lock)? Trägt der Trigger
-- trg_spieler_besitz_konto (policies.sql) aus auth.uid() ein, sobald ein Gerät den Spieler
-- übernimmt; die Schreib-Policies prüfen genau diese Spalte. besitzer_geraet sagt nur noch,
-- WELCHES der eigenen Geräte es ist.
alter table spiel_spieler add column if not exists besitzer_konto uuid references auth.users(id) on delete set null;

-- Wer hat die Ergebniszeile ERFASST (Gerät/Account des Schreibers) — getrennt von
-- profil_id, das ab jetzt ausschließlich „das bin ICH als Spieler" bedeutet. Vorher
-- stand in profil_id der Erfasser, wodurch alle mit erfassten Gegner/Mitspieler in
-- der eigenen Account-Statistik landeten.
alter table spiel_ergebnis add column if not exists erfasst_von uuid references auth.users(id) on delete set null;
create index if not exists idx_spiel_ergebnis_erfasst_von on spiel_ergebnis(erfasst_von);

-- Zeitstempel der serverseitigen Anonymisierung bei Spielende (macht den Trigger
-- pins_spiel_anonymisieren idempotent; siehe policies.sql).
alter table spiel add column if not exists anonymisiert_am timestamptz;

-- (Die einmalige Umdeutung der Alt-Daten — profil_id war früher der ERFASSER — steht jetzt in
-- migrations/archiv_vor_2026-09.sql. Hier lief sie bei JEDEM Einspielen erneut und setzte dabei
-- jedes Mal alle manuellen Zuordnungen ohne LizenzID zurück.)

-- --- „Gelöscht" heißt in der Datenbank: VERBORGEN ----------------------------
-- Ein Spiel/Wettkampf, das einmal in der Datenbank lag, wird beim Löschen NICHT entfernt:
-- die Aufzeichnung bleibt stehen. Sie gehört nicht nur dem Erfasser — Mitspieler und Gegner
-- haben dasselbe Spiel erlebt, ihre Profile hängen über die LizenzID an den Ergebniszeilen,
-- und ein laufender Freigabe-Link (Mit-Erfassen, Zuschauer, OBS-Overlay) gilt weiter.
--
-- Verborgen wird deshalb ausschließlich die EIGENE Sicht, und zwar je Konto: wer etwas bei
-- sich entfernt, verschwindet selbst aus dem Spiel — für alle anderen ändert sich NICHTS.
-- Genau dafür ist das hier eine eigene Zeile je (Konto, Objekt) statt einer Spalte an der
-- gemeinsamen Zeile: eine Spalte an `spiel` wäre geteilter Zustand und träfe zwangsläufig
-- auch die anderen.
--
-- Rein LOKALE Spiele kennt die Datenbank gar nicht; die verschwinden ganz (store.deleteGame).
create table if not exists verborgen (
  konto        uuid not null references auth.users(id) on delete cascade,
  art          text not null check (art in ('spiel', 'wettkampf')),
  objekt_id    uuid not null,               -- spiel.id bzw. wettkampf.id
  verborgen_am timestamptz not null default now(),
  primary key (konto, art, objekt_id)
);

-- Der Vermerk ist zugleich der PAPIERKORB: solange die Zeile jung ist (14 Tage, siehe
-- logic/papierkorb.js), zeigen die Statistiken sie als wiederherstellbaren Eintrag. Danach
-- verschwindet nur der EINTRAG aus dem Papierkorb — die Zeile bleibt stehen, sonst waere das
-- Spiel schlagartig wieder in Liste und Statistik. Ausgeblendet ist ausgeblendet; was
-- ablaeuft, ist allein die Moeglichkeit, es mit einem Tippen zurueckzuholen.
--
-- `zuordnung` haelt fest, was beim Verbergen an EIGENER Zuordnung geloest wurde
-- ({ "ergebnisse": [...], "spieler": [...] }), damit das Wiederherstellen sie exakt
-- zurueckgeben kann. Ohne diese Notiz waere „das war ich" nach dem Entfernen verloren:
-- zuordnung_loesen_fuer_spiele setzt profil_id auf NULL, und danach weiss niemand mehr,
-- welcher Slot meiner war — die LizenzID am Ergebnis findet ihn nur fuer Spieler, die eine
-- hinterlegt haben. Idempotent.
alter table verborgen add column if not exists zuordnung jsonb;

-- --- Übergabe anonym -> Konto ------------------------------------------------
-- Wer anonym geteilt oder beigetreten ist und sich dann anmeldet oder registriert, bekommt
-- eine NEUE uid. Früher wanderten die Mitgliedschaften stillschweigend mit, weil dieselbe
-- Geräte-ID an beide Konten gebunden wurde — derselbe Mechanismus, mit dem sich jede fremde
-- Geräte-ID übernehmen ließ. Jetzt geht es nur ausdrücklich: die anonyme Session holt sich vor
-- dem Login einen Übergabe-Schein (RPC konto_uebergabe_vorbereiten), das neue Konto löst ihn
-- danach ein (konto_uebergabe_einloesen). Einmalig, 24 Stunden gültig. Kein Client liest die
-- Tabelle (RLS an, keine Policies, siehe policies.sql).
create table if not exists konto_uebergabe (
  token       uuid primary key default gen_random_uuid(),
  von         uuid not null references auth.users(id) on delete cascade,
  erstellt_am timestamptz not null default now()
);

-- =============================================================================
-- Wurferkennung (Kegel_CV) — erkennung/
-- =============================================================================
-- Ein ERKENNER ist ein Gerät, das die Anzeigetafeln liest (Rechner an der Bahn,
-- später ein Telefon) und je Wurf eine Zeile schreibt. Er kennt NUR Bahn und
-- gefallene Kegel. Spieler, Satz, Teilsatz und Modus leitet die APP ab — der
-- Erkenner darf das nicht wissen, sonst gäbe es zwei Wahrheiten, die
-- auseinanderlaufen (siehe docs/wurferkennung-plan.md, und erkennung/HERKUNFT.md
-- zur Herkunft des Erkenners).
--
-- Deshalb trägt `erkannter_wurf` zwei getrennte Hälften:
--   * GEMESSEN    — was der Erkenner schreibt: Bahn, Anzahl, Kegelnummern, Zeit.
--   * ZUGEORDNET  — was die App einträgt, wenn sie den Wurf übernimmt:
--                   spiel_id, satz_block_id, wurf_index.
-- Die zweite Hälfte bleibt leer, bis die App zugeordnet hat. Eine Zeile ohne
-- satz_block_id ist also noch kein Wurf im Spiel, nur eine Beobachtung.

-- Ein registrierter Erkenner.
--  * anlage_id NULL = mobiles System, das (noch) zu keiner Anlage gehört.
--  * bahn_id   NULL = der Erkenner liest MEHRERE Bahnen (der Normalfall: eine
--                     Kamera sieht alle vier Tafeln). Gesetzt heißt: er liest
--                     genau diese eine Bahn, und `lane` der Zeile ist egal.
--  * konto          = der LOGIN des Erkenners (eigener Supabase-Benutzer, nicht
--                     der eines Menschen). Nur mit ihm darf er einfügen, und er
--                     darf sonst nichts — siehe policies.sql.
create table if not exists erkenner (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  anlage_id   uuid references anlage(id) on delete cascade,
  bahn_id     uuid references bahn(id) on delete set null,
  konto       uuid not null references auth.users(id) on delete cascade,
  besitzer    uuid references auth.users(id) on delete set null,
  aktiv       boolean not null default true,
  gesehen_am  timestamptz,                   -- letzter eingegangener Wurf
  erstellt_am timestamptz not null default now()
);
create index if not exists idx_erkenner_anlage on erkenner(anlage_id);
create index if not exists idx_erkenner_konto  on erkenner(konto);

-- Übersetzt die gemeldete `lane` auf unsere Bahnnummer: { "1": 2, "2": 3, ... }.
-- Leer = die gemeldete Zahl IST die Bahnnummer.
-- WOZU: Kegel_CV liest die Bahnnummer von der Anzeigetafel. Sind dort keine
-- Nummern kalibriert, zählt es die Tafeln von links (1…4) — auf unseren Bahnen
-- 2–5 wäre dann jede Zuordnung um eins verschoben, ohne dass es auffällt.
alter table erkenner add column if not exists bahn_zuordnung jsonb not null default '{}'::jsonb;

-- WELCHE Bahnen dieser Erkenner liest — der Umfang, nicht die Übersetzung.
--
-- Die beiden auseinanderzuhalten lohnt sich: `bahn_zuordnung` sagt, was eine
-- gemeldete Tafelnummer BEDEUTET; `bahnen` sagt, welche Bahnen überhaupt zu
-- diesem Gerät gehören. Eine Zeile von einer Bahn außerhalb dieser Liste ist
-- eine Fehllesung und wird nicht sichtbar (pins_wurf_lesbar in policies.sql).
--
-- Leer = das Verhalten von vorher, und deshalb braucht es keinen Backfill:
-- `bahn_id` gesetzt heißt weiterhin „genau diese eine Bahn", und ohne beides
-- gelten alle Bahnen der Anlage. Genau EIN Eintrag wirkt wie `bahn_id`: die
-- gemeldete Tafelnummer ist dann unerheblich (ein Telefon auf dem Stativ vor
-- einer Tafel liest nur sie, egal was darauf steht).
alter table erkenner add column if not exists bahnen int[] not null default '{}'::int[];

-- Fest an der Anlage oder mobil mitgebracht. Technisch identisch — beide
-- schreiben dieselben Zeilen und werden gleich zugeordnet. Der Unterschied ist
-- die Erwartung: Ein fester Erkenner, der schweigt, ist ein Störfall; ein
-- mobiler, der schweigt, ist meistens eingepackt.
alter table erkenner add column if not exists art text not null default 'fest';
do $$
begin
  alter table erkenner add constraint erkenner_art_chk check (art in ('fest', 'mobil'));
exception when duplicate_object then null; end $$;

-- Die Geheimnisse eines Erkenners — bewusst in einer EIGENEN Tabelle.
--
-- WARUM NICHT ALS SPALTEN AN `erkenner`: Dessen Lesepolicy ist weit, und das mit
-- gutem Grund — jedes Gerät, das auf der Anlage erfasst, braucht die Stammdaten
-- (Name, Bahnen, Übersetzung), um eine Wurfzeile überhaupt deuten zu können
-- (`erkenner_select` in policies.sql). Zeilen-Sicherheit kennt aber keine
-- Spalten: Ein Mitspieler, der die Stammdaten lesen darf, läse Spalten an
-- derselben Zeile mit. Damit hätte er den Aufkleber-Code, ohne je in der Halle
-- gewesen zu sein — und genau das soll der Code ausschließen.
--
--  * kopplungs_code — EINMAL-CODE statt E-Mail und Passwort in einer `.env` am
--    Bahnrechner. Das Gerät löst ihn über die Edge-Function `erkenner-koppeln`
--    ein und bekommt seinen Zugang genau einmal; danach ist der Code weg.
--    Der Weg zum Gerät an der Bahn führt über Zuruf, Zettel oder
--    Bildschirmfoto — ein Code, der 15 Minuten gilt und beim Einlösen verfällt,
--    überlebt diesen Weg nicht als Dauergeheimnis. `code_versuche` deckelt das
--    Durchprobieren; die Function antwortet bei jedem Fehlschlag gleich, damit
--    sie nicht verrät, ob ein Code existiert.
--  * tag_code — das Geheimnis eines NFC-/QR-Aufklebers an der Bahn (Route
--    `#/erkenner?code=…`), die Abkürzung für den Ortsnachweis. Anders als der
--    Kopplungscode bleibt er stehen; er klebt dort. Und er ist nur so viel wert
--    wie ein Aufkleber: austauschbar, nicht geheim.
create table if not exists erkenner_code (
  erkenner_id      uuid primary key references erkenner(id) on delete cascade,
  kopplungs_code   text,
  code_gueltig_bis timestamptz,
  code_versuche    int not null default 0,
  tag_code         text,
  erstellt_am      timestamptz not null default now()
);
create unique index if not exists idx_erkenner_kopplungs_code
  on erkenner_code (kopplungs_code) where kopplungs_code is not null;
create unique index if not exists idx_erkenner_tag_code
  on erkenner_code (tag_code) where tag_code is not null;

-- --- Lebenszeichen ----------------------------------------------------------
-- `gesehen_am` hat bis hierher niemand geschrieben, und damit konnte die App den
-- wichtigsten Satz nicht sagen: „der Erkenner läuft" oder „er schweigt seit drei
-- Stunden". Ohne ihn ist jede Fehlersuche am Spieltag ein Ratespiel zwischen
-- „kein Erkenner eingetragen", „Kegel_CV läuft nicht" und „Kamera zeigt woanders
-- hin".
--
-- security definer, weil der Login des Erkenners `erkenner` NICHT ändern darf
-- (policies.sql: er darf genau einfügen, sonst nichts). Der Trigger ist der
-- einzige Weg, auf dem seine eigene Zeile von ihm erfährt.
--
-- Die Bedingung am Ende hält die Spalte monoton: Ein nachgelieferter Wurf aus dem
-- Puffer trägt seine ALTE Zeit (QueuedSink in erkennung/), und der darf das
-- Lebenszeichen nicht zurückdrehen.
create or replace function pins_erkenner_gesehen()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  update erkenner
     set gesehen_am = new.recorded_at
   where id = new.erkenner_id
     and (gesehen_am is null or gesehen_am < new.recorded_at);
  return null;
end;
$$;

-- Mehrere Spiele gleichzeitig auf einer Anlage sind vorgesehen: Nichts bindet
-- eine Anlage an ein Spiel, und `spiel_id` steht je ZEILE. Eine Kamera, die alle
-- vier Tafeln sieht, versorgt also ein Spiel auf Bahn 2+3 und ein zweites auf
-- 4+5 gleichzeitig. Wer welche Zeile sehen und zuordnen darf, entscheidet dabei
-- die BAHN und nicht die Anlage — siehe pins_wurf_lesbar in policies.sql.

-- Ein erkannter Wurf. Die GEMESSENEN Spalten heißen wie in Kegel_CV
-- (lane, pins_count, pins, video_time_s, displayed_*), damit dessen Versand
-- ohne Übersetzungsschicht schreiben kann; die ZUGEORDNETEN tragen unsere Namen.
create table if not exists erkannter_wurf (
  id            bigint generated always as identity primary key,
  erkenner_id   uuid not null references erkenner(id) on delete cascade,

  -- gemessen
  lane          int  not null,                -- Bahn laut Erkenner (siehe bahn_zuordnung)
  pins_count    int  not null,                -- gefallene Kegel in diesem Wurf
  pins          int[],                        -- welche (1..9); Anzahl == pins_count
  recorded_at   timestamptz not null default now(),
  video_time_s  real,                         -- Zeitpunkt im Video/Stream, je Lauf ab 0
  video_id      text,                         -- welche Aufnahme/Übertragung

  -- abgelesen, nur Beleg: was die Tafel zeigte. NULL = nicht sicher gelesen.
  -- NIE zum Rechnen benutzen — pins_count ist die einzige gemessene Wahrheit.
  displayed_throw_number int,
  displayed_pin_count    int,
  displayed_foul_count   int,
  displayed_total        int,
  board_jpeg             text,                -- Base64-JPEG der Tafel nach dem Wurf
  board_before_jpeg      text,                -- und davor (die Aufstellung)

  -- zugeordnet (von der App, beim Übernehmen)
  spiel_id       uuid references spiel(id) on delete cascade,
  satz_block_id  uuid references satz_block(id) on delete cascade,
  wurf_index     int,                         -- Index im block_json.wuerfe
  uebernommen_am timestamptz,
  verworfen_grund text                        -- gesetzt = bewusst NICHT übernommen
);
-- Der Arbeitsindex: die noch nicht zugeordneten Würfe eines Erkenners, neueste
-- zuerst. Partiell, weil genau diese Zeilen gesucht werden — alle anderen sind
-- erledigt und würden den Index nur aufblähen.
create index if not exists idx_erkannter_wurf_offen
  on erkannter_wurf (erkenner_id, recorded_at desc)
  where satz_block_id is null and verworfen_grund is null;
create index if not exists idx_erkannter_wurf_spiel on erkannter_wurf (spiel_id);
create index if not exists idx_erkannter_wurf_block on erkannter_wurf (satz_block_id);

-- Ein Wurf gehört zu höchstens einer Stelle im Satz. Ohne diese Regel könnten
-- zwei Zeilen auf denselben Wurf zeigen und die Korrekturquote wäre wertlos.
create unique index if not exists idx_erkannter_wurf_stelle
  on erkannter_wurf (satz_block_id, wurf_index)
  where satz_block_id is not null;

-- Für `erkenner_puls` (policies.sql): die letzten Zeilen eines Erkenners, egal
-- ob zugeordnet. Der partielle Index oben hilft dafür nicht — er lässt genau
-- die Zeilen weg, die ein laufendes Spiel schon übernommen hat, und die sind
-- das beste Lebenszeichen.
create index if not exists idx_erkannter_wurf_puls
  on erkannter_wurf (erkenner_id, recorded_at desc);

drop trigger if exists trg_erkannter_wurf_gesehen on erkannter_wurf;
create trigger trg_erkannter_wurf_gesehen after insert on erkannter_wurf
  for each row execute function pins_erkenner_gesehen();

-- Realtime: die App bekommt neue Würfe, während gespielt wird.
-- Gleiche Form wie oben — `duplicate_object` heißt: steht schon in der Publikation.
do $$
begin
  begin execute 'alter publication supabase_realtime add table erkannter_wurf'; exception when duplicate_object then null; end;
end $$;
