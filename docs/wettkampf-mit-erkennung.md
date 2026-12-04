# Wettkampf mit automatischer Wurferfassung

Für den, der den Wettkampf anlegt, und für die Mannschaft. Die Seite des
Bahn-Rechners (Kamera, Kalibrierung, Analyse starten) steht in
`erkennung/docs/SPIELTAG.md` — hier geht es nur um die App.

---

## Die Reihenfolge am Spieltag

1. **Am Bahn-Rechner die Analyse starten.** Ohne sie schreibt niemand etwas in
   die Datenbank, und die App hat nichts zu lesen.
2. **Wettkampf anlegen** — mit **Anlage**. Ohne Anlage gibt es keine Erkennung:
   Ein Erkenner gehört immer zu einer Anlage, und ohne sie lässt sich der
   Wettkampf auch nicht teilen.
3. **Wettkampf teilen** (`🔗 Wettkampf teilen` im Hub). Auch das ist Bedingung:
   Jeder erkannte Wurf wird mit seinem Wurf im Satz verknüpft, und diesen
   Verweis gibt es nur in der Datenbank. Ohne ihn stünde nach einem Neuladen
   jeder Wurf doppelt im Satz.
4. **Codes weitergeben** (siehe unten).
5. **Durchgang 1 öffnen, einmal den Ortsnachweis führen** (siehe unten).
6. **Ab dann je Durchgang nur noch einschalten.** Der Nachweis bleibt.

---

## Der Ortsnachweis — einmal pro Wettkampf

Im Durchgang, an der Bahn, unter **⚙ → Erkennung → 🔗 Verbinden**.

Die App nennt ein **Kegelbild** („die hellen Kegel sollen stehen bleiben").
Stell es auf und wirf. Kommt genau dieses Bild vom Erkenner zurück, ist zweierlei
belegt: dass jemand wirklich an der Bahn steht, und dass die Kamera auf die
**richtige** Tafel zeigt. Meldet der Erkenner keine Kegelnummern, reicht die
Holzzahl — dann steht „nur die Anzahl passte", und die Bahnzuordnung ist nicht
mitbewiesen.

Der Nachweis-Wurf zählt **nicht** als Wurf des Spiels.

**Er hält den ganzen Wettkampf.** Jeder weitere Durchgang desselben Wettkampfs
am selben Spieltag erbt ihn (14 Stunden, dann ist er abgelaufen). Der geerbte
Durchgang startet bewusst **ausgeschaltet** — Einschalten ist das Zeichen
„wir spielen jetzt an", und damit bleiben die Einspielwürfe draußen.

Der Nachweis gilt **nur auf dem Gerät, das ihn geführt hat**. Ein geteilter
Nachweis wäre kein Nachweis. Wer an einem zweiten Gerät mit erfasst und dort
auch automatisch einlesen will, führt ihn dort einmal selbst.

Der Verdacht, dass die Kamera auf die falsche Tafel zeigt? **✕ trennen**, neu
nachweisen — diesmal an einer anderen Bahn. Trennen löscht auch den Erbschein.

---

## Ein- und Ausschalten

Zwei Stellen, dieselbe Wirkung:

* **Im Durchgang**, unter ⚙ an der Bahn — gilt für diese Bahn.
* **Im Wettkampf-Hub**, Abschnitt **Erkennung** — gilt für den aktuellen und
  alle laufenden Durchgänge auf diesem Gerät, also für alle Bahnen auf einmal.

Der Hub zeigt dort außerdem immer, woran man ist:

| Zeile | Bedeutung |
|---|---|
| `🟢 zuletzt vor 3 Min` | der Erkenner lebt und hat zuletzt vor 3 Minuten einen Wurf gemeldet |
| `⚪ noch kein Wurf` | die Kamera hat sich hier noch nie gemeldet — am Bahn-Rechner nachsehen |
| `✍️ Schreibt gerade mit: Durchgang 2 (5 Bahnen)` | es läuft |
| `Verbunden …, aber ausgeschaltet` | Nachweis steht, es geht aber nichts in den Satz |
| `Nicht verbunden` | der Ortsnachweis fehlt noch |

**Einschalten setzt den Stichtag auf jetzt.** Gezählt wird nur, was ab diesem
Moment aufgezeichnet wurde. Deshalb erst beim Anspiel einschalten, nicht vorher.

---

## Wie die Bahnzuordnung funktioniert

Der Erkenner meldet eine **Bahnnummer**, und die App übersetzt sie in die Bahn
des Spiels. Vier Fälle, in dieser Reihenfolge (`bahnFuerLane` in
`js/logic/erkennung-zuordnung.js`, spiegelbildlich zur Datenbank-Regel
`pins_erkenner_bahn`):

1. **Der Erkenner hängt fest an EINER Bahn** (`bahn_id` gesetzt) — dann ist es
   immer diese, egal was gemeldet wird. Der Fall für eine Kamera je Bahn.
2. **Er hat genau eine Bahn in seiner Liste** (`bahnen` mit einem Eintrag) —
   dasselbe.
3. **Er hat eine Übersetzungstabelle** (`bahn_zuordnung`, z. B.
   `{"1": 2, "2": 3}`) — gemeldete Nummer rein, Bahn der Anlage raus. Der Fall
   für eine Kamera, die vier Tafeln sieht, aber **von links durchzählt**:
   Kegel\_CV nummeriert die Tafeln im Bild 1…4, und wenn die Halle bei Bahn 2
   anfängt, verschiebt sich sonst alles stumm.
4. **Sonst ist die gemeldete Nummer die Bahnnummer.** So steht der
   Bahn-Rechner „Schütting" eingerichtet: keine feste Bahn, keine Liste, keine
   Übersetzung — also gilt er für jede Bahn der Anlage, und **ein** Ortsnachweis
   deckt die ganze Anlage ab.

Deshalb prüft der Nachweis das Kegelbild: Er belegt Fall 4 an genau einer Bahn
und schließt damit aus, dass die Kamera verschoben zählt.

Nachstellen lässt sich das unter **Anlagen → Erkenner**.

---

## Was die Mannschaft wissen muss

Weiterzugeben sind zwei Codes aus dem Hub, Abschnitt **Mehrgeräte**:

* **Eingabe-Code** — zum Mit-Erfassen. Wer ihn eingibt (*Spiel beitreten*),
  erfasst Durchgänge parallel mit, die Rangliste läuft live zusammen. Der Code
  ist standardmäßig verdeckt; zum Ablesen antippen. **Nur an die eigene
  Mannschaft.**
* **Zuschauer-Code** — zeigt alles live, aber nur zum Ansehen. Der für
  Angehörige, Gegner und den Stream.

Und drei Sätze zur Erkennung:

* **Jeder erfasst nur seine eigenen Spieler.** Ein erkannter Wurf landet nur
  auf dem Gerät, dem dieser Spieler-Slot gehört — die Geräte kommen sich nicht
  in die Quere.
* **Ein erkannter Wurf ist am 👁 zu erkennen** und lässt sich korrigieren wie
  jeder getippte: antippen, überschreiben, löschen. Die Erkennung hat nicht das
  letzte Wort.
* **Stimmt etwas gar nicht, Erkennung aus und weitertippen.** Das Spiel läuft
  vollständig ohne sie; am Ende steht in beiden Fällen dasselbe Ergebnis.

---

## Wenn nichts ankommt

In dieser Reihenfolge:

1. **Hub → Erkennung: steht dort `⚪ noch kein Wurf`?** Dann liegt es nicht an
   der App, sondern am Bahn-Rechner (`erkennung/docs/SPIELTAG.md`).
2. **Steht dort `Verbunden …, aber ausgeschaltet`?** Einschalten.
3. **Steht `✍️ Schreibt gerade mit`, und es kommt trotzdem nichts?**
   Der Durchgang muss **offen** sein: Würfe wandern nur in den Satz, solange
   die Erfassung auf dem Bildschirm ist. Liegt die App auf dem Menü, bleiben
   die Zeilen in der Datenbank liegen — sie sind nicht verloren, sie kommen
   beim nächsten Öffnen.
4. **Erster Wurf fehlt, der Rest stimmt?** Dann wurde nach dem Anspiel
   eingeschaltet. Den Wurf eintippen; der Stichtag lässt sich nicht
   rückdatieren.
5. **Die Würfe landen auf der falschen Bahn?** Trennen, an einer anderen Bahn
   neu nachweisen. Hält das Muster an, braucht der Erkenner eine
   `bahn_zuordnung` (siehe oben).
