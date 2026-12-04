-- Ist die Wurferkennung in DIESER Datenbank vollstaendig?
--
-- WOZU: `schema.sql` und `policies.sql` werden komplett eingespielt, und beide
-- sind idempotent -- aber ob ein Einspielen wirklich durchgelaufen ist, sagt
-- der SQL-Editor nur fuer die letzte Anweisung. Diese Abfrage sagt es fuer die
-- 25 Dinge, aus denen die Erkennung besteht, und sie aendert nichts.
--
-- ANWENDEN: Im SQL-Editor des Projekts einfuegen und ausfuehren. Jede Zeile
-- muss 'ja' sagen. Steht irgendwo 'NEIN -- FEHLT', ist das Einspielen von
-- `schema.sql` oder `policies.sql` nicht vollstaendig durchgelaufen.
--
-- GEPRUEFT, in beide Richtungen (2026-12-04, gegen die Test-DB):
--   25 von 25 vorhanden -- und fuenf eingeschmuggelte Nicht-Objekte, eines je
--   Art, wurden alle fuenf als fehlend gemeldet. Eine Pruefung, die nur 'ja'
--   sagen kann, ist keine.
--
-- Die Reihenfolge der Ausgabe ist die Reihenfolge der Abhaengigkeit: Fehlt
-- eine Tabelle, fehlen die Policies darauf zwangslaeufig mit, und die obere
-- Zeile ist dann die Ursache.

with soll(art, name) as (values
  ('Tabelle','erkenner'), ('Tabelle','erkenner_code'), ('Tabelle','erkannter_wurf'),
  ('Spalte','erkenner.bahn_zuordnung'), ('Spalte','erkenner.bahnen'), ('Spalte','erkenner.art'),
  ('Funktion','pins_wurf_lesbar'), ('Funktion','pins_erkenner_bahn'),
  ('Funktion','pins_erkenner_verwalter'), ('Funktion','pins_erkenner_gesehen'),
  ('Funktion','erkenner_puls'), ('Funktion','erkenner_per_tag'),
  ('Trigger','trg_erkannter_wurf_gesehen'),
  ('Policy','erkenner_select'), ('Policy','erkenner_insert'),
  ('Policy','erkenner_update'), ('Policy','erkenner_delete'),
  ('Policy','erkenner_code_select'), ('Policy','erkenner_code_insert'),
  ('Policy','erkenner_code_update'), ('Policy','erkenner_code_delete'),
  ('Policy','erkannter_wurf_select'), ('Policy','erkannter_wurf_insert'),
  ('Policy','erkannter_wurf_update'), ('Policy','erkannter_wurf_delete')
)
select s.art, s.name,
       case when exists (
         select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname='public' and c.relname = s.name and c.relkind='r'
       ) or exists (
         select 1 from information_schema.columns
          where table_schema='public'
            and table_name = split_part(s.name,'.',1)
            and column_name = split_part(s.name,'.',2)
            and s.name like '%.%'
       ) or exists (
         select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname='public' and p.proname = s.name
       ) or exists (
         select 1 from pg_trigger where not tgisinternal and tgname = s.name
       ) or exists (
         select 1 from pg_policies where schemaname='public' and policyname = s.name
       ) then 'ja' else 'NEIN -- FEHLT' end as da
  from soll s
 order by (case when s.art='Tabelle' then 1 when s.art='Spalte' then 2
                when s.art='Funktion' then 3 when s.art='Trigger' then 4 else 5 end), s.name;
