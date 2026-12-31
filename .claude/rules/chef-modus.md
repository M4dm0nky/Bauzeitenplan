---
paths:
  - "js/app.js"
  - "js/server.js"
  - "js/rechte.js"
  - "tools/verify-mehrbenutzer.mjs"
---

# Chef-Modus im Client (#15)

Server-Seite und Vertrag (423, `plaene.chef`): `server-admin.md`. Zustand `chefId` (app.js): einziger Schreiber `setzeChef`; `chefSperre()` = ein ANDERER ist Chef (Grund `'chef'`, «🔒 Gesperrt – <Name> bearbeitet»), `chefIch()` = ich bin Chef. Knopf `#chef` und Marke `#hd-chef` gehören allein `syncChefAnzeige()`. Ein- und Ausschalten nur mit Verbindung (Knopf offline gesperrt).

- **Offline weiterarbeiten nur als Chef:** `storeOptionen().gesperrt` und `nurAnsichtGrund()` sperren offline nur, wenn `!chefIch()`. Der Chef editiert weiter, die Änderungen warten in der Schlange; Marke «👑 Chef-Modus · offline – wird beim nächsten Netz gesendet (n)», `#sync-state` «⚠ offen (n)». Alle anderen: wie bisher «📡 Offline – nur Ansicht».
- **Dauerhafte Warteschlange (server.js):** `createServerPlan({speicher})`, Schlüssel `bzp_q_<planId>` (`{v,u,n,q:[{nr,aend,basis}]}`), geschrieben bei jeder Änderung der Schlange und gelöscht, wenn sie leer ist. Nur mit `dauerhaftSetzen(true)` (setzt `setzeChef`, solange ich Chef bin; aus löscht, außer es wartet noch etwas) oder nach `wiederherstellen()`. Gehört dem Nutzer `u`: fremde Schlange wird gelöscht (geteilter Rechner). Speicher darf werfen (Privatmodus), nie darauf verlassen: `gesichert` = Schreiben gelang → dann kein `beforeunload`. `beenden()` lässt den Speicher stehen, `offenVerwerfen()` löscht ihn (auch «Verwerfen und wechseln», «Trotzdem abmelden»).
- **Ein Tab je Plan besitzt die Schlange** (app.js `besitzAnfordern`/`besitzFreigeben`/`besitzUebernehmen`, Web Locks `bzp_q_<plan>`, Rückfall `bzp_qo_<plan>` mit Herzschlag; `srv.besitzSetzen`): nur der Besitzer schreibt/löscht/liest `bzp_q_…` und `bzp_ck_…`, nur er sendet sie. Nicht-Besitzer offline: Grund `'chefTab'` («👑 Chef-Modus läuft in einem anderen Tab»), nur lesend (`chefOfflineDarf()`); `gesichert` gilt nur für den Besitzer (`beforeunload`). Wird der Besitzer frei, übernimmt ein anderer Tab (`besitzUebernehmen`: Schlange holen, auflegen, senden). Angefordert wird nur, wo ich Chef bin oder eine Schlange gespeichert ist.
- **Basis nach Start ohne Netz:** `bzp_ck_<id>.stand` (`srv.standExport()`, vom Besitzer in `kopieSchreiben`) wird in `chefOfflineStart` per `standSetzen` eingesetzt; nie die jetzige Server-rev als Basis. Wiederhergestellte Einträge, deren Ziel schon am Server steht (verlorene Antwort), gelten als gesendet (`schonAngewendet`).
- **Start/Neu laden:** online → `open()` holt die gespeicherte Schlange (`wiederherstellen`), legt sie per `legeAuf` auf den Serverstand und sendet sie zuerst (`abgleichen`). Ohne Netz → `zeigeKopie('offline')` → `chefOfflineStart`: Kopie + `bzp_ck_<planId>` (`{u, rolle, bis}`, von `kopieSchreiben`) öffnet bearbeitbar mit echtem `server`, `offline=true`; `bis` = letzte Nummer, die die Kopie schon enthält, `legeAuf` wendet nur Spätere an (nichts doppelt). Senden: `versucheWieder` (alle 5 s).
- **Nie still verlieren:** 423 beim Senden (oder beim Öffnen) trotz offener Chef-Änderungen (`chefIch() || srv.dauerhaftAn`, ein Realtime-Wechsel kann schneller sein) → `frageOfflineVerloren`: «Als Datei sichern» (JSON, beliebig oft) oder «Verwerfen»; die Schlange bleibt im Speicher, bis gewählt ist (`leeren` schreibt bei 423 den Speicher nicht neu). Ist die Sperre gelöst und niemand sonst Chef: normal senden, Versionskonflikte über `loeseKonflikt`. Anmeldung abgelaufen (401) als Chef: «Neu anmelden» behält die Schlange (Text sagt es), nach erneutem Öffnen geht sie raus.
- **Prüfung:** `verify-mehrbenutzer.mjs --nur CHEF_OFFLINE` (Offline = `ctx.route` bricht die API ab, nicht `setOffline`: Neu laden braucht den lokalen Webserver).
- **Kontowechsel:** `kopienFuer` löscht Kopie und `bzp_ck_*` des Vorgängers, die Schlange `bzp_q_*` bleibt (sonst ginge Arbeit still verloren); das andere Konto verwirft sie erst beim Öffnen desselben Plans.
