# Rückmeldung – Sicherheits-Paket (Migration 7, beide Hooks) auf LIVE eingespielt

**Stand:** 2026-12-31, 15:28 Uhr (14:28 UTC) · **Instanz:** LIVE (`api.callboard.nyxlightwork.de`) ·
nach deiner Freigabe `8cc9fea`. TEST läuft seit 12:01 Uhr auf demselben Stand
(`docs/rueckmeldung-sicherheit-test-2026-12-31.md`).

## Ergebnis

Dieselben drei Dateien wie auf TEST (`main` `c2d62aa`), Ablauf und Sicherung wie dort. Alles grün,
**ein Punkt bei den Konten für dich** (unten).

**Log:** «Migration 1700000007: **0** Vorgänge bereinigt, **0** offene Einladungen gelöscht.» (14:28:05 UTC)

Direkt vor dem Einspielen noch einmal gezählt (dein Punkt 3): **0** offene Einladungen, **0** ungültige Bedarfswerte
in 12 Vorgängen.

| | TEST | LIVE |
|---|---|---|
| Sicherung erstellt | ☑ | ☑ |
| Prüfsummen stimmen | ☑ | ☑ |
| Log: bereinigte Vorgänge / gelöschte Einladungen | 0 / 0 | 0 / 0 |
| `verify-pb-regeln --gegen` grün | ☑ (29/29 mit Token) | ☑ (29/29 mit Token) |
| Konten durchgesehen | ☑ | ☑ (3 statt 2, siehe unten) |

| Prüfung | Ergebnis |
|---|---|
| Vorher-Zustand (Gate) | Hooks auf Chef-Modus-Stand (`b2b23500…`, `5e01caa0…`), `1700000007` nicht angewendet |
| Prüfsummen | vor dem Kopieren geprüft (Gate), danach im Volume: `13fa44e1…` (`hilfen.js`), `4a0232bf…` (`main.pb.js`), Migration `7fd50e15…` |
| Migration | `1700000007_sicherheit.js` in `_migrations`; `einladungen`: `token` versteckt, Feld `von` da, `updateRule` leer (gesperrt) |
| Container | healthy, `RestartCount` 0, im Log seit dem Einspielen keine Zeile mit error/panic |
| `verify-pb-regeln --gegen` mit temporärem Superuser | **29/29**, inkl. «Migration 1700000007 wirkt» |
| Laufzeitfehler in `_logs` | 0 (drei Level-8-Einträge, alle das bewusste 400 der Kontrollaufrufe an `/api/bzp/einladung`) |
| Daten | unverändert: 3 Konten, 3 Pläne, 12 Vorgänge (Prüfsumme über alle `daten` vorher = nachher), 2 Mitglieder, 0 Einladungen |
| Messung vorher/nachher | identisch: `/api/health` 200, `plaene` 200 leer, `einladungen` 200 leer, Hook-Route 400 |
| CORS | unverändert: `callboard.nyxlightwork.de` gespiegelt, fremde Origin ohne Header |
| App | `callboard.nyxlightwork.de` liefert 1.3.0, Container healthy |

**Gegen LIVE selbst sind die neuen Schreibpfade nicht gemessen** (400 bei ungültiger Anzahl, Einladung mit `von`,
Einladung ungültig nach Verlust der Leitung), dafür braucht es ein angemeldetes Konto, und auf LIVE lege ich keines an.
Belegt sind sie lokal (Wegwerf-PocketBase 0.40.6, dieselben Dateien: `MIGRATION7` 20/20, `EINLADUNG` 76/76,
`DATEN` 52/52).

## Konten (dein Punkt 4): drei statt zwei

Erwartet hast du zwei. In `users` stehen **drei**, alle mit bestätigter Mailadresse. Ohne Namen und Adressen:

| | angelegt (UTC) | `superadmin` | `produktionsleitung` (Kontofeld) | Rolle in Plänen |
|---|---|---|---|---|
| 1 | 2026-11-27 14:02 | ja | ja | Besitzer von zwei Plänen |
| 2 | 2026-11-27 14:19 | nein | ja | Besitzer eines Plans, Produktionsleitung in einem Plan von Konto 1 |
| 3 | **2026-12-02 12:19** | nein | nein | Produktionsleitung in einem Plan, den Konto 1 am selben Tag um 10:28 angelegt hat |

Konto 3 sieht nach einer angenommenen Einladung von Konto 1 aus (Plan am 2.12. angelegt, knapp zwei Stunden später
das Konto, Mitglied genau dieses Plans). Ob du es kennst, kannst nur du sagen: im Admin unter Collections → `users`
der jüngste Eintrag. Gelöscht oder geändert habe ich nichts.

## Wie

Sicherung beider DBs (`sqlite3 .backup`, `integrity_check` ok), der alten Hook-Dateien, der `einladungen`-Collection
und der Messung vorher/nachher: `/root/backups/bauzeitenplan-pb-sicherheit-live-2026-12-31-1428/` (außerhalb der
7-Tage-Rotation). Dann `docker cp` der Migration, `hilfen.js` vor `main.pb.js` ins Volume, `docker restart`. Wie auf
TEST lief die Migration schon beim Neustart durch den Datei-Watcher. Der temporäre Superuser ist gelöscht, auf LIVE
gibt es wieder genau einen.
