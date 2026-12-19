# Themes

Fünf fertige Gestaltungsebenen liegen unter `styles/themes/`. **Aktiv ist `callboard`**
(das NYX-Navy-CI). Die anderen vier sind vollständig gepflegt und werden bei jedem
Testlauf mitgeprüft — sie sind keine Leichen, sondern einsatzbereite Alternativen.

| Theme | Charakter | Schrift |
|---|---|---|
| **callboard** ← aktiv | NYX-Navy-CI: Navy/Paper, ruhig, Gold **nur** im Logo. Hell = Paper, Dunkel = Navy | Geist + JetBrains Mono (selbst gehostet, `assets/fonts/`) |
| console | Crewplaner-DNA ins Helle gedreht: Mono, Gold `#d4a53a`, dichte Daten | SF Mono / Menlo, Avenir Next Condensed |
| blueprint | Millimeterpapier, technische Zeichnung, Balken als Tuschelinien | SF Mono / Menlo, Gill Sans |
| studio | Heller Salbeigrund, viel Luft, weiche Balken | Charter (Serife), Avenir Next |
| board | Kräftige Flächen auf Weiß, aus 5 m lesbar, A0-tauglich | Futura / Gill Sans |

Das aktive `callboard` bringt eigene Schriften mit: **Geist** (Wortmarke, Titel,
Zahlen) und **JetBrains Mono** (Labels, Eyebrows, Meta) liegen als `woff2` unter
`assets/fonts/` und werden per `@font-face` im Theme geladen — offline, ohne externe
Requests. Gold `#f7c948` lebt ausschließlich im Logo (Minutenzeiger).

## Wie die Trennung funktioniert

- `styles/base.css` — **nur Geometrie und Verhalten.** Sticky-Spalten, Balkenlage,
  Pfeilebene. Enthält zusätzlich die Gewerk-Farben `--gw-*`, weil Farbe hier
  Identität des Gewerks ist und über alle Themes gleich bleiben muss.
- `styles/themes/<name>.css` — **alles Gestalterische.** Jedes Theme ist in sich
  geschlossen und bringt seine eigenen Tokens mit (blueprint nutzt `--paper`/`--cyan`,
  console `--panel`/`--accent`). Deshalb genügt zum Wechseln ein Austausch der Datei.

Ein Testlauf (`node tests/run.mjs`) stellt sicher, dass
1. kein Theme die Gewerk-Farben überschreibt,
2. jedes Theme alle Bausteine der Engine gestaltet (sonst fehlt einer unsichtbar),
3. jedes Theme beide Dunkel-Scopes bedient.

## Hell/Dunkel umschalten (im Kopf, `bzp_mode`)

Der Knopf `#theme-toggle` im Kopf schaltet **Hell ↔ Dunkel** — nicht die Theme-
Familie. Er setzt `data-theme="light"|"dark"` am `<html>` und merkt sich die Wahl in
`localStorage['bzp_mode']`. Ein Inline-Script im `<head>` liest den Wert **vor** dem
CSS, damit nichts aufblitzt. Ohne gespeicherte Wahl folgt die App der OS-Einstellung
(`@media (prefers-color-scheme)`). Die Verdrahtung steht in `js/app.js` (`currentMode`,
`paintModeToggle`).

Hell im ausgelieferten Theme (callboard) ist **warmes Weiß**, nie `#FFF`: `--panel #FBF8F1`,
`--panel2 #F6F1E7`, `--bg #EDE7DB`. Eine statische Prüfung in `tests/run.mjs` sperrt reinweiße
Flächen und hält den Textkontrast (`--ink` ≥ 7:1, `--muted` ≥ 4.5:1, «ohne Termin»-Marke ≥ 4.5:1).
Das Druckblatt bleibt reinweiß (eigene Tokens in `print.css`).

**Wichtig:** `bzp_mode` (Hell/Dunkel) ist ein **anderer** Schlüssel als `bzp_theme`
(Theme-Familie, siehe unten). Nicht vermischen — sonst schlägt das eine das andere.

## Theme-Familie umschalten (wenn er kommt)

Der Aufhänger steht schon in `index.html`:

```html
<link rel="stylesheet" href="styles/themes/console.css?v=1" id="theme-css" data-theme-name="console">
```

Eine Minimalfassung braucht nur:

```js
const THEMES = ['console', 'blueprint', 'studio', 'board'];
export function setTheme(name) {
  if (!THEMES.includes(name)) return;
  document.getElementById('theme-css').href = `styles/themes/${name}.css?v=1`;
  document.getElementById('theme-css').dataset.themeName = name;
  localStorage.setItem('bzp_theme', name);
}
setTheme(localStorage.getItem('bzp_theme') || 'console');
```

Zwei Dinge dabei beachten:

- **Zeilenmaße gehören zum Theme.** Board braucht Plakat-Maße, Console dichte
  Zeilen. Die Werte stehen aktuell in `js/app.js` (`rowH`/`groupH`/`barH`/`sideW`)
  (Referenzwerte unten). Beim Umschalten müssen sie mitwandern —
  am saubersten, indem `createGantt` sie neu gesetzt bekommt und `relayout()` läuft.

  | Theme | rowH | groupH | barH | sideW |
  |---|---|---|---|---|
  | callboard | 24 | 28 | 12 | 228 |
  | console | 24 | 28 | 12 | 228 |
  | blueprint | 26 | 32 | 13 | 236 |
  | studio | 34 | 44 | 20 | 254 |
  | board | 40 | 50 | 28 | 268 |

- **Kurzes Aufblitzen vermeiden.** Der `<link>`-Tausch lädt asynchron. Entweder
  alle vier Themes vorab laden und per `data-theme-name` am `<html>` umschalten,
  oder das Aufblitzen in Kauf nehmen (bei lokalem CSS kaum sichtbar).

## Beim Anlegen eines neuen Themes

1. `styles/themes/<name>.css` anlegen — am besten von `console.css` abgeleitet.
2. Beide Dunkel-Scopes bedienen: `@media (prefers-color-scheme: dark)` **und**
   `:root[data-theme="dark"]`. Der Umschalter des Betrachters muss die
   OS-Einstellung in beide Richtungen schlagen.
3. Die Gewerk-Farben **nicht** anfassen.
4. `verify-browser` prüft das neue Theme: Liste `THEMES` in `tools/verify-browser.mjs` ergänzen.
5. `node tests/run.mjs` — die statischen Prüfungen fangen fehlende Bausteine.
6. `node tools/verify-browser.mjs` — fährt das Theme im Browser hoch.

**Kommt ein neuer Baustein in die Engine, gehört er in die `needed`-Liste in
`tests/run.mjs`** — sonst kennt ihn nur das Theme, in dem er entstanden ist, und
in den anderen fehlt er unsichtbar. Genau das ist mit der Showablauf-Ebene
(v0.8.0) passiert: `bz-lab-zeit`, `showhead`, `sh-*` und `buehne-i` gab es
zunächst nur in `callboard.css`, und die Prüfung schwieg, weil ihre Liste die
Namen nicht kannte.

**Manchmal ist die bessere Antwort, gar keinen Baustein zu erfinden.** Der
Versatz-Stepper (v0.9.7) trägt zusätzlich die Klasse `seg` — damit sehen seine
Knöpfe in allen fünf Themes aus wie jede andere Segmentgruppe, ohne dass ein
Theme eine Zeile dazulernt. Nur was wirklich neu ist, braucht eigene Regeln:
hier `vz-n` (die Zahl) und `vz-txt` (die Aussage), denn **Delay rot und Vorlauf
grün ist die halbe Information** — ohne Farbe wäre «5 Min Delay» von «5 Min vor
Plan» nur am Wortlaut zu unterscheiden. Beide stehen in der `needed`-Liste.

Ebenso `tb-neuart` (v0.9.8): der Kasten zum Anlegen einer eigenen Eintragsart
schwebt über der Tabelle. Ohne eigene Fläche stünde die Eingabe durchsichtig auf
den Zeilen darunter.

Der Verwalten-Kasten (v0.9.10) erbt genau deshalb dessen Fläche — er trägt
`tb-neuart tb-verw`, keine zweite Flächendefinition. Eigene Regeln brauchen nur
die Bedienelemente darin: `tb-verw-n` (das Namensfeld je Zeile) und `tb-verw-b`
(↑↓ und ×) stehen in der `needed`-Liste und damit in allen fünf Themes; dazu
`tb-verw-x` (das ×, im Hover **rot** über `--crit` — Löschen sieht anders aus als
Sortieren) und `tb-verw-leer` (der Satz, wenn noch nichts Eigenes angelegt ist).
Die Ressourcen-Zelle in der Tabelle (Personal & Maschinen) und ihr schwebender
Kasten leihen sich `tb-neuart`/`tb-verw`/`tb-verw-z`/`tb-verw-n`/`tb-verw-x`
komplett — kein einziger neuer Klassenname dort.

Und `bz-bereit` (Personal & Maschinen, v0.10.0) — die gestrichelte Kontur einer
Bereitstellung im Gantt — braucht **gar keine Theme-Zeile**: `outline: dashed
currentColor` erbt seine Farbe vom Umfeld, weil der Balken selbst keine eigene
`color` trägt. Dasselbe Prinzip wie `is-estimated` (die gestrichelte Kante bei
geschätzter Dauer, seit v0.1). Deshalb steht `bz-bereit` auch NICHT in der
`needed`-Liste — die Prüfung verlangt den Namen in jedem Theme, und hier
bräuchte ihn keines. Vor fünf neuen Theme-Zeilen lohnt sich immer die Frage:
kommt die Optik nicht schon mit `currentColor`, einem geerbten `border`-Wert
oder einer vorhandenen Klasse?

## Die Schiene (v0.12.0)

Der Umbau des Bedienkonzepts hat **genau zwei** Namen in die `needed`-Liste
gebracht: **`rail`** (die Fläche links, die sich vom Kopf absetzen muss) und
**`rail-m`** (ein Moduseintrag samt Markierung des aktiven). Ohne beides wäre
nicht zu sehen, in welcher der zwei Welten man steht — und das ist die einzige
Aussage, die die Schiene macht.

Alles andere daran erbt oder braucht keine Farbe:

- `rail-kopf`, `rail-wort`, `rail-z`, `rail-w` und `rail-ein` stehen zwar in
  allen fünf Themes, aber **nicht** in der `needed`-Liste: sie setzen nur
  Textgrößen und Trennlinien, und ein Theme, das sie ausließe, sähe etwas
  gröber aus — nicht kaputt. `rail-sp` (der Abstandhalter vor dem Zahnrad)
  ist reine Geometrie und steht nur in `base.css`.
- Die **Einrichten-Seite** (`#ein-seite`) trägt `seg` für ihre Bereichsleiste,
  die Dialoge (`askDialog`, Mitglieder) `dlg`/`dlg-box`, die Bedarfs-Unterwahl ebenfalls `seg`. Kein Theme musste dafür eine Zeile
  dazulernen — dasselbe Vorgehen wie beim Versatz-Stepper.
- Der **Kalender-Knopf** ist ein `btn`, seine Auswahl das vorhandene
  Kontextmenü `mn`. Auch hier: kein neuer Name.

Eine Sache ist dabei aufgefallen, die vorher niemand sehen konnte: `.mn`
brauchte einen **Höhendeckel mit Scroll** (`max-height: 62vh`). Das Menü trug
bis dahin höchstens sieben Einträge (Rechtsklick auf ein Gewerk); mit der
Tageswahl sind es bei einem Plan über zwei Monate achtundfünfzig, und die ragten
unten aus dem Bild. **Wer einen vorhandenen Baustein neu verwendet, erbt seine
Annahmen mit** — hier die, dass ein Menü kurz ist.

Ein Zwischenstand von v0.12.0 hatte zusätzlich `rail-t`, `rail-kw`, `rail-tage`
und `rail-leer` für die Tagesliste in der Schiene. Die Liste ist in v0.12.1
wieder entfallen (siehe `docs/entscheidungen.md`), und mit ihr die vier Namen —
aus allen fünf Themes und aus der `needed`-Liste. Wer sie in einem eigenen Theme
noch stehen hat: tote Regeln, können weg.

## Farbpalette der Gewerke

Die ersten **acht Farben sind gerechnet, nicht ausgesucht** (`docs/entscheidungen.md`).
Reihenfolge und Zuordnung stammen aus einem Suchlauf über 720 Varianten, der die
Unterscheidbarkeit benachbarter Zeilen bei Farbenblindheit maximiert. Sie sind in
Hell und Dunkel validiert. **Nicht per Hand ändern** — sonst ist die Prüfung wertlos.
Zwei weitere Töne (Ocker `--gw-8`, Türkis `--gw-9`) kamen später handgesetzt dazu, für
Pläne mit >8 Gewerken (Palette heute: 10 Töne × 2 Schraffuren = 20 Plätze).

Drei Farben (Rigging, Licht, Ton) liegen auf hellem Grund unter 3:1 Kontrast. Das
ist bekannt und zulässig, solange die Reliefregel greift: Identität hängt nie an
der Farbe allein. Deshalb hat **jeder Balken eine sichtbare Beschriftung** und die
Legende trägt Namen, nicht nur Punkte. Wer das entfernt, bricht die Barrierefreiheit.

## Schrift AUF der Farbe (`--gw-t-*`)

Im Showablauf sind die Balken gefüllt, die Beschriftung steht also auf der
Gewerkfarbe. Neben jedem Ton steht deshalb in `base.css` eine **gerechnete**
Schriftfarbe: je Ton die Tinte, die in hell UND dunkel über 3:1 bleibt. Weiß
erreicht auf Gelb nur 2,17:1, dunkle Tinte dagegen 8,23:1; auf Violett, Grün und
Ocker ist es umgekehrt.

Feste Werte, absichtlich ohne Dunkel-Scope — der Balken ist in beiden Modi
kräftig, und die Wahl trägt in beiden. **Wer an `--gw-*` dreht, muss hier
mitrechnen**; die statische Prüfung «Schrift auf Gewerkfarbe hält 3:1 — in hell
UND dunkel» in `tests/run.mjs` schlägt sonst an.

Ein Theme definiert diese Werte **nicht** neu — sie gehören zur Palette, nicht zur
Gestaltung.

## Versuchs-Variante «unslop» (nur Branch `versuch/unslop-optik`)

Ein Vergleichsversuch, keine sechste Gestaltungsebene: `styles/varianten/unslop.css`
liegt als Zusatz-Datei **über** callboard und überschreibt nur die Planansicht
(Kopfzeile, Schiene, Legende, Gantt-Rahmen, Fuß, Seitenpanel, Menü) nach den Regeln
von [heydamir/unslop](https://github.com/heydamir/unslop) (CC BY 4.0): neutrale
Graphit-Flächen, Satzschreibung ohne Sperrung, Schrift ab 12 px, 4-px-Raster,
kleine Radien. Gewerk-Farben, Statusfarben, Zeilenmaße, Texte und Symbole bleiben.

- **Einschalten:** `?optik=unslop`, nur auf `localhost`/`127.0.0.1` (Skript im
  `<head>` von `index.html`). Ohne Schalter wird die Datei nicht geladen.
- **Geprüft:** `tools/verify-browser.mjs` fährt die Seite «APP Optik unslop» mit
  (Bilder `tools/shots/unslop-*.png`, Kontrast 3:1 hell und dunkel) und sperrt, dass
  die Standardseite ein `#optik-css` bekommt.
- **Bewusst außerhalb von `styles/themes/`:** dort verlangt `tests/run.mjs` alle
  Bausteine und Scopes eines vollen Themes.
- **Entfernen:** Branch löschen. Nach einem Merge: die CSS-Datei, das Skript in
  `index.html`, den `HUELLE`-Eintrag in `sw.js`, den Seiteneintrag samt Prüfungen
  in `tools/verify-browser.mjs` und diesen Abschnitt.
