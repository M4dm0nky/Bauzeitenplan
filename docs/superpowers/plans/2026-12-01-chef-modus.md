# Chef-Modus — Umsetzungsplan (Issue #15)

> Ausführung: superpowers:subagent-driven-development, ein Task nach dem anderen.

## Global Constraints
- Niemals window.prompt/confirm/alert; Rückfragen nur `askDialog`.
- Store einziger Weg, den Plan zu ändern; Validierung vor der Änderung.
- Rechenlogik DOM-frei (store, server.js, rechte.js, aenderungen.js, konflikt.js, persistence.js) → Unit-Test.
- Kein Push, kein Deploy, keine Version. Prozesse beenden.
- `.claude/rules/*.md` ≤ 6000 Zeichen.
- Server ist die Sicherheitsprüfung; Client-Vorabprüfung nur Komfort.

## Kontext
Marco will unterwegs (Flugzeug, kein Netz) am Plan arbeiten. Heute geht offline nur Ansicht (`setOffline` → Store-Gate `gesperrt`, js/app.js:561/585), ungesendete Änderungen liegen nur im Speicher (`queue` in js/server.js:88) und gehen beim Neuladen verloren.

Lösung nach Marcos Vorgabe: ein **Chef-Knopf**. Wer ihn drückt, sperrt den Plan für alle anderen; nur er bearbeitet — online wie offline, alles gilt. Mit Netz gehen seine Änderungen auf den Server. Chef-Modus beenden → alle arbeiten wieder normal.

Entschieden (Marco):
- **Wer:** Besitzer (`plaene.besitzer`) UND Mitglieder mit Rolle `produktionsleitung`. Wer sperrt, ist der Einzige, der bearbeitet; ein anderer Leiter kann nicht übernehmen.
- **Notausgang:** Superadmin kann die Sperre lösen.

Meine Entscheidungen (korrigierbar):
- Einschalten nur **online** (die anderen müssen es erfahren); Ausschalten ebenfalls online (offline: Hinweis «geht beim nächsten Netz»).
- Knopf in der Kopfzeile (👑, `aria-pressed`), nur sichtbar für Berechtigte; Marke `#hd-chef`: «👑 Chef-Modus» (für den Chef) bzw. «🔒 Gesperrt – <Name> bearbeitet» (für alle anderen, Felder gesperrt wie «Nur ansehen»). Die anderen sehen Änderungen des Chefs weiter live.
- Gesperrt sind die Planinhalte (`plaene`-Daten, `vorgaenge`, `gewerke`, `phasen`, `verknuepfungen`, `ressourcen`), nicht Mitglieder/Einladungen.

### Task 1: Server — Sperre durchsetzen
 (Migration + Hook; Admin spielt ein)
- Migration `pocketbase/pb_migrations/1700000006_chef.js`: Felder an `plaene`: `chef` (text, User-id, leer = frei), `chef_seit` (date). Regeln: `chef` setzen nur, wenn Aufrufer Besitzer oder `produktionsleitung` ist und `chef` leer oder er selbst; `chef` leeren nur durch den Chef selbst oder Superadmin.
- Hook `pocketbase/pb_hooks/hilfen.js` `pruefe()` (~:113): ist `plan.chef` gesetzt und Aufrufer ≠ chef → Schreiben in Inhalts-Collections ablehnen (eigener Fehlertext/Code, z. B. 423 «Plan gesperrt (Chef-Modus)»). Superadmin darf nur `chef` leeren, sonst gilt die Sperre auch für ihn.
- `pocketbase/schema.json` neu exportieren (`node tools/pb-schema-export.mjs`).
- Tests `tools/verify-pb-regeln.mjs` neuer Abschnitt `CHEF`: pl sperrt → bearb/gwl/zweiter PL schreiben → 4xx; pl schreibt → ok; zweiter PL kann nicht übernehmen/lösen; Superadmin löst; betrachter kann nicht sperren; nach Lösen schreiben alle wieder.
- Admin-Auftrag: Nachtrag in `docs/admin-auftrag-online-phase2.md` (TEST zuerst, Backup, `docker cp` Migration + Hooks, Neustart, `verify-pb-regeln --gegen`). Rückmeldung abwarten, dann erst Live-Deploy der App.

### Task 2: Client — Chef-Knopf und Sperre online

- `js/server.js`: `laden()` liefert `chef`, `chef_seit` mit; Realtime auf `plaene` meldet Wechsel; `chefSetzen(an)` schreibt `plaene.chef` (mit rev wie andere Plan-Updates).
- `js/rechte.js`: `darfChef(rolle)` (besitzer | produktionsleitung); Sperre in der Vorabprüfung (`rechteFehler`): Chef gesetzt und nicht ich → «Plan gesperrt: <Name> bearbeitet (Chef-Modus)».
- `js/app.js`: Knopf `#chef` (index.html `.hd-bar`), Marke `#hd-chef`; `setNurAnsicht` bekommt Grund `chef-gesperrt` (einziger Schreiber bleibt `setNurAnsicht`); Server-Antwort 423 beim Senden → Toast + `laden()`, nicht als Konflikt. Bestätigung beim Einschalten über `askDialog` («Alle anderen können dann nur noch ansehen …»).
- «Verwaltung…» (Superadmin, js/mitglieder.js): Liste gesperrter Pläne mit «Sperre lösen» (askDialog).
- `tools/verify-browser.mjs` `SOLL` +1 im Bauzeitenplan- und Showablauf-Modus für Besitzer; `HUELLE` unverändert (keine neue Datei, außer Logik landet in eigener Datei → dann `needed` + `HUELLE`).

### Task 3: Client — offline weiterarbeiten (nur der Chef) + Doku

- **Warteschlange dauerhaft:** `js/server.js` speichert `queue` (Änderungen samt Basis-rev) bei jeder Änderung in `localStorage` (`bzp_q_<planId>`), löscht gesendete Einträge; beim Laden des Plans liest es sie zurück und sendet sie zuerst. DOM-frei, Unit-Test.
- **Offline-Gate:** `storeOptionen().gesperrt` sperrt offline NICHT, wenn ich Chef bin (Chef-Stand aus dem letzten Laden, in der lokalen Kopie mitgespeichert). Marke dann «👑 Chef-Modus · offline – wird beim nächsten Netz gesendet»; Speicherstand zeigt die Zahl wartender Änderungen.
- **Neu laden / Start offline:** `zeigeKopie('offline')` öffnet die Kopie bearbeitbar, wenn sie Chef = ich trägt, und hängt die gespeicherte Warteschlange an (der Tab-Merker `bzp_tab_plan` aus 1.1.1 greift schon).
- **Wieder online:** `versucheWieder` → Warteschlange senden → `laden()`. Da alle anderen gesperrt waren, gibt es normal keine Konflikte. Hat der Superadmin inzwischen gelöst und jemand anderes geändert, kommt der bestehende Konfliktdialog (`loeseKonflikt`) — keine stille Überschreibung.
- **Anmeldung offline abgelaufen** (Token 7 Tage): Warteschlange bleibt im localStorage; nach erneutem Anmelden wird sie gesendet. Abmelden mit wartenden Änderungen fragt wie heute (askDialog).

Doku (Teil von Task 3, Task 1/2 ziehen ihre Regeln selbst nach): CLAUDE.md (Kurzbeschreibung «offline nur Ansicht» → «offline nur Ansicht, außer Chef-Modus»), `.claude/rules/server-offline.md` (≤ 6000 Zeichen), `docs/entscheidungen.md` (warum Server-Sperre, warum nur online einschalten), README (Chef-Modus, Flugzeug-Ablauf), CHANGELOG. GitHub-Issue für das Feature anlegen und im Commit verlinken.

## Prüfung
- `node tests/run.mjs` (neue Unit-Tests: Warteschlange speichern/wiederherstellen, `darfChef`, Sperre in `rechteFehler`).
- `verify-pb-regeln` Abschnitt `CHEF` (lokale PocketBase).
- `verify-mehrbenutzer` neuer Abschnitt: A (PL) sperrt → B sieht «🔒 Gesperrt», Felder gesperrt, B-Änderung kommt nicht durch; A geht offline (`context.setOffline(true)`), ändert, lädt neu → Änderung noch da, bearbeitbar; A online → B sieht A's Änderung live; A beendet → B kann wieder bearbeiten. Superadmin löst Sperre. Rot-Nachweise.
- Alle zehn verify-Skripte grün, Screenshots der Marken ansehen (hell/dunkel).
- Ablauf: Branch `feat/chef-modus`, Umsetzung per Subagenten (Sonnet) in drei Tasks (Server · Sperre online · Offline), Review je Task, Schlussreview (Opus). Danach: Admin-Auftrag für TEST/LIVE schreiben; Deploy der App erst nach Rückmeldung und Rückfrage zur Version.
