---
paths:
  - "print.html"
  - "js/print.js"
  - "styles/print.css"
  - "tools/verify-print.mjs"
---

# Druck

- **Die Tagesblätter sind eine eigene Seite** (`print.html` + `js/print.js` + `styles/print.css`, A3 quer je Tag): **Auswahl → Zeitfenster → Blatt**, Fenster gemeinsam; Zuschnitt `tagesScheiben`; über Mitternacht = beide Blätter.
- **Tagesgrenzen über den Kalender, nie `+ 1440` Minuten** (`naechsterTag` in schedule.js; Fenster-Stunden als Wanduhr, 24 = echte Mitternacht): der 25.10.2026 hat 25, der 29.03.2026 23 Stunden (`tests/schedule.test.mjs`, `verify-print.mjs`).
- **Auf dem Blatt steht kein Text IM Balken** (Namensspalte). Schriftgrößen an der Zeilenhöhe (`--pr-titel`/`--pr-notiz`); die Notizzeile fällt weg, bevor sie unlesbar wird, statt die Zeile darüber anzuschneiden.
- **Running-Order-Blatt kennt den Abschnitt** (Setup · Show · beides; `?abschnitt=`); Bauzeitenplan-Blätter zeigen nie Bühnen.
- **Running-Order-Blatt = LISTE** (`roBlatt`), leere Felder als Linie, Zeilenhöhe GEWICHTET (Umbau 0,62).
- **`Element.append()` gibt `undefined` zurück:** erst füllen, dann anhängen.
- **Blattkopf: `kopfAngaben(project)` (print.js)** liefert Ort, Adresse und Ansprechpartner (`.pr-head-a`, eine Zeile); **nie Kunde und Anfahrt** (Crew-Blatt). Bei Platzmangel schrumpft zuerst der Titel; Abschneiden prüft `verify-print.mjs` per `scrollWidth`.
- **Ohne Anmeldung kein Blatt:** `ladePlan` zeigt die lokale Kopie nur mit gespeicherter Anmeldung desselben Nutzers (`bzp_auth`, `bzp_kopie_nutzer`) oder bei `bzp_live=1`, sonst «Bitte zuerst in der App anmelden.» Kein Netzaufruf: Drucken ohne Verbindung geht.
