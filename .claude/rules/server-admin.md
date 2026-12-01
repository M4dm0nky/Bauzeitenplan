---
paths:
  - "pocketbase/**"
  - "tools/verify-pb-regeln.mjs"
  - "docs/admin-auftrag-online-phase2.md"
  - "Dockerfile"
  - "nginx.conf"
---

# Server-Admin: Auslieferung, Chef-Modus (Server)

- **Auslieferung:** Test = GitHub Pages (`main`), Live = Coolify aus `live` mit `Dockerfile` (nginx, Allowlist-`COPY`; `tests/run.mjs` prüft Image gegen `HUELLE`, `nginx.conf` s. dort). Hostname wählt die API (`pb.js`). Server-Teil spielt nur der Admin ein (`docs/admin-auftrag-online-phase2.md`), danach `verify-pb-regeln.mjs --gegen <url>` (Lesemodus, schreibt nie). Superadmin: `pocketbase/setup.mjs`; `schema.json`: `node tools/pb-schema-export.mjs [--pruefen]`. **`verify-browser.mjs --base` prüft nur Anmeldeseite und Weiterleitung** (ohne Konto kein Plan).
- **Chef-Modus (Server):** `plaene.chef`/`chef_seit` (Migration 6, Hook `pruefe`): setzen nur Besitzer/PL für sich, wenn frei, ohne rev; lösen Chef oder Superadmin (allein). Gesetzt: Planinhalt schreibt nur der Chef, sonst (auch Superadmin) **423** «Plan gesperrt (Chef-Modus)», `data.code.code='chef'`. Mitgliedschaft des Chefs ändert/löscht dann nur der Superadmin (`pruefeMitglied`).
