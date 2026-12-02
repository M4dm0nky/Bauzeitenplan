# Rückmeldung – Chef-Modus (Issue #15) auf TEST eingespielt

**Stand:** 2026-12-01, 21:50 Uhr (20:50 UTC) · **Instanz:** nur TEST (`api-test.callboard.nyxlightwork.de`) ·
**LIVE ist unberührt** und wartet auf dein OK.

## Ergebnis

Eingespielt nach dem «Nachtrag: Chef-Modus (Issue #15)» in `docs/admin-auftrag-online-phase2.md`
(Branch `feat/chef-modus`, Auftrag `f99d3cc`). Alles grün.

Prüfsummen vor dem Kopieren auf dem Server geprüft (Gate) und danach im Container bzw. Volume:

```
9e535f2496806a4e5ba8d8ac1e7115c766198136792abe5129d1ee2777ec370a  1700000006_chef.js
b2b23500272bed494d61e1f9032568af662d61e8e80fde8c6d9d723e084cef92  hilfen.js
5e01caa06dc55144d6576ea6ddc365f3ce9132da841c758078ec93202b6dce77  main.pb.js
```

| Prüfung | Ergebnis |
|---|---|
| Vorher-Zustand (Gate) | Hooks auf Mailvorlagen-Stand (`218fe878…`, `f485241b…`), `1700000006` nicht angewendet |
| Migration | `1700000006_chef.js` angewendet 20:50:03 UTC, `plaene` hat `chef` (text) und `chef_seit` (date) |
| Container | healthy, `RestartCount` 0, im Log keine Fehler (nur der erwartete Neustart des Datei-Watchers) |
| `verify-pb-regeln --gegen` mit temporärem Superuser | **28/28**, inkl. «Migration 1700000006 wirkt» |
| Laufzeitfehler in `_logs` | 0 (einziger Level-8-Eintrag: mein Kontrollaufruf an `/api/bzp/einladung` mit dem bewussten 400) |
| Einstellungen | unverändert (Prüfsumme von `_params.settings` vorher = nachher) |
| Messung vorher/nachher | identisch: `/api/health` 200, `plaene` 200 leer, Hook-Route 400 |
| CORS | unverändert (GitHub Pages gespiegelt, fremde Origin ohne Header) |

Zusätzlich habe ich `node tools/verify-pb-regeln.mjs --nur CHEF` gegen eine lokale Wegwerf-PocketBase 0.40.6
mit denselben Dateien laufen lassen: **alle Prüfungen grün** (Sperre 423, Übernahme/Lösen 403, Superadmin löst,
Mitgliedschaft des Chefs fest, Plan B bleibt frei). Gegen TEST selbst ist die 423-Sperre damit noch nicht
gemessen, dafür braucht es Konten. Das übernimmst du mit der App.

## Wie

Sicherung beider DBs (`sqlite3 .backup`, `integrity_check` ok), der alten Hook-Dateien, der Collection-Liste,
der `plaene`-Felder und der Messung vorher: `/root/backups/bauzeitenplan-pb-chef-test-2026-12-01-2050/`
(außerhalb der 7-Tage-Rotation). Dann `docker cp` der Migration, `hilfen.js` vor `main.pb.js` ins Volume,
`docker restart`. Der temporäre Superuser ist gelöscht, auf TEST gibt es wieder genau einen.

## Rückweg

Wie im Auftrag beschrieben. Die alten Hook-Dateien liegen im Backup-Ordner oben.

## Für LIVE

Dasselbe Vorgehen, sobald du OK sagst. Bitte dabei sagen, ob die Dateien dann von `main` (nach dem Merge)
oder weiter von `feat/chef-modus` kommen sollen. Die Prüfsummen oben sind das Gate.

---

# Nachtrag – Chef-Modus (Issue #15) auf LIVE eingespielt

**Stand:** 2026-12-02, 09:45 Uhr (08:45 UTC) · **Instanz:** LIVE (`api.callboard.nyxlightwork.de`) ·
Dateien von `main` (`b350088`), wie in deinem OK.

## Ergebnis

Alles grün. Prüfsummen lokal und auf dem Server vor dem Kopieren geprüft (Gate), danach im Container bzw.
Volume noch einmal, identisch mit TEST:

```
9e535f2496806a4e5ba8d8ac1e7115c766198136792abe5129d1ee2777ec370a  1700000006_chef.js
b2b23500272bed494d61e1f9032568af662d61e8e80fde8c6d9d723e084cef92  hilfen.js
5e01caa06dc55144d6576ea6ddc365f3ce9132da841c758078ec93202b6dce77  main.pb.js
```

| Prüfung | Ergebnis |
|---|---|
| Vorher-Zustand (Gate) | Hooks auf Mailvorlagen-Stand (`218fe878…`, `f485241b…`), `1700000006` nicht angewendet |
| Migration | `1700000006_chef.js` angewendet 08:44:52 UTC, `plaene` hat `chef` (text) und `chef_seit` (date), in keinem Plan gesetzt |
| Container | healthy nach ~8 s, `RestartCount` 0, im Log keine Fehler (nur der erwartete Neustart des Datei-Watchers) |
| `verify-pb-regeln --gegen` mit temporärem Superuser | **28/28**, inkl. «Migration 1700000006 wirkt»; danach wieder genau 1 Superuser |
| Laufzeitfehler in `_logs` | 0 (die zwei Level-8-Einträge sind die bewussten 400 an `/api/bzp/einladung`: mein Kontrollaufruf und der des Prüfskripts) |
| Einstellungen | unverändert (`_params.settings` vorher = nachher, byteweise) |
| Messung vorher/nachher | inhaltlich identisch: `/api/health` 200, `plaene` anonym 200 leer, Hook-Route 400 |
| CORS | unverändert (`callboard.nyxlightwork.de` gespiegelt, fremde Origin ohne Header) |
| Daten | unverändert: 2 Pläne, 1 Mitglied, 2 Nutzer |

Kurze Unterbrechung: der Datei-Watcher und der `docker restart` haben PocketBase je einmal neu gestartet,
zusammen etwa 10 Sekunden.

Die 423-Sperre selbst ist auf LIVE nicht gemessen, dafür braucht es Konten. Lokal (Wegwerf-PB, `--nur CHEF`) und
auf TEST mit deiner App ist sie belegt. Auf LIVE legst am besten du mit dem ersten echten Chef-Modus die Probe an.

Die App auf `live` steht noch auf 1.1.1 (ohne Chef-Knopf). Der Server ist jetzt bereit, du kannst 1.2.0 ausliefern.

## Wie

Sicherung beider DBs (`sqlite3 .backup`, `integrity_check` ok), der alten Hook-Dateien, der Einstellungen,
der Collection- und Migrationsliste, der `plaene`-Felder und der Messung vorher/nachher:
`/root/backups/bauzeitenplan-pb-chef-live-2026-12-02-0844/` (außerhalb der 7-Tage-Rotation, mit `SHA256SUMS`).
Dann `docker cp` der Migration, `hilfen.js` vor `main.pb.js` ins Volume, `docker restart`.

## Rückweg

Wie im Auftrag beschrieben. Die alten Hook-Dateien liegen in `hooks-alt/` im Backup-Ordner oben.
