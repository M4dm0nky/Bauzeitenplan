---
paths:
  - "js/persistence.js"
  - "js/login.js"
  - "js/print.js"
  - "js/app.js"
---

# Lokale Plankopien und Konto

- **Plankopien gehören dem Konto:** `repo.kopienFuer(userId)` (Schlüssel `bzp_kopie_nutzer`), aufgerufen nach jeder Anmeldung (login.js) und am Anfang von `boot()`: anderer Nutzer → alle Server-Kopien samt `bzp_ck_*` weg, kein Eintrag → nur merken. Alte lokale Pläne und `bzp_q_*` bleiben. `print.html` zeigt eine Kopie nur mit gespeicherter Anmeldung desselben Nutzers oder am Live-Monitor. Prüfung: `verify-mehrbenutzer --nur KOPIEN`.
- **Offene Tabs:** `kopienMeine()` (app.js) steht vor jedem Schreiben und Aufräumen der Kopien: Hat sich in einem anderen Tab jemand anderes angemeldet, schreibt dieser Tab nichts mehr und löscht nichts. Neue Schreibstellen brauchen dieselbe Prüfung.
