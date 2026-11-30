# Enter = ✓ (Safari) und eigene Phasen-Arten — Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Enter in jeder Datumszeile übernimmt alles Getippte wie ✓ (auch in Safari); im Einrichten lassen sich eigene Phasen-Arten anlegen, die im Auswahlfeld jeder Phase stehen.

**Architecture:** Der Fix sitzt an EINER Stelle, `js/entwurf.js` (Tabelle, Panel, Phasen nutzen es schon); der Projektzeitraum in `js/einrichten.js` wird auf dasselbe Modul umgestellt. Eigene Phasen-Arten folgen exakt dem Muster der eigenen Eintragsarten (`project.punktTypen`, `neuerEintrag`, `LISTEN`, `mountAuswahlListe`).

**Tech Stack:** Vanilla JS, ES-Module, kein Build; Tests `node tests/run.mjs`, Browser-Prüfungen per playwright-core (Firefox, Chromium, jetzt auch WebKit).

**Spec:** `~/.claude/plans/wir-haben-immernoch-probleme-enchanted-panda-of-174ca327-8c82-4ba0-80c6-c3a409891702.md` (freigegeben) und `CLAUDE.md` des Projekts.

## Befund (nachgestellt in Playwright-WebKit, de-DE)
- WebKit feuert beim Tippen in `datetime-local` nur `input`, **kein `change`**; `change` kommt erst beim Verlassen. Firefox feuert `change` je fertigem Segment.
- Klick vom Start- ins Ende-Feld: in WebKit steht `document.activeElement` danach auf `BODY` (kein `focusin` am Ende-Feld). Der focusout-Handler in `entwurf.js` hält das für «Zeile verlassen» → **verwirft den Start-Entwurf** mit Hinweis. Enter danach sieht nur noch das Ende.
- Nachstellskript: `/private/tmp/claude-501/-Users-marcohoch-Library-CloudStorage-Dropbox-Privat-Incomming-github-Bauzeitenplan/174ca327-8c82-4ba0-80c6-c3a409891702/scratchpad/repro.mjs`.

## Global Constraints
- Niemals `window.prompt`/`confirm`/`alert`; Rückfragen nur über `askDialog`/`neuFragen`.
- Store ist der einzige Weg, den Plan zu ändern; Validierung VOR der Änderung; abgelehnter Befehl hinterlässt nichts.
- Rechenlogik DOM-frei (`phasen.js`, `store.js`, `persistence.js`) → Unit-Test.
- Keine Versionsänderung, kein Push, kein Deploy.
- Gestartete Prozesse (Server, Browser, PocketBase) am Ende beenden; danach `ps -ef | grep -E "pocketbase|playwright|http.server"` prüfen.
- Neue Dateien: in `needed` in `tests/run.mjs` und in `HUELLE` in `sw.js`.

## Review Focus
1. Safari: Start tippen → ins Ende klicken → Ende tippen → Enter: beide Werte übernommen, ein ⌘Z stellt beide her.
2. Ungültige Spanne (Ende vor Start) + Enter: nichts gespeichert, Zeile bleibt gelb mit Grund.
3. Echtes Verlassen der Zeile (Klick in ein ANDERES Feld der Seite) verwirft weiterhin mit Hinweis.
4. Import eines Plans mit eigener Phasen-Art: Art bleibt erhalten (heute löscht `persistence.js:272` unbekannte Arten).
5. Eigene Art umbenennen: Phasen behalten sie (id bleibt); löschen gesperrt solange benutzt, Text sagt «Phase(n)», nicht «Zeiteinträge».

---

### Task 1: Enter = ✓ in `entwurf.js` (Safari-fest) + Projektzeitraum mit Entwurf

**Files:**
- Modify: `js/entwurf.js`, `js/einrichten.js` (Funktion `zeitFeld`/`baueZeitraum`/`zeichneZeitraum`, ab Zeile ~162)
- Modify: `tools/browsers.mjs` (neu: `webkitExe()`/`mustWebkit()` analog Firefox; Ordner `webkit-*`; playwright-core findet WebKit auch ohne `executablePath` – dann reicht eine Prüfung, dass er installiert ist)
- Modify: `tools/verify-edit.mjs` (neue Prüfungen, siehe unten)

**Interfaces:**
- `entwurfBinden(o)` bleibt in der Signatur gleich.

- [ ] **Step 1: Failing Prüfungen schreiben** in `verify-edit.mjs`, als eigener Block, der für **Firefox UND WebKit** läuft (Kontext mit `locale: 'de-DE'`, `timezoneId: ZONE`). Zuerst eine Controller-Prüfung mit echtem DOM (Muster: bestehender Check «lehnt der Store ✓ ab …», ~Zeile 1180) — zwei `datetime-local` in einer Gruppe, Eingabe nur per `page.keyboard`:
  - «Enter übernimmt Start UND Ende (Klick dazwischen)»: in Start tippen, `page.click` ins Ende, Ende tippen, Enter → `uebernehmen` genau einmal mit beiden neuen Werten.
  - «Enter bei Ende vor Start übernimmt nicht, Entwurf bleibt markiert mit Grund».
  - «Klick auf ein Feld AUSSERHALB der Gruppe verwirft mit Hinweis» (Gegenprobe).
  - In der App (Firefox-Lauf reicht, WebKit wenn PocketBase-Kontext dort geht): Tabelle Start+Ende tippen + Enter speichert, ein ⌘Z stellt her; Phasenzeile im Einrichten dasselbe; Projektbeginn/-ende: Ändern zeigt ✓ ✗, Enter speichert beide als EINEN ⌘Z-Schritt, Escape verwirft.
- [ ] **Step 2: Laufen lassen, rot sehen** (`node tools/verify-edit.mjs 2>&1 | grep -E "✗|bestanden|Fehler"`): WebKit-Fälle scheitern.
- [ ] **Step 3: `entwurf.js` ändern:**
  - `datetime-local`-Felder (start/ende, wenn nicht `nurZeit`… auch bei `nurZeit`) zusätzlich auf `input` hören → `aendern(feld, input, true)`; damit geht der Entwurf beim Tippen auf, wie heute bei der Dauer.
  - Neue Hilfe `allesNachziehen()`: für JEDES Feld in `felder`, bei dem `ausstehend(feld, input)` wahr ist, `aendern` rufen. Enter-Handler und ✓-Klick rufen sie statt nur das fokussierte Feld nachzulesen, danach `bestaetigen()`.
  - focusout: Verwerfen nur, wenn der Fokus wirklich woanders ist. Ein `pointerdown` innerhalb von `gruppe` merkt sich `drinGeklickt = true` (zurückgesetzt im nächsten Tick nach dem focusout-Check); steht `activeElement` danach auf `body`/null und `drinGeklickt`, NICHT verwerfen. Pointerdown außerhalb → normales Verwerfen mit Hinweis.
  - Kommentar im Kopf um die Safari-Eigenheit ergänzen (kein `change` beim Tippen, Fokus auf `body` nach Klick).
- [ ] **Step 4: Projektzeitraum auf `entwurfBinden` umstellen** (`einrichten.js`): beide Felder in einer Gruppe + `popIn` für ✓ ✗; `lesen: () => ({ start: projekt().start, end: projekt().end })`; `uebernehmen: (x) => send({ type: 'batch', cmds: [setProjectField start, setProjectField end] })` (nur geänderte Felder senden; Rückgabe `{ok:false,error}` bei Ablehnung durchreichen). Den bisherigen `change`→`send` entfernen. `zeichneZeitraum` darf einen offenen Entwurf nicht überschreiben (`.is-entwurf` prüfen, wie in `phasen-editor.js`). `onHinweis` → Toast wie bei den Phasen. CSS: vorhandene `.en-pop`-Stile; Markierung gelb über `is-entwurf` an der Feldzeile.
- [ ] **Step 5: Grün** – `node tools/verify-edit.mjs` (Firefox+WebKit-Block), `node tests/run.mjs`. Rot-Nachweis: `allesNachziehen`-Aufruf und den `drinGeklickt`-Schutz kurz auskommentieren → die WebKit-Prüfung muss scheitern; wieder rein.
- [ ] **Step 6: Commit** `fix: Enter übernimmt Datumszeilen auch in Safari, Projektzeitraum mit ✓/✗` (gezielt `git add` der geänderten Dateien).

### Task 2: Eigene Phasen-Arten (Daten + Store + Import)

**Files:**
- Modify: `js/phasen.js`, `js/store.js`, `js/persistence.js`
- Test: `tests/` (vorhandene Phasen-/Store-Testdatei suchen: `grep -ln "addPhase" tests/*.mjs`)

**Interfaces (Produces):**
- `project.phasenArten: {id:string, label:string, farbe:1..6, sort?:number}[]`
- `phasenArten(state) → {id, label, icon, farbe?, eigen:boolean}[]` – eingebaute fünf zuerst (`farbe` fehlt), dann eigene `nachSort` (ebene.js) mit `icon:'◆'`, `eigen:true`.
- `istPhasenArt(art, state?)` – ohne state nur eingebaute (rückwärtskompatibel), mit state auch eigene.
- `phaseFehler(p, andere, state?)`, `phasenFehler(phases, state?)`, `phaseLabel(p, state?)` – `artLabel` schaut bei eigenen in `state.project.phasenArten`.
- `phasenFarbKlasse(art, state) → 'aufbau' | … | 'eigen-N'` – Suffix für alle CSS-Klassen (`bz-ph-`, `bz-phase-`, `ein-zl-ph-`, `ph-z`-Rand).
- Store: `{type:'addPhasenArt', label}` → `{ok, id}`; `LISTEN.phasenArten = { eingebaut: PHASEN_ARTEN.map(a=>[a.id,a.label]), zaehlt: Phase benutzt id, einheit: ['Phase','Phasen'] }`. `benutztVon` zählt für `phasenArten` über `state.phases` statt `state.tasks`; `removeAuswahl`-Text nutzt `einheit` (Vorgabe `['Zeiteintrag','Zeiteinträgen']`).

- [ ] **Step 1: Failing Tests**: `addPhasenArt('Probe')` legt `{id:'probe', label:'Probe', farbe:1}` an; zweite Art bekommt `farbe:2`; nach 6 wieder 1 (kleinster am wenigsten benutzter Platz); doppelter Name (auch «aufbau») abgelehnt, State unverändert; `addPhase` mit `art:'probe'` ok, mit `art:'xyz'` abgelehnt; `removeAuswahl({liste:'phasenArten', id:'probe'})` abgelehnt mit «1 Phase», nach Löschen der Phase erlaubt; `setAuswahlLabel` ändert Label, Phase behält `art:'probe'`; Undo stellt wieder her; Export→Import-Rundreise behält Art und `project.phasenArten` (persistence); Import mit Phase `art:'probe'` OHNE passende Liste → Importfehler wie bisher.
- [ ] **Step 2: rot** – `node tests/run.mjs 2>&1 | tail -20`.
- [ ] **Step 3: Umsetzen.** `store.js` (`addPhasenArt` über `neuerEintrag`, Präfix `pa`, extra `{farbe}`; `addPhase`/`setPhase` prüfen Art mit state); `phasen.js`; `persistence.js:272` (unbekannte Art erst nach Abgleich mit `p.project.phasenArten` löschen; `phasenFehler(plan.phases, plan)`). Undo/Server: `project`-Felder reisen bereits über `plaene.daten` mit (`aenderungen.js` nimmt `state.project` ohne `ressourcen` komplett) — prüfen, dass `phasenArten` dort nicht herausfällt, Test in der Änderungslisten-Testdatei ergänzen.
- [ ] **Step 4: grün** – `node tests/run.mjs`.
- [ ] **Step 5: Commit** `feat: eigene Phasen-Arten im Store (anlegen, umbenennen, sortieren, löschen)`.

### Task 3: Eigene Phasen-Arten in der Oberfläche + Farben

**Files:**
- Modify: `js/phasen-editor.js` (Auswahlfeld aus `phasenArten(store.state)`; `data-art` = Farbsuffix), `js/einrichten.js` (eingebettete Liste im Bereich «Zeitraum & Phasen»: `einbetten(phasenHost, { titel:'Phasen-Arten', liste:'phasenArten', leerText:'Noch keine eigene Phasen-Art.', add:{ id:'ein-phasenart-add', text:'+ Phasen-Art', opt:{ titel:'Neue Phasen-Art', cmd:{type:'addPhasenArt'} } } })`; Mini-Zeitleiste über `phasenFarbKlasse`), `js/gantt.js` (Zeilen ~1333/1369 über `phasenFarbKlasse`), Druck (`grep -n "phase" js/print*.js js/druck*.js`), `js/listen-editor.js` nur falls nötig für die neue Liste.
- Modify: `styles/base.css` + alle fünf `styles/themes/*.css`: `--ph-eigen-1..6` (hell/dunkel, gleiche drei Blöcke wie `--ph-aufbau`), Klassen `.bz-ph-eigen-N`, `.bz-phase-eigen-N`, `.ein-zl-ph-eigen-N`, `.ph-z:has(select[data-art="eigen-N"])`. Sechs klar unterscheidbare, nicht graue Töne, die sich von den fünf eingebauten absetzen (z. B. Blau, Grün, Pink, Gelbgrün, Cyan, Braun).
- Modify: `.claude/rules/auswahllisten.md`, `.claude/rules/showablauf-ebenen.md` bzw. wo Phasen beschrieben sind (`grep -rln "Phase" .claude/rules docs README.md`), `README.md`, `CHANGELOG.md` (unter «Unveröffentlicht»), `CLAUDE.md`-Tabelle falls nötig.
- Test: `tools/verify-edit.mjs`; `tools/verify-browser.mjs` (Screenshot einer Phase mit eigener Art in allen 5 Themes).

- [ ] **Step 1: Failing Prüfung** in `verify-edit.mjs`: Einrichten → «+ Phasen-Art» → Name «Probe» → erscheint in der Liste; im Auswahlfeld einer Phasenzeile als «◆ Probe» wählbar; nach Wahl hat die Leiste über dem Zeitstrahl ein `.bz-ph-eigen-1` mit Hintergrundfarbe ≠ der von `.bz-ph-aufbau` und ≠ grau; Löschknopf der Art gesperrt mit Grund.
- [ ] **Step 2: rot.**
- [ ] **Step 3: umsetzen** (Dateien oben).
- [ ] **Step 4: grün + Screenshots** in allen Themes ansehen (hell/dunkel).
- [ ] **Step 5: Doku nachziehen**, grep `phasenArten|PHASEN_ARTEN|Phasen-Art` in `*.md`.
- [ ] **Step 6: Commit** `feat: eigene Phasen-Arten im Einrichten, wählbar und farbig`.

### Abschluss (Opus)
- Alle zehn Prüfskripte grün (`verify-mehrbenutzer` allein), grep `prompt(|confirm(|alert(` leer, Prozesse aufgeräumt.
- Marco testet in echtem Safari; Push/Version nur nach Rückfrage.
