# Anbindung an den Pin Scorer

Diese Kopie von Kegel_CV schreibt die erkannten Würfe in die Datenbank des
**Pin Scorers** (`../supabase/schema.sql`), nicht in das Supabase-Projekt des
Urhebers. Diese Datei sagt, was dafür anders ist, wie man es einrichtet und wo
die Grenze zwischen Erkenner und App verläuft. Zur Herkunft des Ordners:
[../HERKUNFT.md](../HERKUNFT.md).

## Die Arbeitsteilung — eine Wahrheit, nicht zwei

| | kennt | schreibt |
|---|---|---|
| **Erkenner** (dieser Ordner) | Bahn, gefallene Kegel, Zeit | die *gemessenen* Spalten von `erkannter_wurf` |
| **App** (Pin Scorer) | Bahnplan, Bahnwechsel, Duo-Tausch, Sätze, Teilsätze, Wertung | die *zugeordneten* Spalten: `spiel_id`, `satz_block_id`, `wurf_index` |

Der Erkenner erfährt **nicht**, welches Spiel läuft, wer wirft oder in welchem
Satz. Das ist keine Sparsamkeit, sondern der Kern: Beide Seiten könnten Spieler
und Satz herleiten, und sobald sie es beide tun, laufen die Ergebnisse
auseinander. Upstream ist aus genau diesem Grund schon so gebaut — die gelesene
Wurfnummer löschte dort einmal 28 % der Würfe (BUG-008), die Spielerkennung nach
30 Würfen traf den Bahnwechsel nicht, die laufende Summe driftete ab. Die
Begründung steht ausführlich in `src/kegel_cv/sinks/payload.py`.

Wie die App zuordnet (`erkenner_id` → Bahn → Anlage → laufendes Spiel →
`computeBahnState`), steht in `../../docs/wurferkennung-plan.md`. Diese Seite ist
inzwischen gebaut: Erkannte Würfe gehen direkt in den Satz, korrigiert wird wie
bei einem getippten Wurf.

Dazu gekommen ist eine Stufe DAVOR, die den Erkenner betrifft: Bevor die App
seine Würfe annimmt, muss jemand an der Bahn nachweisen, dass er dort steht —
die App gibt ein zufälliges Kegelbild vor, das gestellt (oder erworfen) werden
muss. Für den Erkenner ändert das nichts: Er schreibt wie immer, und die Zeilen
des Nachweises sind ganz normale Zeilen. Es heißt nur, dass Würfe **vor** dem
Verbinden liegen bleiben — gewollt, denn das sind die Einspielwürfe.

## Mehrere Spiele gleichzeitig auf einer Anlage

Vorgesehen und ohne Zusatzaufwand: Ein Erkenner, der alle vier Tafeln sieht,
schreibt die Würfe aller vier Bahnen in dieselbe Tabelle. Läuft auf Bahn 2+3 ein
Spiel und auf 4+5 ein zweites, holt sich jedes Erfassungsgerät nur die Zeilen
*seiner* Bahnen — `erkannter_wurf.spiel_id` steht je Zeile, nicht je Anlage.

Die Datenbank setzt das durch, nicht die App: `pins_wurf_lesbar(erkenner_id,
lane)` in `supabase/policies.sql` gibt eine Zeile nur frei, wenn die Bahn zu
einem laufenden Spiel gehört, in dem ich Mitglied bin. Das Gerät von Spiel A
sieht die Würfe von Spiel B also nicht und kann sie auch nicht als übernommen
markieren.

Welche Bahn eine gemeldete `lane` meint, sagt `pins_erkenner_bahn(erkenner_id,
lane)`: die gekoppelte `bahn_id`, sonst `erkenner.bahn_zuordnung`, sonst die
gemeldete Zahl selbst. Die App muss dieselbe Übersetzung anwenden, bevor sie
eine Zeile einem Satz zuordnet.

## Einrichten

### 1. Tabellen anlegen

`supabase/schema.sql` und danach `supabase/policies.sql` im SQL-Editor
einspielen — wie bei jeder Schemaänderung des Pin Scorers, **erst Test-DB,
dann Prod**. Beide Dateien sind idempotent; die neuen Teile stehen am Ende unter
„Wurferkennung".

Angelegt werden `erkenner` (die registrierten Geräte) und `erkannter_wurf` (ein
Wurf je Zeile, mit Realtime). Eine nummerierte Migration braucht es nicht: hier
wird kein Altbestand umgebaut.

### 2. In der App anlegen und koppeln — der normale Weg

Seit dem 13.11.2026 entsteht ein Erkenner in der App, nicht im SQL-Editor:

1. **Anlagen → (eigene Anlage) → 👁 Erkenner → ＋ Erkenner.** Name, Bahnen ankreuzen, fertig.
   Die App legt dabei auch den **Login des Geräts** an (Edge-Function `erkenner-anlegen`, die
   mit dem geheimen Schlüssel am Server arbeitet) und zeigt einen **Kopplungscode**.
2. **Am Bahnrechner**, in diesem Ordner:

   ```
   python tools/erkenner-koppeln.py ABCD-EFGH --url https://<projekt>.supabase.co
   ```

   Das schreibt alle fünf Werte in die `.env` — bestehende Zeilen werden ersetzt, der Rest
   bleibt stehen. Die Adresse zeigt die App im Kopplungs-Fenster vollständig an; sie muss
   mit, weil der Code nicht sagt, zu welchem Projekt er gehört (Test- und
   Produktionsdatenbank sind zwei verschiedene).
3. **Prüfen:** `python tools/pins_scorer_pruefen.py`
4. **In der App verbinden.** Das Gerät darf jetzt einfügen, aber die App nimmt seine Würfe
   noch nicht: In der Erfassung unter „Bahneinstellung" steht „Verbinden". Dahinter gibt die
   App ein zufälliges **Kegelbild** vor, das an der Bahn gestellt (oder erworfen) werden muss
   — der Ortsnachweis. Er prüft in einem Zug, dass jemand vor Ort ist, dass das Gerät läuft
   und dass die **Bahnzuordnung** stimmt. Erst danach gibt es den Schalter Aus/Automatik.
   Begründung und Grenzen: `../../docs/wurferkennung-plan.md`, Abschnitt 9.

Drei Dinge, die diesen Weg betreffen:

* **Das Passwort gibt es nirgends zu lesen.** Es entsteht erst beim Einlösen des Codes und
  steht danach nur in der `.env`. Ein Gerätetausch ist derselbe Weg: neuer Code, neues
  Passwort (in der App unter „Kopplungscode").
* **Der Code gilt 15 Minuten und einmal.** Jeder Fehlschlag antwortet gleich — auch das ist
  Absicht, siehe den Kopf von `supabase/functions/erkenner-koppeln/index.ts`.
* **Abschalten geht in der App**, nicht am Bahnrechner: `aktiv = false` („Abschalten" in der
  Erkenner-Liste) nimmt dem Gerät das Einfügerecht, egal ob es noch angemeldet ist.

Dieselbe Kopplung benutzt später das Telefon: `kegel_cv.sinks.kopplung` ist reines Python und
ohne Fremdpaket, läuft also auch unter Chaquopy (`android/README.md`).

### Der Weg von Hand — Notweg, wenn die App nicht erreichbar ist

Die folgenden drei Schritte sind der ursprüngliche Weg. Sie funktionieren weiter und sind der
Rückfall, wenn die Edge Functions nicht bereitstehen (etwa in einer frischen Datenbank, in der
`supabase functions deploy` noch aussteht).

#### Login für den Erkenner anlegen

Dashboard → **Authentication → Users → Add user**: E-Mail und Passwort, *Auto
Confirm* an. Das ist ein Zugang für ein **Gerät**, kein Mensch — also eine
eigene Adresse (z. B. `erkennung-bahn@…`), nicht die eigene.

> **Wer den Benutzer per SQL anlegt, braucht zwei Dinge mehr** (gemessen am 11.11.2026;
> die Anmeldung scheiterte sonst mit `500 Database error querying schema` — einer Meldung,
> die auf alles Mögliche hindeutet, nur nicht darauf):
>
> 1. eine Zeile in `auth.identities` mit `provider = 'email'` und
>    `provider_id = <user id>`; ohne sie findet die Anmeldung den Benutzer nicht;
> 2. **leere Zeichenketten statt `NULL`** in `confirmation_token`, `recovery_token`,
>    `email_change_token_new` und `email_change`. GoTrue liest sie in Go-Zeichenketten,
>    und `NULL` passt dort nicht hinein. Welche Spalten es genau sind, sagt der Vergleich
>    mit einem Benutzer, der über die App entstanden ist.
>
> Für Prod ist der Weg über das Dashboard deshalb der ruhigere.

Was dieser Zugang darf, steht in `supabase/policies.sql`: Würfe für seine eigene
`erkenner_id` einfügen. Nicht lesen, nicht ändern, nicht löschen, kein Blick in
Spiele, Profile oder Namen. Der schlimmste Fall eines gestohlenen Zugangs ist
„jemand schleust falsche Würfe ein"; das Gegenmittel ist ein neues Passwort.

> **Kein geheimer Schlüssel auf dem Rechner an der Bahn.** `sb_secret_` /
> `service_role` umgeht die Zeilen-Sicherheit vollständig — wer ihn hat, liest
> und schreibt die ganze Datenbank, auch Klarnamen und fremde Spiele. Der
> Versand weist einen solchen Schlüssel deshalb aktiv ab.

#### Erkenner eintragen

Im SQL-Editor (der läuft als `postgres`, also ohne `auth.uid()` — die beiden
Konten stehen deshalb ausgeschrieben):

```sql
-- Die ids heraussuchen:
select id, email from auth.users where email in ('erkennung-bahn@example.org', 'ich@example.org');
select id, name  from anlage;

insert into erkenner (name, anlage_id, bahn_id, konto, besitzer)
values (
  'Bahn-Rechner',
  '<anlage.id>',      -- NULL bei einem mobilen Erkenner ohne feste Anlage
  null,               -- oder eine bahn.id, wenn er genau EINE Bahn liest
  '<auth.users.id des Erkenner-Logins>',
  '<auth.users.id von mir>'
)
returning id;         -- das ist die PINS_SCORER_ERKENNER
```

Liest der Erkenner mehrere Bahnen (der Normalfall: eine Kamera sieht alle vier
Tafeln), bleibt `bahn_id` leer — die Bahn steht dann in jeder Zeile. Zählt
Kegel_CV die Tafeln nur von links, weil auf ihnen keine Bahnnummern kalibriert
sind, übersetzt `erkenner.bahn_zuordnung` das:

```sql
update erkenner set bahn_zuordnung = '{"1":2,"2":3,"3":4,"4":5}' where id = '<erkenner.id>';
```

#### `.env` auf dem Erkenner-Rechner

Nach `.env` im Wurzelverzeichnis dieses Ordners (die Datei ist von der
Versionsverwaltung ausgeschlossen, Vorlage: [`../.env.example`](../.env.example)):

```
PINS_SCORER=1
PINS_SCORER_URL=https://<projekt>.supabase.co
PINS_SCORER_KEY=sb_publishable_…
PINS_SCORER_ERKENNER=<erkenner.id aus Schritt 3>
PINS_SCORER_EMAIL=erkennung-bahn@example.org
PINS_SCORER_PASSWORT=…
```

`PINS_SCORER_TABELLE` ist optional (Vorgabe `erkannter_wurf`). Beim nächsten
Analyselauf steht im Protokoll:

```
Erkannte Wuerfe gehen an https://<projekt>.supabase.co/rest/v1/erkannter_wurf als Erkenner …
Am Pin Scorer angemeldet als erkennung-bahn@example.org (neu)
```

Fehlt ein Wert, wird **nicht** gesendet, die Analyse läuft weiter, und im
Protokoll steht, welcher Wert fehlt. Stumm nichts zu senden ist der eine Fehler,
der einen ganzen Spieltag kostet.

Prüfen, ohne auf ein Spiel zu warten:

```
python tools/pins_scorer_pruefen.py          # nur anmelden
python tools/pins_scorer_pruefen.py --wurf   # und einen Probewurf einfügen
```

## Nachgeprüft, nicht behauptet

Die Rechte des Erkenners sind gegen die Test-Datenbank gemessen —
`tools/rls-erkennung-pruefen.py` (im Hauptprojekt) legt zwei gleichzeitig laufende
Spiele auf einer Anlage an, arbeitet als die echten Rollen und nimmt am Ende alles
zurück. Stand 11.11.2026: 24 von 24 Prüfungen grün. Darunter:

* Der Erkenner-Login darf einfügen — nur für seine eigene `erkenner_id`, nur solange
  `aktiv` gilt, und ohne jede Zuordnung.
* Er sieht **nichts**: keine Würfe, keine Spiele, keine Profile, keine Spielernamen.
* Das Gerät von Spiel B sieht nur die Würfe seiner Bahnen, nicht die von Spiel A auf
  derselben Anlage — und kann einen fremden Wurf auch nicht auf sein Spiel umschreiben.
* Nach Spielende verschwinden die unzugeordneten Würfe; der zugeordnete bleibt als Beleg.

### Der Durchstich (Test-DB, 11.11.2026)

Beide Hälften sind auch zusammen geprüft, nicht nur einzeln: Der Erkenner hat sich mit
der `.env` angemeldet und drei Würfe per HTTP eingefügt (201), das erfassende Konto sah
genau diese Zeilen, `pins_erkenner_bahn` übersetzte die Bahn richtig, und das Zuordnen
griff. Danach wurde alles wieder entfernt — Probewürfe und Testspiel.

Dass ein Konto **ohne** Anlagenbesitz nur die Bahnen seines eigenen Spiels sieht, steckt
im RLS-Durchlauf oben; der Anlagen-Besitzer sieht dagegen alle Bahnen seiner Anlage, und
genau so ist es gedacht.

**Eine Falle, die dabei aufgefallen ist:** Ein `insert … RETURNING` scheitert, weil
RETURNING zusätzlich das Leserecht auf die neue Zeile verlangt. Postgres meldet dann
„new row violates row-level security policy" und zeigt damit auf die falsche Ursache.
Unser Versand schickt `Prefer: return=minimal` und ist davon nicht betroffen — wer das
je auf `return=representation` umstellt, sucht den Fehler an der falschen Stelle.

## Was am Upstream-Code geändert wurde

Drei Stellen — alles andere steht in eigenen Dateien, damit der nächste Abgleich
mit <https://github.com/ni5080/Kegel_CV> klein bleibt:

| Datei | Änderung |
|---|---|
| `src/kegel_cv/sinks/pins_scorer.py` | **neu** — Anmeldung als Benutzer, `erkenner_id` je Zeile |
| `src/kegel_cv/sinks/supabase.py` | Kopfzeilen des POST in `_kopfzeilen()` ausgelagert, damit ein anderer Anmeldeweg sie ersetzen kann (20 Zeilen) |
| `src/kegel_cv/sinks/factory.py` | Weiche: steht der Pin Scorer in der Umgebung, geht es dorthin (sonst unverändert) |
| `tests/unit/test_pins_scorer.py` | **neu** — 24 Tests, Schwerpunkt Zugang |
| `tools/pins_scorer_pruefen.py` | **neu** — Anmeldung und Versand prüfen, ohne Video |
| `src/kegel_cv/sinks/kopplung.py` | **neu** — Einmal-Code gegen den eigenen Zugang tauschen; reines Python ohne Fremdpaket, läuft deshalb auch unter Chaquopy |
| `tests/unit/test_kopplung.py` | **neu** — 22 Tests, Schwerpunkt: was NICHT durchkommen darf |
| `tools/erkenner-koppeln.py` | **neu** — der Code aus der App, und die `.env` schreibt sich selbst |

Eingeschaltet wird über die **Umgebung**, nicht über `config/default.yaml`:
Welche Datenbank und welcher Erkenner — das gehört zur Installation, nicht in
eine Datei, die in der Versionsverwaltung liegt. `output.supabase.*` bleibt
unberührt und schreibt weiter dorthin, wohin es upstream schreibt.

Mitbenutzt, nicht nachgebaut: `QueuedSink` (die Analyse hängt nie am Versand,
Netzausfälle landen in `debug/versand_puffer.jsonl` und gehen beim nächsten
Start raus) und `BahnFilterSink` (welche Bahnen dieses Gerät sendet — nötig,
sobald zwei Erkenner dieselbe Halle sehen).

## Tafelbilder

Jeder Wurf bringt den Ausschnitt der Anzeigetafel als Base64-JPEG mit
(`board_jpeg`, davor `board_before_jpeg`) — der Beleg zum Wert, wenn ein
Ergebnis angezweifelt wird. Rund 4,8 KB je Wurf, also etwa 9 MB je Spieltag.

Zwei Dinge dazu:

* **In Listen nie mitladen.** `select id, lane, pins, pins_count, recorded_at
  from erkannter_wurf …` — das Bild nur für den einen Wurf, den jemand ansieht.
* **Es ist ein Foto aus der Halle.** Im Ausschnitt der Tafel können Menschen
  auftauchen (upstream BUG-025). Abschaltbar in `config/default.yaml` unter
  `output: send_board_image: false`; gelöscht werden die Bilder über die
  `erkannter_wurf`-Zeilen, die beim Löschen des Spiels mitgehen
  (`on delete cascade`).
