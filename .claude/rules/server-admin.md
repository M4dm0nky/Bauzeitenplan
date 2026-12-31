---
paths:
  - "pocketbase/**"
  - "tools/verify-pb-regeln.mjs"
  - "docs/admin-auftrag-online-phase2.md"
  - "docs/admin-auftrag-sicherheit.md"
  - "Dockerfile"
  - "nginx.conf"
---

# Server-Admin: Auslieferung, Chef-Modus (Server)

- **Auslieferung:** Test = GitHub Pages (`main`), Live = Coolify aus `live` mit `Dockerfile` (nginx, Allowlist-`COPY`; `tests/run.mjs` prüft Image gegen `HUELLE`, `nginx.conf` s. dort). Hostname wählt die API (`pb.js`). Server-Teil spielt nur der Admin ein (`docs/admin-auftrag-online-phase2.md`), danach `verify-pb-regeln.mjs --gegen <url>` (Lesemodus, schreibt nie). Superadmin: `pocketbase/setup.mjs`; `schema.json`: `node tools/pb-schema-export.mjs [--pruefen]`. **`verify-browser.mjs --base` prüft nur Anmeldeseite und Weiterleitung** (ohne Konto kein Plan).
- **Chef-Modus (Server):** `plaene.chef`/`chef_seit` (Migration 6, Hook `pruefe`): setzen nur Besitzer/PL für sich, wenn frei, ohne rev; lösen Chef oder Superadmin (allein). Gesetzt: Planinhalt schreibt nur der Chef, sonst (auch Superadmin) **423** «Plan gesperrt (Chef-Modus)», `data.code.code='chef'`. Mitgliedschaft des Chefs ändert/löscht dann nur der Superadmin (`pruefeMitglied`).
- **Einladungen (Migration 7, Hook):** `token` versteckt, Ändern gesperrt, `von` setzt nur der Hook (Superuser: leer). SMTP an → Antwort `{id, mail:true}` ohne Link; Mail gescheitert → Einladung weg, 400. SMTP aus → `link`. Superuser bekommt immer `link` + `token`. Annehmen verlangt, dass `von` den Plan noch leitet («Die Einladung gilt nicht mehr.»). Nie Token in Antwort, Liste oder Realtime.
- **`daten.res`:** Hook `resGueltig` (hilfen.js) = dieselbe Regel wie `resBereinigen` (js/resources.js) und Migration 7; wer eine ändert, zieht die anderen nach.
