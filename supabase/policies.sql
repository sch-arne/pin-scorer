-- =============================================================================
-- Pins-Scorer — Row-Level-Security (RLS)
-- =============================================================================
-- NACH schema.sql im Supabase SQL-Editor ausführen. Idempotent (drop policy if
-- exists vor jedem create). Setzt voraus, dass "Anonymous Sign-In" im Supabase-
-- Projekt aktiviert ist (Authentication → Providers → Anonymous).
--
-- Rechte hängen am ACCOUNT (auth.uid()), nie an einer Geräte-ID (siehe schema.sql):
--   * Mitgliedschaft  = spiel_geraet.konto / wettkampf_geraet.konto
--   * Erfassungs-Lock = spiel_spieler.besitzer_konto (trägt trg_spieler_besitz_konto ein)
-- Die Geräte-ID (besitzer_geraet, satz_block.geraet) ist nur ein Etikett: sie ist clientseitig
-- erzeugt und lässt sich an jedes Konto binden. Bis migrations/001 hing die Mitgliedschaft an
-- ihr — damit ließ sich ein fremdes Gerät samt seiner Spiele übernehmen.
--
-- Durchgesetzte Garantien:
--  * Nur Accounts, die einem Spiel BEIGETRETEN sind, dürfen es lesen/beschreiben.
--  * Würfe (satz_block) eines Spielers darf NUR der Account schreiben, der ihn hält
--    (besitzer_konto = auth.uid()). Zwischen den EIGENEN Geräten koordiniert die App
--    (Heartbeat/Übernehmen); fremde Accounts sind DB-hart gesperrt.
--  * Setup/Config des Spiels verwaltet nur der Ersteller (spiel.besitzer).
--  * Die eigene Statistik-Historie ist über profil_id = auth.uid() lesbar.
-- =============================================================================

-- Helfer: Gehört die Geräte-ID zum aktuellen Account (auth.uid())?
-- security definer, damit die Policy `geraet` lesen darf, ohne selbst RLS auszulösen.
create or replace function pins_ist_mein_geraet(p_geraet uuid)
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from geraet where id = p_geraet and konto = auth.uid()
  );
$$;

-- Helfer: Ist der aktuelle Account (über EINES seiner Geräte) einem WETTKAMPF beigetreten?
-- security definer, damit die Policy wettkampf_geraet lesen darf, ohne selbst RLS auszulösen.
create or replace function pins_ist_wettkampf_mitglied(p_wettkampf uuid)
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from wettkampf_geraet wg
    where wg.wettkampf_id = p_wettkampf and wg.konto = auth.uid()
  );
$$;

-- Helfer: Ist der aktuelle Account (über EINES seiner Geräte) dem Spiel beigetreten?
-- Zwei Wege zur Mitgliedschaft:
--   1) direkt am Spiel (spiel_geraet) — der klassische Einzelspiel-Beitritt, ODER
--   2) am WETTKAMPF, zu dem das Spiel als Durchgang gehört (spiel.wettkampf_id).
-- Weg 2 öffnet automatisch auch später ergänzte Durchgänge, ohne pro Durchgang neu
-- beizutreten. Wirkt auf alle Policies, die pins_ist_mitglied nutzen (select der
-- spiel/spiel_spieler/satz_block/spiel_ergebnis sowie das Übernehmen von Spielern).
create or replace function pins_ist_mitglied(p_spiel uuid)
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from spiel_geraet sg
    where sg.spiel_id = p_spiel and sg.konto = auth.uid()
  ) or exists (
    select 1
    from spiel s
    join wettkampf_geraet wg on wg.wettkampf_id = s.wettkampf_id
    where s.id = p_spiel and wg.konto = auth.uid()
  );
$$;

-- Helfer: Ist der aktuelle Account (auth.uid()) der ERSTELLER des Spiels?
-- Getrennt von der Mitgliedschaft (pins_ist_mitglied): der Ersteller darf seine EIGENEN
-- Spiele auf JEDEM seiner Geräte vollständig lesen (Aufstellung + Würfe + Ergebnisse),
-- auch ohne dass dieses Gerät dem Spiel je beigetreten ist. So erscheinen beendete
-- Spiele geräteübergreifend in den Statistiken und lassen sich dort wieder aufrufen.
-- security definer, damit die Policy `spiel` lesen darf, ohne selbst RLS auszulösen.
create or replace function pins_ist_spiel_besitzer(p_spiel uuid)
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from spiel where id = p_spiel and besitzer = auth.uid()
  );
$$;

-- Helfer: die LizenzID/Passnummer des aktuellen Accounts (profil.passnummer von auth.uid()).
-- Ein Spieler darf SEINE Ergebniszeilen (spiel_ergebnis.passnummer) auch in fremd erfassten
-- Spielen lesen, ohne dem Spiel beigetreten zu sein — Grundlage für die Statistik „meine
-- Ergebnisse aus fremden Spielen". Gibt NULL zurück, wenn kein Profil / keine Passnummer.
-- security definer, damit die Policy profil lesen darf, ohne selbst RLS auszulösen.
create or replace function pins_meine_passnummer()
returns text
language sql security definer stable
set search_path = public as $$
  select passnummer from profil where id = auth.uid();
$$;

-- Helfer: Ist meine LizenzID (profil.passnummer) in DIESEM Spiel als Spieler geführt?
-- Basis ist der Ergebnis-Snapshot (spiel_ergebnis.passnummer, bei Spielende geschrieben) —
-- also nur für BEENDETE Spiele wirksam. Erlaubt es einem Spieler, ein fremd erfasstes Spiel,
-- in dem er selbst gespielt hat, vollständig zu ÖFFNEN (Auswertung/Wurfprotokoll aller
-- Mitspieler), ohne ihm beigetreten zu sein. security definer, um RLS-Rekursion zu vermeiden.
create or replace function pins_lizenz_im_spiel(p_spiel uuid)
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from spiel_ergebnis e
    where e.spiel_id = p_spiel
      and e.passnummer is not null
      and e.passnummer = pins_meine_passnummer()
  );
$$;

-- Helfer: Ist der aktuelle Account für die erweiterten Anlagen-Funktionen freigeschaltet?
-- (Whitelist `freischaltung`, vom Betreiber per SQL gepflegt.) security definer, damit die
-- Policy/Frontend die Tabelle prüfen kann, ohne selbst RLS auszulösen. Wird in dieser Etappe
-- nur zur Status-Anzeige genutzt; die Feature-Gates folgen mit den erweiterten Funktionen.
create or replace function pins_ist_freigeschaltet()
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (select 1 from freischaltung where konto = auth.uid());
$$;

grant execute on function pins_ist_freigeschaltet() to anon, authenticated;

-- Einem Spiel per Beitritts-Code beitreten. security definer, weil das beitretende
-- Gerät das Spiel noch nicht lesen darf (Henne/Ei). p_geraet muss zum aufrufenden
-- Account gehören; die Mitgliedschaft wird auf DIESES Gerät eingetragen.
drop function if exists spiel_beitreten(text);
create or replace function spiel_beitreten(p_code text, p_geraet uuid)
returns uuid
language plpgsql security definer
set search_path = public as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from geraet where id = p_geraet and konto = auth.uid()) then
    raise exception 'Unbekanntes Gerät (nicht zu diesem Account registriert)';
  end if;
  select id into v_id from spiel where beitritts_code = upper(p_code);
  if v_id is null then
    raise exception 'Ungültiger Beitritts-Code';
  end if;
  insert into spiel_geraet (spiel_id, geraet, konto)
    values (v_id, p_geraet, auth.uid())
    on conflict (spiel_id, konto, geraet) do nothing;
  return v_id;
end;
$$;

grant execute on function spiel_beitreten(text, uuid) to anon, authenticated;

-- Einem WETTKAMPF per Beitritts-Code beitreten (RPC). Wie spiel_beitreten, aber trägt
-- das Gerät in wettkampf_geraet ein. Über pins_ist_mitglied öffnet das automatisch alle
-- Durchgang-Spiele des Wettkampfs (auch später ergänzte) — kein Beitritt je Durchgang nötig.
drop function if exists wettkampf_beitreten(text, uuid);
create or replace function wettkampf_beitreten(p_code text, p_geraet uuid)
returns uuid
language plpgsql security definer
set search_path = public as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from geraet where id = p_geraet and konto = auth.uid()) then
    raise exception 'Unbekanntes Gerät (nicht zu diesem Account registriert)';
  end if;
  select id into v_id from wettkampf where beitritts_code = upper(p_code);
  if v_id is null then
    raise exception 'Ungültiger Beitritts-Code';
  end if;
  insert into wettkampf_geraet (wettkampf_id, geraet, konto)
    values (v_id, p_geraet, auth.uid())
    on conflict (wettkampf_id, konto, geraet) do nothing;
  return v_id;
end;
$$;

grant execute on function wettkampf_beitreten(text, uuid) to anon, authenticated;

-- Read-only Schnappschuss eines Wettkampfs per Beitritts-Code — für das OBS-Livestream-
-- Overlay. security definer + anon-grant, damit eine OBS-Browser-Quelle (ein eigener,
-- NICHT angemeldeter Browser, evtl. auf einem anderen PC) die Ergebnisse live zeigen kann,
-- OHNE dem Wettkampf als Gerät beizutreten. Gibt AUSSCHLIESSLICH lesbare Ergebnis-Daten
-- zurück (kein Besitz, keine Geräte, keine fremden Profildaten) und nur, wer den Code kennt.
-- Liefert null bei unbekanntem Code. Wirft nichts, schreibt nichts.
--
-- DATENSCHUTZ: `config_json` wird um den Block `sportwinner` bereinigt (jsonb `-`). Er trägt
-- die Passnummern/LizenzIDs und die Sportwinner-internen Spieler-IDs der Aufstellung und hätte
-- hier sonst jeden, der den Code kennt, ohne Login an fremde Verbands-IDs kommen lassen. Der
-- Client schreibt ihn seit `sportwinnerOhnePersonendaten` gar nicht mehr mit hoch — der Filter
-- deckt zusätzlich die bereits gespeicherten Alt-Wettkämpfe ab.
drop function if exists wettkampf_overlay(text);
create or replace function wettkampf_overlay(p_code text)
returns jsonb
language sql security definer stable
set search_path = public as $$
  with wk as (
    -- NUR der read-only ZUSCHAUER-Code. Der Eingabe-Code wurde früher ebenfalls akzeptiert;
    -- das vermischte Lese- und Schreibrecht in einer geteilten OBS-URL. Die App erzeugt die
    -- Overlay-URL ohnehin aus dem Zuschauer-Code (wettkampf-hub.js overlayUrl).
    select id, name, status, config_json - 'sportwinner' as config_json
    from wettkampf where zuschauer_code = upper(p_code)
  )
  select case when not exists (select 1 from wk) then null else
    jsonb_build_object(
      'wettkampf', (select jsonb_build_object(
        'name', w.name, 'status', w.status, 'config', w.config_json) from wk w),
      'spiele', coalesce((
        select jsonb_agg(jsonb_build_object(
          'durchgang_nr', s.durchgang_nr,
          'status', s.status,
          'config', s.config_json,
          'bloecke', coalesce((
            select jsonb_agg(jsonb_build_object(
              'position', sp.position, 'satz', b.satz, 'block', b.block_json))
            from satz_block b
            join spiel_spieler sp on sp.id = b.spieler_id
            where b.spiel_id = s.id
          ), '[]'::jsonb)
        ) order by s.durchgang_nr)
        from spiel s where s.wettkampf_id = (select id from wk)
      ), '[]'::jsonb)
    )
  end;
$$;

grant execute on function wettkampf_overlay(text) to anon, authenticated;

-- Read-only Schnappschuss eines SPIELS per ZUSCHAUER-Code — fürs Live-Zuschauen in der App
-- (Menü „Spiel beitreten" mit einem Zuschauer-Code). Analog zu wettkampf_overlay: security
-- definer + anon-grant, damit auch ein NICHT angemeldetes Gerät zusehen kann, OHNE dem Spiel
-- als Gerät beizutreten. Gibt AUSSCHLIESSLICH lesbare Daten zurück (Setup, Aufstellung, Würfe,
-- Status) — WEDER beitritts_code/zuschauer_code NOCH Besitzer/Geräte. So kann ein Zuschauer
-- weder schreiben noch den Eingabe-Code auslesen. Liefert null bei unbekanntem Code.
drop function if exists spiel_zuschauer(text);
create or replace function spiel_zuschauer(p_code text)
returns jsonb
language sql security definer stable
set search_path = public as $$
  with s as (
    select id, spielart, status, config_json, erstellt_am, aktualisiert_am, anonymisiert_am
    from spiel where zuschauer_code = upper(p_code)
  )
  select case when not exists (select 1 from s) then null else
    jsonb_build_object(
      'spiel', (select jsonb_build_object(
        'id', s.id, 'spielart', s.spielart, 'status', s.status,
        'config_json', s.config_json, 'erstellt_am', s.erstellt_am,
        'aktualisiert_am', s.aktualisiert_am,
        'anonymisiert_am', s.anonymisiert_am) from s),
      'spieler', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', sp.id, 'position', sp.position, 'name', sp.name, 'start_bahn', sp.start_bahn)
          order by sp.position)
        from spiel_spieler sp where sp.spiel_id = (select id from s)
      ), '[]'::jsonb),
      'bloecke', coalesce((
        select jsonb_agg(jsonb_build_object(
          'spieler_id', b.spieler_id, 'satz', b.satz, 'block_json', b.block_json))
        from satz_block b where b.spiel_id = (select id from s)
      ), '[]'::jsonb)
    )
  end;
$$;

grant execute on function spiel_zuschauer(text) to anon, authenticated;

-- Read-only Schnappschuss eines WETTKAMPFS per ZUSCHAUER-Code — für die volle Wettkampf-Ansicht
-- (Hub) im Zuschauer-Modus. Wie spiel_zuschauer, aber inkl. aller Durchgang-Spiele (jeweils mit
-- Aufstellung + Würfen). Der zuschauer_code JEDES Durchgangs ist enthalten, damit der geöffnete
-- Durchgang in der Erfassungs-Ansicht ebenfalls live pollen kann — es ist ein reiner Lese-Code,
-- der kein Eingaberecht gibt. KEIN beitritts_code, KEIN Besitzer/Gerät. Liefert null bei
-- unbekanntem Code.
drop function if exists wettkampf_zuschauer(text);
create or replace function wettkampf_zuschauer(p_code text)
returns jsonb
language sql security definer stable
set search_path = public as $$
  with wk as (
    -- config_json ohne den `sportwinner`-Block (Passnummern/LizenzIDs) — siehe wettkampf_overlay.
    select id, name, datum, status, anlage_id,
           config_json - 'sportwinner' as config_json, erstellt_am, aktualisiert_am
    from wettkampf where zuschauer_code = upper(p_code)
  )
  select case when not exists (select 1 from wk) then null else
    jsonb_build_object(
      'wettkampf', (select jsonb_build_object(
        'id', w.id, 'name', w.name, 'datum', w.datum, 'status', w.status,
        'anlage_id', w.anlage_id, 'config_json', w.config_json,
        'erstellt_am', w.erstellt_am, 'aktualisiert_am', w.aktualisiert_am) from wk w),
      'spiele', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', s.id, 'durchgang_nr', s.durchgang_nr, 'spielart', s.spielart,
          'status', s.status, 'config_json', s.config_json,
          'zuschauer_code', s.zuschauer_code,
          'anonymisiert_am', s.anonymisiert_am,
          'spieler', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', sp.id, 'position', sp.position, 'name', sp.name, 'start_bahn', sp.start_bahn)
              order by sp.position)
            from spiel_spieler sp where sp.spiel_id = s.id
          ), '[]'::jsonb),
          'bloecke', coalesce((
            select jsonb_agg(jsonb_build_object(
              'spieler_id', b.spieler_id, 'satz', b.satz, 'block_json', b.block_json))
            from satz_block b where b.spiel_id = s.id
          ), '[]'::jsonb)
        ) order by s.durchgang_nr)
        from spiel s where s.wettkampf_id = (select id from wk)
      ), '[]'::jsonb)
    )
  end;
$$;

grant execute on function wettkampf_zuschauer(text) to anon, authenticated;

-- Verbindung eines SPIELS kappen, OHNE das Spiel zu löschen. Entwertet den Beitritts-Code
-- (kein Beitreten mehr) und entfernt ALLE Geräte-Mitgliedschaften (auch fremder Accounts) —
-- dafür security definer, weil die normale RLS (spiel_geraet_delete) nur eigene Geräte-Zeilen
-- löschen ließe. Die Wurf-/Aufstellungs-/Ergebnisdaten (spiel_spieler, satz_block,
-- spiel_ergebnis) BLEIBEN erhalten. Nur der Ersteller (spiel.besitzer) darf.
drop function if exists spiel_verbindung_kappen(uuid);
create or replace function spiel_verbindung_kappen(p_spiel uuid)
returns void
language plpgsql security definer
set search_path = public as $$
begin
  if not exists (select 1 from spiel where id = p_spiel and besitzer = auth.uid()) then
    raise exception 'Nicht berechtigt';
  end if;
  update spiel set beitritts_code = null, zuschauer_code = null where id = p_spiel;
  delete from spiel_geraet where spiel_id = p_spiel;
end;
$$;

grant execute on function spiel_verbindung_kappen(uuid) to anon, authenticated;

-- Verbindung eines WETTKAMPFS kappen, OHNE ihn zu löschen. Entwertet den Wettkampf-Code
-- (kein Beitreten, kein Overlay mehr) und entfernt alle wettkampf_geraet-Mitgliedschaften.
-- Zusätzlich für JEDEN Durchgang: dessen Code entwerten + spiel_geraet leeren — sonst blieben
-- Durchgänge über die Wettkampf-Mitgliedschaft (pins_ist_mitglied, Weg 2) erreichbar. Alle
-- Ergebnisdaten bleiben erhalten. Nur der Ersteller (wettkampf.besitzer) darf.
drop function if exists wettkampf_verbindung_kappen(uuid);
create or replace function wettkampf_verbindung_kappen(p_wettkampf uuid)
returns void
language plpgsql security definer
set search_path = public as $$
begin
  if not exists (select 1 from wettkampf where id = p_wettkampf and besitzer = auth.uid()) then
    raise exception 'Nicht berechtigt';
  end if;
  update wettkampf set beitritts_code = null, zuschauer_code = null where id = p_wettkampf;
  delete from wettkampf_geraet where wettkampf_id = p_wettkampf;
  update spiel set beitritts_code = null, zuschauer_code = null where wettkampf_id = p_wettkampf;
  delete from spiel_geraet
    where spiel_id in (select id from spiel where wettkampf_id = p_wettkampf);
end;
$$;

grant execute on function wettkampf_verbindung_kappen(uuid) to anon, authenticated;

-- --- Verbergen (der „Löschen"-Weg für alles, was in der Datenbank liegt) -----
--
-- Bewusst KEINE security-definer-RPC und bewusst kein Eingriff an der gemeinsamen Zeile:
-- Verbergen ist eine rein persönliche Notiz. Wer etwas bei sich entfernt, schreibt eine
-- Zeile in `verborgen` und fliegt damit selbst aus seinen Listen — Spiel, Beitritts- und
-- Zuschauer-Code, OBS-Overlay und alle anderen Geräte bleiben unangetastet.
--
-- Ein früherer Entwurf setzte stattdessen `spiel.verborgen_am` und kappte dabei den
-- Freigabe-Link. Das traf alle Beteiligten mit und ist zurückgenommen; die beiden
-- Funktionen von damals werden hier entfernt (sie halten keine Daten).
drop function if exists spiel_verbergen(uuid);
drop function if exists wettkampf_verbergen(uuid);

-- Beim Verbergen die EIGENE Zuordnung an diesen Spielen lösen: „das war ich" wird
-- zurückgenommen, an der Aufstellung (spiel_spieler) wie an der Ergebniszeile
-- (spiel_ergebnis). Sonst bliebe mein Konto an einem Spiel hängen, das ich bei mir entfernt
-- habe — und meine_ergebnisse_beanspruchen() würde die Zeile bei jedem Öffnen der Statistik
-- erneut für mich beanspruchen.
--
-- Angefasst werden ausschließlich Zeilen, die auf MICH zeigen (profil_id = auth.uid()).
-- Name, Würfe und Ergebnis bleiben unverändert stehen, und die Zuordnungen der Mitspieler
-- rührt das nicht an — es ist dieselbe Operation wie ergebnis_zuordnung_loesen, nur für ein
-- ganzes Spiel auf einmal.
--
-- ACHTUNG: das allein genügt NICHT. Steht die eigene LizenzID an der Ergebniszeile
-- (spiel_ergebnis.passnummer), findet pullMeineErgebnisse sie weiterhin — die Passnummer ist
-- die Aufzeichnung, wer gespielt hat, und wird bewusst nicht gelöscht. Ausgeblendet wird
-- deshalb weiterhin über die Tabelle `verborgen`; das hier räumt zusätzlich die Zuordnung ab.
--
-- Was geloest wird, wird zugleich AN DER verborgen-ZEILE NOTIERT (Spalte `zuordnung`) — sonst
-- waere „das war ich" nach dem Entfernen unwiederbringlich und der Papierkorb koennte ein
-- Spiel zwar wieder sichtbar machen, aber nicht mehr in die eigene Statistik zuruecklegen.
drop function if exists zuordnung_loesen_fuer_spiele(uuid[]);
create or replace function zuordnung_loesen_fuer_spiele(p_spiele uuid[])
returns void
language plpgsql security definer
set search_path = public as $$
declare
  v_ich  uuid := auth.uid();
  v_sid  uuid;
  v_erg  uuid[];
  v_spl  uuid[];
begin
  if v_ich is null or p_spiele is null then
    return;
  end if;
  foreach v_sid in array p_spiele loop
    select coalesce(array_agg(id), '{}'::uuid[]) into v_erg
      from spiel_ergebnis where spiel_id = v_sid and profil_id = v_ich;
    select coalesce(array_agg(id), '{}'::uuid[]) into v_spl
      from spiel_spieler  where spiel_id = v_sid and profil_id = v_ich;
    if cardinality(v_erg) = 0 and cardinality(v_spl) = 0 then
      continue;
    end if;
    update spiel_ergebnis set profil_id = null where id = any (v_erg);
    update spiel_spieler  set profil_id = null where id = any (v_spl);
    -- Die Notiz haengt an MEINER verborgen-Zeile; liegt keine vor (Aufruf ausserhalb des
    -- Verbergens), geht sie ins Leere und das Loesen gilt trotzdem.
    update verborgen
       set zuordnung = jsonb_build_object('ergebnisse', to_jsonb(v_erg), 'spieler', to_jsonb(v_spl))
     where konto = v_ich and art = 'spiel' and objekt_id = v_sid;
  end loop;
end;
$$;

grant execute on function zuordnung_loesen_fuer_spiele(uuid[]) to authenticated;

-- --- Papierkorb: einen Eintrag zurueckholen ----------------------------------
--
-- Das Gegenstueck zum Verbergen und die einzige Stelle, die es rueckgaengig macht. Beides
-- gehoert in EINE Anweisung, weil die Reihenfolge zaehlt: erst die notierte Zuordnung
-- zurueckgeben (sie steht in der verborgen-Zeile), dann die Zeile loeschen. Andersherum
-- waere die Notiz weg, bevor sie gelesen wurde.
--
-- Ein Wettkampf zieht seine Durchgaenge mit — genau die Menge, die verbergeWettkampf
-- seinerzeit verborgen hat. Zurueckgegeben werden ausschliesslich Zeilen, die noch FREI sind
-- (profil_id is null): hat sich in der Zwischenzeit jemand anders zugeordnet, bleibt das so.
-- Rueckgabe: Anzahl der entfernten verborgen-Zeilen (0 = da war nichts).
drop function if exists papierkorb_wiederherstellen(text, uuid);
create or replace function papierkorb_wiederherstellen(p_art text, p_objekt uuid)
returns int
language plpgsql security definer
set search_path = public as $$
declare
  v_ich uuid := auth.uid();
  v_ids uuid[];
  v_n   int := 0;
  rec   record;
begin
  if v_ich is null or p_objekt is null or p_art not in ('spiel', 'wettkampf') then
    return 0;
  end if;

  if p_art = 'wettkampf' then
    select coalesce(array_agg(id), '{}'::uuid[]) into v_ids
      from spiel where wettkampf_id = p_objekt;
  end if;
  v_ids := coalesce(v_ids, '{}'::uuid[]) || p_objekt;

  for rec in
    select zuordnung from verborgen
     where konto = v_ich and art = 'spiel' and objekt_id = any (v_ids)
       and zuordnung is not null
  loop
    update spiel_ergebnis set profil_id = v_ich
     where profil_id is null
       and id in (select j.wert::uuid
                    from jsonb_array_elements_text(coalesce(rec.zuordnung -> 'ergebnisse', '[]'::jsonb)) as j(wert));
    update spiel_spieler set profil_id = v_ich
     where profil_id is null
       and id in (select j.wert::uuid
                    from jsonb_array_elements_text(coalesce(rec.zuordnung -> 'spieler', '[]'::jsonb)) as j(wert));
  end loop;

  delete from verborgen where konto = v_ich and objekt_id = any (v_ids);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

grant execute on function papierkorb_wiederherstellen(text, uuid) to authenticated;

-- --- RLS aktivieren ----------------------------------------------------------
alter table geraet          enable row level security;
alter table wettkampf       enable row level security;
alter table wettkampf_geraet enable row level security;
alter table profil          enable row level security;
alter table anlage          enable row level security;
alter table bahn            enable row level security;
alter table freischaltung   enable row level security;
alter table spiel           enable row level security;
alter table spiel_geraet    enable row level security;
alter table spiel_spieler   enable row level security;
alter table satz_block      enable row level security;
alter table spiel_ergebnis  enable row level security;
alter table verborgen       enable row level security;
alter table konto_uebergabe enable row level security;  -- keine Policies: nur über die RPCs

-- =============================================================================
-- geraet — jedes Gerät sieht/verwaltet nur die eigenen Bindungen (konto = ich)
-- =============================================================================
drop policy if exists geraet_select on geraet;
create policy geraet_select on geraet for select
  using (konto = auth.uid());

drop policy if exists geraet_insert on geraet;
create policy geraet_insert on geraet for insert
  with check (konto = auth.uid());

drop policy if exists geraet_update on geraet;
create policy geraet_update on geraet for update
  using (konto = auth.uid()) with check (konto = auth.uid());

drop policy if exists geraet_delete on geraet;
create policy geraet_delete on geraet for delete
  using (konto = auth.uid());

-- =============================================================================
-- verborgen — was ICH bei mir entfernt habe. Streng self-only: niemand sieht oder
-- ändert die Notizen eines anderen, und niemand kann für ein fremdes Konto etwas
-- verbergen. Auf welches Spiel die Zeile zeigt, ist absichtlich NICHT geprüft —
-- sie sagt nur „zeig mir das nicht mehr" und gibt keine Rechte.
-- =============================================================================
drop policy if exists verborgen_select on verborgen;
create policy verborgen_select on verborgen for select
  using (konto = auth.uid());

drop policy if exists verborgen_insert on verborgen;
create policy verborgen_insert on verborgen for insert
  with check (konto = auth.uid());

drop policy if exists verborgen_delete on verborgen;
create policy verborgen_delete on verborgen for delete
  using (konto = auth.uid());

-- =============================================================================
-- profil — nur die eigene Zeile
-- =============================================================================
drop policy if exists profil_select on profil;
create policy profil_select on profil for select
  using (id = auth.uid());

drop policy if exists profil_insert on profil;
create policy profil_insert on profil for insert
  with check (id = auth.uid());

drop policy if exists profil_update on profil;
create policy profil_update on profil for update
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists profil_delete on profil;
create policy profil_delete on profil for delete
  using (id = auth.uid());

-- Öffentliche Sicht: NUR (id, anzeigename). Der Anzeigename darf für Mitspieler / im
-- Livestream sichtbar sein; alle übrigen profil-Spalten (vorname/nachname/verein/
-- passnummer) bleiben durch die self-only-RLS der Basistabelle privat.
--
-- Die View läuft mit den Rechten ihres Owners (security_invoker = off) und umgeht damit
-- bewusst die RLS der Basistabelle — legt aber ausschließlich anzeigename offen.
-- WICHTIG: security_invoker muss `off` bleiben (sonst greift wieder self-only und Fremde
-- sehen nichts), und die Basistabelle `profil` wird NIE an anon/authenticated ge-grantet.
create or replace view profil_public
  with (security_invoker = off) as
  select id, anzeigename from profil;

-- NICHT an `anon`: die View hat keinen Zeilenfilter, ein anon-Grant hätte also die
-- Anzeigenamen ALLER Accounts ohne Login auslesbar gemacht. Angemeldete Nutzer reichen
-- für den geplanten Zweck (Mitspieler-Anzeige); der Livestream-Name kommt inzwischen aus
-- der Anonymisierung (pins_spiel_anonymisieren schreibt anzeigename direkt in spiel_spieler).
revoke all on profil_public from anon;
grant select on profil_public to authenticated;

-- =============================================================================
-- spiel — Mitglieder lesen; nur der Ersteller ändert Setup/Status
-- =============================================================================
drop policy if exists spiel_select on spiel;
create policy spiel_select on spiel for select
  using (pins_ist_mitglied(id) or besitzer = auth.uid() or pins_lizenz_im_spiel(id));

drop policy if exists spiel_insert on spiel;
create policy spiel_insert on spiel for insert
  with check (besitzer = auth.uid());

drop policy if exists spiel_update on spiel;
create policy spiel_update on spiel for update
  using (besitzer = auth.uid()) with check (besitzer = auth.uid());

drop policy if exists spiel_delete on spiel;
create policy spiel_delete on spiel for delete
  using (besitzer = auth.uid());

-- =============================================================================
-- spiel_geraet — Mitgliedschaft (Konto + Geräte-Etikett)
--  * Ersteller trägt sich selbst ein (Beitritt anderer via spiel_beitreten).
--  * Jeder sieht NUR seine eigenen Zeilen. Früher auch die der übrigen Mitglieder — damit
--    lagen deren Geräte-IDs offen, und genau die ließen sich übernehmen. Die App liest die
--    Tabelle ohnehin nicht.
--  * Jeder kann seine eigene Mitgliedschaft wieder verlassen.
-- =============================================================================
drop policy if exists spiel_geraet_select on spiel_geraet;
create policy spiel_geraet_select on spiel_geraet for select
  using (konto = auth.uid());

drop policy if exists spiel_geraet_insert on spiel_geraet;
create policy spiel_geraet_insert on spiel_geraet for insert
  with check (
    konto = auth.uid()
    and pins_ist_mein_geraet(geraet)
    and exists (select 1 from spiel where id = spiel_id and besitzer = auth.uid())
  );

drop policy if exists spiel_geraet_delete on spiel_geraet;
create policy spiel_geraet_delete on spiel_geraet for delete
  using (konto = auth.uid());

-- =============================================================================
-- wettkampf — Mitglieder lesen; nur der Ersteller ändert Stammdaten/Status
-- (Config der Durchgänge bleibt am jeweiligen spiel; hier nur die Klammer.)
-- =============================================================================
drop policy if exists wettkampf_select on wettkampf;
create policy wettkampf_select on wettkampf for select
  using (pins_ist_wettkampf_mitglied(id) or besitzer = auth.uid());

drop policy if exists wettkampf_insert on wettkampf;
create policy wettkampf_insert on wettkampf for insert
  with check (besitzer = auth.uid());

drop policy if exists wettkampf_update on wettkampf;
create policy wettkampf_update on wettkampf for update
  using (besitzer = auth.uid()) with check (besitzer = auth.uid());

drop policy if exists wettkampf_delete on wettkampf;
create policy wettkampf_delete on wettkampf for delete
  using (besitzer = auth.uid());

-- =============================================================================
-- wettkampf_geraet — Wettkampf-Mitgliedschaft (Konto + Geräte-Etikett)
--  * Ersteller trägt sich selbst ein; Beitritt anderer via wettkampf_beitreten.
--  * Jeder sieht NUR seine eigenen Zeilen (Begründung wie bei spiel_geraet).
--  * Jeder kann seine eigene Mitgliedschaft wieder verlassen.
-- =============================================================================
drop policy if exists wettkampf_geraet_select on wettkampf_geraet;
create policy wettkampf_geraet_select on wettkampf_geraet for select
  using (konto = auth.uid());

drop policy if exists wettkampf_geraet_insert on wettkampf_geraet;
create policy wettkampf_geraet_insert on wettkampf_geraet for insert
  with check (
    konto = auth.uid()
    and pins_ist_mein_geraet(geraet)
    and exists (select 1 from wettkampf where id = wettkampf_id and besitzer = auth.uid())
  );

drop policy if exists wettkampf_geraet_delete on wettkampf_geraet;
create policy wettkampf_geraet_delete on wettkampf_geraet for delete
  using (konto = auth.uid());

-- =============================================================================
-- spiel_spieler — Roster + Besitz-Lock
--  * Mitglieder lesen alle Teilnehmer.
--  * Ersteller legt die Aufstellung an / löscht sie.
--  * Jedes Mitglied darf einen Spieler ÜBERNEHMEN (besitzer_geraet = eigenes Gerät)
--    oder FREIGEBEN (NULL) — Höflichkeits-/stale-Regeln setzt die App durch.
-- =============================================================================
drop policy if exists spiel_spieler_select on spiel_spieler;
create policy spiel_spieler_select on spiel_spieler for select
  using (pins_ist_mitglied(spiel_id) or pins_ist_spiel_besitzer(spiel_id) or pins_lizenz_im_spiel(spiel_id));

drop policy if exists spiel_spieler_insert on spiel_spieler;
create policy spiel_spieler_insert on spiel_spieler for insert
  with check (
    exists (select 1 from spiel where id = spiel_id and besitzer = auth.uid())
    and besitzer_geraet is null
    and (profil_id is null or profil_id = auth.uid())
  );

-- USING (alte Zeile): der Ersteller darf immer; ein Mitglied darf nur übernehmen,
-- wenn der Spieler frei ist, bereits dem EIGENEN Account gehört oder der Vorbesitzer
-- inaktiv ist (heartbeat älter als 30s / nie gesetzt). So kann kein FREMDER Account
-- einen aktiv bespielten Spieler an sich reißen — Regel "ein Spieler, ein Gerät".
-- WITH CHECK (neue Zeile): als Besitzer nur ein EIGENES Gerät eintragen (das Konto dazu
-- trägt trg_spieler_besitz_konto ein) oder freigeben.
-- profil_id ("das bin ICH als Spieler") schützt NICHT diese Policy, sondern derselbe Trigger:
-- WITH CHECK sieht nur die neue Zeile und hätte deshalb JEDES Update auf einer Zeile verboten,
-- die ein Mitspieler per spieler_bin_ich für sich markiert hat — auch den Heartbeat des
-- erfassenden Geräts, dessen Lock dann nach 30 s verfiel. Der Trigger greift nur, wenn sich
-- profil_id tatsächlich ändert.
drop policy if exists spiel_spieler_update on spiel_spieler;
create policy spiel_spieler_update on spiel_spieler for update
  using (
    exists (select 1 from spiel where id = spiel_id and besitzer = auth.uid())
    or (
      pins_ist_mitglied(spiel_id)
      and (
        besitzer_geraet is null
        or besitzer_konto = auth.uid()
        or heartbeat_am is null
        or heartbeat_am < now() - interval '30 seconds'
      )
    )
  )
  with check (
    pins_ist_mitglied(spiel_id)
    and (besitzer_geraet is null
         or (besitzer_konto = auth.uid() and pins_ist_mein_geraet(besitzer_geraet)))
  );

-- Das KONTO hinter dem Lock. Die App schreibt nur besitzer_geraet/besitzer_seit (auch ältere,
-- noch gecachte Versionen); dieser Trigger trägt dazu das Konto ein, das den Spieler gerade
-- übernimmt — und nur dann: ein Heartbeat, die Selbstzuordnung (spieler_bin_ich) oder die
-- Anonymisierung ändern den Besitz nicht und lassen besitzer_konto stehen. Die Schreib-Policies
-- für satz_block und spiel_ergebnis prüfen genau diese Spalte.
--
-- Außerdem: profil_id darf sich nur auf null oder auf das EIGENE Konto ändern — sonst könnte
-- ein Mitglied einem fremden Account Ergebnisse unterschieben. Die RPCs, die profil_id setzen
-- (spieler_bin_ich, papierkorb_wiederherstellen, konto_uebergabe_einloesen), schreiben
-- ausnahmslos auth.uid() und bestehen die Prüfung.
create or replace function pins_spieler_besitz_konto()
returns trigger
language plpgsql
set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.profil_id is distinct from old.profil_id
     and new.profil_id is not null
     and new.profil_id is distinct from auth.uid() then
    raise exception 'profil_id darf nur auf das eigene Konto gesetzt werden.'
      using errcode = '42501';
  end if;

  if new.besitzer_geraet is null then
    new.besitzer_konto := null;
  elsif tg_op = 'INSERT' then
    new.besitzer_konto := auth.uid();
  elsif new.besitzer_geraet is distinct from old.besitzer_geraet
     or new.besitzer_seit  is distinct from old.besitzer_seit then
    new.besitzer_konto := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_spieler_besitz_konto on spiel_spieler;
create trigger trg_spieler_besitz_konto before insert or update on spiel_spieler
  for each row execute function pins_spieler_besitz_konto();

drop policy if exists spiel_spieler_delete on spiel_spieler;
create policy spiel_spieler_delete on spiel_spieler for delete
  using (exists (select 1 from spiel where id = spiel_id and besitzer = auth.uid()));

-- =============================================================================
-- satz_block — DER Nebenläufigkeits-Kern
--  * Mitglieder lesen alle Blöcke.
--  * Schreiben (insert/update/delete) NUR, wenn der EIGENE Account den Spieler hält
--    (besitzer_konto), der Spieler zu genau diesem Spiel gehört und der Schreib-Tag
--    (geraet) ein eigenes, registriertes Gerät ist.
-- =============================================================================
drop policy if exists satz_block_select on satz_block;
create policy satz_block_select on satz_block for select
  using (pins_ist_mitglied(spiel_id) or pins_ist_spiel_besitzer(spiel_id) or pins_lizenz_im_spiel(spiel_id));

drop policy if exists satz_block_insert on satz_block;
create policy satz_block_insert on satz_block for insert
  with check (
    pins_ist_mein_geraet(geraet)
    and exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = satz_block.spiel_id
        and s.besitzer_konto = auth.uid()
    )
  );

drop policy if exists satz_block_update on satz_block;
create policy satz_block_update on satz_block for update
  using (
    exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = satz_block.spiel_id
        and s.besitzer_konto = auth.uid()
    )
  )
  with check (
    pins_ist_mein_geraet(geraet)
    and exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = satz_block.spiel_id
        and s.besitzer_konto = auth.uid()
    )
  );

drop policy if exists satz_block_delete on satz_block;
create policy satz_block_delete on satz_block for delete
  using (
    exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = satz_block.spiel_id
        and s.besitzer_konto = auth.uid()
    )
  );

-- =============================================================================
-- spiel_ergebnis — Snapshot bei Spielende
--  * Lesbar für Mitglieder UND für die eigene Person (Historie über Spiele hinweg).
--  * Schreibt der Account, der den Spieler hält (besitzer_konto).
-- =============================================================================
drop policy if exists spiel_ergebnis_select on spiel_ergebnis;
create policy spiel_ergebnis_select on spiel_ergebnis for select
  using (
    pins_ist_mitglied(spiel_id)
    or pins_ist_spiel_besitzer(spiel_id)
    or profil_id = auth.uid()
    or (passnummer is not null and passnummer = pins_meine_passnummer())
    or pins_lizenz_im_spiel(spiel_id)
  );

-- WITH CHECK zusätzlich: profil_id ("das bin ICH als Spieler") und erfasst_von dürfen nur
-- auf den EIGENEN Account zeigen. Ohne diese Schranke könnte ein Mitglied einem fremden
-- Account beliebige Ergebnisse in dessen Statistik schreiben.
drop policy if exists spiel_ergebnis_insert on spiel_ergebnis;
create policy spiel_ergebnis_insert on spiel_ergebnis for insert
  with check (
    exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = spiel_ergebnis.spiel_id
        and s.besitzer_konto = auth.uid()
    )
    and (profil_id is null or profil_id = auth.uid())
    and (erfasst_von is null or erfasst_von = auth.uid())
  );

drop policy if exists spiel_ergebnis_update on spiel_ergebnis;
create policy spiel_ergebnis_update on spiel_ergebnis for update
  using (
    exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = spiel_ergebnis.spiel_id
        and s.besitzer_konto = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from spiel_spieler s
      where s.id = spieler_id and s.spiel_id = spiel_ergebnis.spiel_id
        and s.besitzer_konto = auth.uid()
    )
    and (profil_id is null or profil_id = auth.uid())
    and (erfasst_von is null or erfasst_von = auth.uid())
  );

-- =============================================================================
-- anlage — jeder darf LESEN (auf Anlagen spielen); Anlegen jeder eingeloggte Account;
-- Ändern/Löschen nur der Besitzer.
-- =============================================================================
-- Alte owner-only-Policy entfernen (sie blockierte das Fremd-Lesen).
drop policy if exists anlage_all on anlage;

drop policy if exists anlage_select on anlage;
create policy anlage_select on anlage for select
  using (true);

drop policy if exists anlage_insert on anlage;
create policy anlage_insert on anlage for insert
  with check (besitzer = auth.uid());

drop policy if exists anlage_update on anlage;
create policy anlage_update on anlage for update
  using (besitzer = auth.uid()) with check (besitzer = auth.uid());

drop policy if exists anlage_delete on anlage;
create policy anlage_delete on anlage for delete
  using (besitzer = auth.uid());

-- =============================================================================
-- bahn — für alle lesbar; Schreiben nur der Besitzer der zugehörigen Anlage.
-- =============================================================================
drop policy if exists bahn_select on bahn;
create policy bahn_select on bahn for select
  using (true);

drop policy if exists bahn_insert on bahn;
create policy bahn_insert on bahn for insert
  with check (exists (select 1 from anlage a where a.id = anlage_id and a.besitzer = auth.uid()));

drop policy if exists bahn_update on bahn;
create policy bahn_update on bahn for update
  using (exists (select 1 from anlage a where a.id = anlage_id and a.besitzer = auth.uid()))
  with check (exists (select 1 from anlage a where a.id = anlage_id and a.besitzer = auth.uid()));

drop policy if exists bahn_delete on bahn;
create policy bahn_delete on bahn for delete
  using (exists (select 1 from anlage a where a.id = anlage_id and a.besitzer = auth.uid()));

-- =============================================================================
-- freischaltung — nur lesen, nur die eigene Zeile. Schreiben ausschließlich per SQL /
-- Service-Role (der Betreiber pflegt die Whitelist im SQL-Editor). Keine Client-Writes.
-- =============================================================================
drop policy if exists freischaltung_select on freischaltung;
create policy freischaltung_select on freischaltung for select
  using (konto = auth.uid());

-- =============================================================================
-- Konto-Löschung (DSGVO) — self-service, atomar
-- -----------------------------------------------------------------------------
-- Der Client (anon/authenticated) darf auth.users NICHT selbst löschen — das braucht
-- erhöhte Rechte. Diese Funktion läuft `security definer` (als Owner) und löscht
-- ausschließlich die Daten des AUFRUFERS (auth.uid()).
--
-- WICHTIG (FK-Verhalten, siehe schema.sql): spiel.besitzer, spiel_spieler.profil_id und
-- spiel_ergebnis.profil_id sind ON DELETE SET NULL. Ein reines DELETE der auth.users-Zeile
-- würde daher die vom Nutzer erstellten Spiele + Sätze als personenbezogene Restdaten
-- stehen lassen. Deshalb werden eigene Spiele (und eigene Ergebnis-Snapshots in fremden
-- Spielen) hier EXPLIZIT gelöscht; profil + geraet kaskadieren über auth.users.
create or replace function konto_loeschen()
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid    uuid := auth.uid();
  v_pass   text;
  v_spiele uuid[];
begin
  if v_uid is null then
    raise exception 'nicht angemeldet';
  end if;

  -- Eigene LizenzID merken, SOLANGE das Profil noch existiert (es kaskadiert in Schritt 4 weg).
  select passnummer into v_pass from profil where id = v_uid;

  -- 1a) Eigene Wettkämpfe -> kaskadiert wettkampf_geraet UND die Durchgang-Spiele
  --     (spiel.wettkampf_id ON DELETE CASCADE) inkl. deren spiel_spieler/satz_block/…
  delete from wettkampf where besitzer = v_uid;

  -- 1b) Restliche eigene (Einzel-)Spiele -> kaskadiert spiel_geraet, spiel_spieler,
  --     satz_block, spiel_ergebnis dieser Spiele (alle ON DELETE CASCADE auf spiel_id).
  delete from spiel where besitzer = v_uid;

  -- 2) Eigene Ergebnis-Snapshots in FREMDEN Spielen vollständig entfernen
  --    (statt nur profil_id auf NULL zu setzen).
  delete from spiel_ergebnis where profil_id = v_uid;

  -- 3) Als SPIELER (nicht als Erfasser) hinterlassene Spuren in fremd erfassten Spielen:
  --    Ergebniszeilen, die über die eigene LizenzID zuzuordnen sind, sowie die LizenzID an
  --    der Aufstellung. Ohne diesen Schritt bliebe die eigene Verbands-ID in Spielen stehen,
  --    die ein anderer Account (z.B. der Vereins-PC) erfasst hat. Der Name in spiel_spieler
  --    wird zusätzlich neutralisiert, sofern das Spiel bereits anonymisiert wurde — bei noch
  --    laufenden Spielen bleibt er, damit die laufende Erfassung nicht zerreißt.
  if v_pass is not null then
    delete from spiel_ergebnis where passnummer = v_pass;

    -- Betroffene Spiele merken, SOLANGE die LizenzID sie noch auffindbar macht.
    select array_agg(distinct sp.spiel_id) into v_spiele
      from spiel_spieler sp where sp.passnummer = v_pass;

    -- 3a) Aufstellung: LizenzID + Konto-Zuordnung entfernen. Der Name wird nur in bereits
    --     ANONYMISIERTEN (beendeten) Spielen neutralisiert — in noch laufenden bleibt er,
    --     damit die aktive Erfassung nicht mitten im Spiel zerreißt.
    update spiel_spieler sp
       set passnummer = null,
           profil_id  = null,
           name = case
             when exists (select 1 from spiel s
                           where s.id = sp.spiel_id and s.anonymisiert_am is not null)
               then pins_platzhalter_name(
                      (select w.config_json -> 'mannschaften' from spiel s
                         left join wettkampf w on w.id = s.wettkampf_id where s.id = sp.spiel_id),
                      (select s.config_json -> 'spielerListe' from spiel s where s.id = sp.spiel_id),
                      sp.position)
             else sp.name
           end
     where sp.passnummer = v_pass;

    -- 3b) Die ZWEITE Namenskopie nachziehen: spiel.config_json.spielerListe[].name. Der
    --     Anzeigename stünde dort sonst weiter, obwohl das Profil gelöscht wird. Es genügt,
    --     die geänderte Position zu schreiben — das weckt trg_spiel_anonymisieren, der die
    --     ganze Liste wieder aus spiel_spieler (jetzt neutral) aufbaut.
    update spiel s
       set config_json = jsonb_set(s.config_json,
             array['spielerListe', sp.position::text, 'name'], to_jsonb(sp.name))
      from spiel_spieler sp
     where sp.spiel_id = s.id
       and s.id = any(v_spiele)
       and s.anonymisiert_am is not null
       and sp.name is distinct from (s.config_json #>> array['spielerListe', sp.position::text, 'name']);
  end if;

  -- 4) Auth-User -> kaskadiert profil + geraet (ON DELETE CASCADE) sowie die
  --    auth-internen identities/sessions.
  delete from auth.users where id = v_uid;
end;
$$;

revoke all on function konto_loeschen() from public;
grant execute on function konto_loeschen() to authenticated;

-- =============================================================================
-- Anonymisierung bei Spiel- UND Wettkampfende (DSGVO / Datenminimierung)
-- -----------------------------------------------------------------------------
-- Leitidee: Klarnamen sind nur so lange nötig, wie sie gebraucht werden — nämlich
-- WÄHREND des Spiels (Mitspieler-Geräte, Zuschauer, Livestream-Overlay). Sobald ein
-- Spiel auf `beendet` steht, ersetzt der Trigger die Namen serverseitig:
--
--   1) Hat ein Spieler eine LizenzID (spiel_spieler.passnummer), zu der ein Profil mit
--      derselben passnummer existiert, steht künftig dessen ÖFFENTLICHER Anzeigename
--      (profil.anzeigename) da — der Betroffene hat ihn selbst gewählt und freigegeben.
--   2) Sonst ein neutraler Platzhalter ("<Mannschaft> <Pos>" bzw. "Spieler N") — exakt
--      die Bezeichnung, die buildDurchgangGame/computeGameStats ohnehin verwenden.
--
-- Beide Namenskopien werden ersetzt: spiel_spieler.name UND
-- spiel.config_json.spielerListe[].name — sonst lieferten die Zuschauer-/Overlay-RPCs
-- weiter die Klarnamen aus dem config_json.
--
-- Geräte, die WÄHREND des Spiels verbunden waren, behalten die Klarnamen in ihrer lokalen
-- Kopie (Client-seitiger Merge in sync.js mergeSpielerNamen) — nur die DB und alle, die erst
-- danach beitreten/pullen, sehen die anonymisierte Fassung.
--
-- ZWEI Auslöser, weil einer nachweislich nicht reicht:
--   * trg_spiel_anonymisieren   — ein Einzelspiel geht auf 'beendet'. Ein DURCHGANG eines
--     noch laufenden Wettkampfs ist ausgenommen (er wird während des Livestreams weiter
--     mit Namen angezeigt) — ihn zieht der Wettkampf-Trigger nach.
--   * trg_wettkampf_anonymisieren — der WETTKAMPF geht auf 'beendet': dann werden ALLE
--     seine Durchgänge nachgezogen, auch die, die nie einen Statuswechsel gesehen haben
--     (z.B. schon fertig geteilt) oder deren Status-Push scheiterte. Vorher blieb in genau
--     diesen Durchgängen der Klarname stehen, während der zuletzt gespielte anonym war.
-- Beide teilen sich die eigentliche Regel in pins_anonymisierte_liste().
-- =============================================================================

-- Neutraler Platzhalter für eine Spieler-Position: "<Mannschaftsname> <teamPos>", sonst
-- "Spieler N". p_teams = wettkampf.config_json->'mannschaften' (kann null sein),
-- p_liste = spiel.config_json->'spielerListe', p_pos = 0-basierte Position.
create or replace function pins_platzhalter_name(p_teams jsonb, p_liste jsonb, p_pos int)
returns text
language plpgsql immutable
set search_path = public as $$
declare
  v_eintrag jsonb := p_liste -> p_pos;          -- spielerListe[p_pos] (null-sicher)
  v_teampos text  := v_eintrag ->> 'teamPos';
  v_team    text;
begin
  if v_teampos is not null then
    select t ->> 'name' into v_team
      from jsonb_array_elements(coalesce(p_teams, '[]'::jsonb)) t
     where t ->> 'id' = (v_eintrag ->> 'mannschaftId')
     limit 1;
  end if;
  if v_team is not null then
    return v_team || ' ' || v_teampos;          -- "Grün-Weiß Osnabrück 3"
  end if;
  return 'Spieler ' || (p_pos + 1);             -- Einzelspiel-Fallback (wie computeGameStats)
end;
$$;

-- Anonymisiert die Aufstellung EINES Spiels und liefert das angepasste config_json zurück.
-- Herzstück beider Trigger (Spielende UND Wettkampfende), damit es genau EINE Fassung der
-- Regel gibt.
--   p_frisch = true  -> Namen NEU bestimmen (Anzeigename über LizenzID, sonst Platzhalter)
--                       und in spiel_spieler schreiben.
--   p_frisch = false -> nichts neu bestimmen, nur die (bereits anonymisierten) Namen aus
--                       spiel_spieler ins config_json spiegeln. Das fängt ein nachträglich
--                       gepushtes config_json wieder ein, das die lokalen Klarnamen trägt.
create or replace function pins_anonymisierte_liste(
  p_spiel uuid, p_config jsonb, p_wettkampf uuid, p_frisch boolean)
returns jsonb
language plpgsql security definer
set search_path = public as $$
declare
  r        record;
  v_name   text;
  v_teams  jsonb;
  v_liste  jsonb := p_config -> 'spielerListe';
begin
  if jsonb_typeof(v_liste) is distinct from 'array' then
    -- Kein Aufstellungs-Array im config_json -> nur die Aufstellungstabelle behandeln.
    v_liste := null;
  end if;

  -- Mannschaftsnamen des Wettkampfs für den neutralen Platzhalter (null bei Einzelspielen).
  select w.config_json -> 'mannschaften' into v_teams
    from wettkampf w where w.id = p_wettkampf;

  -- passnummer bevorzugt aus der Aufstellung; ersatzweise aus dem Ergebnis-Snapshot. Der
  -- Fallback deckt Spiele ab, die geteilt wurden, BEVOR es spiel_spieler.passnummer gab
  -- (dort trägt nur spiel_ergebnis die LizenzID).
  for r in
    select sp.id, sp.position, sp.name,
           coalesce(sp.passnummer,
                    (select e.passnummer from spiel_ergebnis e
                      where e.spieler_id = sp.id and e.passnummer is not null limit 1)) as passnummer
      from spiel_spieler sp where sp.spiel_id = p_spiel
  loop
    if p_frisch then
      v_name := null;
      if r.passnummer is not null then
        select nullif(btrim(p.anzeigename), '') into v_name
          from profil p where p.passnummer = r.passnummer limit 1;
      end if;
      if v_name is null then
        v_name := pins_platzhalter_name(v_teams, p_config -> 'spielerListe', r.position);
      end if;
      update spiel_spieler set name = v_name where id = r.id;
    else
      v_name := r.name;
    end if;
    if v_liste is not null and v_liste -> r.position is not null then
      v_liste := jsonb_set(v_liste, array[r.position::text, 'name'], to_jsonb(v_name));
    end if;
  end loop;

  if v_liste is null then return p_config; end if;
  return jsonb_set(p_config, '{spielerListe}', v_liste);
end;
$$;

create or replace function pins_spiel_anonymisieren()
returns trigger
language plpgsql security definer
set search_path = public as $$
declare
  v_frisch boolean := (new.anonymisiert_am is null);
begin
  -- Ein DURCHGANG eines noch laufenden Wettkampfs behaelt seine Klarnamen. Der Wettkampf ist
  -- erst vorbei, wenn ALLE Durchgaenge fertig sind — bis dahin laeuft der Livestream weiter,
  -- und das Overlay (wie jedes beigetretene Geraet und jeder Zuschauer) liest die Aufstellung
  -- aus der Datenbank. Ohne diese Ausnahme verlor die Mannschaft ihre Namen, sobald der erste
  -- Durchgang fertig war — mitten im Wettkampf. Nachgezogen wird am Wettkampfende
  -- (trg_wettkampf_anonymisieren, greift JEDEN Durchgang mit anonymisiert_am is null);
  -- bleibt der Statuswechsel aus (offline, fremdes Geraet, Abbruch), holt es die Frist
  -- (pins_klarnamen_frist, 48 h nach der letzten Aktivitaet).
  if v_frisch and new.wettkampf_id is not null
     and exists (select 1 from wettkampf w
                  where w.id = new.wettkampf_id and w.status is distinct from 'beendet') then
    return new;
  end if;

  new.config_json := pins_anonymisierte_liste(new.id, new.config_json, new.wettkampf_id, v_frisch);
  if v_frisch then
    new.anonymisiert_am := now();
  end if;
  return new;
end;
$$;

-- Feuert
--   * beim Übergang auf `beendet` (die eigentliche Anonymisierung),
--   * bei jedem weiteren config_json-Schreibvorgang auf einem beendeten Spiel,
--   * und bei jedem config_json-Schreibvorgang auf einem BEREITS anonymisierten Spiel,
--     unabhängig vom Status. Der letzte Fall ist nötig, seit auch ein noch nicht beendeter
--     Durchgang am Wettkampfende anonymisiert wird (trg_wettkampf_anonymisieren): ohne ihn
--     würde das nächste pushConfig des erfassenden Geräts die Klarnamen zurückschreiben.
drop trigger if exists trg_spiel_anonymisieren on spiel;
create trigger trg_spiel_anonymisieren before update on spiel
  for each row
  when ((new.status = 'beendet'
         and (old.status is distinct from 'beendet'
              or new.config_json is distinct from old.config_json))
        or (new.anonymisiert_am is not null
            and new.config_json is distinct from old.config_json))
  execute function pins_spiel_anonymisieren();

-- --- Wettkampfende: ALLE Durchgänge auf einmal -------------------------------
-- Der Spiel-Trigger hängt am Statuswechsel EINES Durchgangs. Das reicht nicht:
--   * Durchgänge, die schon ALS `beendet` eingefügt wurden (Wettkampf erst nach dem ersten
--     Durchgang geteilt, nachgereichter Durchgang), haben nie einen Statuswechsel gesehen;
--   * ein Statuswechsel, dessen Push scheiterte (offline, fremdes Gerät), fehlt ganz.
-- In beiden Fällen blieben die Klarnamen einzelner Durchgänge stehen, während andere längst
-- anonymisiert waren. Deshalb zieht das Wettkampfende jeden noch offenen Durchgang nach.
create or replace function pins_wettkampf_anonymisieren()
returns trigger
language plpgsql security definer
set search_path = public as $$
declare
  r record;
begin
  for r in
    select s.id, s.config_json from spiel s
     where s.wettkampf_id = new.id and s.anonymisiert_am is null
  loop
    -- anonymisiert_am wird MIT gesetzt: der Spiel-Trigger, den dieses UPDATE weckt, sieht
    -- dadurch p_frisch = false und spiegelt nur noch (idempotent) dieselben Namen.
    update spiel
       set config_json     = pins_anonymisierte_liste(r.id, r.config_json, new.id, true),
           anonymisiert_am = now()
     where id = r.id;
  end loop;
  return null;
end;
$$;

drop trigger if exists trg_wettkampf_anonymisieren on wettkampf;
create trigger trg_wettkampf_anonymisieren after update on wettkampf
  for each row
  when (new.status = 'beendet' and old.status is distinct from 'beendet')
  execute function pins_wettkampf_anonymisieren();

-- =============================================================================
-- Ergebnis nachträglich dem eigenen Account zuordnen
-- -----------------------------------------------------------------------------
-- Für Spiele ohne LizenzID (Training/Freizeit) und für Alt-Daten, deren profil_id durch die
-- Migration in schema.sql gelöst wurde: der Nutzer markiert in den Statistiken, welcher
-- Spieler er war. security definer, weil die normale spiel_ergebnis_update-Policy den
-- Geräte-Besitz des Spielers verlangt — den hat ein anderes Gerät womöglich längst abgegeben.
-- Setzt NUR auf den eigenen Account und NUR auf noch freie Zeilen (profil_id is null), und
-- nur, wenn der Aufrufer das Spiel ohnehin lesen darf.
drop function if exists ergebnis_mir_zuordnen(uuid);
create or replace function ergebnis_mir_zuordnen(p_ergebnis uuid)
returns boolean
language plpgsql security definer
set search_path = public as $$
declare v_n int := 0;
begin
  if auth.uid() is null then
    raise exception 'nicht angemeldet';
  end if;
  update spiel_ergebnis e
     set profil_id = auth.uid()
   where e.id = p_ergebnis
     and e.profil_id is null
     and (pins_ist_mitglied(e.spiel_id)
          or pins_ist_spiel_besitzer(e.spiel_id)
          or pins_lizenz_im_spiel(e.spiel_id));
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

grant execute on function ergebnis_mir_zuordnen(uuid) to authenticated;

-- Gegenstück: eine irrtümliche Zuordnung wieder lösen (nur die eigene).
drop function if exists ergebnis_zuordnung_loesen(uuid);
create or replace function ergebnis_zuordnung_loesen(p_ergebnis uuid)
returns void
language sql security definer
set search_path = public as $$
  update spiel_ergebnis set profil_id = null
   where id = p_ergebnis and profil_id = auth.uid();
$$;

grant execute on function ergebnis_zuordnung_loesen(uuid) to authenticated;

-- =============================================================================
-- „Das bin ich" — Selbst-Zuordnung an der Aufstellung (auch für Mitspieler)
-- -----------------------------------------------------------------------------
-- Damit ein Mitspieler seine Ergebnisse in die EIGENE Statistik bekommt, ohne dass er das
-- Spiel erfasst hat und ohne dass er eine LizenzID hinterlegt hat, markiert er sich an der
-- Aufstellung selbst: spiel_spieler.profil_id = sein Konto.
--
-- Warum als security-definer-RPC und nicht über die normale Policy?
--   spiel_spieler_update ist an den ERFASSUNGS-Lock gebunden (besitzer_geraet muss ein eigenes
--   Gerät sein, oder der Spieler ist frei/inaktiv). Das schützt die Wurf-Hoheit — solange der
--   Vereins-PC aktiv erfasst, dürfte ein Mitspieler die Zeile also gar nicht anfassen. Diese
--   Regel wird bewusst NICHT gelockert; die Frage „wer bin ich" hat mit der Wurf-Hoheit nichts
--   zu tun und bekommt deshalb einen eigenen, eng begrenzten Weg.
--
-- Sicherheit: geschrieben wird AUSSCHLIESSLICH auth.uid(). Eine fremde profil_id ist über
-- diesen Weg unmöglich, und eine bereits von jemand anderem beanspruchte Zeile wird nicht
-- überschrieben. Voraussetzung ist Lese-Zugriff auf das Spiel (Mitglied, Ersteller oder die
-- eigene LizenzID steht darin).
drop function if exists spieler_bin_ich(uuid);
create or replace function spieler_bin_ich(p_spieler uuid)
returns boolean
language plpgsql security definer
set search_path = public as $$
declare
  v_spiel uuid;
  v_alt   uuid;
begin
  if auth.uid() is null then
    raise exception 'nicht angemeldet';
  end if;
  select spiel_id, profil_id into v_spiel, v_alt from spiel_spieler where id = p_spieler;
  if v_spiel is null then
    return false;
  end if;
  if not (pins_ist_mitglied(v_spiel)
          or pins_ist_spiel_besitzer(v_spiel)
          or pins_lizenz_im_spiel(v_spiel)) then
    raise exception 'Kein Zugriff auf dieses Spiel';
  end if;
  -- In einem aus Sportwinner importierten Wettkampf ist die Zuordnung durch die amtliche
  -- Aufstellung (LizenzID je Spieler) bereits festgelegt. Eine manuelle Selbstzuordnung ist
  -- dort nicht vorgesehen — sie könnte die amtliche Zuordnung überstimmen und jemandem fremde
  -- Ergebnisse in die Statistik schreiben. Nur manuell angelegte Wettkämpfe und Einzelspiele
  -- (ohne LizenzIDen) lassen die Selbstmarkierung zu. Der Client blendet sie dort ohnehin aus;
  -- diese Prüfung setzt die Regel serverseitig durch.
  if exists (
    select 1 from spiel s
      join wettkampf w on w.id = s.wettkampf_id
     where s.id = v_spiel and w.config_json ->> 'quelle' = 'sportwinner'
  ) then
    raise exception 'In einem Sportwinner-Wettkampf erfolgt die Zuordnung über die LizenzID.';
  end if;
  if v_alt is not null and v_alt <> auth.uid() then
    return false; -- gehört bereits einem anderen Konto: nicht überschreiben
  end if;
  -- Eine Person kann in einem Spiel nur EINE Position sein: eigene Altmarkierung lösen.
  update spiel_spieler set profil_id = null
   where spiel_id = v_spiel and profil_id = auth.uid() and id <> p_spieler;
  update spiel_spieler set profil_id = auth.uid() where id = p_spieler;
  return true;
end;
$$;

grant execute on function spieler_bin_ich(uuid) to authenticated;

-- Gegenstück: die eigene Markierung wieder lösen (nur die eigene).
drop function if exists spieler_bin_ich_loesen(uuid);
create or replace function spieler_bin_ich_loesen(p_spieler uuid)
returns void
language sql security definer
set search_path = public as $$
  update spiel_spieler set profil_id = null
   where id = p_spieler and profil_id = auth.uid();
$$;

grant execute on function spieler_bin_ich_loesen(uuid) to authenticated;

-- Noch freie Ergebniszeilen beanspruchen, deren Aufstellungs-Zeile ICH SELBST markiert habe.
-- Nötig, weil die Ergebniszeilen der ERFASSER schreibt (z.B. der Vereins-PC für alle 12
-- Spieler) und die RLS ihm bewusst verbietet, eine fremde profil_id einzutragen — die
-- Zuordnung holt sich der Spieler daher selbst ab, sobald er online ist.
-- Schreibt ausschließlich auth.uid() und nur auf Zeilen, die noch niemandem gehören.
drop function if exists meine_ergebnisse_beanspruchen();
create or replace function meine_ergebnisse_beanspruchen()
returns int
language plpgsql security definer
set search_path = public as $$
declare v_n int := 0;
begin
  if auth.uid() is null then
    return 0;
  end if;
  update spiel_ergebnis e
     set profil_id = auth.uid()
    from spiel_spieler sp
   where sp.id = e.spieler_id
     and sp.profil_id = auth.uid()
     and e.profil_id is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

grant execute on function meine_ergebnisse_beanspruchen() to authenticated;

-- =============================================================================
-- Übergabe anonym -> Konto (Tabelle konto_uebergabe, siehe schema.sql)
-- -----------------------------------------------------------------------------
-- Zwei Schritte, weil zwischen ihnen die Session wechselt: VOR dem Login stellt die anonyme
-- Session den Schein aus, NACH dem Login löst das neue Konto ihn ein. Wer den Schein hat,
-- hatte die anonyme Session. Mehr Nachweis gab es vorher (die gemeinsame Geräte-ID) auch nicht
-- — nur lässt sich der Schein, anders als die Geräte-ID, nicht aus fremden Daten ablesen.
drop function if exists konto_uebergabe_vorbereiten();
create or replace function konto_uebergabe_vorbereiten()
returns uuid
language plpgsql security definer
set search_path = public as $$
declare
  v_token uuid;
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) is not true then
    raise exception 'Nur eine anonyme Session kann ihre Spiele übergeben.';
  end if;
  delete from konto_uebergabe
   where von = auth.uid() or erstellt_am < now() - interval '24 hours';
  insert into konto_uebergabe (von) values (auth.uid()) returning token into v_token;
  return v_token;
end;
$$;

grant execute on function konto_uebergabe_vorbereiten() to authenticated;

-- Löst den Schein ein und zieht alles, was an der anonymen Session hing, auf das aufrufende
-- Konto um: Mitgliedschaften, eigene Spiele/Wettkämpfe, gehaltene Spieler, „das bin ich",
-- selbst erfasste Ergebnisse und die eigenen Ausblendungen. Rückgabe: Anzahl der
-- übernommenen Mitgliedschaften und Spiele/Wettkämpfe (0 = Schein unbekannt, abgelaufen oder
-- schon eingelöst — dann passiert nichts).
drop function if exists konto_uebergabe_einloesen(uuid);
create or replace function konto_uebergabe_einloesen(p_token uuid)
returns int
language plpgsql security definer
set search_path = public as $$
declare
  v_ich uuid := auth.uid();
  v_von uuid;
  v_n   int := 0;
  v_k   int;
begin
  if v_ich is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Nur ein angemeldetes Konto kann eine Übergabe einlösen.';
  end if;
  delete from konto_uebergabe where erstellt_am < now() - interval '24 hours';
  delete from konto_uebergabe where token = p_token returning von into v_von;
  if v_von is null or v_von = v_ich then
    return 0;
  end if;

  insert into spiel_geraet (spiel_id, geraet, konto, beigetreten_am)
    select spiel_id, geraet, v_ich, beigetreten_am from spiel_geraet where konto = v_von
    on conflict do nothing;
  get diagnostics v_k = row_count; v_n := v_n + v_k;
  delete from spiel_geraet where konto = v_von;

  insert into wettkampf_geraet (wettkampf_id, geraet, konto, beigetreten_am)
    select wettkampf_id, geraet, v_ich, beigetreten_am from wettkampf_geraet where konto = v_von
    on conflict do nothing;
  get diagnostics v_k = row_count; v_n := v_n + v_k;
  delete from wettkampf_geraet where konto = v_von;

  update spiel     set besitzer = v_ich where besitzer = v_von;
  get diagnostics v_k = row_count; v_n := v_n + v_k;
  update wettkampf set besitzer = v_ich where besitzer = v_von;
  get diagnostics v_k = row_count; v_n := v_n + v_k;

  update spiel_spieler  set besitzer_konto = v_ich where besitzer_konto = v_von;
  update spiel_spieler  set profil_id      = v_ich where profil_id      = v_von;
  update spiel_ergebnis set erfasst_von    = v_ich where erfasst_von    = v_von;
  update spiel_ergebnis set profil_id      = v_ich where profil_id      = v_von;

  insert into verborgen (konto, art, objekt_id, verborgen_am, zuordnung)
    select v_ich, art, objekt_id, verborgen_am, zuordnung from verborgen where konto = v_von
    on conflict do nothing;
  delete from verborgen where konto = v_von;

  return v_n;
end;
$$;

grant execute on function konto_uebergabe_einloesen(uuid) to authenticated;

-- =============================================================================
-- Frist für Klarnamen
-- -----------------------------------------------------------------------------
-- Die Anonymisierung hängt an einem Statuswechsel auf 'beendet'. Den setzt nur das Gerät des
-- Erstellers, und ein abgebrochenes, vergessenes oder offline beendetes Spiel sieht ihn nie —
-- dessen Klarnamen blieben unbegrenzt in der Datenbank (Speicherbegrenzung, Art. 5 Abs. 1 e
-- DSGVO). Diese Funktion zieht sie nach einer Frist nach, unabhängig vom Status:
--   * 48 Stunden nach der letzten Aktivität, sobald gespielt wurde (ein Wurf oder ein fertiger
--     Satz liegt vor),
--   * 14 Tage nach der letzten Änderung, solange nichts gespielt ist — ein Wettkampf wird oft
--     Tage vorher angelegt und geteilt und braucht die Namen am Spieltag noch.
-- Letzte Aktivität = das jüngste von spiel.aktualisiert_am, satz_block.aktualisiert_am und
-- spiel_spieler.heartbeat_am. Läuft stündlich per pg_cron (migrations/002_klarnamen_frist.sql);
-- kein Client darf sie aufrufen.
--
-- Wird ein Spiel nach Ablauf der Frist doch fortgesetzt, behält das erfassende Gerät die Namen
-- lokal (mergeSpielerNamen); neu beitretende Geräte, Zuschauer und Overlay sehen Platzhalter.
-- Dasselbe Update wie pins_wettkampf_anonymisieren: anonymisiert_am wird MIT gesetzt, der
-- dadurch geweckte trg_spiel_anonymisieren spiegelt nur noch.
create or replace function pins_klarnamen_frist()
returns int
language plpgsql security definer
set search_path = public as $$
declare
  r   record;
  v_n int := 0;
begin
  for r in
    select s.id, s.config_json, s.wettkampf_id
      from spiel s
      left join lateral (
        select max(b.aktualisiert_am) as zuletzt,
               bool_or(
                 case when jsonb_typeof(b.block_json -> 'wuerfe') = 'array'
                      then jsonb_array_length(b.block_json -> 'wuerfe') > 0
                      else false end
                 or (b.block_json ->> 'done') = 'true'
               ) as gespielt
          from satz_block b where b.spiel_id = s.id
      ) w on true
      left join lateral (
        select max(sp.heartbeat_am) as zuletzt from spiel_spieler sp where sp.spiel_id = s.id
      ) h on true
     where s.anonymisiert_am is null
       and greatest(s.aktualisiert_am, w.zuletzt, h.zuletzt)
           < now() - case when coalesce(w.gespielt, false) then interval '48 hours'
                          else interval '14 days' end
  loop
    update spiel
       set config_json     = pins_anonymisierte_liste(r.id, r.config_json, r.wettkampf_id, true),
           anonymisiert_am = now()
     where id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

revoke all on function pins_klarnamen_frist() from public, anon, authenticated;

-- =============================================================================
-- Keine LizenzIDs im Wettkampf-config_json
-- -----------------------------------------------------------------------------
-- config_json.sportwinner.spieler[] trug früher je Spieler `pass` (LizenzID) und `extId`
-- (Sportwinner-interne ID). Der Client entfernt beides seit sportwinnerOhnePersonendaten
-- (js/logic/wettkampf-build.js) vor dem Hochladen, und die Zuschauer-/Overlay-RPCs lassen den
-- Block ganz weg — Mitglieder lasen die Altbestände aber weiter. Dieser Trigger macht die Regel
-- serverseitig verbindlich, auch gegen ältere, noch gecachte App-Versionen; den Altbestand
-- räumt migrations/003_altbestand_lizenz.sql über ihn auf. `seiten` und `slot` bleiben: das
-- Rückschreiben an Sportwinner adressiert ausschließlich darüber.
create or replace function pins_wettkampf_ohne_personendaten()
returns trigger
language plpgsql
set search_path = public as $$
begin
  if jsonb_typeof(new.config_json #> '{sportwinner,spieler}') = 'array' then
    new.config_json := jsonb_set(new.config_json, '{sportwinner,spieler}', coalesce((
      select jsonb_agg(case when jsonb_typeof(e) = 'object' then e - 'pass' - 'extId' else e end
                       order by i)
        from jsonb_array_elements(new.config_json #> '{sportwinner,spieler}') with ordinality as t(e, i)
    ), '[]'::jsonb));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_wettkampf_ohne_personendaten on wettkampf;
create trigger trg_wettkampf_ohne_personendaten before insert or update of config_json on wettkampf
  for each row execute function pins_wettkampf_ohne_personendaten();

-- =============================================================================
-- Wurferkennung (erkenner / erkannter_wurf)
-- =============================================================================
-- Der Erkenner hat einen EIGENEN Login (erkenner.konto) und darf damit genau
-- eines: Würfe für seine eigene erkenner_id einfügen. Kein select, kein update,
-- kein delete, kein Blick in Spiele, Profile oder Namen.
--
-- WARUM so eng: Der Rechner steht offen an der Bahn. Ein Service-Role-Key dort
-- wäre ein Generalschlüssel für die ganze Datenbank; mit diesem Login ist der
-- schlimmste Fall "jemand schleust falsche Würfe ein", und Passwort ändern
-- genügt als Reparatur. Deshalb schreibt der Erkenner auch nur die GEMESSENEN
-- Spalten — er kann die Zuordnung gar nicht setzen, weil er die Zeile nach dem
-- Einfügen nicht mehr anfassen darf.
--
-- MEHRERE SPIELE GLEICHZEITIG AUF EINER ANLAGE sind vorgesehen, nicht die
-- Ausnahme: eine Kamera sieht alle vier Tafeln, auf Bahn 2+3 läuft ein Spiel,
-- auf 4+5 ein anderes. Deshalb entscheidet über das Lesen und Zuordnen eines
-- Wurfs nicht die ANLAGE, sondern die BAHN: Wer in Spiel A erfasst, sieht die
-- Würfe der Bahnen von Spiel A — und die von Spiel B nicht.
alter table erkenner        enable row level security;
alter table erkannter_wurf  enable row level security;

-- Policies zuerst lösen: Sie hängen an den Helfern darunter und würden in einer
-- Datenbank, in der eine frühere Fassung steht, deren Umbau blockieren.
drop policy if exists erkenner_select on erkenner;
drop policy if exists erkannter_wurf_select on erkannter_wurf;
drop policy if exists erkannter_wurf_update on erkannter_wurf;
drop policy if exists erkannter_wurf_delete on erkannter_wurf;
drop function if exists pins_erkenner_lesbar(uuid);

-- Helfer: Wer verwaltet diesen Erkenner? Das ist, wer ihn eingetragen hat, und
-- wem die Anlage gehört, an der er hängt. Verwalten heißt: alles sehen und auch
-- löschen dürfen — das ist der Weg, die Tafelbilder eines Spieltags wieder
-- loszuwerden. security definer, damit die Policy `anlage` lesen darf, ohne
-- selbst RLS auszulösen.
create or replace function pins_erkenner_verwalter(p_erkenner uuid)
returns boolean
language sql security definer stable
set search_path = public as $$
  select exists (
    select 1 from erkenner e
     where e.id = p_erkenner
       and (e.besitzer = auth.uid()
            or exists (select 1 from anlage a
                        where a.id = e.anlage_id and a.besitzer = auth.uid()))
  );
$$;

grant execute on function pins_erkenner_verwalter(uuid) to authenticated;

-- Helfer: Welche BAHNNUMMER meint eine gemeldete `lane` dieses Erkenners?
-- Vier Fälle, in dieser Reihenfolge:
--   1) Der Erkenner ist an genau eine Bahn gekoppelt (bahn_id) — dann gilt die,
--      und was auf der Tafel steht, ist unerheblich.
--   2) Sein Umfang (`bahnen`) ist genau EINE Bahn — dasselbe Argument: Ein
--      Telefon auf dem Stativ vor einer Tafel liest nur sie. Was es dort als
--      Bahnnummer liest, ändert daran nichts.
--   3) `bahn_zuordnung` übersetzt sie ({"1":2,...}) — für Tafeln ohne
--      kalibrierte Bahnnummern, die Kegel_CV von links durchzählt.
--   4) Sonst IST die gemeldete Zahl die Bahnnummer.
--
-- SPIEGELT `bahnFuerLane` in js/logic/erkennung-zuordnung.js. Liefen die beiden
-- auseinander, wäre die Folge „Zeile nicht sichtbar", nie „Wurf falsch
-- zugeordnet" — zugeordnet wird allein in der App.
create or replace function pins_erkenner_bahn(p_erkenner uuid, p_lane int)
returns int
language sql security definer stable
set search_path = public as $$
  select coalesce(
    (select b.nummer from erkenner e join bahn b on b.id = e.bahn_id
      where e.id = p_erkenner),
    (select e.bahnen[1] from erkenner e
      where e.id = p_erkenner and array_length(e.bahnen, 1) = 1),
    (select (e.bahn_zuordnung ->> p_lane::text)::int from erkenner e
      where e.id = p_erkenner and (e.bahn_zuordnung ->> p_lane::text) ~ '^[0-9]+$'),
    p_lane
  );
$$;

grant execute on function pins_erkenner_bahn(uuid, int) to authenticated;

-- Helfer: Die Bahnen, die ein Spiel bespielt.
--
-- SPIEGELT `laneListOf` in js/logic/bahnwechsel.js — entweder die explizit
-- gewählte `bahnListe` (auch nicht fortlaufend) oder der klassische Bereich
-- ersteBahn … ersteBahn+bahnen-1. Dass dieselbe Regel zweimal steht, ist der
-- Preis dafür, dass die Datenbank sie durchsetzen kann; hier entscheidet sie
-- NUR über Sichtbarkeit. Liefen die beiden auseinander, wäre die Folge "Zeile
-- nicht sichtbar", nie "Wurf falsch zugeordnet" — zugeordnet wird allein in der
-- App.
--
-- NULL bei einem Setup ohne brauchbare Bahnangaben. Die Aufrufer behandeln das
-- als "keine Bahn" und zeigen dann nichts: lieber eine Zeile zu wenig sehen als
-- die eines fremden Spiels.
create or replace function pins_spiel_bahnen(p_spiel uuid)
returns int[]
language sql security definer stable
set search_path = public as $$
  select case
    when jsonb_typeof(s.config_json -> 'bahnListe') = 'array'
         and jsonb_array_length(s.config_json -> 'bahnListe') > 0
      then (select array_agg(w::int)
              from jsonb_array_elements_text(s.config_json -> 'bahnListe') w
             where w ~ '^[0-9]+$')
    when (s.config_json ->> 'ersteBahn') ~ '^[0-9]+$'
         and (s.config_json ->> 'bahnen') ~ '^[1-9][0-9]*$'
      then (select array_agg(n) from generate_series(
              (s.config_json ->> 'ersteBahn')::int,
              (s.config_json ->> 'ersteBahn')::int
                + (s.config_json ->> 'bahnen')::int - 1) n)
    else null::int[]
  end
  from spiel s where s.id = p_spiel;
$$;

grant execute on function pins_spiel_bahnen(uuid) to authenticated;

-- Helfer: Darf ich die Würfe DIESES Erkenners von DIESER Bahn sehen/zuordnen?
--   1) Ich verwalte den Erkenner, ODER
--   2) ich erfasse gerade ein noch nicht beendetes Spiel, das genau diese Bahn
--      bespielt ('setup' ODER 'laufend' -- siehe die Begruendung in der Funktion).
-- Fall 2 ist der Alltag: Dem Tablet an der Bahn gehört weder die Anlage noch
-- der Erkenner — aber es darf die Würfe SEINER Bahnen übernehmen, und nur die.
-- Läuft auf der Anlage parallel ein zweites Spiel, bleiben dessen Bahnen für
-- mich unsichtbar.
-- Ein BEENDETES Spiel zählt nicht: Sonst nähme ein längst fertiges Spiel auf
-- derselben Bahn die Würfe des nächsten für sich in Anspruch.
--
-- Ein Erkenner ohne Anlage (mobiles System) hat über Fall 2 keine Leser: Ohne
-- Anlage gibt es kein Spiel, das seine Bahnen beanspruchen könnte. Bis er einer
-- Anlage zugeordnet ist, sieht nur sein Verwalter die Würfe.
create or replace function pins_wurf_lesbar(p_erkenner uuid, p_lane int)
returns boolean
language sql security definer stable
set search_path = public as $$
  select pins_erkenner_verwalter(p_erkenner) or exists (
    select 1
      from erkenner e
      join spiel s on s.anlage_id = e.anlage_id
     where e.id = p_erkenner
       -- 'setup' MUSS mitgezaehlt werden: Ein geteiltes Spiel, das gerade gespielt
       -- wird, steht hier auf 'setup'. Lokal springt der Status beim ersten Wurf auf
       -- 'laufend' (store.js, saveErfassung), zum Server geschrieben wird er aber erst
       -- beim Beenden. Nur auf 'laufend' zu pruefen hiesse: nie. Die Grenze, auf die es
       -- ankommt, ist 'beendet' -- ein fertiges Spiel darf keine Wuerfe mehr aufnehmen.
       and s.status in ('setup', 'laufend')
       and pins_ist_mitglied(s.id)
       -- Umfang des Erkenners: Eine Zeile von einer Bahn, die gar nicht zu
       -- diesem Gerät gehört, ist eine Fehllesung der Tafelnummer und kein
       -- Wurf. Leeres `bahnen` = kein Umfang hinterlegt, dann wie bisher.
       and (e.bahnen = '{}'::int[]
            or pins_erkenner_bahn(p_erkenner, p_lane) = any (e.bahnen))
       and pins_erkenner_bahn(p_erkenner, p_lane)
             = any (coalesce(pins_spiel_bahnen(s.id), '{}'::int[]))
  );
$$;

grant execute on function pins_wurf_lesbar(uuid, int) to authenticated;

-- Lebenszeichen eines Erkenners — OHNE Wurfdaten.
--
-- Wozu eine eigene Funktion: Die Anlagen-Ansicht will „läuft / schweigt seit
-- drei Stunden" zeigen, und zwar ohne laufendes Spiel. `erkannter_wurf` liegt
-- aber hinter `pins_wurf_lesbar`, und das verlangt genau so ein Spiel. Ohne
-- diesen Weg sähe der Besitzer einer Anlage den Zustand seiner eigenen Geräte
-- nur, während er selbst spielt.
--
-- Herausgegeben werden deshalb nur drei Dinge: wann zuletzt etwas kam, von
-- welchen Bahnen in der letzten Stunde, und wie viele Zeilen das waren. Kein
-- Kegelbild, kein Tafelbild, keine Zuordnung — nichts, was über ein fremdes
-- Spiel etwas verrät.
--
-- `bahnen_zuletzt` ist das Mittel gegen den Fehler, der am Spieltag nicht zu
-- finden ist: Steht dort 1,2,3,4, während die Anlage die Bahnen 2–5 hat, fehlt
-- `bahn_zuordnung`.
--
-- Die Sichtbarkeitsregel ist dieselbe wie bei `erkenner_select`: der Verwalter,
-- oder wer auf dieser Anlage gerade ein nicht beendetes Spiel erfasst.
create or replace function erkenner_puls(p_ids uuid[])
returns table (id uuid, gesehen_am timestamptz, bahnen_zuletzt int[], zeilen_1h int)
language sql security definer stable
set search_path = public as $$
  select e.id,
         e.gesehen_am,
         (select array_agg(x order by x)
            from (select distinct pins_erkenner_bahn(e.id, w.lane) as x
                    from erkannter_wurf w
                   where w.erkenner_id = e.id
                     and w.recorded_at > now() - interval '1 hour') t),
         (select count(*)::int from erkannter_wurf w
           where w.erkenner_id = e.id
             and w.recorded_at > now() - interval '1 hour')
    from erkenner e
   where e.id = any (p_ids)
     and (pins_erkenner_verwalter(e.id)
          or exists (select 1 from spiel s
                      where s.anlage_id = e.anlage_id
                        and s.status in ('setup', 'laufend')
                        and pins_ist_mitglied(s.id)));
$$;

grant execute on function erkenner_puls(uuid[]) to authenticated;

-- Welcher Erkenner klebt hinter diesem Aufkleber-Code?
--
-- Der Aufkleber an der Bahn ist die ABKÜRZUNG für den Ortsnachweis: antippen (NFC) oder
-- scannen (QR), statt ein Kegelbild zu stellen. Nützlich, wenn vor dem ersten Wurf gestartet
-- werden soll — etwa fürs Overlay.
--
-- WARUM EINE EIGENE FUNKTION UND KEIN SELECT: `erkenner_code` darf nur der Verwalter lesen
-- (sonst läse jeder Mitspieler den Aufkleber-Code aus der Ferne, und genau das soll der Code
-- ausschließen). Wer vor dem Aufkleber steht, ist aber meist NICHT der Verwalter, sondern
-- der Erfasser des Abends. Hier ist der Besitz des Codes die Berechtigung — mehr gibt die
-- Funktion auch nicht heraus als das, was auf dem Aufkleber sowieso stehen könnte: welches
-- Gerät das ist.
--
-- Was sie bewusst NICHT tut: etwas ändern. Sie schaltet nichts scharf und gibt kein
-- Leserecht auf Würfe — das bleibt bei `pins_wurf_lesbar`. Der Nachweis FÜHRT, er sperrt
-- nicht (siehe js/logic/erkenner-freigabe.js). Deshalb ist auch Durchprobieren hier wenig
-- wert: Der Gewinn wäre, einen Erkenner zu kennen, dessen Würfe man ohne Spiel an seiner
-- Bahn trotzdem nicht sieht.
create or replace function erkenner_per_tag(p_code text)
returns table (id uuid, name text, art text, anlage_id uuid, bahnen int[])
language sql security definer stable
set search_path = public as $$
  select e.id, e.name, e.art, e.anlage_id, e.bahnen
    from erkenner_code c
    join erkenner e on e.id = c.erkenner_id
   where c.tag_code is not null
     and c.tag_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))
     and e.aktiv;
$$;

grant execute on function erkenner_per_tag(text) to authenticated;

-- --- erkenner ---------------------------------------------------------------
-- Lesen: der Verwalter, der Erkenner selbst (er prüft beim Start seine eigene
-- Zeile) — und wer auf der Anlage erfasst. Letzteres bewusst OHNE Bahnfilter:
-- Die Stammdaten (Name, Anlage, Bahnkopplung, Übersetzung) braucht jedes Gerät,
-- um eine Wurfzeile überhaupt deuten zu können, und sie verraten nichts über
-- ein fremdes Spiel.
create policy erkenner_select on erkenner for select
  using (
    konto = auth.uid()
    or pins_erkenner_verwalter(id)
    or exists (select 1 from spiel s
                where s.anlage_id = erkenner.anlage_id
                  and s.status in ('setup', 'laufend')   -- siehe pins_wurf_lesbar
                  and pins_ist_mitglied(s.id))
  );

-- Anlegen/Ändern/Löschen: nur ein Mensch, und nur an SEINER Anlage. Ein
-- Erkenner ohne Anlage (mobiles System) gehört dem, der ihn einträgt.
drop policy if exists erkenner_insert on erkenner;
create policy erkenner_insert on erkenner for insert
  with check (
    besitzer = auth.uid()
    and (anlage_id is null
         or exists (select 1 from anlage a where a.id = anlage_id and a.besitzer = auth.uid()))
  );

drop policy if exists erkenner_update on erkenner;
create policy erkenner_update on erkenner for update
  using (besitzer = auth.uid())
  with check (
    besitzer = auth.uid()
    and (anlage_id is null
         or exists (select 1 from anlage a where a.id = anlage_id and a.besitzer = auth.uid()))
  );

drop policy if exists erkenner_delete on erkenner;
create policy erkenner_delete on erkenner for delete
  using (besitzer = auth.uid());

-- --- erkenner_code ----------------------------------------------------------
-- NUR der Verwalter, in jede Richtung. Das ist der ganze Zweck der eigenen
-- Tabelle: `erkenner_select` lässt auch Mitspieler auf der Anlage die
-- Stammdaten lesen, und Zeilen-Sicherheit kennt keine Spalten — als Spalte an
-- `erkenner` hätte jeder Mitspieler den Aufkleber-Code mitgelesen, ohne je in
-- der Halle gewesen zu sein.
--
-- Der Erkenner selbst (`erkenner.konto`) steht hier bewusst NICHT: Er löst
-- seinen Code über die Edge-Function ein, die mit `service_role` arbeitet. Ein
-- Gerät an der Bahn braucht kein Leserecht auf Codes — auch nicht auf seinen
-- eigenen.
alter table erkenner_code enable row level security;

drop policy if exists erkenner_code_select on erkenner_code;
create policy erkenner_code_select on erkenner_code for select
  using (pins_erkenner_verwalter(erkenner_id));

drop policy if exists erkenner_code_insert on erkenner_code;
create policy erkenner_code_insert on erkenner_code for insert
  with check (pins_erkenner_verwalter(erkenner_id));

drop policy if exists erkenner_code_update on erkenner_code;
create policy erkenner_code_update on erkenner_code for update
  using (pins_erkenner_verwalter(erkenner_id))
  with check (pins_erkenner_verwalter(erkenner_id));

drop policy if exists erkenner_code_delete on erkenner_code;
create policy erkenner_code_delete on erkenner_code for delete
  using (pins_erkenner_verwalter(erkenner_id));

-- --- erkannter_wurf ---------------------------------------------------------
-- EINFÜGEN: nur der Login des Erkenners, nur für seine eigene erkenner_id, nur
-- solange er aktiv ist. `aktiv = false` ist damit ein echter Aus-Schalter, der
-- nicht vom Gerät an der Bahn abhängt.
-- Die zugeordneten Spalten müssen beim Einfügen LEER sein: zuordnen darf nur
-- die App. Ohne diese Bedingung könnte ein übernommener Erkenner-Login Würfe
-- direkt an eine Stelle im Satz hängen, die ihm nicht gehört.
--
-- GEMESSEN am 11.11.2026, und es sieht wie ein Fehler der Regel aus, ist aber keiner:
-- Ein `insert ... RETURNING` scheitert hier, weil RETURNING zusätzlich die LESE-Erlaubnis
-- für die neue Zeile verlangt — und lesen darf der Erkenner gerade nicht. Postgres meldet
-- dabei „new row violates row-level security policy", zeigt also auf die falsche Ursache.
-- Der Versand schickt deshalb `Prefer: return=minimal` (sinks/supabase.py); das ist keine
-- Sparsamkeit beim Datenverkehr, sondern Voraussetzung. Nachprüfbar mit
-- tools/rls-erkennung-pruefen.py.
drop policy if exists erkannter_wurf_insert on erkannter_wurf;
create policy erkannter_wurf_insert on erkannter_wurf for insert
  with check (
    exists (select 1 from erkenner e
             where e.id = erkenner_id and e.konto = auth.uid() and e.aktiv)
    and spiel_id is null
    and satz_block_id is null
    and wurf_index is null
    and uebernommen_am is null
    and verworfen_grund is null
  );

-- LESEN und ZUORDNEN: wer auf DIESER Bahn erfasst. Zusätzlich bleibt ein
-- bereits zugeordneter Wurf für die Mitglieder SEINES Spiels lesbar, auch wenn
-- dort inzwischen nichts mehr läuft — sonst wäre das Wurfprotokoll nach dem
-- Spiel plötzlich ohne Beleg.
create policy erkannter_wurf_select on erkannter_wurf for select
  using (pins_wurf_lesbar(erkenner_id, lane)
         or (spiel_id is not null and pins_ist_mitglied(spiel_id)));

-- Beim Zuordnen gilt die Bahn-Regel in BEIDE Richtungen (using + with check):
-- Sonst könnte das Gerät von Spiel A eine Zeile von Spiel B anfassen, indem es
-- sie auf sein eigenes Spiel umschreibt — oder eine eigene Zeile an ein fremdes
-- Spiel hängen.
create policy erkannter_wurf_update on erkannter_wurf for update
  using (pins_wurf_lesbar(erkenner_id, lane)
         or (spiel_id is not null and pins_ist_mitglied(spiel_id)))
  with check (pins_wurf_lesbar(erkenner_id, lane)
              and (spiel_id is null or pins_ist_mitglied(spiel_id)));

-- LÖSCHEN: nur der Verwalter. Ein Erfassungsgerät soll Würfe zuordnen oder als
-- verworfen markieren, nicht Belege wegräumen.
create policy erkannter_wurf_delete on erkannter_wurf for delete
  using (pins_erkenner_verwalter(erkenner_id));

-- Der Erkenner-Login ist ein Gerät, kein Mensch: er braucht keinen Anonymous-
-- Zugang. Nichts davon wird an `anon` ge-grantet — der Erkenner meldet sich mit
-- E-Mail und Passwort an und ist damit `authenticated`.
