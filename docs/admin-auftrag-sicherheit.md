# Admin-Auftrag: Sicherheits-Paket (Migration 7 und beide Hook-Dateien)

Eine Migration und **beide** Hook-Dateien (`hilfen.js`, `main.pb.js`) kommen auf TEST und **erst nach deiner Rückmeldung**
auf LIVE. Die neue App liefern wir erst danach aus. Die bisherige App läuft mit dem neuen Server weiter; einzige
Auffälligkeit bis zum App-Update: Auf LIVE meldet der Einladungsdialog «Unerwartete Antwort des Servers.», obwohl die
Einladungsmail verschickt ist.

## Freigabe für LIVE (31.12.2026)

**Antwort von Marco auf deine Rückmeldung von 12:01 Uhr: LIVE ist freigegeben.** Danke, TEST passt.

1. **Dateien:** dieselben drei wie auf TEST, Prüfsummen unten unverändert. Ablauf und Sicherung wie auf TEST.
2. **App:** 1.3.0 ist auf `callboard.nyxlightwork.de` bereits ausgeliefert (Branch `live`, `17b4226`), anders als unten
   beschrieben also vor dem Server. Sie läuft auch mit dem alten Server. Der Hinweis auf «Unerwartete Antwort des
   Servers.» entfällt damit, außer in Tabs, die noch die alte App geladen haben.
3. **Vor dem Neustart bitte noch einmal zählen:** offene Einladungen und ungültige Bedarfswerte. Sind es nicht mehr
   0 / 0, bitte erst Bescheid geben.
4. **Konten auf LIVE:** Erwartet sind zwei, ein Superadmin und eine Projektleitung. Weitere oder fehlende bitte melden,
   nichts löschen. Das Repo ist öffentlich: bitte keine Namen oder Mailadressen in die Rückmeldung.

## Was sich ändert

- **Vorgänge:** Der Server nimmt im Bedarf (`daten.res`) nur noch positive ganze Zahlen als Anzahl an, sonst HTTP 400.
  Die Migration bereinigt vorhandene Vorgänge einmalig nach derselben Regel.
- **Einladungen:** Das Feld `token` ist versteckt, neu ist das Feld `von` (wer eingeladen hat), Ändern über die API ist
  gesperrt. Mit eingeschaltetem Mailversand steht der Link nur noch in der Mail. Verliert die einladende Person die
  Leitung des Plans, gilt die Einladung nicht mehr.
- **Achtung, nicht umkehrbar:** Die Migration **löscht alle offenen Einladungen**. Wer noch nicht angenommen hat, muss neu
  eingeladen werden. Die Sicherung vorher ist deshalb Pflicht.

## Einspielen (je Instanz)

Container `$CT`, Ordner `$HOOKS` und Sicherung von `pb_data` wie in `docs/admin-auftrag-online-phase2.md`, Schritt 3.
Zusätzlich die beiden jetzigen Hook-Dateien für den Rückweg weglegen.

```bash
# Sicherung von pb_data (Schritt 3 im Phase-2-Auftrag) VORHER
mkdir -p /tmp/bzp-sicherheit/alt && cd /tmp/bzp-sicherheit
cp "$HOOKS/hilfen.js" "$HOOKS/main.pb.js" alt/
# die drei neuen Dateien aus dem Repo (pocketbase/…) hierher legen, dann:
sha256sum 1700000007_sicherheit.js hilfen.js main.pb.js
docker cp 1700000007_sicherheit.js "$CT":/app/pb_migrations/
# Reihenfolge: ERST hilfen.js, DANN main.pb.js
cp hilfen.js "$HOOKS/"
cp main.pb.js "$HOOKS/"
docker restart "$CT"
docker logs --tail 50 "$CT" 2>&1 | grep -iE "error|panic|migrat"
```

**Erwartete Prüfsummen** (weicht ein Wert ab, wurde eine andere Fassung kopiert):

```
7fd50e15938a3e0fbb2512fbf662644952aeadb87148de80c996c8a701032b2e  1700000007_sicherheit.js
13fa44e108669dfc73385ef18bf0f8f6fe7616cbb94954923d916abbe4e3fef7  hilfen.js
4a0232bfa9eb16ce7f0e3438a5eb2501e1892e4c53614ef4e7bf349dfb73d30c  main.pb.js
```

## Prüfen

1. Im Log steht «Migration 1700000007: … Vorgänge bereinigt, … offene Einladungen gelöscht.» **Beide Zahlen bitte in die
   Rückmeldung.** Sind Vorgänge bereinigt worden, standen dort ungültige Werte; dann bitte Bescheid geben, bevor LIVE
   drankommt.
2. `PB_SU_TOKEN=… node tools/verify-pb-regeln.mjs --gegen <api-url>` (Lesemodus, schreibt nie). Neu ist die Zeile
   «Migration 1700000007 wirkt: einladungen.token versteckt, Feld von, Ändern gesperrt».
3. Im Admin unter Collections → `users` die vorhandenen Konten durchsehen: Gibt es eines, das niemand kennt? Nichts
   löschen, nur melden.

## Rückgängig

Erst die Migrationsdatei entfernen, sonst wird sie beim nächsten Start erneut angewendet:

```bash
docker exec "$CT" rm /app/pb_migrations/1700000007_sicherheit.js
cp alt/hilfen.js alt/main.pb.js "$HOOKS/"
docker restart "$CT"
```

Das versteckte Feld und die gesperrte Änderung bleiben danach bestehen; beides stört die alten Hooks nicht. Gelöschte
Einladungen und bereinigte Werte kommen nur mit der Sicherung von `pb_data` zurück.

## Rückmeldung

| | TEST | LIVE |
|---|---|---|
| Sicherung erstellt | ☐ | ☐ |
| Prüfsummen stimmen | ☐ | ☐ |
| Log: bereinigte Vorgänge / gelöschte Einladungen | | |
| `verify-pb-regeln --gegen` grün | ☐ | ☐ |
| Konten durchgesehen | ☐ | ☐ |
