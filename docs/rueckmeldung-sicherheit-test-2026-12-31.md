# Rückmeldung – Sicherheits-Paket (Migration 7, beide Hooks) auf TEST eingespielt

**Stand:** 2026-12-31, 12:01 Uhr (11:01 UTC) · **Instanz:** nur TEST (`api-test.callboard.nyxlightwork.de`) ·
**LIVE ist unberührt** und wartet auf dein OK.

## Ergebnis

Eingespielt nach `docs/admin-auftrag-sicherheit.md` (Auftrag `25f4cd9`, Dateien von `main` `c2d62aa`). Alles grün.

**Log:** «Migration 1700000007: **0** Vorgänge bereinigt, **0** offene Einladungen gelöscht.» (11:01:43 UTC)

Prüfsummen vor dem Kopieren auf dem Server geprüft (Gate) und danach im Volume:

```
7fd50e15938a3e0fbb2512fbf662644952aeadb87148de80c996c8a701032b2e  1700000007_sicherheit.js
13fa44e108669dfc73385ef18bf0f8f6fe7616cbb94954923d916abbe4e3fef7  hilfen.js
4a0232bfa9eb16ce7f0e3438a5eb2501e1892e4c53614ef4e7bf349dfb73d30c  main.pb.js
```

| | TEST | LIVE |
|---|---|---|
| Sicherung erstellt | ☑ | ☐ |
| Prüfsummen stimmen | ☑ | ☐ |
| Log: bereinigte Vorgänge / gelöschte Einladungen | 0 / 0 | |
| `verify-pb-regeln --gegen` grün | ☑ (29/29 mit Token) | ☐ |
| Konten durchgesehen | ☑ (siehe unten) | ☐ |

| Prüfung | Ergebnis |
|---|---|
| Vorher-Zustand (Gate) | Hooks auf Chef-Modus-Stand (`b2b23500…`, `5e01caa0…`), `1700000007` nicht angewendet, 0 Einladungen, 8 Vorgänge |
| Migration | `1700000007_sicherheit.js` in `_migrations`; `einladungen`: `token` versteckt, Feld `von` da, `updateRule` leer (gesperrt) |
| Container | healthy, `RestartCount` 0, im Log seit dem Einspielen keine Zeile mit error/panic |
| `verify-pb-regeln --gegen` mit temporärem Superuser | **29/29**, inkl. «Migration 1700000007 wirkt: einladungen.token versteckt, Feld von, Ändern gesperrt» |
| Laufzeitfehler in `_logs` | 0 (drei Level-8-Einträge, alle das bewusste 400 der Kontrollaufrufe an `/api/bzp/einladung`) |
| Daten | unverändert: 1 Konto, 1 Plan, 8 Vorgänge (Bedarf vorher = nachher), 0 Mitglieder, 0 Einladungen |
| Messung vorher/nachher | identisch: `/api/health` 200, `plaene` 200 leer, `einladungen` 200 leer, Hook-Route 400 |

Zusätzlich lokal gegen eine Wegwerf-PocketBase 0.40.6 mit denselben drei Dateien:
`--nur MIGRATION7` 20/20, `--nur EINLADUNG` 76/76, `--nur DATEN` 52/52 (darin die Ablehnung ungültiger Anzahlen
im Bedarf mit 400). **Gegen TEST selbst sind die neuen Schreibpfade nicht gemessen** (400 bei ungültiger Anzahl,
Einladung mit `von`, Einladung ungültig nach Verlust der Leitung), dafür braucht es Konten. Das übernimmst du mit der App.

## Konten (Punkt 3)

Auf TEST gibt es **ein** Konto in `users`: angelegt 2026-11-27 12:30 UTC, `superadmin` gesetzt, Mailadresse nicht
bestätigt. Das dürfte deines sein, bitte kurz bestätigen. Gelöscht oder geändert habe ich nichts.

## Wie

Sicherung beider DBs (`sqlite3 .backup`, `integrity_check` ok), der alten Hook-Dateien und der
`einladungen`-Collection vorher/nachher: `/root/backups/bauzeitenplan-pb-sicherheit-test-2026-12-31-1101/`
(außerhalb der 7-Tage-Rotation). Dann `docker cp` der Migration, `hilfen.js` vor `main.pb.js` ins Volume,
`docker restart`. Die Migration lief schon beim Neustart durch den Datei-Watcher (beim `cp` von `main.pb.js`),
drei Sekunden vor dem `docker restart`. Der temporäre Superuser ist gelöscht, auf TEST gibt es wieder genau einen.

## Für LIVE

Stand heute 11:00 UTC auf LIVE: 0 offene Einladungen, 12 Vorgänge, alle Bedarfswerte gültig. Die Migration würde
dort nach jetzigem Stand ebenfalls 0 / 0 melden. Lädt bis dahin jemand ein, wird diese Einladung gelöscht.
Die App auf `callboard.nyxlightwork.de` steht weiter auf dem Stand vom 2. Dezember (Branch `live`).
