// ── Bearbeiten im echten Browser prüfen ───────────────────────────────────────
// Die Unit-Tests decken die Logik ab. Hier geht es um das, was nur im Browser
// schiefgeht: Erststart, Dialog, Tippen, Speichern, Neuladen, Undo.
import { firefox, chromium, webkit } from 'playwright-core';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { mustFirefox, chromiumExe, mustWebkit } from './browsers.mjs';
import { festivalMitDaten } from './festival-fixture.mjs';
import { createServer } from 'node:http';
import { planSeed, planLaden } from './plan-fixture.mjs';
import { einrichten, zumPlan, projektMenue } from './ui-helfer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
mkdirSync(join(here, 'shots'), { recursive: true });
// Zahl der reinen Farbtöne aus der Quelle lesen, nicht raten: Schraffur ist der
// zweite Kanal und beginnt bei Platz HUES (0-basiert). HUES wuchs 8→9→10 — ein
// hart verdrahtetes «9. Gewerk» rostet bei jeder Palette-Erweiterung fest.
const HUES = Number((/export const HUES\s*=\s*(\d+)/.exec(readFileSync(join(root, 'js/palette.js'), 'utf8')) || [])[1]);
const exe = mustFirefox();
mustWebkit();   // der Entwurf-Controller wird auch im Safari-Motor geprüft (kein `change` beim Tippen, Fokus auf body nach Klick)

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = createServer((req, res) => {
  const rel = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, /^[\\/]$/.test(rel) ? 'index.html' : rel);
  if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); return res.end('x'); }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port;

// Zeitumstellungs-Checks (25.10.2026 hat 25 Stunden) sind nur in dieser Zone bedeutungsvoll; die
// Unit-Tests laufen ebenfalls mit TZ=Europe/Berlin. Alle Kontexte dieser Datei sind darauf gepinnt.
const ZONE = 'Europe/Berlin';
const browser = await firefox.launch({ executablePath: exe });
// Jeder Kontext ist bei der lokalen PocketBase (tools/plan-fixture.mjs) angemeldet, mit EIGENEM Konto und OHNE Plan:
// so verhält er sich wie früher ein frischer Browser (Projektdialog, Import legt über den Server-Weg an).
const stops = [];
const neuerKontext = async (br, opt) => {
  const c = await br.newContext(opt);
  const r = await planLaden(c, null, { frisch: true });
  stops.push(r.stop);
  c.planDazu = r.planDazu;   // legt einen weiteren Plan für das Konto dieses Kontexts auf dem Server an
  return c;
};
// Der Plan lebt auf dem Server: eine Fassung, die ein Test VOR dem Laden verändert braucht, geht über den Server-Weg.
// Lokale Kopie lesen → in Node ändern (`aendern(plan)`) → als neuen Plan für das Konto anlegen → aktiv setzen → neu laden.
const planErsetzen = async (c, pg, aendern, url = null) => {
  // Der Import läuft asynchron (Server-Batch): unter Last steht die lokale Kopie erst später da als die feste Pause davor.
  await pg.waitForFunction(() => !!localStorage.getItem('bzp_p_' + localStorage.getItem('bzp_active')), null, { timeout: 30000 });
  const pl = await pg.evaluate(() => JSON.parse(localStorage.getItem('bzp_p_' + localStorage.getItem('bzp_active'))));
  const r = aendern(pl);
  const id = await c.planDazu(pl);
  await pg.evaluate((i) => localStorage.setItem('bzp_active', i), id);
  if (url) await pg.goto(url); else await pg.reload();
  return r;
};
let problems = 0;
let skipped = 0;   // ehrlich zählen: «bestanden» heißt nicht «alles geprüft»
try {
const ctx = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('JS: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

// ⌘Z in einem fokussierten Feld gehört dem Browser (Fund 11). Wer den Store-
// Undo prüft, löst vorher den Fokus, sonst greift der Guard in app.js.
const undoOhneFeld = async (pg = page) => {
  await pg.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await pg.keyboard.press('Meta+z');
};
const check = async (name, fn) => {
  let r;
  try { r = await fn(); } catch (e) { r = 'Ausnahme: ' + e.message; }
  if (r === true) console.log('  ✓ ' + name);
  else { console.log('  ✗ ' + name + ': ' + r); problems++; }
};

await page.goto(BASE + '/index.html?plan=leer');
await page.waitForTimeout(900);

console.log('\nERSTSTART');
await check('Projektdialog erscheint (kein Projekt vorhanden)', async () =>
  (await page.locator('#dlg').isVisible()) ? true : 'Dialog fehlt');
await check('alle fünf Vorlagen stehen zur Wahl', async () => {
  const n = await page.locator('.dlg-t').count();
  return n === 5 ? true : `${n} statt 5`;
});
await page.screenshot({ path: join(here, 'shots', 'edit-1-dialog.png') });

console.log('\nPROJEKT ANLEGEN');
await festivalMitDaten(page, 'Testprojekt Halle 7', { venue: 'Messe Hannover' });
await page.waitForTimeout(900);

await check('Dialog geschlossen', async () => !(await page.locator('#dlg').isVisible()) ? true : 'noch offen');
await check('Projektname steht im Kopf', async () =>
  (await page.locator('#proj-name').textContent()) === 'Testprojekt Halle 7' ? true : 'falscher Name');
await check('Gantt zeigt Balken', async () => {
  const n = await page.locator('.bz-bar').count();
  return n > 20 ? true : `nur ${n}`;
});
await check('Vorlage startet ohne Konflikte', async () =>
  (await page.locator('#resolve').isHidden()) ? true : 'Konfliktknopf sichtbar — die Vorlage ist nicht stimmig');
await check('als gesichert markiert', async () =>
  (await page.locator('#sync-state').getAttribute('data-state')) === 'ok' ? true : 'nicht gesichert');
await page.screenshot({ path: join(here, 'shots', 'edit-2-gantt.png') });

console.log('\nTABELLE');
await page.locator('[data-view="tabelle"]').click();
await page.waitForTimeout(400);
await check('Tabelle zeigt Zeilen', async () => {
  const n = await page.locator('.tb-r').count();
  return n > 30 ? true : `nur ${n}`;
});
await check('Gantt ist ausgeblendet', async () => (await page.locator('#bz').isHidden()) ? true : 'noch sichtbar');
await page.screenshot({ path: join(here, 'shots', 'edit-3-tabelle.png') });

console.log('\nBEARBEITEN');
const firstTitle = page.locator('.tb-r .c-title input').first();
await check('Vorgang umbenennen wirkt', async () => {
  await firstTitle.fill('Umbenannt durch Test');
  await firstTitle.blur();
  await page.waitForTimeout(300);
  const v = await page.locator('.tb-r .c-title input').first().inputValue();
  return v === 'Umbenannt durch Test' ? true : 'Wert: ' + v;
});
await check('Änderung markiert als ungesichert, dann gesichert', async () => {
  await page.waitForTimeout(1200);
  const s = await page.locator('#sync-state').getAttribute('data-state');
  return s === 'ok' ? true : 'Zustand: ' + s;
});
await check('Dauer-Kurzform «6h» wird übernommen', async () => {
  const d = page.locator('.tb-r .tb-dur').first();
  await d.fill('6h');
  await page.locator('.tb-r.is-entwurf .en-ok').click();   // Entwurf: erst ✓ speichert
  await page.waitForTimeout(300);
  const v = await page.locator('.tb-r .tb-dur').first().inputValue();
  return v === '6h' ? true : 'Wert: ' + v;
});
await check('Unsinn als Dauer wird abgelehnt, alter Wert bleibt', async () => {
  const d = page.locator('.tb-r .tb-dur').first();
  await d.fill('bald mal');
  await d.blur();
  await page.waitForTimeout(300);
  const v = await page.locator('.tb-r .tb-dur').first().inputValue();
  return v === '6h' ? true : 'Wert: ' + v;
});
await check('EIN ⌘Z nimmt genau EINE Änderung zurück', async () => {
  // Regression: 'change' + 'blur' hatten jede Änderung doppelt eingebucht —
  // ein ⌘Z bewirkte scheinbar nichts.
  await undoOhneFeld();   // die Dauer 6h zurück
  await page.waitForTimeout(400);
  const d = await page.locator('.tb-r .tb-dur').first().inputValue();
  if (d === '6h') return 'ein ⌘Z reichte nicht — Befehl liegt doppelt auf dem Stapel';
  await undoOhneFeld();   // die Umbenennung zurück
  await page.waitForTimeout(400);
  const v = await page.locator('.tb-r .c-title input').first().inputValue();
  return v !== 'Umbenannt durch Test' ? true : 'Umbenennung nicht zurück: ' + v;
});
await check('⌘Z im Titelfeld nimmt keinen Store-Befehl zurück (Verschiebung bleibt)', async () => {
  // Regression: das globale ⌘Z lief auch aus einem Textfeld heraus und machte
  // den letzten Store-Befehl (hier das Verschieben) rückgängig. Im Feld gehört
  // ⌘Z dem Browser.
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  const bar = page.locator('.bz-bar[data-task]').first();
  const id = await bar.getAttribute('data-task');
  const vorher = await bar.getAttribute('data-from');
  await bar.click();
  await page.waitForTimeout(200);
  await page.keyboard.press('Alt+ArrowRight');
  await page.waitForTimeout(400);
  const nach = await page.locator(`.bz-bar[data-task="${id}"]`).first().getAttribute('data-from');
  if (nach === null) return 'kein Balken gefunden';
  if (nach === vorher) return 'Alt+→ verschob nichts (' + vorher + ')';
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(400);
  const feld = page.locator('.tb-r .c-title input').first();
  await feld.click();
  await feld.press('End');
  await feld.pressSequentially('QQ');
  await page.keyboard.press('Meta+z');   // bewusst OHNE Fokuswechsel: ⌘Z im Feld gehört dem Browser
  await page.waitForTimeout(400);
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  const danach = await page.locator(`.bz-bar[data-task="${id}"]`).first().getAttribute('data-from');
  if (danach === null) return 'kein Balken gefunden';
  await page.locator('[data-view="tabelle"]').click();   // die Folgeprüfungen erwarten die Tabelle
  await page.waitForTimeout(300);
  return danach === nach ? true : 'Verschiebung zurückgenommen: ' + danach + ' statt ' + nach;
});
await check('⌘Z nach Gewerk-Wechsel in der Auswahlliste (Fokus bleibt im select) nimmt den Wechsel zurück', async () => {
  // Nur echte Texteingabe gehört dem Browser; ein select hat dort kein Undo.
  const id = await page.locator('.tb-r:has(.c-gw select)').first().getAttribute('data-id');
  const zeile = () => page.locator(`.tb-r[data-id="${id}"] .c-gw select`);
  const sel = zeile();
  const vorher = await sel.inputValue();
  const anders = await sel.evaluate((s, v) => [...s.options].map((o) => o.value).find((x) => x !== v), vorher);
  if (!anders) return 'kein zweites Gewerk zur Auswahl';
  await sel.selectOption(anders);
  await page.waitForTimeout(500);
  const neu = zeile();
  if ((await neu.inputValue()) !== anders) return 'Wechsel kam nicht an';
  await neu.focus();
  const fokus = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
  if (fokus !== 'SELECT') return 'Voraussetzung fehlt: Fokus liegt auf ' + fokus;
  await page.keyboard.press('Meta+z');
  await page.waitForTimeout(500);
  const danach = await zeile().inputValue();
  return danach === vorher ? true : `Gewerk ${vorher} → ${anders} → ${danach} (⌘Z im select ohne Wirkung)`;
});
await check('neuen Vorgang anlegen', async () => {
  const before = await page.locator('.tb-r').count();
  await page.locator('.tb-add').first().click();
  await page.waitForTimeout(400);
  const after = await page.locator('.tb-r').count();
  return after === before + 1 ? true : `${before} → ${after}`;
});

// Start · Ende · Dauer: was getippt wurde, gilt; das nicht angefasste Feld wird gerechnet.
// Der neue Vorgang steht auf 2h. Echte Felder, echtes fill, ✓ als Klick.
async function neuerVorgangZeile() {
  const vorher = await page.evaluate(() => [...document.querySelectorAll('.tb-r')].map((r) => r.dataset.id));
  await page.locator('.tb-add').first().click();
  await page.waitForTimeout(400);
  const id = await page.evaluate((v) => {
    const r = [...document.querySelectorAll('.tb-r')].find((x) => !v.includes(x.dataset.id));
    return r ? r.dataset.id : null;
  }, vorher);
  return id ? page.locator(`.tb-r[data-id="${id}"]`) : null;
}
await check('Entwurf: erst Ende 18:00, dann Start 10:00 — beides gilt wie getippt, Dauer = Differenz', async () => {
  const row = await neuerVorgangZeile();
  if (!row) return 'neue Zeile nicht gefunden';
  const tag = (await row.locator('.c-start input').inputValue()).slice(0, 10);
  await row.locator('.c-end input').fill(tag + 'T18:00');
  await row.locator('.c-start input').fill(tag + 'T10:00');
  await row.locator('.en-ok').click();
  await page.waitForTimeout(500);
  const [s, e, d] = [await row.locator('.c-start input').inputValue(), await row.locator('.c-end input').inputValue(), await row.locator('.c-dur input').inputValue()];
  return s === tag + 'T10:00' && e === tag + 'T18:00' && d === '8h' ? true : `Start ${s}, Ende ${e}, Dauer ${d} (erwartet 10:00, 18:00, 8h)`;
});
await check('Entwurf: Ende 18:00 + Dauer 4h — der Start wird rückwärts gerechnet (14:00)', async () => {
  const row = await neuerVorgangZeile();
  if (!row) return 'neue Zeile nicht gefunden';
  const tag = (await row.locator('.c-start input').inputValue()).slice(0, 10);
  await row.locator('.c-end input').fill(tag + 'T18:00');
  await row.locator('.c-dur input').fill('4h');
  await row.locator('.en-ok').click();
  await page.waitForTimeout(500);
  const [s, e, d] = [await row.locator('.c-start input').inputValue(), await row.locator('.c-end input').inputValue(), await row.locator('.c-dur input').inputValue()];
  return s === tag + 'T14:00' && e === tag + 'T18:00' && d === '4h' ? true : `Start ${s}, Ende ${e}, Dauer ${d} (erwartet 14:00, 18:00, 4h)`;
});

console.log('\nKONFLIKTE');
await check('Start vorziehen erzeugt einen sichtbaren Konflikt', async () => {
  // «Podest & Unterbau» hängt an «Anlieferung Bühnenteile» — 3 Tage vorziehen.
  // Über die Eigenschaft suchen, nicht über das value-ATTRIBUT: das setzt die
  // App nie, ein Selektor darauf trifft also grundsätzlich nichts.
  const id = await page.evaluate(() => {
    const i = [...document.querySelectorAll('.tb-r .c-title input')].find((x) => x.value.includes('Podest'));
    return i ? i.closest('.tb-r').dataset.id : null;
  });
  if (!id) return 'Zeile «Podest» nicht gefunden';
  const row = page.locator(`.tb-r[data-id="${id}"]`);
  const start = row.locator('.c-start input');
  const v = await start.inputValue();
  const d = new Date(v); d.setDate(d.getDate() - 3);
  await start.fill(d.toISOString().slice(0, 16));
  await row.locator('.en-ok').click();   // Entwurf: erst ✓ speichert
  await page.waitForTimeout(500);
  return !(await page.locator('#resolve').isHidden()) ? true : 'kein Konfliktknopf';
});
await page.screenshot({ path: join(here, 'shots', 'edit-4-konflikt.png') });
await check('Konflikt-Knopf öffnet die Prüf-Liste MIT dem Konflikt (nicht blind lösen)', async () => {
  await page.locator('#resolve').click();
  await page.waitForTimeout(300);
  return (await page.locator('.rv-row.is-conflict').count()) >= 1 ? true : 'kein Konflikt in der Liste';
});
await page.screenshot({ path: join(here, 'shots', 'edit-4b-pruefliste.png') });
await check('«Ist ok» hakt den Konflikt ab — der Konflikt-Knopf verschwindet', async () => {
  await page.locator('.rv-row.is-conflict .rv-acts .btn', { hasText: 'Ist ok' }).first().click();
  await page.waitForTimeout(400);
  if (await page.locator('.rv-row.is-conflict').count() !== 0) return 'Konflikt noch in der Liste';
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  return (await page.locator('#resolve').isHidden()) ? true : 'Konfliktknopf noch da';
});
await check('⌘Z nimmt das Abhaken zurück (Konflikt wieder da)', async () => {
  await undoOhneFeld();
  await page.waitForTimeout(400);
  return !(await page.locator('#resolve').isHidden()) ? true : 'Konflikt nicht zurück';
});
await undoOhneFeld();  // auch das Vorziehen zurück
await page.waitForTimeout(400);

console.log('\nDAUERHAFTIGKEIT');
await check('nach Neuladen ist das Projekt noch da', async () => {
  // Auf Zustand warten statt auf die Uhr (Issue #13): erst alles beim Server, dann neu laden, dann Plan wieder im Kopf.
  await page.locator('#sync-state[data-state="ok"]').waitFor({ timeout: 30000 });
  await page.reload();
  await page.locator('#proj-name', { hasText: 'Testprojekt Halle 7' }).waitFor({ timeout: 30000 }).catch(() => {});
  await page.locator('.bz-bar').first().waitFor({ timeout: 30000 }).catch(() => {});
  const n = await page.locator('#proj-name').textContent();
  return n === 'Testprojekt Halle 7' ? true : 'Name nach Reload: ' + n;
});
await check('kein Projektdialog nach Neuladen', async () =>
  (await page.locator('#dlg').isHidden()) ? true : 'Dialog wieder da');
await check('Balken sind nach Neuladen wieder da', async () => {
  const n = await page.locator('.bz-bar').count();
  return n > 20 ? true : `nur ${n}`;
});

console.log('\nPLAN VERSCHIEBEN');
await check('Plan verschieben: Tage 7 → Vorschau, Balken und Phase +7 Kalendertage, 0/0 gesperrt, ⌘Z stellt zurück', async () => {
  const bar = () => page.locator('.bz-bar', { hasText: 'Podest' }).first().evaluate((b) => +b.dataset.from);
  const oeffne = async () => {
    await page.locator('#rail-ein').click();
    await page.locator('[data-ein="phasen"]').click();
  };
  // Phasenbeginn aus dem Reiter «Phasen» lesen (die Achse trägt kein data-from).
  const phase = async () => {
    await oeffne();
    await page.locator('[data-ein="phasen"]').click();
    // Die Vorschau nennt den AUFBAUbeginn, also auch hier die Aufbau-Zeile.
    const v = await page.locator('.ph-z').evaluateAll((zs) => {
      const z = zs.find((n) => n.querySelector('.ph-art').value === 'aufbau');
      return z ? z.querySelector('.ph-von').value : null;
    });
    if (!v) throw new Error('keine Aufbau-Phase');
    await page.locator('#ein-zu').click();
    return v;
  };
  const plus7 = (iso) => {
    const d = new Date(iso); d.setDate(d.getDate() + 7);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + 'T' + iso.slice(11, 16);
  };
  const vor = await bar();
  const phVor = await phase();
  await oeffne();
  if (!(await page.locator('#plan-verschieben').count())) return '#plan-verschieben fehlt';
  await page.locator('#plan-verschieben').click();
  const ok = page.locator('.dlg-box .btn-p', { hasText: 'Verschieben' });
  if (!(await ok.isDisabled())) return '0/0 nicht gesperrt';
  await page.locator('.dlg-box .sv-tage').fill('7');
  const vorschau = await page.locator('.dlg-box .sv-vorschau').textContent();
  const d7 = new Date(phVor); d7.setDate(d7.getDate() + 7);
  const erw = String(d7.getDate()).padStart(2, '0') + '.' + String(d7.getMonth() + 1).padStart(2, '0') + '.';
  if (!/→/.test(vorschau) || !vorschau.includes(erw)) return `Vorschau «${vorschau}» nennt ${erw} nicht`;
  await ok.click();
  await page.waitForTimeout(400);
  await page.locator('#ein-zu').click();
  await page.waitForTimeout(300);
  const nach = await bar();
  const soll = Math.round(new Date(new Date(vor * 60000).setDate(new Date(vor * 60000).getDate() + 7)).getTime() / 60000);
  if (nach !== soll) return `Balken ${vor} → ${nach}, erwartet ${soll}`;
  const phNach = await phase();
  if (phNach !== plus7(phVor)) return `Phase ${phVor} → ${phNach}, erwartet ${plus7(phVor)}`;
  await undoOhneFeld();
  await page.waitForTimeout(400);
  if ((await bar()) !== vor) return '⌘Z stellt den Balken nicht zurück';
  const phZu = await phase();
  return phZu === phVor ? true : `Phase nach ⌘Z ${phZu}`;
});
await check('Plan verschieben: Feld «Stunden:Minuten» nimmt h:mm und reine Minuten, Vorschau und Sperre rechnen gleich', async () => {
  await page.locator('#rail-ein').click();
  await page.locator('[data-ein="phasen"]').click();
  await page.locator('#plan-verschieben').click();
  const ok = page.locator('.dlg-box .btn-p', { hasText: 'Verschieben' });
  const min = page.locator('.dlg-box .sv-min');
  if ((await min.getAttribute('type')) !== 'text') return 'Feld ist kein Textfeld (Doppelpunkt unmöglich)';
  if (!(await page.locator('.dlg-box', { hasText: 'Stunden:Minuten' }).count())) return 'Beschriftung «Stunden:Minuten» fehlt';
  const vor = async (w) => { await min.fill(w); return (await page.locator('.dlg-box .sv-vorschau').textContent()).trim(); };
  const uhr = (v) => { const m = v.match(/(\d\d):(\d\d)$/); return m ? +m[1] * 60 + +m[2] : null; };
  const p30 = await vor('0:30'), pm30 = await vor('30');
  if (p30 !== pm30) return `«0:30» «${p30}» ≠ «30» «${pm30}»`;
  if (await ok.isDisabled()) return '0:30 gesperrt';
  if ((await vor('1:30')) !== (await vor('90'))) return '1:30 und 90 rechnen verschieden';
  const pn = await vor('-30');
  if ((await vor('-0:30')) !== pn) return '-0:30 und -30 rechnen verschieden';
  if (uhr(p30) === null || uhr(pn) === null) return `keine Uhrzeit in der Vorschau: «${p30}» / «${pn}»`;
  if ((((uhr(p30) - uhr(pn)) % 1440) + 1440) % 1440 !== 60) return `+30 und −30 liegen nicht 60 Minuten auseinander: «${p30}» / «${pn}»`;
  for (const schlecht of ['1:75', '1:5', 'abc', '1:30:00', ':30']) {
    await min.fill(schlecht);
    if (!(await ok.isDisabled())) return `«${schlecht}» nicht gesperrt`;
  }
  await min.fill('-30');
  await ok.click();
  await page.waitForTimeout(300);
  const toast = await page.locator('#toast').textContent();
  await page.locator('#ein-zu').click();
  await undoOhneFeld();
  await page.waitForTimeout(300);
  return /30 Minuten/.test(toast) && /−/.test(toast) ? true : 'Hinweis «' + toast + '»';
});
await check('Plan verschieben: Escape schließt nur den Dialog, Einrichten bleibt; Riesenwert sperrt den Knopf ohne NaN', async () => {
  await page.locator('#rail-ein').click();
  await page.locator('[data-ein="phasen"]').click();
  await page.locator('#plan-verschieben').click();
  const ok = page.locator('.dlg-box .btn-p', { hasText: 'Verschieben' });
  await page.locator('.dlg-box .sv-tage').fill('99999999999');
  if (!(await ok.isDisabled())) return 'Riesenwert nicht gesperrt';
  if ((await page.locator('.dlg-box .sv-vorschau').textContent()).includes('NaN')) return 'NaN in der Vorschau';
  await page.locator('.dlg-box .sv-tage').fill('36501');
  if (!(await ok.isDisabled())) return '36501 Tage nicht gesperrt';
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  if (await page.locator('.sv-vorschau').count()) return 'Dialog noch offen';
  if (!(await page.locator('#ein-seite').isVisible())) return 'Escape hat auch Einrichten geschlossen';
  await page.locator('#ein-zu').click();
  return true;
});

console.log(`\nGEWERK ${HUES + 1}–${2 * HUES} (Schraffur als zweiter Kanal)`);
await check(`das ${HUES + 1}. Gewerk (Platz ${HUES}) bekommt Schraffur`, async () => {
  // Die ersten HUES Plätze (0…HUES-1) sind reine Farbtöne; erst Platz HUES
  // trägt zusätzlich 45°-Schraffur. So viele Gewerke anlegen, bis genau Platz
  // HUES besetzt ist — dann muss es GENAU EINEN schraffierten Punkt geben.
  // Der Store lehnt Namensdubletten ab, deshalb jedes Mal ein eigener Name.
  const start = await page.locator('.legend-i').count();
  // «+ Gewerk» steht auf der Einrichten-Seite, Bereich «Gewerke & Bühnen» (`baender`).
  await einrichten(page, 'baender');
  for (let slot = start; slot <= HUES; slot++) {
    // Eigener Kasten statt window.prompt — Name tippen, «Anlegen» klicken.
    await page.locator('#add-gewerk').click();
    await page.waitForTimeout(150);
    await page.locator('.tb-neuart-n').fill('Extra-Gewerk ' + slot);
    await page.locator('.tb-neuart-a .btn-p').click();
    await page.waitForTimeout(250);
  }
  await page.locator('#ein-zu').click();
  await page.waitForTimeout(200);
  const n = await page.locator('.legend-i .bz-dot[data-tex]').count();
  return n === 1 ? true : `${n} schraffierte Punkte (erwartet 1 bei Platz ${HUES})`;
});
await page.screenshot({ path: join(here, 'shots', 'edit-5-16gewerke.png') });

console.log('\nSEITENPANEL');
await page.locator('[data-view="gantt"]').click();
await page.waitForTimeout(400);
await check('Klick auf einen Balken öffnet das Panel', async () => {
  await page.locator('.bz-bar').first().click();
  await page.waitForTimeout(300);
  return (await page.locator('#ins').isVisible()) ? true : 'Panel bleibt zu';
});
await check('Tooltip verschwindet beim Auswählen', async () => {
  const bar = page.locator('.bz-bar').first();
  await page.mouse.move(5, 5);
  await bar.hover();
  await page.waitForTimeout(200);
  if (!(await page.locator('.bz-tip.is-on').count())) return 'Vorbedingung: Tooltip erscheint beim Hover nicht';
  await bar.click();
  await page.waitForTimeout(300);
  if (!(await page.locator('#ins').isVisible())) return 'Panel bleibt zu';
  return (await page.locator('.bz-tip.is-on').count()) === 0 ? true : 'Tooltip steht neben dem Panel';
});
await check('Panel zeigt den angeklickten Vorgang', async () => {
  const titel = await page.locator('.ins-title').textContent();
  const bar = await page.locator('.bz-bar').first().locator('.bz-bar-t').textContent();
  return titel.trim() === bar.trim() ? true : `Panel «${titel}» vs Balken «${bar}»`;
});
await check('Name im Panel ändern zieht in den Gantt durch', async () => {
  const f = page.locator('.ins-f', { hasText: 'Name' }).locator('input').first();
  await f.fill('Panel-Test');
  await f.blur();
  await page.waitForTimeout(400);
  const n = await page.evaluate(() => [...document.querySelectorAll('.bz-lab-name')].map((x) => x.textContent));
  return n.includes('Panel-Test') ? true : 'Gantt kennt den neuen Namen nicht';
});
await check('Panel zeigt Puffer und Engpass', async () => {
  const t = await page.locator('.ins-f', { hasText: 'Puffer' }).textContent();
  if (!/Puffer|Kettenende|keine Verknüpfung/.test(t)) return 'kein Puffer im Panel: ' + t;
  return (await page.locator('.ins-f', { hasText: 'Engpass' }).count()) >= 1 ? true : 'kein Engpass im Panel';
});
await check('Verknüpfungen stehen im Panel', async () =>
  (await page.locator('.ins-deps').count()) === 1 ? true : 'kein Verknüpfungsblock');
await page.screenshot({ path: join(here, 'shots', 'edit-6-panel.png') });

console.log('\nTASTATUR AUF DEN BALKEN');
// Balken und Rauten tragen tabIndex 0, sind also mit Tab erreichbar. Bis v0.9.6
// hing dort aber nur ein click-Handler: wer hingesprungen war, kam mit keiner
// Taste weiter — fokussierbar ohne Auslöser ist eine Sackgasse.
const titelVon = (i) => page.locator('.bz-bar').nth(i).locator('.bz-bar-t').textContent();
await check('Enter auf einem fokussierten Balken wählt ihn aus', async () => {
  await page.locator('.bz-bar').first().click();          // Ausgangsauswahl
  await page.waitForTimeout(250);
  const soll = (await titelVon(2)).trim();
  await page.locator('.bz-bar').nth(2).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const ist = (await page.locator('.ins-title').textContent()).trim();
  return ist === soll ? true : `Panel zeigt «${ist}» statt «${soll}»`;
});
await check('Leertaste wählt ebenfalls aus — und scrollt die Seite nicht', async () => {
  const soll = (await titelVon(1)).trim();
  const vorher = await page.evaluate(() => window.scrollY);
  await page.locator('.bz-bar').nth(1).focus();
  await page.keyboard.press(' ');
  await page.waitForTimeout(300);
  const ist = (await page.locator('.ins-title').textContent()).trim();
  if (ist !== soll) return `Panel zeigt «${ist}» statt «${soll}»`;
  const nachher = await page.evaluate(() => window.scrollY);
  return nachher === vorher ? true : `Space hat gescrollt (${vorher} → ${nachher}) — preventDefault fehlt`;
});
await check('auch die Meilenstein-Raute ist mit Tab erreichbar', async () => {
  const n = await page.locator('.bz-ms').count();
  if (!n) return 'kein Meilenstein im Plan — Prüfung greift ins Leere';
  const ohne = await page.evaluate(() =>
    [...document.querySelectorAll('.bz-ms')].filter((d) => d.tabIndex !== 0).length);
  return ohne === 0 ? true : `${ohne} von ${n} Rauten ohne tabIndex`;
});

console.log('\nDUPLIZIEREN SAGT, WAS FEHLT');
await check('Duplizieren meldet, dass die Kopie ohne Verknüpfungen dasteht', async () => {
  // deps liegen in state.deps, die Kopie erbt sie also nicht. Das sieht man dem
  // Balken nicht an — ohne Meldung wartet man auf eine Kette, die nie kommt.
  await page.locator('.bz-bar').first().click({ button: 'right' });
  await page.waitForTimeout(300);
  const eintrag = page.locator('.mn-i', { hasText: 'Duplizieren' });
  if (!(await eintrag.count())) return 'kein «Duplizieren» im Menü';
  await eintrag.click();
  await page.waitForTimeout(400);
  if (await page.locator('#toast').isHidden()) return 'kein Toast';
  const t = await page.locator('#toast').textContent();
  return /Verknüpfungen/i.test(t) ? true : 'Toast schweigt zu den Verknüpfungen: ' + t;
});
await check('die Kopie steht im Plan und ist ausgewählt', async () => {
  const ist = (await page.locator('.ins-title').textContent()).trim();
  return /\(Kopie\)$/.test(ist) ? true : `Panel zeigt «${ist}», nicht die Kopie`;
});
await page.screenshot({ path: join(here, 'shots', 'edit-6b-tastatur-duplikat.png') });
await page.evaluate(() => document.getElementById('toast').hidden = true);

console.log('\nVERKNÜPFUNGS-SUCHE');
let firstCand = '';
await check('Suchfeld: Unsinn zeigt „nichts", ein Teilstring filtert die Treffer', async () => {
  const s = page.locator('.ins-dep-search');
  await s.click();
  await page.waitForTimeout(200);
  const all = await page.locator('.ins-dep-opt').count();
  if (all < 2) return `zu wenige Kandidaten (${all})`;
  firstCand = (await page.locator('.ins-dep-opt-n').first().textContent()).trim();
  await s.fill('zzzqxnope');
  await page.waitForTimeout(200);
  if (await page.locator('.ins-dep-opt').count() !== 0) return 'Unsinns-Query zeigt trotzdem Treffer';
  if (await page.locator('.ins-dep-none').count() !== 1) return 'kein „Nichts gefunden"';
  await s.fill(firstCand.slice(0, 4));
  await page.waitForTimeout(200);
  const some = await page.locator('.ins-dep-opt').count();
  return (some >= 1 && some <= all) ? true : `Filter unplausibel (${all} → ${some})`;
});
await page.screenshot({ path: join(here, 'shots', 'edit-6b-verkn-suche.png') });
await check('Treffer wählen legt die Verknüpfung an (oder lehnt einen Ring ab)', async () => {
  const before = await page.locator('.ins-deps .ins-dep').count();
  await page.locator('.ins-dep-opt').first().click();   // mousedown-Handler wählt
  await page.waitForTimeout(400);
  const after = await page.locator('.ins-deps .ins-dep').count();
  const ring = await page.locator('.toast[data-kind="bad"]').isVisible().catch(() => false);
  return (after > before || ring) ? true : 'Klick auf einen Treffer bewirkte nichts';
});

console.log('\nVERKNÜPFEN PER ZIEHEN (der Gantt ist die Ansicht für Pfeile)');
const pfeile = () => page.locator('path.bz-dep').count();
// Der Griff steht NEBEN dem Balken (wie .bz-slack) und ist 2 px breit, 0 hoch —
// sein Mittelpunkt liegt auf der Oberkante. getBoundingClientRect statt
// boundingBox(): der Griff ist bei opacity 0 trotzdem treffbar, aber Playwright
// wartete sonst auf «sichtbar».
// Der sichtbare Kreis liegt bei Balken RECHTS neben dem Ende (die Dauer-Griffe
// brauchen das Balkenende frei), bei Meilensteinen rechts neben der Raute — der
// Ursprung des Griffs (2 px breit, 0 hoch) ist nicht das, was man trifft.
const griffPunkt = (id) => page.locator(`.bz-link[data-link-from="${id}"]`).first()
  .evaluate((n) => { const r = n.getBoundingClientRect();
    const off = n.classList.contains('bz-link-ms') ? 9 : n.classList.contains('bz-link-bar') ? 0 : -r.width / 2;
    return { x: r.right + off + 12, y: r.top }; });
// Eine Quelle suchen, deren Griff wirklich im Bild steht — und sie notfalls
// hinscrollen. Blind den ersten Balken zu nehmen schlug fehl: an dieser Stelle
// im Lauf ist der Gantt längst gezoomt und verschoben, und das Ende des ersten
// Balkens liegt dann weit außerhalb. Die Maus drückte ins Leere.
// Nutzbarer Bereich: links steht die Gewerk-Spalte, rechts das Panel.
const RAND = { l: 330, r: 390, t: 140, b: 140 };
// Der linke Rand muss die GEWERK-SPALTE freihalten: sie klebt sticky über dem
// Canvas, und ein dorthin geklemmter Zielpunkt liegt auf ihr statt auf dem
// Balken. Die 330 px waren dafür gerechnet, dass die Spalte am Fensterrand
// beginnt — seit der Schiene tut sie das nicht mehr, und der Punkt landete
// mitten in den Gewerknamen. Also fragen statt raten.
RAND.l = await page.evaluate(() =>
  Math.ceil(document.querySelector('.bz-side').getBoundingClientRect().right) + 34);

// Der Griff eines Vorgangs, ins Bild geholt. Blind den ersten Balken zu nehmen
// schlug fehl: an dieser Stelle im Lauf ist der Gantt längst gezoomt und
// verschoben, und das Ende des ersten Balkens liegt weit außerhalb — die Maus
// drückte dann ins Leere.
const imBild = (tid, m) => page.evaluate(([id, m]) => {
  const h = document.querySelector(`.bz-link[data-link-from="${id}"]`);
  if (!h) return false;
  h.scrollIntoView({ block: 'center', inline: 'center' });
  const r = h.getBoundingClientRect();
  return r.left > m.l && r.left < innerWidth - m.r
    && r.top > m.t && r.top < innerHeight - m.b;
}, [tid, m || RAND]);

async function waehleQuelle(ab = 0) {
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('.bz-bar[data-task]')].map((b) => b.dataset.task));
  for (let i = ab; i < Math.min(ids.length, 40); i++) {
    if (await imBild(ids[i])) return ids[i];
  }
  return null;
}

// Ein zulässiges Ziel mit anklickbarem Punkt. Der Balken muss NICHT ganz
// sichtbar sein — bei diesem Zoom sind viele breiter als der Ausschnitt. Der
// Punkt wird in den sichtbaren Streifen geklemmt und muss dort auf dem Balken
// liegen.
const zielImBild = () => page.evaluate((m) => {
  const L = m.l, R = innerWidth - m.r, T = m.t, B = innerHeight - m.b;
  const alle = [...document.querySelectorAll('.bz-bar.is-link-ok')];
  for (const b of alle) {
    const r = b.getBoundingClientRect();
    const y = r.top + r.height / 2;
    if (y < T || y > B) continue;
    const x = Math.max(L, Math.min(R, r.left + r.width / 2));
    if (x < r.left || x > r.right) continue;
    return { id: b.dataset.task, x, y };
  }
  return { fehler: alle.length + ' zulaessige Ziele, keines mit Punkt im Bild' };
}, RAND);

// Zieht vom Griff los und bleibt mit gedrückter Maus stehen — erst dann stehen
// die Markierungen im DOM und der Test weiß, welches Ziel die App zulässt.
async function zieheLos(id) {
  const p = await griffPunkt(id);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 26, p.y, { steps: 4 });
  await page.waitForTimeout(120);
}

await check('der Griff steht nicht dauerhaft im Bild, sondern erscheint beim Hinsehen', async () => {
  const ids = [await waehleQuelle()];
  if (!ids[0]) return 'kein Balken mit sichtbarem Griff gefunden';
  const g = page.locator(`.bz-link[data-link-from="${ids[0]}"]`).first();
  const o = await g.evaluate((n) => getComputedStyle(n).opacity);
  if (o !== '0') return `dauerhaft sichtbar (opacity ${o}) — bei 153 Zeilen wären das 153 Punkte`;
  await page.locator(`.bz-bar[data-task="${ids[0]}"]`).first().hover();
  await page.waitForTimeout(250);
  const o2 = await g.evaluate((n) => getComputedStyle(n).opacity);
  return o2 === '1' ? true : `beim Hover immer noch opacity ${o2}`;
});

let vonId = null, nachId = null, neuerDep = null;
await check('Ziehen vom Griff auf ein zulässiges Ziel legt eine Verknüpfung an', async () => {
  const vorher = await pfeile();
  vonId = await waehleQuelle();
  if (!vonId) return 'kein Balken mit sichtbarem Griff gefunden';
  await zieheLos(vonId);
  const z = await zielImBild();
  if (!z || z.fehler) { await page.mouse.up(); return z ? z.fehler : 'kein zulässiges Ziel markiert'; }
  nachId = z.id;
  await page.mouse.move(z.x, z.y, { steps: 6 });
  await page.waitForTimeout(150);
  const geist = await page.locator('.bz-dep-ghost').count();
  const markiert = await page.locator('.bz-bar.is-link-target').count();
  // Mitten in der Geste festhalten: Gummiband, gültige und gesperrte Ziele.
  await page.screenshot({ path: join(here, 'shots', 'edit-8-ziehen.png') });
  await page.mouse.up();
  await page.waitForTimeout(400);
  if (!geist) return 'kein Gummiband während des Ziehens';
  if (!markiert) return 'das Ziel unter dem Zeiger war nicht hervorgehoben';
  const nachher = await pfeile();
  if (nachher !== vorher + 1) return `${vorher} → ${nachher} Pfeile statt +1`;
  const kind = (await page.locator('.ins-kind').textContent()).trim();
  if (kind !== 'Verknüpfung') return `Panel zeigt «${kind}» statt der neuen Verknüpfung`;
  neuerDep = await page.locator('path.bz-dep.is-sel').getAttribute('data-dep');
  return neuerDep ? true : 'der neue Pfeil ist nicht als ausgewählt markiert';
});

await check('nach dem Ziehen räumt die App restlos auf', async () => {
  const r = await page.evaluate(() => ({
    geist: document.querySelectorAll('.bz-dep-ghost').length,
    marken: document.querySelectorAll('.is-link-ok, .is-link-no, .is-link-from, .is-link-target').length,
    flag: document.querySelector('.bz').hasAttribute('data-linking'),
  }));
  if (r.geist) return 'Gummiband bleibt stehen';
  if (r.marken) return `${r.marken} Markierungen bleiben stehen`;
  return r.flag ? 'data-linking bleibt gesetzt' : true;
});

// Erst hier gibt es eine Verknüpfung (festivalMitDaten bringt zwar Verknüpfungen mit, aber nicht zwischen diesen beiden Vorgängen).
await check('Mouseover über einen verknüpften Balken nennt die knappste Verknüpfung', async () => {
  for (const id of [vonId, nachId]) {
    const bar = page.locator(`.bz-bar[data-task="${id}"]`).first();
    await page.mouse.move(5, 5);
    if (!(await bar.hover({ timeout: 3000 }).then(() => true, () => false))) continue;
    await page.waitForTimeout(200);
    const t = await page.locator('.bz-tip.is-on').first().textContent().catch(() => '');
    if (/Luft (bis|nach) .+\(|überlappt|schließt direkt an/.test(t)) {
      await page.screenshot({ path: join(here, 'shots', 'edit-8b-engpass.png') });
      await page.mouse.move(5, 5);
      return true;
    }
  }
  return 'kein Tooltip mit Engpass an den Balken der neuen Verknüpfung';
});

await check('was einen Ring ergäbe, ist gesperrt — der Store sagt nicht erst hinterher nein', async () => {
  // Eben wurde vonId → nachId angelegt. Zieht man jetzt von nachId aus, muss
  // vonId gesperrt sein: nachId → vonId liefe im Kreis.
  if (!(await imBild(nachId))) return 'der Nachfolger liegt nicht im Bild';
  await zieheLos(nachId);
  const gesperrt = await page.locator(`.bz-bar[data-task="${vonId}"].is-link-no`).count();
  const faelschlichOk = await page.locator(`.bz-bar[data-task="${vonId}"].is-link-ok`).count();
  const selbst = await page.locator(`.bz-bar[data-task="${nachId}"].is-link-ok`).count();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(200);
  if (faelschlichOk) return 'der Vorgänger ist als gültiges Ziel markiert — das gäbe einen Ring';
  if (selbst) return 'der Ausgangsbalken ist als gültiges Ziel markiert — das wäre eine Selbstverknüpfung';
  return gesperrt ? true : 'der Vorgänger ist gar nicht markiert';
});

await check('Escape bricht ab: keine Verknüpfung, keine Reste', async () => {
  const vorher = await pfeile();
  const q = await waehleQuelle(2);
  if (!q) return 'kein Balken mit sichtbarem Griff gefunden';
  await zieheLos(q);
  const z = await zielImBild();
  if (z && !z.fehler) await page.mouse.move(z.x, z.y, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(300);
  if (await pfeile() !== vorher) return 'Escape hat trotzdem verknüpft';
  const reste = await page.evaluate(() =>
    document.querySelectorAll('.bz-dep-ghost, .is-link-ok, .is-link-no, .is-link-from').length);
  return reste === 0 ? true : `${reste} Reste nach dem Abbruch`;
});

console.log('\nPFEILE SIND ANKLICKBAR');
// Auf die LINIE klicken, nicht in die Mitte des umschließenden Rechtecks: der
// Pfad ist L-förmig, und `pointer-events: stroke` trifft nur die Linie selbst.
// Gesucht wird der erste Pfeil mit einem Punkt, der im Bild liegt UND an dem
// elementFromPoint wirklich diesen Pfad meldet — das prüft die Trefferfläche,
// statt sie mit dispatchEvent zu umgehen. Welcher Pfeil es ist, spielt keine
// Rolle; auf einen bestimmten zu zielen scheiterte daran, dass er zwischen zwei
// weit auseinander liegenden Balken verlief und komplett außerhalb war.
const freierPfeil = () => page.evaluate((m) => {
  const L = m.l, R = innerWidth - m.r, T = m.t, B = innerHeight - m.b;
  const alle = [...document.querySelectorAll('path.bz-dep-hit')];
  for (const n of alle) {
    const ctm = n.getScreenCTM();
    if (!ctm) continue;
    const len = n.getTotalLength();
    if (!len) continue;
    for (let f = 0.1; f <= 0.9; f += 0.1) {
      const q = n.getPointAtLength(len * f);
      const s = new DOMPoint(q.x, q.y).matrixTransform(ctm);
      if (s.x < L || s.x > R || s.y < T || s.y > B) continue;
      if (document.elementFromPoint(s.x, s.y) !== n) continue;
      return { dep: n.dataset.dep, x: s.x, y: s.y };
    }
  }
  return { fehler: alle.length + ' Pfeile, keiner mit freiem Punkt im Bild' };
}, RAND);

await check('Klick auf die Linie wählt die Verknüpfung aus', async () => {
  const p = await freierPfeil();
  if (p.fehler) return p.fehler;
  const vorher = (await page.locator('.ins-kind').count())
    ? (await page.locator('.ins-kind').textContent()).trim() : '';
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(350);
  const kind = (await page.locator('.ins-kind').textContent()).trim();
  if (kind !== 'Verknüpfung') return `Panel zeigt «${kind}» (vorher «${vorher}»)`;
  const n = await page.locator('path.bz-dep.is-sel').count();
  if (n !== 1) return `${n} Pfeile gleichzeitig als ausgewählt markiert`;
  const gewaehlt = await page.locator('path.bz-dep.is-sel').getAttribute('data-dep');
  return gewaehlt === p.dep ? true : 'es wurde ein anderer Pfeil ausgewählt als angeklickt';
});
await check('das Panel nennt beide Vorgänge und lässt Typ und Versatz ändern', async () => {
  const t = await page.locator('#ins').textContent();
  if (!/von/.test(t) || !/nach/.test(t)) return 'Richtung wird nicht benannt: ' + t.slice(0, 90);
  if (!(await page.locator('.ins-dep-t').count())) return 'keine Typ-Auswahl';
  return (await page.locator('.ins-dep-l').count()) ? true : 'kein Feld für den Versatz';
});
await page.screenshot({ path: join(here, 'shots', 'edit-9-pfeil-gewaehlt.png') });
await check('Entf entfernt die ausgewählte Verknüpfung, ⌘Z holt sie zurück', async () => {
  const vorher = await pfeile();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(400);
  const weg = await pfeile();
  if (weg !== vorher - 1) return `${vorher} → ${weg} statt −1`;
  if (!(await page.locator('#ins').isHidden())) return 'das Panel zeigt noch die gelöschte Verknüpfung';
  await undoOhneFeld();
  await page.waitForTimeout(400);
  const zurueck = await pfeile();
  return zurueck === vorher ? true : `⌘Z bringt ${zurueck} statt ${vorher}`;
});

console.log('\nRECHTSKLICK-MENÜ');
await check('Rechtsklick auf ein Gewerk öffnet das Menü', async () => {
  await page.locator('.bz-lab-group').first().click({ button: 'right' });
  await page.waitForTimeout(300);
  return (await page.locator('.mn').isVisible()) ? true : 'kein Menü';
});
await check('Menü bietet Umbenennen, Sortieren und Löschen', async () => {
  const t = await page.locator('.mn').textContent();
  for (const w of ['Umbenennen', 'Nach oben', 'Nach unten', 'Löschen', 'Bearbeiten']) {
    if (!t.includes(w)) return 'fehlt: ' + w;
  }
  return true;
});
await page.screenshot({ path: join(here, 'shots', 'edit-7-menu.png') });
await check('«Nach oben» beim obersten Gewerk ist ausgegraut', async () => {
  const d = await page.locator('.mn-i', { hasText: 'Nach oben' }).isDisabled();
  return d ? true : 'anklickbar, obwohl es nicht geht';
});
await check('Escape schließt das Menü', async () => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  return (await page.locator('.mn').count()) === 0 ? true : 'Menü bleibt offen';
});
await check('Umsortieren ändert die Reihenfolge, DIE FARBEN BLEIBEN', async () => {
  const vorher = await page.evaluate(() => [...document.querySelectorAll('.bz-lab-group')]
    .map((n) => ({ name: n.querySelector('.bz-lab-name').textContent,
                   farbe: getComputedStyle(n.querySelector('.bz-dot')).backgroundColor })));
  await page.locator('.bz-lab-group').nth(1).click({ button: 'right' });
  await page.waitForTimeout(250);
  await page.locator('.mn-i', { hasText: 'Nach oben' }).click();
  await page.waitForTimeout(450);
  const nachher = await page.evaluate(() => [...document.querySelectorAll('.bz-lab-group')]
    .map((n) => ({ name: n.querySelector('.bz-lab-name').textContent,
                   farbe: getComputedStyle(n.querySelector('.bz-dot')).backgroundColor })));
  if (nachher[0].name !== vorher[1].name) return 'Reihenfolge nicht getauscht';
  const f = (arr, name) => (arr.find((x) => x.name === name) || {}).farbe;
  for (const v of vorher) {
    if (f(nachher, v.name) !== v.farbe) return `«${v.name}» hat die Farbe gewechselt — der Farbplatz muss stabil bleiben`;
  }
  return true;
});

console.log('\nUMBENENNEN PER DOPPELKLICK');
await check('Doppelklick auf einen Gewerknamen macht ein Eingabefeld', async () => {
  await page.locator('.bz-lab-group .bz-lab-name').first().dblclick();
  await page.waitForTimeout(250);
  return (await page.locator('.bz-lab-edit').count()) === 1 ? true : 'kein Eingabefeld';
});
await check('Enter übernimmt den neuen Namen', async () => {
  await page.locator('.bz-lab-edit').fill('Umbenannt');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const n = await page.locator('.bz-lab-group .bz-lab-name').first().textContent();
  return n === 'Umbenannt' ? true : 'Name: ' + n;
});
await check('Escape verwirft', async () => {
  await page.locator('.bz-lab-group .bz-lab-name').first().dblclick();
  await page.waitForTimeout(200);
  await page.locator('.bz-lab-edit').fill('Verworfen');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  const n = await page.locator('.bz-lab-group .bz-lab-name').first().textContent();
  return n === 'Umbenannt' ? true : 'Name wurde doch geändert: ' + n;
});

console.log('\nPROJEKTWECHSEL');
await check('zweites Projekt mit ganz anderem Zeitraum anlegen', async () => {
  // Projekt/Export/Import/+Gewerk stehen auf der Einrichten-Seite, nicht mehr
  // in der Arbeitsleiste (siehe "Ansicht | Einrichten" oben im Kopf).
  await projektMenue(page, 'new-proj');
  await page.waitForTimeout(400);
  await festivalMitDaten(page, 'Weit weg 2027', { loadIn: '2027-03-15T06:00' });
  await page.waitForTimeout(900);
  return (await page.locator('#proj-name').textContent()) === 'Weit weg 2027' ? true : 'nicht gewechselt';
});
await check('nach dem Wechsel steht die Ansicht beim AUFBAU, nicht irgendwo', async () => {
  // Pixel bedeuten nach einem Projektwechsel einen anderen Zeitpunkt: T0 ist
  // ein anderes Datum. Wer scrollLeft einfach behält, landet Wochen daneben.
  await projektMenue(page, 'proj-menu');
  await page.waitForTimeout(400);
  await page.locator('.dlg-open', { hasText: 'Testprojekt Halle 7' }).click();
  await page.waitForTimeout(1000);
  // Der Plan steht vorn (das Projektmenü liegt in der Kopfzeile, nicht auf der Seite).
  await zumPlan(page);
  await page.waitForTimeout(300);
  // Die Tagesansicht zieht GENAU EINEN Kalendertag auf die Breite (volle
  // Tagesansicht) — sichtbar sind also nur die Balken des Aufbau-Tags, nicht
  // «möglichst viele». Richtig positioniert ist die Ansicht, wenn die ersten
  // Aufbau-Vorgänge im Bild stehen und nicht Wochen daneben in der Planung.
  const r = await page.locator('.bz-bar').evaluateAll((ns, w) => {
    const vis = ns.filter((n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.right > 240 && b.left < w; });
    const AUFBAU = /Anlieferung Bühnenteile|Podest & Unterbau|Dach & Traversentürme/;
    return { count: vis.length, all: ns.length,
      hatAufbau: vis.some((n) => AUFBAU.test(n.querySelector('.bz-bar-t')?.textContent || '')) };
  }, 1600);
  return r.hatAufbau ? true
    : `Aufbau-Vorgänge nicht im Bild (${r.count} von ${r.all} Balken sichtbar) — Ansicht steht nicht beim Aufbau`;
});
await check('nach dem Wechsel zeigt das Panel nichts Altes mehr', async () => {
  // Die Auswahl gehört zum alten Projekt und muss weg.
  return (await page.locator('#ins').isHidden()) ? true : 'Panel zeigt noch die alte Auswahl';
});
await check('das gewechselte Projekt ist danach das aktive', async () => {
  await page.reload();
  await page.waitForTimeout(900);
  const n = await page.locator('#proj-name').textContent();
  return n === 'Testprojekt Halle 7' ? true : 'nach Reload: ' + n;
});

await check('Wechsel über den Projektdialog verwirft den Entwurf', async () => {
  // Zeilen-Ids (t0, t1 …) wiederholen sich zwischen Projekten: ein Entwurf aus A
  // würde sonst in der gleichnamigen Zeile von B wieder aufgehen. Der Wechsel
  // läuft per DOM-click, damit kein focusout den Entwurf schon vorher verwirft.
  // Projekt B ist eine KOPIE von A (gleiche Zeilen-Ids UND gleiche Zeiten) — nur
  // dann würde die Wiederöffnungs-Regel (Zeiten stimmen) allein den Entwurf
  // zurückholen. Hier greift aber schon focusout (der Dialog nimmt den Fokus).
  // Die Kopie entsteht über den Import-Weg (Server): derselbe festivalMitDaten-Plan, gleiche Zeilen-Ids UND Zeiten.
  await projektMenue(page, 'new-proj');
  await page.waitForTimeout(400);
  await festivalMitDaten(page, 'Kopie Entwurf', { venue: 'Messe Hannover' });
  await page.waitForTimeout(1200);
  await projektMenue(page, 'proj-menu');
  await page.waitForTimeout(400);
  await page.evaluate(() => [...document.querySelectorAll('.dlg-open')].find((b) => b.textContent.includes('Testprojekt Halle 7')).click());
  await page.waitForTimeout(1200);
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(500);
  const zeile = page.locator('.tb-r:not(.is-parent):not(.is-child)').first();
  const id = await zeile.getAttribute('data-id');
  const wert0 = await zeile.locator('.c-start input').inputValue();
  await zeile.locator('.c-start input').fill(new Date(new Date(wert0 + ':00Z').getTime() + 86400000).toISOString().slice(0, 16));
  await page.waitForTimeout(300);
  if (!(await page.locator('.tb-r.is-entwurf').count())) return 'Entwurf nicht offen (Vorbedingung)';
  const wechsle = async (name) => {
    await projektMenue(page, 'proj-menu');
    await page.waitForTimeout(400);
    await page.evaluate((n) => [...document.querySelectorAll('.dlg-open')].find((b) => b.textContent.includes(n)).click(), name);
    await page.waitForTimeout(1000);
  };
  await wechsle('Kopie Entwurf');
  const inB = await page.locator('.tb-r.is-entwurf').count();
  await wechsle('Testprojekt Halle 7');
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(500);
  const inA = await page.locator('.tb-r.is-entwurf').count();
  const wertA = await page.locator(`.tb-r[data-id="${id}"] .c-start input`).inputValue();
  const store = await page.evaluate((i) => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(x)).project.name === 'Testprojekt Halle 7');
    const t = JSON.parse(localStorage.getItem(k)).tasks.find((x) => x.id === i);
    return t.start;
  }, id);
  if (inB) return 'Entwurf taucht im anderen Projekt auf (' + inB + ')';
  if (inA) return 'Entwurf nach der Rückkehr noch offen (' + inA + ')';
  return wertA === store.slice(0, 16) && wertA === wert0 ? true : `Feld ${wertA}, Store ${store}, vorher ${wert0}`;
});

console.log('\nPANEL-SICHTBARKEIT');
await check('Panel bleibt in der Tabellen-Ansicht zu, auch nach einer Änderung', async () => {
  // Regression: vier Stellen schrieben #ins.hidden, und inspector.render()
  // kannte die Ansicht nicht — jede Änderung holte das Panel zurück.
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(300);
  await page.locator('.bz-bar').first().click();       // Auswahl setzen
  await page.waitForTimeout(300);
  if (await page.locator('#ins').isHidden()) return 'Panel öffnet im Gantt gar nicht';
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(400);
  if (!(await page.locator('#ins').isHidden())) return 'Panel bleibt beim Wechsel offen';
  const t = page.locator('.tb-r .c-title input').first();
  await t.fill('Änderung in der Tabelle');
  await t.blur();
  await page.waitForTimeout(600);
  return (await page.locator('#ins').isHidden()) ? true : 'Panel poppt nach einer Änderung auf';
});
await check('zurück im Gantt ist das Panel wieder da', async () => {
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  return (await page.locator('#ins').isVisible()) ? true : 'Panel bleibt weg';
});

console.log('\nGESCHÄTZTE DAUER');
await check('echte Dauer eintippen räumt die Schätzung ab', async () => {
  // Sonst bleibt der Balken gestrichelt, obwohl die Zahl feststeht — und nach
  // drei Korrekturen weiß niemand mehr, was noch geraten ist.
  const id = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.bz-bar.is-estimated')][0];
    return b ? b.closest('.bz-track').previousSibling : null;
  });
  // Vorgang über das Panel schätzen lassen und dann korrigieren
  await page.locator('.bz-bar').first().click();
  await page.waitForTimeout(300);
  const hk = page.locator('.ins-check', { hasText: 'Dauer geschätzt' }).locator('input');
  if (!(await hk.isChecked())) await hk.check();
  await page.waitForTimeout(400);
  const du = page.locator('.ins-f', { hasText: 'Dauer' }).locator('input').first();
  await du.fill('3h');
  await page.locator('.ins-termin .en-ok').click();   // Entwurf: erst ✓ speichert
  await page.waitForTimeout(500);
  const noch = await page.locator('.ins-check', { hasText: 'Dauer geschätzt' }).locator('input').isChecked();
  return !noch ? true : 'Häkchen bleibt gesetzt — der Balken bleibt gestrichelt';
});
await check('das Häkchen lässt sich weiterhin von Hand setzen', async () => {
  const hk = page.locator('.ins-check', { hasText: 'Dauer geschätzt' }).locator('input');
  await hk.check();
  await page.waitForTimeout(400);
  return (await hk.isChecked()) ? true : 'lässt sich nicht mehr setzen';
});

console.log('\nENTWURF (Start · Ende · Dauer: erst ✓ speichert)');
// Gespeicherter Stand ohne Umweg über die App: der Plan im localStorage.
const stand = async () => {
  await page.waitForTimeout(1100);   // Auto-Save nach 800 ms
  return page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(x)).project.name === 'Testprojekt Halle 7');
    return Object.fromEntries(JSON.parse(localStorage.getItem(k)).tasks.map((t) => [t.id, [t.start, t.end]]));
  });
};
const plusTag = (v) => new Date(new Date(v + ':00Z').getTime() + 86400000).toISOString().slice(0, 16);
let enId = null, enRow = null, enV0 = null, enS0 = null;
await check('Tabelle: Start ändern markiert die Zeile (gelb, ✓ ✗) — nichts gespeichert, nichts springt', async () => {
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(500);
  enId = await page.evaluate(() => document.querySelector('.tb-r:not(.is-parent):not(.is-child)').dataset.id);
  enRow = page.locator(`.tb-r[data-id="${enId}"]`);
  enS0 = await stand();
  enV0 = await enRow.locator('.c-start input').inputValue();
  const reihe0 = await page.locator('.tb-r').evaluateAll((l) => l.map((r) => r.dataset.id));
  await enRow.locator('.c-start input').fill(plusTag(enV0));
  await page.waitForTimeout(300);
  if (!(await enRow.evaluate((r) => r.classList.contains('is-entwurf')))) return 'Zeile nicht markiert';
  if (!(await enRow.locator('.en-ok').isVisible()) || !(await enRow.locator('.en-no').isVisible())) return '✓/✗ nicht sichtbar';
  const reihe1 = await page.locator('.tb-r').evaluateAll((l) => l.map((r) => r.dataset.id));
  if (JSON.stringify(reihe0) !== JSON.stringify(reihe1)) return 'Zeile ist gesprungen';
  const nach = await stand();
  return JSON.stringify(nach[enId]) === JSON.stringify(enS0[enId]) ? true : 'schon gespeichert: ' + JSON.stringify(nach[enId]);
});
await page.screenshot({ path: join(here, 'shots', 'edit-entwurf.png') });
await check('✓ speichert EINEN Schritt: Start geändert, Entwurf weg, ein ⌘Z stellt alles her', async () => {
  await enRow.locator('.en-ok').click();
  await page.waitForTimeout(300);
  if (await page.locator('.tb-r.is-entwurf').count()) return 'Entwurf bleibt offen';
  const nach = await stand();
  if (nach[enId][0] !== plusTag(enV0)) return 'Start nicht gespeichert: ' + nach[enId][0];
  await undoOhneFeld();
  const zurueck = await stand();
  return JSON.stringify(zurueck) === JSON.stringify(enS0) ? true : 'ein ⌘Z reichte nicht';
});
await check('Tabelle: Start UND Ende tippen (Klick dazwischen), Enter speichert beide, ein ⌘Z stellt beide her', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"]`);
  const e0 = await f.locator('.c-end input').inputValue();
  await f.locator('.c-start input').fill(plusTag(enV0));
  await f.locator('.c-end input').click();
  await f.locator('.c-end input').fill(plusTag(plusTag(e0)));
  await f.locator('.c-end input').press('Enter');
  await page.waitForTimeout(300);
  const nach = await stand();
  if (nach[enId][0] !== plusTag(enV0) || nach[enId][1] !== plusTag(plusTag(e0))) return 'gespeichert: ' + JSON.stringify(nach[enId]);
  await undoOhneFeld();
  return JSON.stringify(await stand()) === JSON.stringify(enS0) ? true : 'ein ⌘Z reichte nicht';
});
await check('Klick in eine andere Zeile verwirft den Entwurf — alter Wert, nichts gespeichert', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  await f.fill(plusTag(enV0));
  await page.waitForTimeout(200);
  await page.locator(`.tb-r:not([data-id="${enId}"]) .c-title input`).first().click();
  await page.waitForTimeout(300);
  if (await page.locator('.tb-r.is-entwurf').count()) return 'Entwurf blieb offen';
  const v = await page.locator(`.tb-r[data-id="${enId}"] .c-start input`).inputValue();
  if (v !== enV0) return 'Feld zeigt ' + v;
  const hinweis = (await page.locator('#toast').textContent()) || '';
  if (!/Entwurf verworfen — ✓ oder Enter übernimmt/.test(hinweis) || !(await page.locator('#toast').isVisible())) return 'kein Hinweis beim Verlassen: «' + hinweis + '»';
  return JSON.stringify(await stand()) === JSON.stringify(enS0) ? true : 'gespeichert';
});
await check('Escape verwirft; ✗ verwirft', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  await f.fill(plusTag(enV0));
  await f.press('Escape');
  await page.waitForTimeout(200);
  if (await page.locator('.tb-r.is-entwurf').count() || (await f.inputValue()) !== enV0) return 'Escape verwarf nicht';
  await f.fill(plusTag(enV0));
  await page.locator(`.tb-r[data-id="${enId}"] .en-no`).click();
  await page.waitForTimeout(200);
  if (await page.locator('.tb-r.is-entwurf').count() || (await f.inputValue()) !== enV0) return '✗ verwarf nicht';
  return JSON.stringify(await stand()) === JSON.stringify(enS0) ? true : 'gespeichert';
});
await check('Enter speichert (Dauer getippt) — ein ⌘Z stellt her', async () => {
  const d = page.locator(`.tb-r[data-id="${enId}"] .tb-dur`);
  await d.fill('7h');
  await d.press('Enter');
  await page.waitForTimeout(300);
  const nach = await stand();
  if (page.locator('.tb-r.is-entwurf') && (await page.locator('.tb-r.is-entwurf').count())) return 'Entwurf bleibt offen';
  if (JSON.stringify(nach[enId]) === JSON.stringify(enS0[enId])) return 'Enter speicherte nicht';
  await undoOhneFeld();
  return JSON.stringify(await stand()) === JSON.stringify(enS0) ? true : 'ein ⌘Z reichte nicht';
});
await check('Ein Feld leer: ✓ gesperrt, Grund steht daneben; Verwerfen räumt auf', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-end input`);
  await f.fill('');
  await page.waitForTimeout(200);
  const ok = page.locator(`.tb-r[data-id="${enId}"] .en-ok`);
  if (!(await ok.isDisabled())) return '✓ nicht gesperrt';
  const g = (await page.locator('.tb-entwurf-grund td').first().textContent()).trim();
  if (!g) return 'kein Grund sichtbar';
  const tit = await ok.getAttribute('title');
  if (!tit || tit.length < 8) return '✓ trägt den Grund nicht als title: ' + tit;
  const unter = await page.evaluate((i) => document.querySelector(`.tb-r[data-id="${i}"]`).nextElementSibling.classList.contains('tb-entwurf-grund'), enId);
  if (!unter) return 'der Grund steht nicht direkt unter der Zeile';
  await page.locator(`.tb-r[data-id="${enId}"] .en-no`).click();
  return JSON.stringify(await stand()) === JSON.stringify(enS0) ? true : 'gespeichert';
});
await check('Ende vor Start: ✓ gesperrt mit Grund (kein stilles Verwerfen)', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-end input`);
  const s = await page.locator(`.tb-r[data-id="${enId}"] .c-start input`).inputValue();
  await f.fill(new Date(new Date(s + ':00Z').getTime() - 3600000).toISOString().slice(0, 16));
  await page.waitForTimeout(200);
  const ok = page.locator(`.tb-r[data-id="${enId}"] .en-ok`);
  const g = (await page.locator('.tb-entwurf-grund td').first().textContent()).trim();
  await page.screenshot({ path: join(here, 'shots', 'edit-entwurf-ungueltig.png') });
  await page.locator(`.tb-r[data-id="${enId}"] .en-no`).click();
  return (await ok.count()) && g && !/^$/.test(g) ? true : 'kein Grund';
});
await check('Start und Ende leeren + ✓ = «ohne Termin» (Gantt: Kennzeichnung, kein Balken); ⌘Z holt zurück', async () => {
  await page.locator(`.tb-r[data-id="${enId}"] .c-start input`).fill('');
  await page.locator(`.tb-r[data-id="${enId}"] .c-end input`).fill('');
  await page.waitForTimeout(200);
  const ok = page.locator(`.tb-r[data-id="${enId}"] .en-ok`);
  if (await ok.isDisabled()) return '✓ gesperrt trotz zwei leerer Felder: ' + await page.locator('.tb-entwurf-grund td').first().textContent();
  await ok.click();
  const nach = await stand();
  if (nach[enId][0] !== null || nach[enId][1] !== null) return 'nicht terminlos: ' + JSON.stringify(nach[enId]);
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(500);
  const marke = await page.locator('.bz-lab-ohne').count();
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(300);
  await undoOhneFeld();
  if (marke < 1) return 'keine Kennzeichnung «ohne Termin»';
  return JSON.stringify(await stand()) === JSON.stringify(enS0) ? true : 'ein ⌘Z reichte nicht';
});
await check('✓/✗ verdecken nichts: am Ende-Feld der NÄCHSTEN Zeile liegt dieses Feld, nicht ✓/✗', async () => {
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(400);
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  await f.fill(plusTag(enV0));
  await page.waitForTimeout(200);
  const r = await page.evaluate((i) => {
    const row = document.querySelector(`.tb-r[data-id="${i}"]`);
    const next = row.nextElementSibling;
    if (!next || !next.classList.contains('tb-r')) return 'keine Folgezeile';
    const feld = next.querySelector('.c-end input');
    const b = feld.getBoundingClientRect();
    const treffer = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    const act = row.querySelector('.c-act');
    const sichtbar = [...act.children].filter((c) => getComputedStyle(c).display !== 'none').map((c) => c.className);
    return { ok: treffer === feld || feld.contains(treffer), sichtbar, popIn: !!act.querySelector('.en-pop') };
  }, enId);
  await page.screenshot({ path: join(here, 'shots', 'edit-entwurf-hell.png') });
  await page.locator(`.tb-r[data-id="${enId}"] .en-no`).click();
  if (typeof r === 'string') return r;
  if (!r.popIn) return '✓/✗ nicht in der Aktionszelle';
  if (r.sichtbar.length !== 1 || !/en-pop/.test(r.sichtbar[0])) return 'Aktionszelle zeigt noch andere Symbole: ' + r.sichtbar;
  return r.ok ? true : 'das Ende-Feld der Folgezeile ist verdeckt';
});
await check('✓ ist GRÜN mit weißem Haken (Kontrast ≥ 3:1) — in hell UND dunkel', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  const lies = async () => page.evaluate((i) => {
    const ok = document.querySelector(`.tb-r[data-id="${i}"] .en-ok`);
    const cs = getComputedStyle(ok);
    const rgb = (x) => (x.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    return { bg: rgb(cs.backgroundColor), fg: rgb(cs.color) };
  }, enId);
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const kontrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hue = ([r, g, b]) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); if (mx === mn) return -1; const d = mx - mn; const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
  for (const modus of ['light', 'dark']) {
    await page.evaluate((m) => document.documentElement.setAttribute('data-theme', m), modus);
    await f.fill(plusTag(enV0));
    await page.waitForTimeout(250);
    const c = await lies();
    if (modus === 'dark') await page.screenshot({ path: join(here, 'shots', 'edit-entwurf-dunkel.png') });
    await page.locator(`.tb-r[data-id="${enId}"] .en-no`).click();
    const h = hue(c.bg);
    if (h < 90 || h > 170) return modus + ': Hintergrund nicht grün (Farbton ' + Math.round(h) + ') ' + c.bg;
    if (c.fg.some((v) => v < 240)) return modus + ': Haken nicht weiß ' + c.fg;
    const k = kontrast(c.bg, c.fg);
    if (k < 3) return modus + ': Kontrast ' + k.toFixed(2);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
  return true;
});
await check('lehnt der Store ✓ ab, bleibt der Entwurf MARKIERT offen und nennt den Grund (Controller mit echtem DOM)', async () => {
  const r = await page.evaluate(async () => {
    const { entwurfBinden } = await import('/js/entwurf.js');
    const host = document.createElement('div');
    host.innerHTML = '<div class="t"><input type="datetime-local"><input class="d"><input type="datetime-local"></div>';
    document.body.append(host);
    const [st, du, en] = host.querySelectorAll('input');
    const stand = { start: '2026-07-13T08:00', end: '2026-07-13T10:00' };
    st.value = stand.start; en.value = stand.end; du.value = '2h';
    const grp = host.firstChild;
    entwurfBinden({ start: st, ende: en, dauer: du, gruppe: [grp], markiere: grp, popIn: grp, lesen: () => stand,
      uebernehmen: () => ({ ok: false, error: 'Vorgang ist inzwischen ein Sammelvorgang.' }) });
    st.value = '2026-07-13T09:00'; st.dispatchEvent(new Event('change'));
    grp.querySelector('.en-ok').click();
    const out = { markiert: grp.classList.contains('is-entwurf'), grund: grp.querySelector('.en-grund')?.textContent, okGesperrt: grp.querySelector('.en-ok').disabled, startWert: st.value };
    // und weiter editierbar
    en.value = '2026-07-13T12:00'; en.dispatchEvent(new Event('change'));
    out.editierbar = grp.querySelector('.en-grund').textContent === '' && !grp.querySelector('.en-ok').disabled;
    host.remove();
    return out;
  });
  if (!r.markiert) return 'Entwurf nach Ablehnung nicht mehr markiert';
  if (!/Sammelvorgang/.test(r.grund || '')) return 'Grund fehlt: ' + r.grund;
  if (!r.okGesperrt) return '✓ nicht gesperrt';
  if (r.startWert !== '2026-07-13T09:00') return 'Feld zeigt ' + r.startWert;
  return r.editierbar ? true : 'weitere Eingabe wird ignoriert';
});
// Der Controller allein, mit echtem DOM, Eingabe nur per Tastatur und Mausklick — in
// Firefox UND WebKit. WebKit feuert beim Tippen in datetime-local nur `input` (kein
// `change`) und lässt `activeElement` nach einem Klick ins Nachbarfeld auf <body>.
const probeEntwurf = async (pg) => {
  const bau = (html) => pg.evaluate(async (h) => {
    const { entwurfBinden } = await import('/js/entwurf.js');
    document.body.querySelectorAll('.probe').forEach((x) => x.remove());
    const host = document.createElement('div');
    host.className = 'probe';
    host.innerHTML = h;
    document.body.append(host);
    const grp = host.querySelector('.t');
    const [st, en] = grp.querySelectorAll('input');
    const stand0 = { start: '2026-07-13T08:00', end: '2026-07-13T10:00' };
    st.value = stand0.start; en.value = stand0.end;
    window.__log = { uebernommen: [], hinweise: [] };
    entwurfBinden({ start: st, ende: en, gruppe: [grp], markiere: grp, popIn: grp, lesen: () => stand0,
      onHinweis: (t) => window.__log.hinweise.push(t),
      uebernehmen: (x) => { window.__log.uebernommen.push(x); return { ok: true }; } });
  }, html);
  const lies = () => pg.evaluate(() => ({ ...window.__log, markiert: !!document.querySelector('.probe .t.is-entwurf'), grund: document.querySelector('.probe .en-grund')?.textContent || '', okGesperrt: document.querySelector('.probe .en-ok')?.disabled }));
  // Wie man in ein datetime-local tippt, hängt vom Browser ab: WebKit springt nicht von selbst zum nächsten
  // Segment (Tab dazwischen, Folge TT.MM.JJJJ), Firefox springt selbst und ignoriert de-DE (MM/TT/JJJJ).
  // Einmal mit «01.02.2026 09:00» ausprobieren, statt zu raten.
  const folge = await pg.evaluate(() => { const i = document.createElement('input'); i.type = 'datetime-local'; i.id = 'folge'; document.body.append(i); }).then(async () => {
    const versuch = async (teile, mitTab) => {
      await pg.$eval('#folge', (i) => { i.value = ''; });
      await pg.focus('#folge');
      for (let k = 0; k < teile.length; k++) { await pg.keyboard.type(teile[k]); if (mitTab && k < teile.length - 1) await pg.keyboard.press('Tab'); }
      return pg.$eval('#folge', (i) => i.value);
    };
    let r = null;
    if ((await versuch(['01', '02', '2026', '09', '00'], true)) === '2026-02-01T09:00') r = { tab: true, us: false };
    else if ((await versuch(['010220260900'], false)).startsWith('2026-01-02')) r = { tab: false, us: true };
    else if ((await versuch(['010220260900'], false)).startsWith('2026-02-01')) r = { tab: false, us: false };
    await pg.$eval('#folge', (i) => i.remove());
    if (!r) throw new Error('Tippweg für datetime-local nicht ermittelbar');
    return r;
  });
  const tippe = async (sel, datum, zeit) => {   // datum «TTMMJJJJ», zeit «HHMM»
    const [t, m, j] = [datum.slice(0, 2), datum.slice(2, 4), datum.slice(4)];
    const teile = [...(folge.us ? [m, t] : [t, m]), j, zeit.slice(0, 2), zeit.slice(2)];
    await pg.focus(sel);
    if (folge.tab) { for (let k = 0; k < teile.length; k++) { await pg.keyboard.type(teile[k]); if (k < teile.length - 1) await pg.keyboard.press('Tab'); } }
    else await pg.keyboard.type(teile.join(''));
  };
  const html = '<div class="t"><input id="ps" type="datetime-local"><input id="pe" type="datetime-local"></div><input id="draussen">';
  const out = {};
  await bau(html);
  await tippe('#ps', '14072026', '0900');
  await pg.click('#pe');                                   // der Klick, der in WebKit den Fokus auf <body> setzt
  await tippe('#pe', '14072026', '1200');
  await pg.keyboard.press('Enter');
  await pg.waitForTimeout(200);
  out.beide = await lies();
  await bau(html);
  await tippe('#ps', '15072026', '0900');
  await pg.click('#pe');
  await tippe('#pe', '14072026', '1200');
  await pg.keyboard.press('Enter');
  await pg.waitForTimeout(200);
  out.vorStart = await lies();
  await bau(html);
  await tippe('#ps', '14072026', '0900');
  await pg.click('#draussen');
  await pg.waitForTimeout(300);
  out.draussen = await lies();
  // Der WebKit-Fall deterministisch: Klick IN der Gruppe, danach fällt der Fokus auf <body>.
  await bau(html);
  await tippe('#ps', '14072026', '0900');
  await pg.evaluate(() => { document.querySelector('#pe').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); document.activeElement.blur(); });
  await pg.waitForTimeout(150);
  out.bodyNachKlick = await lies();
  // Enter liest ALLE ausstehenden Felder, nicht nur das fokussierte (kein `input`/`change` des Nachbarfelds nötig).
  await bau(html);
  await tippe('#ps', '14072026', '0900');
  await pg.evaluate(() => { document.querySelector('#pe').value = '2026-07-14T12:00'; });   // Fokus bleibt im Start
  await pg.keyboard.press('Enter');
  await pg.waitForTimeout(200);
  out.nachziehen = await lies();
  return out;
};
const probePruefen = {
  beide: (r) => (r.uebernommen.length !== 1 ? r.uebernommen.length + ' Übernahmen: ' + JSON.stringify(r.uebernommen)
    : r.uebernommen[0].start !== '2026-07-14T09:00' || r.uebernommen[0].end !== '2026-07-14T12:00' ? 'falsche Werte ' + JSON.stringify(r.uebernommen[0]) : true),
  vorStart: (r) => (r.uebernommen.length ? 'übernommen: ' + JSON.stringify(r.uebernommen)
    : !r.markiert ? 'Entwurf nicht mehr markiert' : !r.grund ? 'kein Grund' : !r.okGesperrt ? '✓ nicht gesperrt' : true),
  bodyNachKlick: (r) => (!r.markiert ? 'Entwurf nach Klick in der Gruppe (Fokus auf body) verworfen' : r.hinweise.length ? 'Hinweis «verworfen» trotz Klick in der Gruppe' : true),
  nachziehen: (r) => (r.uebernommen.length !== 1 ? r.uebernommen.length + ' Übernahmen' : r.uebernommen[0].start !== '2026-07-14T09:00' || r.uebernommen[0].end !== '2026-07-14T12:00' ? 'falsche Werte ' + JSON.stringify(r.uebernommen[0]) : true),
  draussen: (r) => (r.markiert ? 'Entwurf nach Klick außerhalb noch offen' : r.uebernommen.length ? 'übernommen' : !r.hinweise.length ? 'kein Hinweis' : true),
};
const wkBrowser = await webkit.launch();
const probeSeiten = [
  ['Firefox', await (await browser.newContext({ locale: 'de-DE', timezoneId: ZONE })).newPage()],
  ['WebKit', await (await wkBrowser.newContext({ locale: 'de-DE', timezoneId: ZONE })).newPage()],
];
for (const [name, pg] of probeSeiten) {
  await pg.route(BASE + '/_leer', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await pg.goto(BASE + '/_leer');
  let probe;
  try { probe = await probeEntwurf(pg); } catch (e) { probe = { fehler: e.message }; }
  for (const [k, titel] of [['beide', 'Enter übernimmt Start UND Ende (Klick dazwischen, nur Tastatur/Maus)'], ['vorStart', 'Enter bei Ende vor Start übernimmt nicht, Entwurf bleibt markiert mit Grund'], ['draussen', 'Klick auf ein Feld AUSSERHALB der Gruppe verwirft mit Hinweis'], ['bodyNachKlick', 'Klick in der Gruppe, Fokus fällt auf body (WebKit): Entwurf bleibt'], ['nachziehen', 'Enter liest auch ein Feld nach, das nicht fokussiert war']]) {
    await check(`${name}: ${titel}`, async () => (probe.fehler ? 'Ausnahme: ' + probe.fehler : probePruefen[k](probe[k])));
  }
}
await wkBrowser.close();
await probeSeiten[0][1].context().close();
await check('ein ⌘Z in einer ANDEREN Zeile wirft den offenen Entwurf nicht weg', async () => {
  const andere = await page.evaluate((i) => [...document.querySelectorAll('.tb-r:not(.is-parent) .c-title input')].find((x) => x.closest('.tb-r').dataset.id !== i && x.closest('.tb-r').querySelector('.tb-ico.tb-del')).closest('.tb-r').dataset.id, enId);
  const t = page.locator(`.tb-r[data-id="${andere}"] .c-title input`);
  await t.fill('Entwurfstest-Titel');
  await t.press('Tab');
  await page.waitForTimeout(400);
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  await f.fill(plusTag(enV0));
  await page.waitForTimeout(200);
  // Store-Undo über den Knopf OHNE Fokuswechsel (dispatchEvent): ein echter
  // Klick aufs Feld-Umfeld verwirft den Entwurf (Absicht), das soll dieser Check nicht prüfen.
  await page.locator('#undo').dispatchEvent('click');
  await page.waitForTimeout(500);
  const titel = await page.locator(`.tb-r[data-id="${andere}"] .c-title input`).inputValue();
  const offen = await page.locator(`.tb-r[data-id="${enId}"].is-entwurf`).count();
  const wert = await page.locator(`.tb-r[data-id="${enId}"] .c-start input`).inputValue();
  const fokus = await page.evaluate(() => !!document.activeElement.closest('.c-start'));
  if (titel === 'Entwurfstest-Titel') return 'der Undo hat nicht gegriffen';
  if (!offen) return 'Entwurf ist weg';
  if (wert !== plusTag(enV0)) return 'Entwurfswert ' + wert;
  if (!fokus) return 'Fokus nicht im Feld';
  await page.locator(`.tb-r[data-id="${enId}"] .en-ok`).click();    // und lässt sich noch übernehmen
  await page.waitForTimeout(300);
  const nach = await stand();
  await undoOhneFeld();
  return nach[enId][0] === plusTag(enV0) ? true : 'Übernahme nach dem Neuaufbau: ' + nach[enId][0];
});
await check('hat sich der Vorgang unter dem Entwurf geändert, fällt er SICHTBAR weg (Meldung)', async () => {
  const f = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  await f.fill(plusTag(enV0));
  await page.locator(`.tb-r[data-id="${enId}"] .en-ok`).click();   // Schritt 1: gespeichert
  await page.waitForTimeout(300);
  const f2 = page.locator(`.tb-r[data-id="${enId}"] .c-start input`);
  await f2.fill(plusTag(plusTag(enV0)));
  await page.waitForTimeout(200);
  await undoOhneFeld();      // nimmt GENAU diesen Vorgang zurück
  await page.waitForTimeout(500);
  const offen = await page.locator('.tb-r.is-entwurf').count();
  const toast = await page.locator('#toast').textContent();
  const sichtbar = await page.locator('#toast').isVisible();
  return !offen && /Entwurf verworfen/.test(toast) && sichtbar ? true : `offen=${offen} toast=«${toast}»`;
});
await check('Panel: Start ändern = Entwurf (✓ ✗), ✗ verwirft, ✓ speichert EINEN Schritt', async () => {
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  await page.locator('.bz-lab-task .bz-lab-name').first().click();
  await page.waitForTimeout(300);
  const id = await page.evaluate(() => document.querySelector('.bz-lab-task.is-sel, .bz-lab.is-sel')?.dataset?.id || null);
  const s0 = await stand();
  const st = page.locator('.ins-termin input[type=datetime-local]').first();
  const v0 = await st.inputValue();
  await st.fill(plusTag(v0));
  await page.waitForTimeout(200);
  if (!(await page.locator('.ins-termin.is-entwurf').count())) return 'Panel nicht markiert';
  if (JSON.stringify(await stand()) !== JSON.stringify(s0)) return 'schon gespeichert';
  await page.screenshot({ path: join(here, 'shots', 'edit-entwurf-panel.png') });
  await page.locator('.ins-termin .en-no').click();
  if ((await st.inputValue()) !== v0 || await page.locator('.ins-termin.is-entwurf').count()) return '✗ verwarf nicht';
  await st.fill(plusTag(v0));
  await page.locator('.ins-termin .en-ok').click();
  await page.waitForTimeout(300);
  const s1 = await stand();
  if (JSON.stringify(s1) === JSON.stringify(s0)) return '✓ speicherte nicht';
  await undoOhneFeld();
  return JSON.stringify(await stand()) === JSON.stringify(s0) ? true : 'ein ⌘Z reichte nicht';
});
await check('Panel: ein Undo in der TABELLE (anderer Vorgang) wirft den offenen Panel-Entwurf nicht weg', async () => {
  const titel = () => page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(x)).project.name === 'Testprojekt Halle 7');
    return JSON.parse(localStorage.getItem(k)).tasks.map((t) => t.title);
  });
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(300);
  const t = page.locator('.tb-r:not(.is-parent) .c-title input').first();
  await t.fill('Panel-Undo-Test');
  await t.press('Tab');
  await page.waitForTimeout(1200);
  if (!(await titel()).includes('Panel-Undo-Test')) return 'Umbenennung nicht angekommen';
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  await page.locator('.bz-lab-task .bz-lab-name', { hasNotText: 'Panel-Undo-Test' }).nth(4).click();
  await page.waitForTimeout(300);
  const st = page.locator('.ins-termin input[type=datetime-local]').first();
  const v0 = await st.inputValue();
  await st.fill(plusTag(v0));
  await page.waitForTimeout(200);
  if (!(await page.locator('.ins-termin.is-entwurf').count())) return 'Panel-Entwurf nicht offen';
  await page.locator('#undo').dispatchEvent('click');   // Store-Undo ohne Fokuswechsel, Panel-Entwurf bleibt offen
  await page.waitForTimeout(1200);
  if ((await titel()).includes('Panel-Undo-Test')) return 'der Undo hat nicht gegriffen';
  const offen = await page.locator('.ins-termin.is-entwurf').count();
  const wert = await page.locator('.ins-termin input[type=datetime-local]').first().inputValue();
  if (!offen) return 'Panel-Entwurf ist weg';
  if (wert !== plusTag(v0)) return 'Entwurfswert ' + wert;
  await page.locator('.ins-termin .en-no').click();   // aufräumen
  return true;
});
await check('Panel: Klick aus den Feldern verwirft den Entwurf MIT Hinweis (✓ oder Enter übernimmt)', async () => {
  const st = page.locator('.ins-termin input[type=datetime-local]').first();
  const v0 = await st.inputValue();
  await st.fill(plusTag(v0));
  await page.waitForTimeout(200);
  await page.locator('.ins-title').click();
  await page.waitForTimeout(300);
  const hinweis = (await page.locator('#toast').textContent()) || '';
  if (await page.locator('.ins-termin.is-entwurf').count()) return 'Entwurf blieb offen';
  return /Entwurf verworfen — ✓ oder Enter übernimmt/.test(hinweis) && (await page.locator('#toast').isVisible()) ? true : 'Hinweis: «' + hinweis + '»';
});
await page.locator('[data-view="gantt"]').click();
await page.waitForTimeout(300);

console.log('\nGEWERKE UMSORTIEREN PER DRAG (Tabelle)');
await check('Gewerk ganz nach oben ziehen — Farbe bleibt, ⌘Z zurück', async () => {
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(400);
  const names = () => page.locator('.tb-group[data-gewerk] .tb-gname').allTextContents();
  const before = await names();
  if (before.length < 2) return 'zu wenige Gewerke: ' + before.length;
  const lastName = before[before.length - 1];
  const lastDot = page.locator('.tb-group[data-gewerk]').last().locator('.bz-dot');
  const colorBefore = await lastDot.evaluate((n) => getComputedStyle(n).backgroundColor);

  // Pointer-Sequenz direkt auslösen: Playwrights synthetische Maus erzeugt in
  // Firefox nicht zuverlässig Pointer-Events. Echte Browser tun das sehr wohl —
  // hier geht es nur darum, dieselben Handler deterministisch zu treffen.
  await page.evaluate(() => {
    const groups = [...document.querySelectorAll('.tb-group[data-gewerk]')];
    const handle = groups[groups.length - 1].querySelector('.tb-drag');
    const root = document.querySelector('.tb');
    const hb = handle.getBoundingClientRect();
    const fb = groups[0].getBoundingClientRect();
    const fire = (el, type, x, y) => el.dispatchEvent(new PointerEvent(type,
      { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: 'mouse', isPrimary: true }));
    fire(handle, 'pointerdown', hb.x + hb.width / 2, hb.y + hb.height / 2);
    fire(root, 'pointermove', fb.x + 30, fb.y + 3);   // knapp unter die Oberkante der ersten Zeile
    fire(root, 'pointerup', fb.x + 30, fb.y + 3);
  });
  await page.waitForTimeout(400);

  const after = await names();
  if (after[0] !== lastName) return `«${lastName}» sollte oben stehen, oben ist «${after[0]}»`;
  // Der Farbplatz (slot) darf NICHT mitwandern — Farbe gehört dem Gewerk.
  const colorAfter = await page.locator('.tb-group[data-gewerk]').first().locator('.bz-dot')
    .evaluate((n) => getComputedStyle(n).backgroundColor);
  if (colorAfter !== colorBefore) return `Farbe hat sich beim Sortieren geändert: ${colorBefore} → ${colorAfter}`;

  await undoOhneFeld();
  await page.waitForTimeout(400);
  const undone = await names();
  if (undone.join('|') !== before.join('|')) return '⌘Z hat die Reihenfolge nicht zurückgeholt';
  return true;
});

console.log('\nGLEICHE REIHENFOLGE (Gantt == Tabelle, nach Start)');
// Vorgänge eines Gewerks stehen in BEIDEN Ansichten nach Startzeit — aus einer
// Quelle (byStart). Vier echte Fehler sind hier früher durch die Prüfung
// gerutscht; diese vergleicht die tatsächliche Reihenfolge beider Ansichten.
const firstGroupOrder = {
  // Gantt: side-Labels sind eine flache Liste (Gruppe, Task, Task, Gruppe …).
  gantt: () => page.evaluate(() => {
    const labs = [...document.querySelectorAll('#bz .bz-side .bz-lab')];
    const out = []; let started = false;
    for (const l of labs) {
      if (l.dataset.gewerk != null) { if (started) break; started = true; continue; }
      if (started && l.dataset.task != null) out.push((l.querySelector('.bz-lab-name')?.textContent || '').trim());
    }
    return out;
  }),
  // Tabelle: Gruppenkopf, dann Vorgangszeilen bis zum nächsten Kopf.
  table: () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('#tb tbody tr')];
    const titles = []; const starts = []; let started = false;
    for (const r of rows) {
      if (r.classList.contains('tb-group')) { if (started) break; started = true; continue; }
      if (!started) continue;
      if (r.classList.contains('tb-empty')) break;
      if (r.classList.contains('tb-r')) {
        titles.push((r.querySelector('.c-title input')?.value || '').trim());
        starts.push(r.querySelector('.c-start input')?.value || '');
      }
    }
    return { titles, starts };
  }),
};
await check('Gantt- und Tabellen-Reihenfolge des ersten Gewerks sind identisch', async () => {
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(300);
  const g = await firstGroupOrder.gantt();
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(300);
  const { titles: t } = await firstGroupOrder.table();
  if (!g.length || !t.length) return `leere Reihenfolge (Gantt ${g.length}, Tabelle ${t.length})`;
  if (g.join('|') !== t.join('|')) return `verschieden:\n        Gantt:   ${g.join(' · ')}\n        Tabelle: ${t.join(' · ')}`;
  return true;
});
await check('Reihenfolge ist nach Startzeit sortiert (08:00 vor 08:05)', async () => {
  const { starts } = await firstGroupOrder.table();   // ISO-Strings sind lexikografisch sortierbar
  for (let i = 1; i < starts.length; i++) {
    if (starts[i] < starts[i - 1]) return `nicht aufsteigend: ${starts[i - 1]} vor ${starts[i]}`;
  }
  return true;
});

console.log('\nUNTERVORGÄNGE');
await page.locator('[data-view="tabelle"]').click();
await page.waitForTimeout(300);
const subParentId = await page.locator('#tb tr.tb-r').first().getAttribute('data-id');
await check('«+↳» legt einen eingerückten Untervorgang an; Eltern-Zeit ist schreibgeschützt', async () => {
  await page.locator(`#tb tr[data-id="${subParentId}"] .tb-subadd`).click();
  await page.waitForTimeout(400);
  if (await page.locator('#tb tr.tb-r.is-child').count() < 1) return 'kein Kind angelegt';
  if (await page.locator(`#tb tr[data-id="${subParentId}"] .tb-tog`).count() < 1) return 'Elternzeile ohne Klapp-Pfeil';
  if (!(await page.locator(`#tb tr[data-id="${subParentId}"] .c-start input`).isDisabled())) return 'Eltern-Start nicht schreibgeschützt';
  return true;
});
await page.screenshot({ path: join(here, 'shots', 'edit-8-sub-table.png') });
await check('Einklappen verbirgt die Untervorgänge, Ausklappen zeigt sie wieder', async () => {
  await page.locator(`#tb tr[data-id="${subParentId}"] .tb-tog`).click();
  await page.waitForTimeout(300);
  if (await page.locator('#tb tr.tb-r.is-child').count() !== 0) return 'eingeklappt, Kind noch sichtbar';
  await page.locator(`#tb tr[data-id="${subParentId}"] .tb-tog`).click();
  await page.waitForTimeout(300);
  return (await page.locator('#tb tr.tb-r.is-child').count()) >= 1 ? true : 'ausgeklappt, Kind fehlt';
});
await check('Eltern-Hülle deckt den Untervorgang (Start ≤ Kindstart)', async () => {
  const pStart = await page.locator(`#tb tr[data-id="${subParentId}"] .c-start input`).inputValue();
  const kStart = await page.locator('#tb tr.tb-r.is-child .c-start input').first().inputValue();
  return pStart <= kStart ? true : `Eltern-Start ${pStart} > Kindstart ${kStart}`;
});
// Datum des Elternvorgangs merken, um im Gantt gezielt dorthin zu navigieren.
const subDay = (await page.locator(`#tb tr[data-id="${subParentId}"] .c-start input`).inputValue()).slice(0, 10);
await check('Gantt zeigt den Elternvorgang als Sammelbalken mit eingerückter Unterzeile', async () => {
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  if (await page.locator('.bz-bar.is-summary').count() < 1) return 'kein Sammelbalken';
  if (await page.locator('.bz-side .bz-lab.is-child').count() < 1) return 'keine eingerückte Unterzeile';
  return true;
});
// Zum Tag des Elternvorgangs springen, damit der Sammelbalken im Bild ist —
// Screenshots ansehen, nicht nur Häkchen zählen (CLAUDE.md).
await page.locator('#tag-wahl').click();
await page.waitForTimeout(250);
{
  // Der Kalender bietet nur Tage an, an denen etwas steht — der Tag des
  // Elternvorgangs ist einer davon.
  const ziel = page.locator('.mn .mn-i').filter({ hasText: subDay.slice(8, 10) + '.' + subDay.slice(5, 7) + '.' });
  if (await ziel.count()) await ziel.first().click();
  else await page.keyboard.press('Escape');
}
await page.waitForTimeout(400);
await page.screenshot({ path: join(here, 'shots', 'edit-9-sub-gantt.png') });

console.log('\nEXPORT');
await check('Export lädt eine JSON-Datei herunter', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), projektMenue(page, 'export')]);
  const n = dl.suggestedFilename();
  // Die Prüfung danach beginnt mit offener Einrichten-Seite.
  await einrichten(page, 'projekt');
  return n.endsWith('.json') ? true : 'Dateiname: ' + n;
});

// ── Bedienkonzept: die Schiene ──────────────────────────────────────────────
// Der ganze Umbau von v0.12.0 hat EIN Versprechen: man sieht nur, was im
// aktiven Modus etwas bedeutet, und der andere Modus ist einen Klick weit.
// Diese vier Prüfungen halten genau das fest.
console.log('\nBEDIENKONZEPT (Schiene + Einrichten-Seite)');

await check('Einrichten schließen — der Plan steht unverändert dahinter', async () => {
  // Das Fenster ist vom Export-Test her noch offen.
  await page.screenshot({ path: join(here, 'shots', 'edit-10-einrichten.png') });
  const links = await page.locator('.bz-scroll').evaluate((n) => n.scrollLeft);
  await page.locator('#ein-zu').click();
  await page.waitForTimeout(400);
  if (!(await page.locator('#ein-seite').isHidden())) return 'die Seite bleibt offen';
  const danach = await page.locator('.bz-scroll').evaluate((n) => n.scrollLeft);
  return Math.abs(danach - links) < 2 ? true
    : 'der Ausschnitt ist um ' + Math.round(danach - links) + ' px gesprungen';
});

await check('im Bauzeitenplan steht nichts vom Showablauf', async () => {
  await page.locator('.rail-m:not(.rail-ein)').first().click();
  await page.waitForTimeout(700);
  if (await page.locator('#seg-abschnitt').isVisible()) return 'Setup/Show steht im Bauzeitenplan';
  if (await page.locator('#buehnen').isVisible()) return 'die Bühnen-Häkchen stehen im Bauzeitenplan';
  // …und die Zeitwerkzeuge, die hierher gehören, stehen sehr wohl da.
  return await page.locator('#zoom-stufe').isVisible() ? true : 'die Zoomstufe fehlt im Bauzeitenplan';
});

await check('die Zoomstufe ist ein App-Knopf mit Menü, auch per Tastatur', async () => {
  const tag = await page.locator('#zoom-stufe').evaluate((n) => n.tagName);
  if (tag === 'SELECT') return 'die Zoomstufe ist noch ein Browser-Klappmenü';
  await page.locator('#zoom-stufe').click();
  const n = await page.locator('.mn .mn-i').count();
  if (n !== 4) return n + ' Menüeinträge statt 4';
  await page.locator('.mn .mn-i', { hasText: 'Stunden' }).click();
  await page.waitForTimeout(300);
  if (!/Stunden/.test(await page.locator('#zoom-stufe').textContent())) return 'der Knopf zeigt die Stufe nicht';
  // Die Wahl muss die ACHSE ändern, nicht nur die Beschriftung des Knopfs:
  // gemessen als Pixel je Stunde an einem echten Balken (data-from/data-to in Minuten).
  const pxH = () => page.evaluate(() => {
    const b = [...document.querySelectorAll('.bz-bar[data-from][data-to]')].find((n) => n.offsetWidth > 0 && +n.dataset.to > +n.dataset.from);
    return b ? b.getBoundingClientRect().width / ((+b.dataset.to - +b.dataset.from) / 60) : 0;
  });
  const stdPx = await pxH();
  if (!(stdPx >= 60)) return 'Stunden gewählt, aber nur ' + Math.round(stdPx) + ' px je Stunde';
  const ticks = (await page.locator('.bz-axis .bz-t-minor').allTextContents()).map((t) => parseInt(t, 10)).filter(Number.isFinite);
  if (ticks.length < 5) return 'Stundenachse hat nur ' + ticks.length + ' Ticks';
  // Tastatur: Fokus, Enter öffnet, Escape schließt.
  await page.locator('#zoom-stufe').focus();
  await page.keyboard.press('Enter');
  if (await page.locator('.mn .mn-i').count() !== 4) return 'Enter öffnet das Menü nicht';
  await page.keyboard.press('Escape');
  if (await page.locator('.mn').count()) return 'Escape schließt das Menü nicht';
  await page.locator('#zoom-stufe').click();
  await page.locator('.mn .mn-i', { hasText: 'Wochen' }).click();
  await page.waitForTimeout(300);
  const wPx = await pxH();
  return wPx > 0 && wPx < 20 ? true : 'Wochen zeigt ' + Math.round(wPx) + ' px je Stunde';
});

await check('Drucken steht in der Kopfzeile, ein KLICK öffnet print.html mit dem Modus', async () => {
  const b = page.locator('#drucken');
  if (!(await b.isVisible())) return 'kein Drucken-Knopf im Bauzeitenplan';
  const klick = async () => {
    const neu = page.context().waitForEvent('page', { timeout: 5000 });
    await b.click();
    const pg = await neu;
    const url = pg.url();
    await pg.close();
    return url;
  };
  const u1 = await klick();
  if (!/print\.html/.test(u1) || /ansicht=/.test(u1)) return 'Bauzeitenplan: ' + u1;
  await page.locator('.rail-m:not(.rail-ein)').nth(1).click();
  await page.waitForTimeout(500);
  if (!(await b.isVisible())) return 'kein Drucken-Knopf im Showablauf';
  const u2 = await klick();
  await page.locator('.rail-m:not(.rail-ein)').first().click();
  await page.waitForTimeout(400);
  return /print\.html\?.*ansicht=(show|setup)/.test(u2) ? true : 'Showablauf: ' + u2;
});

await check('die Schiene hat genau drei Einträge — zwei Modi und das Zahnrad', async () => {
  // Sie trug in einem Zwischenstand auch die Tage. Bei einem Plan über zwei
  // Wochen waren das vierzehn Datumszeilen, die «Showablauf» und «Einrichten»
  // unter den Fensterrand schoben — im Screenshot gesehen, von keiner
  // Zusicherung bemerkt. Der Tag steht jetzt im Kalender-Knopf.
  const n = await page.locator('.rail-m').count();
  if (n !== 3) return n + ' Einträge in der Schiene statt 3';
  for (const sel of ['.rail-m:not(.rail-ein)', '#rail-ein']) {
    const drin = await page.locator(sel).last().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight + 1;
    });
    if (!drin) return sel + ' liegt außerhalb des Fensters';
  }
  return true;
});

await check('der Kalender bietet NUR Tage an, an denen etwas im Plan steht', async () => {
  const S = await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem(
      Object.keys(localStorage).find((k) => k.startsWith('bzp_p_'))) || '{}');
    const tage = new Set();
    for (const t of raw.tasks || []) {
      const a = new Date(t.start), b = new Date(t.end || t.start);
      for (const d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) {
        tage.add(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
          + '-' + String(d.getDate()).padStart(2, '0'));
      }
    }
    return { tage: [...tage].sort(), start: (raw.project || {}).start };
  });
  await page.locator('#tag-wahl').click();
  await page.waitForTimeout(300);
  const angeboten = await page.locator('.mn .mn-i').allTextContents();
  if (!angeboten.length) { await page.keyboard.press('Escape'); return 'gar kein Tag angeboten'; }
  if (angeboten.length !== S.tage.length) {
    await page.keyboard.press('Escape');
    return angeboten.length + ' angeboten, aber ' + S.tage.length + ' Tage haben Vorgänge';
  }
  // Und ein Klick bewegt die Achse wirklich, nicht nur die Beschriftung.
  const vorher = await page.locator('.bz-scroll').evaluate((n) => n.scrollLeft);
  await page.locator('.mn .mn-i').last().click();
  await page.waitForTimeout(600);
  const letzt = await page.locator('.bz-scroll').evaluate((n) => n.scrollLeft);
  await page.locator('#tag-wahl').click();
  await page.waitForTimeout(300);
  await page.locator('.mn .mn-i').first().click();
  await page.waitForTimeout(600);
  const erst = await page.locator('.bz-scroll').evaluate((n) => n.scrollLeft);
  if (erst === letzt) return 'erster und letzter Tag führen zur selben Position (' + erst + ')';
  return vorher !== undefined ? true : 'kein Ausgangswert';
});
await page.screenshot({ path: join(here, 'shots', 'edit-11-schiene.png') });

console.log('\nGESPERRTER SPEICHER');
await check('Gesperrter Speicher: keine Ausnahme, Ansicht-Umschalter wechselt', async () => {
  const c2 = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  const fehler = [];
  try {
    // Jeder Zugriff wirft (Privatmodus/gesperrt), vom ersten Aufruf an — auch Lesen. Einzige Ausnahme: das Token
    // (`bzp_auth`): ohne Anmeldung gäbe es keine App, und pb.js hält es bei gesperrtem Speicher ohnehin nur im Speicher.
    await c2.addInitScript(() => {
      const o = { g: Storage.prototype.getItem, s: Storage.prototype.setItem, r: Storage.prototype.removeItem };
      const sperre = (f) => function (k, ...a) { if (k === 'bzp_auth') return f.call(this, k, ...a); throw new DOMException('gesperrt', 'SecurityError'); };
      Storage.prototype.getItem = sperre(o.g); Storage.prototype.setItem = sperre(o.s); Storage.prototype.removeItem = sperre(o.r);
    });
    const p2 = await c2.newPage();
    p2.on('pageerror', (e) => fehler.push(e.message + ' @' + String(e.stack).split('\n').slice(0, 3).join(' < ')));
    await p2.goto(BASE + '/index.html?plan=leer');
    await p2.waitForTimeout(900);
    if (fehler.length) return 'pageerror beim Start: ' + fehler.slice(0, 3).join(' | ');
    await festivalMitDaten(p2, 'Ohne Speicher');
    await p2.waitForTimeout(900);
    if (fehler.length) return 'pageerror beim Anlegen: ' + fehler.slice(0, 3).join(' | ');
    await p2.locator('.rail-m', { hasText: 'Showablauf' }).click({ timeout: 5000 });
    await p2.waitForTimeout(400);
    const gedrueckt = await p2.locator('button[data-ansicht="show"]').getAttribute('aria-pressed');
    await p2.locator('.rail-m', { hasText: 'Bauzeitenplan' }).click({ timeout: 5000 });
    await p2.waitForTimeout(300);
    const zurueck = await p2.locator('button[data-ansicht="show"]').getAttribute('aria-pressed');
    if (fehler.length) return 'pageerror: ' + fehler.slice(0, 3).join(' | ');
    return gedrueckt === 'true' && zurueck === 'false' ? true : `Show danach ${gedrueckt}, nach Rückkehr ${zurueck}`;
  } finally { await c2.close(); }
});

// Entfallen seit Mehrbenutzer (Task 9): «VOLLER SPEICHER BEIM PROJEKTWECHSEL» und «NIE GESPEICHERTER PLAN BEIM WECHSEL»
// prüften die Rückfrage «Nicht gespeichert», wenn der localStorage den Plan nicht aufnahm. Der Plan lebt jetzt auf dem
// Server; localStorage hält nur noch Token und eine Kopie. Ein Fehlschlag der Kopie ist kein Datenverlust mehr, die
// Rückfrage gibt es nicht mehr (nur «Server lehnt ab», verify-pb-regeln/-mehrbenutzer). Ersatz: GESPERRTER SPEICHER.

console.log('\nLEERE ZUSTÄNDE');
await check('Leere Tabelle, Bedarf und Showablauf ohne Bühne bieten den passenden Knopf an', async () => {
  const c5 = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  try {
    const p5 = await c5.newPage();
    const fehler = [];
    p5.on('pageerror', (e) => fehler.push(e.message));
    await p5.goto(BASE + '/index.html?plan=leer');
    await p5.waitForTimeout(700);
    await p5.fill('.dlg-f:first-child input', 'Leerplan');
    await p5.locator('.dlg-t[data-k="leer"]').click();
    await p5.locator('.dlg-act .btn-p').click();
    await p5.waitForTimeout(700);
    await zumPlan(p5);    // «Neu» führt erst durch die Einrichten-Schritte
    // (a) Tabelle ohne Vorgänge: Knopf in der Leerzeile legt EINEN Vorgang an.
    await p5.locator('[data-view="tabelle"]').click();
    await p5.waitForTimeout(300);
    const kn = p5.locator('.tb-empty .tb-add');
    if ((await kn.count()) !== 1) return `(a) ${await kn.count()} Leerzeilen-Knöpfe statt genau 1`;
    await kn.click();
    await p5.waitForTimeout(300);
    const n = await p5.locator('.tb-r').count();
    if (n !== 1) return `(a) ${n} Zeilen statt 1`;
    if ((await p5.locator('.tb-empty .tb-add').count()) !== 0) return '(a) nach dem Anlegen noch Leerzeilen-Knöpfe';
    await p5.screenshot({ path: join(here, 'shots', 'edit-leer-tabelle.png') });
    // (b) Bedarf ohne Bezeichnungen: Knopf öffnet Einrichten auf «Personal & Maschinen».
    await p5.locator('[data-view="bedarf"]').click();
    await p5.waitForTimeout(300);
    // «Crew» entsteht mit dem Vorgang aus (a); Maschinen bleiben leer.
    await p5.locator('[data-bedarf="maschine"]').click();
    await p5.waitForTimeout(200);
    const bk = p5.locator('.bd-empty button');
    if (!(await bk.isVisible())) return '(b) kein Knopf im leeren Bedarf';
    await bk.click();
    await p5.waitForTimeout(300);
    if (!(await p5.locator('#ein-seite').isVisible())) return '(b) Einrichten nicht offen';
    if ((await p5.locator('[data-ein="res"]').getAttribute('aria-pressed')) !== 'true') return '(b) Reiter «Personal & Maschinen» nicht gewählt';
    await p5.locator('#ein-zu').click();
    // (c) Showablauf ohne Bühne: «+ Bühne» öffnet den Namenskasten.
    await p5.locator('[data-view="tabelle"]').click();
    await p5.locator('.rail-m:not(.rail-ein)').nth(1).click();
    await p5.waitForTimeout(400);
    const bu = p5.locator('.tb-empty .tb-add');
    if (!(await bu.count())) return '(c) kein Knopf ohne Bühne';
    if (!/Bühne/.test(await bu.first().textContent())) return '(c) Beschriftung: ' + await bu.first().textContent();
    await bu.first().click();
    await p5.waitForTimeout(300);
    if (!(await p5.locator('.tb-neuart').isVisible())) return '(c) Namenskasten fehlt';
    if (fehler.length) return 'pageerror: ' + fehler[0];
    return true;
  } finally { await c5.close(); }
});

await check('Leerer Bauzeitenplan: der GANTT (nicht die Tabelle) bietet EINEN Knopf an, und er legt einen Vorgang an', async () => {
  const c6 = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  try {
    const p6 = await c6.newPage();
    const fehler = [];
    p6.on('pageerror', (e) => fehler.push(e.message));
    await p6.goto(BASE + '/index.html?plan=leer');
    await p6.waitForTimeout(700);
    await p6.fill('.dlg-f:first-child input', 'Leerplan Gantt');
    await p6.locator('.dlg-t[data-k="leer"]').click();
    await p6.locator('.dlg-act .btn-p').click();
    await p6.waitForTimeout(700);
    await zumPlan(p6);
    if (!(await p6.locator('#bz').isVisible())) return 'Gantt nicht sichtbar (Tabelle offen?)';
    const kn = p6.locator('#bz .bz-leer button');
    if ((await kn.count()) !== 1 || !(await kn.isVisible())) return 'kein sichtbarer Leerknopf im Gantt';
    if (!/Vorgang/.test(await kn.textContent())) return 'Beschriftung: ' + await kn.textContent();
    await p6.screenshot({ path: join(here, 'shots', 'edit-gantt-leer.png') });
    await kn.click();
    await p6.waitForTimeout(500);
    const n = await p6.locator('#bz .bz-bar').count();
    if (n !== 1) return n + ' Balken nach dem Klick statt 1';
    if (await p6.locator('#bz .bz-leer').isVisible()) return 'Leerhinweis bleibt trotz Vorgang stehen';
    if (fehler.length) return 'pageerror: ' + fehler[0];
    return true;
  } finally { await c6.close(); }
});

console.log('\nTOUCH: VERKNÜPFEN-GRIFF NUR AM AUSGEWÄHLTEN BALKEN (Handy 390×844)');
{
  // Firefox kennt hasTouch/isMobile nicht — ohne sie greift `pointer: coarse`
  // nicht. Darum Chromium.
  const chromExe = chromiumExe();
  if (!chromExe) { skipped++; console.log('  – übersprungen: Chromium nicht installiert (npx playwright install chromium).'); }
  else {
    const cb = await chromium.launch({ executablePath: chromExe });
    const ct = await neuerKontext(cb, { timezoneId: ZONE, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pt = await ct.newPage();
    pt.on('pageerror', (e) => errors.push('JS: ' + e.message));
    try {
      await pt.goto(BASE + '/index.html?plan=leer');
      await pt.waitForTimeout(700);
      await festivalMitDaten(pt, 'Touch-Test', { loadIn: '2026-08-05T06:00' });
      await pt.waitForTimeout(900);
      await pt.locator('[data-view="gantt"]').tap();
      await pt.waitForTimeout(500);
      const sichtbar = () => pt.evaluate(() => [...document.querySelectorAll('.bz-link')]
        .filter((h) => getComputedStyle(h).opacity !== '0').map((h) => h.dataset.linkFrom));
      await check('Touch-Kontext ist grob (pointer: coarse)', async () =>
        (await pt.evaluate(() => matchMedia('(pointer: coarse)').matches)) ? true : 'pointer: coarse greift nicht');
      await check('vor der Auswahl ist kein Verknüpfen-Griff sichtbar', async () => {
        const v = await sichtbar();
        return v.length === 0 ? true : v.length + ' Griffe sichtbar';
      });
      await check('unsichtbare Griffe fangen auf Touch keine Fingertipps (Treffer am Kreis ist nicht der Griff)', async () => {
        const r = await pt.evaluate(() => {
          let geprueft = 0; const faenger = [];
          for (const h of document.querySelectorAll('.bz-link:not(.is-sel)')) {
            const b = h.getBoundingClientRect();
            const x = b.left + (h.classList.contains('bz-link-ms') ? 9 : 0) + 12, y = b.top;
            if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
            geprueft++;
            const hit = document.elementFromPoint(x, y);
            if (hit && hit.closest('.bz-link')) faenger.push(h.dataset.linkFrom);
          }
          return { geprueft, faenger };
        });
        if (r.geprueft < 1) return 'Voraussetzung: nur ' + r.geprueft + ' Griffe im Bild geprüft';
        return r.faenger.length === 0 ? true : r.faenger.length + ' unsichtbare Griffe fangen Tipps';
      });
      await check('Antippen von «Podest» zeigt genau EINEN Griff, den von «Podest»', async () => {
        const bar = pt.locator('.bz-bar', { hasText: 'Podest' }).first();
        await bar.scrollIntoViewIfNeeded();
        const id = await bar.evaluate((n) => n.dataset.task);
        await bar.tap();
        await pt.waitForTimeout(400);
        const v = await sichtbar();
        return v.length === 1 && v[0] === id ? true : `sichtbar: [${v}], erwartet [${id}]`;
      });
      await check('Beschriftung eines Balkens wird von keinem sichtbaren Griff überdeckt', async () => {
        const r = await pt.evaluate(() => {
          // Sichtbar = weder visibility:hidden noch opacity:0 (so wie es der Finger sieht).
          const sich = [...document.querySelectorAll('.bz-link')].filter((h) => {
            const c = getComputedStyle(h);
            return c.visibility !== 'hidden' && c.opacity !== '0';
          });
          // Der Kreis ist das ::after: Box aus seinen echten berechneten Werten
          // (left, top, Größe + Polster, translate), nicht aus einer festen Annahme.
          const kreise = sich.map((h) => {
            const b = h.getBoundingClientRect();
            const a = getComputedStyle(h, '::after');
            const m = new DOMMatrix(a.transform === 'none' ? undefined : a.transform);
            const pad = parseFloat(a.paddingLeft) || 0;
            const w = parseFloat(a.width) + 2 * pad, hh = parseFloat(a.height) + 2 * pad;
            const l = b.left + parseFloat(a.left) + m.e, t = b.top + parseFloat(a.top) + m.f;
            return { l, r: l + w, t, b: t + hh, id: h.dataset.linkFrom };
          });
          const out = [];
          let beschriftungen = 0;
          for (const t of document.querySelectorAll('.bz-bar-t')) {
            const q = t.getBoundingClientRect();
            if (!q.width || !q.height) continue;
            beschriftungen++;
            const bar = t.closest('[data-task]');
            for (const k of kreise) {
              if (bar && bar.dataset.task === k.id) continue; // der eigene Griff liegt neben dem Balken
              if (q.left < k.r && q.right > k.l && q.top < k.b && q.bottom > k.t) out.push(t.textContent.trim());
            }
          }
          return { out, griffe: kreise.length, beschriftungen };
        });
        if (r.griffe !== 1) return 'Voraussetzung: ' + r.griffe + ' sichtbare Griffe statt 1';
        if (r.beschriftungen < 2) return 'Voraussetzung: keine Beschriftungen zum Vergleich';
        return r.out.length === 0 ? true : 'überdeckt: ' + r.out.join(', ');
      });
      await pt.screenshot({ path: join(here, 'shots', 'touch-griff.png') });
      await check('Panel schließen hebt die Auswahl auf — kein Griff mehr sichtbar', async () => {
        // Auf dem Handy ragt das Panel über den Rand (× liegt nahe am Bildrand) — der
        // Schließen-Klick ist hier nicht der Prüfgegenstand.
        await pt.locator('.ins-x').evaluate((n) => n.click());
        await pt.waitForTimeout(400);
        const v = await sichtbar();
        return v.length === 0 ? true : 'noch sichtbar: ' + v;
      });
      await check('Antippen eines anderen Balkens: wieder genau EIN Griff, der des angetippten', async () => {
        // Echter Fingertipp auf einen Balken, der nicht vom Kopf verdeckt ist.
        const ziel = await pt.evaluate(() => {
          for (const b of document.querySelectorAll('.bz-bar')) {
            const r = b.getBoundingClientRect();
            const x = r.left + Math.min(r.width / 2, 20), y = r.top + r.height / 2;
            if (x < 0 || y < 120 || x > innerWidth || y > innerHeight - 4) continue;
            const hit = document.elementFromPoint(x, y);
            if (hit && b.contains(hit)) return { x, y, id: b.dataset.task };
          }
          return null;
        });
        if (!ziel) return 'kein antippbarer Balken im Bild';
        await pt.touchscreen.tap(ziel.x, ziel.y);
        await pt.waitForTimeout(400);
        const v = await sichtbar();
        return v.length === 1 && v[0] === ziel.id ? true : `sichtbar: [${v}], erwartet [${ziel.id}]`;
      });
      await check('Hybridgerät: Tastaturfokus auf einem nicht gewählten Balken zeigt dessen Griff, Blur versteckt ihn wieder', async () => {
        const sel = await pt.evaluate(() => document.querySelector('.bz-link.is-sel')?.dataset.linkFrom);
        if (!sel) return 'Voraussetzung: kein gewählter Balken';
        await pt.evaluate((id) => document.querySelector('.bz-bar[data-task="' + id + '"]').focus(), sel);
        let ziel = null;
        for (let i = 0; i < 10 && !ziel; i++) {
          await pt.keyboard.press('Tab');
          ziel = await pt.evaluate((id) => {
            const a = document.activeElement;
            return a && a.matches('.bz-bar[data-task]') && a.dataset.task !== id ? a.dataset.task : null;
          }, sel);
        }
        if (!ziel) return 'Tab erreicht in 10 Versuchen keinen zweiten Balken';
        const zustand = () => pt.evaluate((id) => {
          const h = document.querySelector('.bz-link[data-link-from="' + id + '"]');
          return { on: h.classList.contains('is-on'), sel: h.classList.contains('is-sel'), vis: getComputedStyle(h).visibility };
        }, ziel);
        const a = await zustand();
        if (a.sel) return 'Voraussetzung: Fokusbalken ist gewählt';
        if (!a.on || a.vis !== 'visible') return `visibility ${a.vis} trotz Fokus (is-on: ${a.on})`;
        await pt.evaluate(() => document.activeElement.blur());
        await pt.waitForTimeout(200);
        const b = await zustand();
        return b.vis === 'hidden' && !b.on ? true : `nach Blur: visibility ${b.vis}, is-on ${b.on}`;
      });
    } finally { await cb.close(); }
  }
}

console.log('\nBALKEN ZIEHEN (Verschieben, Ende, Escape, Klick, Griffe, Tastatur)');
{
  const cz = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  const pz = await cz.newPage();
  pz.on('pageerror', (e) => errors.push('JS: ' + e.message));
  try {
    await pz.goto(BASE + '/index.html?plan=leer');
    await pz.waitForTimeout(700);
    await festivalMitDaten(pz, 'Zieh-Test', { loadIn: '2026-08-05T06:00' });
    await pz.waitForTimeout(900);
    // Plan präparieren: ein Sammelvorgang (Elternvorgang mit einem Kind).
    const prep = await planErsetzen(cz, pz, (plan) => {
      const flach = plan.tasks.filter((t) => !t.milestone);
      let elter = null, kind = null;
      for (const g of plan.gewerke) {
        const l = flach.filter((t) => t.gewerk === g.id);
        if (l.length >= 2) { elter = l[0]; kind = l[1]; break; }
      }
      kind.parent = elter.id;
      elter.start = kind.start; elter.end = kind.end;
      const andere = plan.tasks.filter((t) => !t.milestone && t.id !== elter.id && t.id !== kind.id && !t.parent);
      // Ein einlaufender Pfeil legt eine breite Trefferspur über den Balkenanfang:
      // der linke Griff braucht einen Balken ohne Vorgänger.
      const ohneVor = andere.filter((t) => !plan.deps.some((d) => d.to === t.id));
      return { elter: elter.id, kind: kind.id,
        ms: (plan.tasks.find((t) => t.milestone) || {}).id, frei: andere.map((t) => t.id), mitDep: andere.filter((t) => plan.deps.some((d) => d.from === t.id || d.to === t.id)).map((t) => t.id), ohneVor: ohneVor.map((t) => t.id) };
    });
    await pz.waitForTimeout(1100);
    const zeit = async (id) => {
      await pz.waitForTimeout(1100);   // Auto-Save
      return pz.evaluate((id) => {
        const k = localStorage.getItem('bzp_active');
        const t = JSON.parse(localStorage.getItem('bzp_p_' + k)).tasks.find((x) => x.id === id);
        return { s: new Date(t.start).getTime() / 60000, e: new Date(t.end).getTime() / 60000 };
      }, id);
    };
    // Einen Balken suchen, dessen beide Kanten im Bild stehen, und seine Lage melden.
    const balken = async (ids) => pz.evaluate(async (ids) => {
      const L = Math.ceil(document.querySelector('.bz-side').getBoundingClientRect().right) + 30;
      for (const id of ids) {
        const n = document.querySelector(`.bz-bar[data-task="${id}"]`);
        if (!n) continue;
        n.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((r) => requestAnimationFrame(r));
        const r = n.getBoundingClientRect();
        if (r.width >= 110 && r.left > L && r.right < innerWidth - 420 && r.top > 140 && r.bottom < innerHeight - 100)
          return { id, l: r.left, r: r.right, y: r.top + r.height / 2, h: r.height };
      }
      return null;
    }, ids);
    const ziehe = async (b, vonX, dx, { halten = false, loslassen = true } = {}) => {
      await pz.mouse.move(vonX, b.y);
      await pz.mouse.down();
      await pz.mouse.move(vonX + Math.sign(dx) * 6, b.y, { steps: 2 });
      await pz.mouse.move(vonX + dx, b.y, { steps: 6 });
      await pz.waitForTimeout(150);
      if (loslassen) await pz.mouse.up();
    };

    let b1 = await balken(prep.frei);
    let alt = null;
    await check('Verschieben: Start und Ende wandern um denselben Betrag, die Dauer bleibt', async () => {
      if (!b1) return 'kein Balken mit beiden Kanten im Bild';
      alt = await zeit(b1.id);
      const mitte = (b1.l + b1.r) / 2;
      await ziehe(b1, mitte, 60, { loslassen: false });
      const hint = await pz.locator('.bz-tip-zug').count();
      const text = hint ? await pz.locator('.bz-tip-zug').first().textContent() : '';
      await pz.screenshot({ path: join(here, 'shots', 'edit-ziehen-hinweis.png') });
      // Der Verknüpfen-Griff bliebe sonst am ALTEN Ende stehen und griffbereit.
      const griffe = await pz.evaluate(() => [...document.querySelectorAll('.bz-link')]
        .filter((h) => getComputedStyle(h).pointerEvents !== 'none' || getComputedStyle(h).opacity !== '0').length);
      await pz.mouse.up();
      if (griffe) return griffe + ' Verknüpfen-Griffe bleiben beim Ziehen sichtbar/treffbar';
      if (!hint || !/Start/.test(text) || !/Ende/.test(text) || !/Dauer/.test(text)) return 'kein Hinweis beim Ziehen: «' + text + '»';
      const neu = await zeit(b1.id);
      if (neu.s <= alt.s) return 'Start nicht später: ' + alt.s + ' → ' + neu.s;
      if (neu.e - neu.s !== alt.e - alt.s) return 'Dauer verändert: ' + (alt.e - alt.s) + ' → ' + (neu.e - neu.s);
      return true;
    });
    await check('ein ⌘Z macht den ganzen Zug rückgängig', async () => {
      if (!alt) return 'kein Ausgangswert';
      await pz.keyboard.press('Meta+z');
      const z = await zeit(b1.id);
      return z.s === alt.s && z.e === alt.e ? true : `Start ${alt.s} → ${z.s}, Ende ${alt.e} → ${z.e}`;
    });
    await check('rechten Griff ziehen: nur das Ende wandert', async () => {
      b1 = await balken(prep.frei);
      if (!b1) return 'kein Balken im Bild';
      const a = await zeit(b1.id);
      // Dreh- und Angelpunkt: 10 px vor dem Ende trifft der Zeiger den Dauer-Griff,
      // nicht den Verknüpfen-Griff.
      const wer = await pz.evaluate(([x, y]) => String(document.elementFromPoint(x, y).getAttribute('class')), [b1.r - 10, b1.y]);
      if (!/bz-grip-r/.test(wer)) return 'bei Ende-10px liegt «' + wer + '» statt des Dauer-Griffs';
      await ziehe(b1, b1.r - 10, 50);
      const n = await zeit(b1.id);
      if (n.s !== a.s) return 'Start hat sich bewegt';
      return n.e > a.e ? true : 'Ende nicht später: ' + a.e + ' → ' + n.e;
    });
    await check('linken Griff ziehen: nur der Start wandert', async () => {
      b1 = await balken(prep.ohneVor);
      const a = await zeit(b1.id);
      console.log('   DBG', JSON.stringify(b1), JSON.stringify(await pz.evaluate(([x,y]) => [2,8,14,20].map((dx) => String(document.elementFromPoint(x + dx, y).getAttribute('class'))), [b1.l, b1.y])));
      await ziehe(b1, b1.l + 8, 30);
      const n = await zeit(b1.id);
      if (n.e !== a.e) return 'Ende hat sich bewegt';
      return n.s > a.s ? true : 'Start nicht später: ' + a.s + ' → ' + n.s;
    });
    await check('Escape beim Ziehen: nichts geschrieben, der Balken steht wieder da', async () => {
      b1 = await balken(prep.frei);
      const a = await zeit(b1.id);
      await ziehe(b1, (b1.l + b1.r) / 2, 80, { loslassen: false });
      await pz.keyboard.press('Escape');
      await pz.mouse.up();
      await pz.waitForTimeout(200);
      const n = await zeit(b1.id);
      const links = await pz.locator(`.bz-bar[data-task="${b1.id}"]`).evaluate((e) => e.getBoundingClientRect().left);
      if (n.s !== a.s || n.e !== a.e) return 'trotz Escape gespeichert';
      if (await pz.locator('.bz-tip-zug').count()) return 'Hinweis bleibt stehen';
      return Math.abs(links - b1.l) < 2 ? true : `Balken steht ${Math.round(links - b1.l)} px daneben`;
    });
    await check('Klick bleibt Auswahl: Panel geht auf, nichts verschoben (auch bei 2 px Wackeln)', async () => {
      b1 = await balken(prep.frei);
      const a = await zeit(b1.id);
      const mx = (b1.l + b1.r) / 2;
      await pz.mouse.move(mx, b1.y);
      await pz.mouse.down();
      await pz.mouse.move(mx + 2, b1.y);
      await pz.mouse.up();
      await pz.waitForTimeout(300);
      const n = await zeit(b1.id);
      if (n.s !== a.s || n.e !== a.e) return 'ein Klick hat den Balken verschoben';
      const sel = await pz.locator(`.bz-bar[data-task="${b1.id}"].is-sel`).count();
      return sel === 1 ? true : 'Balken nicht ausgewählt';
    });
    await check('Sammelvorgang trägt keine Griffe und lässt sich nicht ziehen', async () => {
      const griffe = await pz.locator(`.bz-bar[data-task="${prep.elter}"] .bz-grip`).count();
      if (griffe) return griffe + ' Griffe am Sammelbalken';
      const a = await zeit(prep.elter);
      const r = await pz.locator(`.bz-bar[data-task="${prep.elter}"]`).evaluate(async (n) => {
        n.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((q) => requestAnimationFrame(q));
        const b = n.getBoundingClientRect();
        return { x: Math.max(b.left, 420) + 20, y: b.top + b.height / 2 };
      });
      await pz.mouse.move(r.x, r.y);
      await pz.mouse.down();
      await pz.mouse.move(r.x + 60, r.y, { steps: 5 });
      const hint = await pz.locator('.bz-tip-zug').count();
      await pz.mouse.up();
      const n = await zeit(prep.elter);
      return !hint && n.s === a.s && n.e === a.e ? true : 'Sammelbalken wurde gezogen';
    });
    await check('Meilenstein: keine Dauer-Griffe, aber verschiebbar', async () => {
      if (!prep.ms) return 'kein Meilenstein im Plan';
      const g = await pz.locator(`.bz-ms[data-task="${prep.ms}"] .bz-grip`).count();
      if (g) return 'Meilenstein trägt Griffe';
      // Die Raute selbst ist das Ziel; der Verknüpfen-Griff sitzt rechts daneben.
      const p = await pz.locator(`.bz-ms[data-task="${prep.ms}"]`).evaluate(async (n) => {
        n.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((q) => requestAnimationFrame(q));
        const d = n.querySelector('.bz-ms-d').getBoundingClientRect();
        const x = d.left + d.width / 2, y = d.top + d.height / 2;
        const mitte = document.elementFromPoint(x, y);
        const rechts = document.elementFromPoint(x + 21, y);
        return { x, y, mitte: String(mitte && mitte.getAttribute('class')), rechts: String(rechts && rechts.getAttribute('class')) };
      });
      if (!/bz-ms/.test(p.mitte)) return 'auf der Raute liegt «' + p.mitte + '»';
      if (!/bz-link/.test(p.rechts)) return 'der Verknüpfen-Griff ist neben der Raute nicht erreichbar («' + p.rechts + '»)';
      const a = await zeit(prep.ms);
      await pz.mouse.move(p.x, p.y);
      await pz.mouse.down();
      await pz.mouse.move(p.x + 70, p.y, { steps: 6 });
      await pz.mouse.up();
      const n = await zeit(prep.ms);
      if (n.s !== n.e) return 'Meilenstein hat jetzt eine Dauer';
      return n.s > a.s ? true : 'Meilenstein nicht verschoben';
    });
    await check('hängender Zug (pointerup ging verloren): ein neues Drücken räumt ihn ab, der nächste Zug geht', async () => {
      b1 = await balken(prep.frei);
      const a = await zeit(b1.id);
      // Zeigerereignisse selbst zustellen: Drücken + Bewegen, aber KEIN pointerup.
      await pz.evaluate(([id, x, y]) => {
        const n = document.querySelector(`.bz-bar[data-task="${id}"]`);
        const ev = (t, el, dx, buttons) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true,
          pointerId: 5, pointerType: 'mouse', isPrimary: true, clientX: x + dx, clientY: y, button: 0, buttons }));
        ev('pointerdown', n, 0, 1);
        ev('pointermove', n, 40, 1);
      }, [b1.id, (b1.l + b1.r) / 2, b1.y]);
      if (!(await pz.locator('.bz-tip-zug').count())) return 'Testaufbau: der Zug wurde nicht aktiv';
      // Neues Drücken ohne gedrückte Taste (buttons 0) auf freier Fläche: der alte Zug muss weg.
      await pz.evaluate(() => document.querySelector('.bz-rows').dispatchEvent(new PointerEvent('pointerdown',
        { bubbles: true, pointerId: 5, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0 })));
      if (await pz.locator('.bz-tip-zug').count()) return 'der hängende Zug lebt weiter';
      const mitte = await zeit(b1.id);
      if (mitte.s !== a.s) return 'der abgeräumte Zug hat geschrieben';
      await ziehe(b1, (b1.l + b1.r) / 2, 60);
      const n = await zeit(b1.id);
      return n.s > a.s ? true : 'der nächste Zug verschiebt nichts mehr';
    });
    await check('Maus ohne gedrückte Taste (pointerup verloren): der Balken folgt dem Schweben nicht und speichert nichts', async () => {
      b1 = await balken(prep.frei);
      const a = await zeit(b1.id);
      const ev = (t, dx, buttons) => pz.evaluate(([id, x, y, t, dx, buttons]) => {
        const n = document.querySelector(`.bz-bar[data-task="${id}"]`);
        n.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 6, pointerType: 'mouse',
          isPrimary: true, clientX: x + dx, clientY: y, button: 0, buttons }));
      }, [b1.id, (b1.l + b1.r) / 2, b1.y, t, dx, buttons]);
      await ev('pointerdown', 0, 1);
      await ev('pointermove', 40, 1);
      if (!(await pz.locator('.bz-tip-zug').count())) return 'Testaufbau: der Zug wurde nicht aktiv';
      await ev('pointermove', 80, 0);          // Taste längst losgelassen, nur noch Schweben
      if (await pz.locator('.bz-tip-zug').count()) return 'der Balken folgt dem Schweben weiter';
      if (await pz.locator('.bz').evaluate((n) => n.hasAttribute('data-dragging'))) return 'data-dragging bleibt stehen';
      await ev('pointerup', 80, 0);
      const n = await zeit(b1.id);
      return n.s === a.s && n.e === a.e ? true : 'beim Loslassen wurde gespeichert';
    });
    await check('Panelfeld geändert und sofort einen Balken gegriffen: die Vorschau folgt, das Ergebnis wird gespeichert', async () => {
      b1 = await balken(prep.frei);
      const a = await zeit(b1.id);
      // Auswahl auf einen anderen Vorgang, dann ein Panelfeld tippen OHNE Verlassen: der change feuert
      // erst beim Greifen des Balkens und baut den Gantt neu auf.
      const andere = prep.frei.find((i) => i !== b1.id);
      await pz.locator(`.bz-bar[data-task="${andere}"]`).evaluate((n) => n.click());
      const feld = pz.locator('#ins input[type="text"], #ins textarea').first();
      await feld.fill('Geändert beim Ziehen');
      b1 = await balken(prep.frei.filter((i) => i !== andere));
      if (!b1) return 'kein Balken im Bild';
      const mitte = (b1.l + b1.r) / 2;
      await pz.mouse.move(mitte, b1.y);
      await pz.mouse.down();
      await pz.mouse.move(mitte + 8, b1.y, { steps: 2 });
      await pz.mouse.move(mitte + 70, b1.y, { steps: 6 });
      await pz.waitForTimeout(150);
      const links = await pz.locator(`.bz-bar[data-task="${b1.id}"]`).evaluate((n) => n.getBoundingClientRect().left);
      await pz.mouse.up();
      const n = await zeit(b1.id);
      if (links < b1.l + 40) return `die Vorschau am neuen Balken fehlt (links ${Math.round(links - b1.l)} px)`;
      return n.s > a.s ? true : 'nichts gespeichert';
    });
    await check('Pfeile folgen der Vorschau, solange gezogen wird', async () => {
      const ids = prep.mitDep;
      b1 = await balken(ids);
      if (!b1) return 'kein Balken mit Verknüpfung im Bild';
      const pfade = () => pz.evaluate(() => [...document.querySelectorAll('path.bz-dep')].map((p) => p.getAttribute('d')).join('|'));
      const vor = await pfade();
      const mitte = (b1.l + b1.r) / 2;
      await pz.mouse.move(mitte, b1.y);
      await pz.mouse.down();
      await pz.mouse.move(mitte + 8, b1.y, { steps: 2 });
      await pz.mouse.move(mitte + 90, b1.y, { steps: 6 });
      await pz.waitForTimeout(250);
      const mid = await pfade();
      await pz.keyboard.press('Escape');
      await pz.mouse.up();
      await pz.waitForTimeout(200);
      const nach = await pfade();
      if (mid === vor) return 'die Pfeile blieben beim Ziehen stehen';
      return nach === vor ? true : 'nach Escape stehen die Pfeile nicht wieder am Anfang';
    });
    await check('Alt+← mit ausgewähltem Sammelvorgang verlässt die App nicht (kein Browser-«Zurück»)', async () => {
      await pz.locator(`.bz-bar[data-task="${prep.elter}"]`).focus();
      await pz.keyboard.press('Enter');                       // Sammelvorgang auswählen
      // Der Browser selbst navigiert beim Testlauf nicht zuverlässig — geprüft wird, ob die App
      // das Ereignis für sich beansprucht (defaultPrevented): sonst ginge Alt+← als «Zurück» durch.
      const frei = await pz.locator(`.bz-bar[data-task="${prep.elter}"]`).evaluate((n) =>
        n.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true })));
      return frei === false ? true : 'Alt+← wurde nicht abgefangen: der Browser ginge zurück';
    });
    await check('Alt+→ bei Fokus auf einem ANDEREN Balken als dem ausgewählten verschiebt nichts', async () => {
      const ids = prep.frei;
      const A = ids[0], B = ids[1];
      await pz.locator(`.bz-bar[data-task="${A}"]`).focus();
      await pz.keyboard.press('Enter');                        // A auswählen
      const a0 = await zeit(A), b0 = await zeit(B);
      await pz.locator(`.bz-bar[data-task="${B}"]`).focus();   // Fokus woanders, Auswahl bleibt
      await pz.keyboard.press('Alt+ArrowRight');
      const a1 = await zeit(A), b1z = await zeit(B);
      return a1.s === a0.s && b1z.s === b0.s ? true : 'es bewegte sich ein Balken, den man nicht im Fokus hatte';
    });
    await check('Alt+→ verschiebt, Alt+Shift+→ verlängert, jeder Druck ein ⌘Z; ←/→ ohne Alt blättert', async () => {
      b1 = await balken(prep.frei);
      await pz.locator(`.bz-bar[data-task="${b1.id}"]`).focus();
      await pz.keyboard.press('Enter');
      const a = await zeit(b1.id);
      await pz.keyboard.press('Alt+ArrowRight');
      const m = await zeit(b1.id);
      if (m.s <= a.s || m.e - m.s !== a.e - a.s) return 'Alt+→ hat nicht verschoben: ' + JSON.stringify([a, m]);
      await pz.keyboard.press('Alt+Shift+ArrowRight');
      const v = await zeit(b1.id);
      if (v.s !== m.s || v.e <= m.e) return 'Alt+Shift+→ hat das Ende nicht verlängert';
      await pz.keyboard.press('Meta+z');
      const z = await zeit(b1.id);
      if (z.s !== m.s || z.e !== m.e) return 'ein ⌘Z machte nicht genau den letzten Tastendruck rückgängig';
      const sl = await pz.locator('.bz-scroll').evaluate((e) => e.scrollLeft);
      await pz.locator(`.bz-bar[data-task="${b1.id}"]`).focus();
      await pz.keyboard.press('ArrowRight');
      const sl2 = await pz.locator('.bz-scroll').evaluate((e) => e.scrollLeft);
      return sl2 > sl ? true : 'ArrowRight ohne Alt blättert nicht mehr';
    });
  } finally { await cz.close(); }
}

console.log('\nENTWURF: DER STORE LEHNT ✓ AB (echte Tabelle, Store absichtlich widerspenstig)');
{
  // Ein echter Ablehnungsfall ist in der Oberfläche kaum herzustellen: jede
  // Änderung am Vorgang baut die Tabelle vorher neu auf und verwirft den
  // Entwurf sichtbar. Deshalb bekommt DIESE Seite einen Store, dessen moveTask
  // auf Zuruf («window.__lehneAb») ablehnt — alles andere ist die echte App.
  // Ohne Service Worker: dessen Abruf läuft an page.route vorbei, der Patch griffe nicht.
  const cr = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 }, serviceWorkers: 'block' });
  await cr.route('**/js/store.js*', async (route) => {
    const src = readFileSync(join(root, 'js/store.js'), 'utf8')
      .replace('\n  moveTask(state, cmd) {', "\n  moveTask(state, cmd) {\n    if (globalThis.__lehneAb) return 'Test: Die Zeiten ergeben sich aus den Untervorgängen.';");
    // «removeTask(state, cmd) {» enthält «moveTask(state, cmd) {» — deshalb mit Zeilenanfang suchen.
    if (!src.includes('__lehneAb')) throw new Error('Store-Patch greift nicht');
    // Marker IN der Seite: beweist, dass der Browser die gepatchte Fassung geladen hat.
    await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: 'globalThis.__storePatch = true;\n' + src });
  });
  const pr = await cr.newPage();
  const fehlerR = [];
  pr.on('pageerror', (e) => fehlerR.push(e.message));
  await pr.goto(BASE + '/index.html?plan=leer');
  await pr.waitForTimeout(700);
  await check('Store-Patch greift in der Seite (sonst wäre jede Ablehnungsprüfung hohl)', async () =>
    (await pr.evaluate(() => globalThis.__storePatch === true)) ? true : 'die Seite lief mit dem ungepatchten Store');
  await festivalMitDaten(pr, 'Ablehnung', { venue: 'Halle' });
  await pr.waitForTimeout(800);
  await pr.locator('[data-view="tabelle"]').click();
  await pr.waitForTimeout(500);
  const rid = await pr.evaluate(() => document.querySelector('.tb-r:not(.is-parent):not(.is-child)').dataset.id);
  const zeile = pr.locator(`.tb-r[data-id="${rid}"]`);
  const v0 = await zeile.locator('.c-start input').inputValue();
  const speicher = () => pr.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(x)).project.name === 'Ablehnung');
    return JSON.stringify(JSON.parse(localStorage.getItem(k)).tasks.map((t) => [t.id, t.start, t.end]));
  });
  const zaehle = () => pr.evaluate(() => ({ entwurf: document.querySelectorAll('.tb-r.is-entwurf').length, grund: document.querySelectorAll('.tb-entwurf-grund').length }));
  const unrelated = async () => {   // eine fremde Änderung samt Undo → zwei Neuaufbauten
    const t = pr.locator(`.tb-r:not([data-id="${rid}"]) .c-title input`).first();
    await t.fill('Fremdänderung'); await t.press('Tab');
    await pr.waitForTimeout(300);
    await undoOhneFeld(pr);
    await pr.waitForTimeout(400);
  };
  for (const weg of ['✓', 'Enter']) {
    await check(`Ablehnung per ${weg}: Entwurf bleibt markiert mit dem Grund, ✓ gesperrt, nichts gespeichert`, async () => {
      const s0 = await speicher();
      await pr.evaluate(() => { globalThis.__lehneAb = true; });
      if (weg === '✓') {
        await zeile.locator('.c-start input').fill(plusTag(v0));
        await pr.waitForTimeout(150);
        await zeile.locator('.en-ok').click();
      } else {
        const d = zeile.locator('.tb-dur');
        await d.fill('7h');
        await d.press('Enter');
      }
      await pr.waitForTimeout(500);
      const z = await zaehle();
      if (z.entwurf !== 1) return z.entwurf + ' markierte Zeilen';
      const grund = (await pr.locator('.tb-entwurf-grund td').first().textContent()) || '';
      if (!/Untervorgängen/.test(grund)) return 'Grund fehlt: «' + grund + '»';
      if (!(await zeile.locator('.en-ok').isDisabled())) return '✓ nicht gesperrt';
      return (await speicher()) === s0 ? true : 'gespeichert';
    });
    await check(`… ✗ räumt auf, und ein späterer fremder Neuaufbau bringt den Entwurf NICHT zurück (${weg})`, async () => {
      await zeile.locator('.en-no').click();
      await pr.evaluate(() => { globalThis.__lehneAb = false; });
      await pr.waitForTimeout(200);
      let z = await zaehle();
      if (z.entwurf || z.grund) return 'nach ✗ noch da: ' + JSON.stringify(z);
      if ((await zeile.locator('.c-start input').inputValue()) !== v0) return 'Feld zeigt nicht den gespeicherten Wert';
      await unrelated();
      z = await zaehle();
      return !z.entwurf && !z.grund ? true : 'Entwurf taucht wieder auf: ' + JSON.stringify(z);
    });
  }
  await check('Entwurf in einer Zeile, die danach nicht mehr gerendert wird (Anlegen rückgängig), fällt SICHTBAR weg', async () => {
    const ids0 = await pr.locator('.tb-r').evaluateAll((l) => l.map((r) => r.dataset.id));
    await pr.locator('.tb-add').first().click();
    await pr.waitForTimeout(500);
    const neu = (await pr.locator('.tb-r').evaluateAll((l) => l.map((r) => r.dataset.id))).find((i) => !ids0.includes(i));
    if (!neu) return 'keine neue Zeile';
    const f = pr.locator(`.tb-r[data-id="${neu}"] .c-start input`);
    await f.fill(plusTag(await f.inputValue()));
    await pr.waitForTimeout(200);
    if (!(await pr.locator(`.tb-r[data-id="${neu}"].is-entwurf`).count())) return 'Entwurf nicht offen';
    await undoOhneFeld(pr);      // nimmt das Anlegen zurück: die Zeile gibt es nicht mehr
    await pr.waitForTimeout(500);
    const da = await pr.locator(`.tb-r[data-id="${neu}"]`).count();
    const toast = (await pr.locator('#toast').textContent()) || '';
    const z = await zaehle();
    if (da) return 'Zeile noch da — der Undo hat nicht gegriffen';
    return !z.entwurf && !z.grund && /Entwurf verworfen/.test(toast) && (await pr.locator('#toast').isVisible()) ? true : `entwurf=${z.entwurf} grund=${z.grund} toast=«${toast}»`;
  });
  await check('keine JS-Fehler im widerspenstigen Lauf', async () => (fehlerR.length ? fehlerR[0] : true));
  await cr.close();
}

console.log('\nNEUES PROJEKT AUS DER VORLAGE (ohne Termine)');
{
  const cv = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  const pv = await cv.newPage();
  const fehlerV = [];
  pv.on('pageerror', (e) => fehlerV.push(e.message));
  await pv.goto(BASE + '/index.html?plan=leer');
  await pv.waitForTimeout(700);
  await check('Dialog hat Von und Bis statt «Aufbaubeginn»', async () => {
    const t = (await pv.locator('#dlg .dlg-f > span').allTextContents()).join('|');
    return t === 'Name|Ort|Von|Bis' ? true : 'Felder: ' + t;
  });
  await check('Bis vor Von wird in der App-Oberfläche abgelehnt (kein Browser-Dialog)', async () => {
    let nativ = false;
    pv.once('dialog', (d) => { nativ = true; d.dismiss(); });
    await pv.fill('.dlg-f:first-child input', 'Ohne Termine');
    await pv.fill('#neu-von', '2027-05-10');
    await pv.fill('#neu-bis', '2027-05-08');
    await pv.locator('.dlg-t[data-k="festival"]').click();
    await pv.locator('.dlg-act .btn-p').click();
    await pv.waitForTimeout(400);
    if (nativ) return 'natives Browser-Dialogfeld';
    if (!(await pv.locator('#dlg').isVisible())) return 'Dialog schloss trotz Bis < Von';
    const t = await pv.locator('#toast').textContent();
    return /Bis/.test(t) && await pv.locator('#toast').isVisible() ? true : 'keine Meldung: ' + t;
  });
  await pv.fill('#neu-bis', '2027-05-12');
  await pv.locator('.dlg-act .btn-p').click();
  await pv.waitForTimeout(1000);
  await zumPlan(pv);
  await check('Projekt aus der Festival-Vorlage: Vorgänge in der Seitenspalte', async () => {
    const n = await pv.locator('.bz-lab-task, .bz-lab-serie, .bz-lab[data-task]').count();
    const alle = await pv.locator('.bz-lab').count();
    return alle > 30 ? true : `nur ${alle} Zeilen in der Seitenspalte (spezifisch ${n})`;
  });
  await check('… aber kein einziger Balken', async () => {
    const n = await pv.locator('.bz-bar').count();
    return n === 0 ? true : n + ' Balken';
  });
  await check('Achse zeigt den Zeitraum Von–Bis (10.–12.05.2027), nicht 1970/NaN', async () => {
    const t = (await pv.locator('.bz-axis').textContent()) || '';
    if (/NaN|1970|Invalid/.test(t)) return 'Achse: ' + t.slice(0, 80);
    const info = await pv.evaluate(() => { const r = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(k)).project.name === 'Ohne Termine'))); return r.project; });
    return info.start === '2027-05-10T00:00' && info.end === '2027-05-13T00:00' ? true : 'project: ' + info.start + ' – ' + info.end;
  });
  await check('keine JS-Fehler beim Öffnen des terminlosen Plans', async () =>
    fehlerV.length ? fehlerV[0] : true);
  await check('Zeile ohne Termin: Kennzeichnung «ohne Termin» in der Seitenspalte', async () => {
    const n = await pv.locator('.bz-lab-ohne').count();
    const t = n ? await pv.locator('.bz-lab-ohne').first().textContent() : '';
    return n > 30 && /ohne Termin/.test(t) ? true : n + ' Kennzeichnungen, «' + t + '»';
  });
  await pv.screenshot({ path: join(here, 'shots', 'edit-terminlos.png') });
  await check('Klick auf die Zeile öffnet das Panel mit leeren Datumsfeldern', async () => {
    await pv.locator('.bz-lab-task .bz-lab-name').first().click();
    await pv.waitForTimeout(300);
    if (!(await pv.locator('#ins').isVisible())) return 'Panel bleibt zu';
    const v = await pv.locator('#ins input[type=datetime-local]').evaluateAll((l) => l.map((i) => i.value));
    return v.length === 2 && v.every((x) => x === '') ? true : 'Felder: ' + JSON.stringify(v);
  });
  await check('Datierter Vorgang mit nur terminlosen Nachbarn: Panel «— keine Verknüpfung», Mouseover ohne Puffer-Zeile', async () => {
    const felder = pv.locator('#ins input[type=datetime-local]');
    // Termine im Panel sind ein Entwurf: erst ✓ speichert.
    await felder.nth(0).fill('2027-05-10T08:00');
    await felder.nth(1).fill('2027-05-10T10:00');
    await pv.locator('.ins-termin .en-ok').click();
    await pv.waitForTimeout(500);
    const t = await pv.locator('.ins-f', { hasText: 'Puffer' }).first().textContent().catch(() => '');
    if (!/keine Verknüpfung/.test(t)) return 'Panel: «' + t + '» statt «— keine Verknüpfung»';
    const bar = pv.locator('.bz-bar').first();
    await pv.mouse.move(5, 5);
    await bar.hover({ timeout: 3000 });
    await pv.waitForTimeout(200);
    const tip = await pv.locator('.bz-tip.is-on').first().textContent().catch(() => '');
    await pv.mouse.move(5, 5);
    await undoOhneFeld(pv);   // der Plan bleibt für die Folgeprüfungen terminlos
    await pv.waitForTimeout(300);
    return tip && !/Puffer|Kettenende/.test(tip) ? true : 'Mouseover: «' + tip + '»';
  });
  await check('Tabelle: Datums- und Dauerfelder leer, kein «null»', async () => {
    await pv.locator('[data-view="tabelle"]').click();
    await pv.waitForTimeout(500);
    const v = await pv.locator('.c-start input, .c-end input, .c-dur input').evaluateAll((l) => l.map((i) => i.value).filter((x) => x !== ''));
    await pv.locator('[data-view="gantt"]').click();
    return v.length === 0 ? true : 'nicht leer: ' + JSON.stringify(v.slice(0, 3));
  });
  // Gemischter Plan: drei Vorgänge bekommen einen Termin, der Rest bleibt ohne.
  await planErsetzen(cv, pv, (pl) => {
    pl.tasks.slice(0, 3).forEach((t, i) => { t.start = '2027-05-10T' + String(8 + i).padStart(2, '0') + ':00'; t.end = t.milestone ? t.start : '2027-05-10T' + String(10 + i) + ':00'; });
  });
  await pv.waitForTimeout(1200);
  await check('Gemischter Plan: drei Balken, übrige Zeilen mit Kennzeichnung, keine JS-Fehler', async () => {
    const bars = await pv.locator('.bz-bar, .bz-ms').count();
    const ohne = await pv.locator('.bz-lab-ohne').count();
    if (bars !== 3) return bars + ' Marken statt 3';
    if (ohne < 30) return 'nur ' + ohne + ' Kennzeichnungen';
    return fehlerV.length ? fehlerV[0] : true;
  });
  await check('Suche: Treffer ohne Termin zeigt «ohne Termin», Sprung wählt die Zeile', async () => {
    const name = await pv.evaluate(() => document.querySelector('.bz-lab-ohne').closest('.bz-lab').querySelector('.bz-lab-name').textContent);
    await pv.fill('#suche', name.slice(0, 6));
    await pv.waitForTimeout(300);
    const z = await pv.locator('#suche-liste .suche-z').allTextContents();
    if (!z.includes('ohne Termin')) return 'Zeiten: ' + JSON.stringify(z.slice(0, 5));
    await pv.keyboard.press('Enter');
    await pv.waitForTimeout(400);
    return fehlerV.length ? fehlerV[0] : true;
  });
  await pv.screenshot({ path: join(here, 'shots', 'edit-gemischt.png') });
  await cv.close();
}

// ── PHASEN: Leiste, Show-Tage, Editor, «heute» ────────────────────────────────
// Eigener Kontext mit gestellter Uhr: «heute: Show-Tag 2» ist nur prüfbar, wenn
// die Uhr mitten in der Show steht. Die Fixture beginnt am 14.09.2026 06:00 —
// Aufbau 14.–18.09.; zwei Show-Phasen = zwei Showtage (Fr 18:00–Sa 02:00, Sa 18:00–So 02:00).
{
  console.log('\nPHASEN');
  const cp = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  const pp = await cp.newPage();
  const fehlerP = [];
  pp.on('pageerror', (e) => fehlerP.push(e.message));
  pp.on('console', (m) => { if (m.type() === 'error') fehlerP.push('console: ' + m.text()); });
  await pp.clock.install({ time: new Date('2026-09-19T20:00:00') });
  await pp.goto(BASE + '/index.html?plan=leer');
  await pp.waitForTimeout(600);
  await festivalMitDaten(pp, 'Phasen-Test', { loadIn: '2026-09-14T06:00', phasen: [
    { name: 'Planung', start: '2026-07-06T06:00', end: '2026-09-11T06:00' },
    { name: 'Aufbau', start: '2026-09-14T06:00', end: '2026-09-18T06:00' },
    { name: 'Show', start: '2026-09-18T18:00', end: '2026-09-19T02:00' },
    { name: 'Show', start: '2026-09-19T18:00', end: '2026-09-20T02:00' },
    { name: 'Abbau', start: '2026-09-20T02:00', end: '2026-09-22T12:00' },
  ] });
  await pp.waitForTimeout(1000);
  const seg = (txt) => pp.locator('.bz-axis-phase .bz-ph', { hasText: txt });
  const bg = (loc) => loc.first().evaluate((n) => getComputedStyle(n).backgroundColor);

  await check('Leiste: Planung, Aufbau, zwei Show-Phasen = Show-Tag 1 und 2, Abbau', async () => {
    const t = (await pp.locator('.bz-axis-phase .bz-ph-t').allTextContents()).map((x) => x.trim());
    const soll = ['Planung', 'Aufbau', 'Show-Tag 1', 'Show-Tag 2', 'Abbau'];
    return JSON.stringify(t) === JSON.stringify(soll) ? true : JSON.stringify(t);
  });
  await check('jede Art hat ihre eigene Farbe in der Leiste (4 Arten → 4 verschiedene Farben)', async () => {
    const f = new Set([await bg(seg('Planung')), await bg(seg('Aufbau')), await bg(seg('Show-Tag 1')), await bg(seg('Abbau'))]);
    return f.size === 4 ? true : [...f].join(' | ');
  });
  await check('Tönung im Zeitstrahl: je Phase eine Fläche, Show anders als Aufbau', async () => {
    const n = await pp.locator('.bz-phase').count();
    if (n !== 5) return n + ' Flächen statt 5';
    const a = await pp.locator('.bz-phase-aufbau').evaluate((e) => getComputedStyle(e).backgroundColor);
    const s2 = await pp.locator('.bz-phase-show').first().evaluate((e) => getComputedStyle(e).backgroundColor);
    return a !== s2 && a !== 'rgba(0, 0, 0, 0)' ? true : a + ' / ' + s2;
  });
  await check('Kopfzeile: «heute: Show-Tag 2» bei gestellter Uhr (19.09. 20:00)', async () => {
    const n = pp.locator('#phase-heute');
    if (!(await n.isVisible())) return 'unsichtbar';
    const t = (await n.textContent()).trim();
    return t === 'heute: Show-Tag 2' ? true : t;
  });
  await pp.screenshot({ path: join(here, 'shots', 'phasen-strip-hell.png'), clip: { x: 0, y: 0, width: 1600, height: 330 } });
  await check('Kopfzeile: außerhalb jeder Phase verschwindet die Marke', async () => {
    await pp.clock.setSystemTime(new Date('2026-12-30T10:00:00'));
    await pp.clock.runFor('00:20');
    await pp.waitForTimeout(300);
    return (await pp.locator('#phase-heute').isHidden()) ? true : 'noch sichtbar: ' + (await pp.locator('#phase-heute').textContent());
  });
  await check('Kopfzeile: im Aufbau «heute: Aufbau»', async () => {
    await pp.clock.setSystemTime(new Date('2026-09-15T10:00:00'));
    await pp.clock.runFor('00:20');
    await pp.waitForTimeout(300);
    const t = (await pp.locator('#phase-heute').textContent()).trim();
    return t === 'heute: Aufbau' ? true : t;
  });

  // Einrichten → Phasen
  await pp.locator('#rail-ein').click();
  await pp.locator('[data-ein="phasen"]').click();
  await check('Reiter «Phasen» listet die fünf Phasen', async () => {
    const n = await pp.locator('.ph-z').count();
    return n === 5 ? true : n + ' Zeilen';
  });
  await check('Phasen-Reiter: je Phase EINE Reihe — Art, Name, Von–Bis, × auf einer Höhe (kein einsames ×)', async () => {
    const r = await pp.locator('.ph-z').evaluateAll((ns) => ns.map((n) => {
      const a = n.querySelector('.ph-art').getBoundingClientRect(), d = n.querySelector('.ph-del').getBoundingClientRect(), b = n.querySelector('.ph-bis').getBoundingClientRect();
      return { dy: Math.abs(d.top - a.top), by: Math.abs(b.top - a.top), h: n.getBoundingClientRect().height };
    }));
    const schlecht = r.filter((x) => x.dy > 12 || x.by > 12);
    return schlecht.length ? JSON.stringify(r) : true;
  });
  await check('Show-Tag-Notiz steht unter der Art, nicht neben dem ×', async () => {
    const n = await pp.locator('.ph-z', { has: pp.locator('select[data-art="show"]') }).first().evaluate((z) => {
      const t = z.querySelector('.ph-tage').getBoundingClientRect(), a = z.querySelector('.ph-art').getBoundingClientRect();
      return { unter: t.top >= a.bottom - 1, text: z.querySelector('.ph-tage').textContent };
    });
    return n.unter && /^Show-Tag 1$/.test(n.text) ? true : JSON.stringify(n);
  });
  await check('jedes Leistenetikett trägt den vollen Text als aria-label', async () => {
    const f = await pp.locator('.bz-axis-phase .bz-ph').evaluateAll((ns) => ns.filter((n) => !n.getAttribute('aria-label')).length);
    return f === 0 ? true : f + ' ohne aria-label';
  });
  await pp.screenshot({ path: join(here, 'shots', 'phasen-tab-hell.png') });
  const zeileArt = (art) => pp.locator('.ph-z', { has: pp.locator(`select[data-art="${art}"]`) });
  await check('+ Phase legt eine Phase einer noch unbenutzten Art an (Vorbereitung)', async () => {
    await pp.locator('#ei-ph-add').click();
    await pp.waitForTimeout(150);
    return (await zeileArt('vorbereitung').count()) === 1 && (await pp.locator('.ph-z').count()) === 6 ? true : 'keine neue Zeile';
  });
  await check('Von/Bis: tippen ist nur ein ENTWURF (✓ ✗ erscheinen, Leiste bleibt), ✓ übernimmt', async () => {
    const z = zeileArt('vorbereitung');
    const x0 = await seg('Vorbereitung').first().evaluate((n) => n.style.left);
    await z.locator('.ph-von').fill('2026-09-12T08:00');
    await z.locator('.ph-bis').fill('2026-09-13T08:00');
    await pp.waitForTimeout(100);
    if (!(await z.locator('.en-ok').isVisible())) return '✓ fehlt';
    if ((await z.evaluate((n) => n.classList.contains('is-entwurf'))) !== true) return 'Zeile nicht markiert';
    const x1 = await seg('Vorbereitung').first().evaluate((n) => n.style.left);
    if (x0 !== x1) return 'die Leiste hat sich schon vor ✓ bewegt';
    await z.locator('.en-ok').click();
    await pp.waitForTimeout(200);
    const x2 = await seg('Vorbereitung').first().evaluate((n) => n.style.left);
    return x2 !== x0 && (await pp.locator('.ph-z.is-entwurf').count()) === 0 ? true : `links ${x0} → ${x2}`;
  });
  await check('✗ verwirft den Entwurf: Feld springt zurück, nichts ändert sich', async () => {
    const z = zeileArt('vorbereitung');
    await z.locator('.ph-von').fill('2026-09-01T08:00');
    await z.locator('.en-no').click();
    await pp.waitForTimeout(100);
    return (await z.locator('.ph-von').inputValue()) === '2026-09-12T08:00' ? true : await z.locator('.ph-von').inputValue();
  });
  await check('gleiche Art darf nicht überlappen: Art auf «Aufbau» wird abgelehnt, Zeile bleibt Vorbereitung', async () => {
    const z = zeileArt('vorbereitung');
    // Vorbereitung auf den Aufbau-Zeitraum legen, dann Art wechseln — der Wechsel selbst kollidiert.
    await z.locator('.ph-von').fill('2026-09-15T08:00');
    await z.locator('.ph-bis').fill('2026-09-16T08:00');
    await z.locator('.en-ok').click();
    await pp.waitForTimeout(150);
    await zeileArt('vorbereitung').locator('.ph-art').selectOption('aufbau');
    await pp.waitForTimeout(250);
    const toast = (await pp.locator('#toast').textContent()) || '';
    if (!/überschneid/i.test(toast)) return 'keine Ablehnung: «' + toast + '»';
    return (await zeileArt('vorbereitung').count()) === 1 ? true : 'Art wurde trotzdem geändert';
  });
  await check('Löschen fragt über den App-Dialog (kein Browser-Dialog) und löscht erst nach «Löschen»', async () => {
    let nativ = false;
    pp.once('dialog', (d) => { nativ = true; d.dismiss(); });
    await zeileArt('vorbereitung').locator('.ph-del').click();
    await pp.waitForTimeout(150);
    if (!(await pp.locator('.dlg:not([hidden]) .dlg-h', { hasText: 'Phase löschen?' }).isVisible())) return 'kein App-Dialog';
    await pp.locator('.dlg:not([hidden]) .btn', { hasText: 'Abbrechen' }).click();
    if ((await pp.locator('.ph-z').count()) !== 6) return 'Abbrechen hat trotzdem gelöscht';
    await zeileArt('vorbereitung').locator('.ph-del').click();
    await pp.locator('.dlg:not([hidden]) .btn-danger').click();
    await pp.waitForTimeout(200);
    if (nativ) return 'nativer Dialog';
    return (await pp.locator('.ph-z').count()) === 5 ? true : (await pp.locator('.ph-z').count()) + ' Zeilen';
  });
  await pp.locator('#ein-zu').click();

  // Klick auf die Leiste → derselbe Editor als Kasten
  await check('Klick auf die Leiste öffnet den Editor als Kasten (Abbau), Bis mit ✓ ändern verkürzt den Balken', async () => {
    const s0 = seg('Abbau').first();
    const w0 = await s0.evaluate((n) => parseFloat(n.style.width));
    await s0.click();
    await pp.waitForTimeout(200);
    const box = pp.locator('.ph-box');
    if (!(await box.isVisible())) return 'kein Kasten';
    if ((await box.locator('select.ph-art').inputValue()) !== 'abbau') return 'falsche Zeile im Kasten';
    await box.locator('.ph-bis').fill('2026-09-21T12:00');   // verkürzen: Verlängern klemmt am Planende
    await box.locator('.en-ok').click();
    await pp.waitForTimeout(250);
    const w1 = await seg('Abbau').first().evaluate((n) => parseFloat(n.style.width));
    return w1 < w0 - 1 && (await pp.locator('.ph-box').isVisible()) ? true : `Breite ${w0} → ${w1}`;
  });
  await pp.screenshot({ path: join(here, 'shots', 'phasen-kasten-hell.png'), clip: { x: 0, y: 0, width: 1600, height: 330 } });
  await check('Escape schließt den Kasten; Enter auf der fokussierten Leiste öffnet ihn wieder (Tastatur)', async () => {
    await pp.keyboard.press('Escape');
    if (await pp.locator('.ph-box').count()) return 'Kasten noch offen';
    await seg('Aufbau').first().focus();
    await pp.keyboard.press('Enter');
    await pp.waitForTimeout(150);
    if (!(await pp.locator('.ph-box').isVisible())) return 'Enter öffnet nichts';
    await pp.keyboard.press('Escape');
    await seg('Aufbau').first().focus();
    await pp.keyboard.press(' ');
    await pp.waitForTimeout(150);
    const ok = await pp.locator('.ph-box').isVisible();
    await pp.keyboard.press('Escape');
    return ok ? true : 'Leertaste öffnet nichts';
  });
  await check('⌘Z/Undo macht die Verkürzung rückgängig (ein Schritt)', async () => {
    const w0 = await seg('Abbau').first().evaluate((n) => parseFloat(n.style.width));
    await pp.locator('#undo').click();
    await pp.waitForTimeout(200);
    const w1 = await seg('Abbau').first().evaluate((n) => parseFloat(n.style.width));
    return w1 > w0 + 1 ? true : `Breite ${w0} → ${w1}`;
  });
  // Weit herauszoomen: die Leiste zeigt alle Phasen auf einmal (Planung bis Abbau).
  await pp.clock.setSystemTime(new Date('2026-09-19T20:00:00'));
  for (let i = 0; i < 5; i++) await pp.locator('#zout').click();
  // Den Anfang des Aufbaus an den linken Rand der Zeitachse rücken: von dort
  // sind Aufbau, zwei Show-Tage und Abbau in einem Bild.
  await pp.evaluate(() => {
    const sc = document.querySelector('.bz-scroll');
    const a = [...document.querySelectorAll('.bz-axis-phase .bz-ph')].find((n) => /Aufbau/.test(n.textContent));
    sc.scrollLeft = parseFloat(a.style.left) - 20;
  });
  await pp.waitForTimeout(400);
  await check('JETZT-Fähnchen liegt UNTER der Achse (Phasen-Leiste und Datumszeilen bleiben frei)', async () => {
    const r = await pp.evaluate(() => ({ f: document.querySelector('.bz-now-flag').getBoundingClientRect().top, a: document.querySelector('.bz-axis').getBoundingClientRect().bottom }));
    return r.f >= r.a - 1 ? true : `Fähnchen ${r.f} < Achsenende ${r.a}`;
  });
  await check('weit herausgezoomt: jedes Show-Etikett trägt seine Nummer (Show-Tag/Tag/★ je nach Breite), nichts abgeschnitten', async () => {
    const t = (await pp.locator('.bz-axis-phase .bz-ph-t').allTextContents()).map((x) => x.trim());
    const show = t.filter((x) => /Show-Tag|^Tag|★/.test(x));
    if (show.length !== 2 || !show.every((x, i) => x.endsWith(String(i + 1)))) return JSON.stringify(t);
    const ab = await pp.locator('.bz-axis-phase .bz-ph').evaluateAll((ns) => ns.filter((n) => n.querySelector('.bz-ph-t').scrollWidth + 6 > n.clientWidth && n.clientWidth > 0).map((n) => n.textContent));
    return ab.length === 0 ? true : 'abgeschnitten: ' + JSON.stringify(ab);
  });
  await check('Sa 01:00 (nach Mitternacht) gehört noch zu «Show-Tag 1»', async () => {
    await pp.clock.setSystemTime(new Date('2026-09-19T01:00:00'));
    await pp.clock.runFor('00:20');
    await pp.waitForTimeout(300);
    const t = (await pp.locator('#phase-heute').textContent()).trim();
    await pp.clock.setSystemTime(new Date('2026-09-19T20:00:00'));
    await pp.clock.runFor('00:20');
    return t === 'heute: Show-Tag 1' ? true : t;
  });
  await pp.screenshot({ path: join(here, 'shots', 'phasen-uebersicht-hell.png'), clip: { x: 0, y: 0, width: 1600, height: 330 } });
  // Dunkel
  await pp.locator('#theme-toggle').click();
  await pp.waitForTimeout(300);
  await pp.screenshot({ path: join(here, 'shots', 'phasen-strip-dunkel.png'), clip: { x: 0, y: 0, width: 1600, height: 330 } });
  await pp.locator('#rail-ein').click();
  await pp.locator('[data-ein="phasen"]').click();
  await pp.screenshot({ path: join(here, 'shots', 'phasen-tab-dunkel.png') });
  await check('eigene Phasen-Art: «+ Phasen-Art» → «Probe» erscheint in der Liste, im Auswahlfeld, Leiste farbig (≠ Aufbau, nicht grau), Löschen gesperrt mit Grund', async () => {
    await pp.locator('#ein-phasenart-add').click();
    await pp.locator('.tb-neuart-n').fill('Probe');
    await pp.locator('.tb-neuart-a .btn-p').click();
    await pp.waitForTimeout(300);
    const liste = pp.locator('.ein-liste[data-liste="phasenArten"]');
    if (!(await liste.locator('input').first().isVisible())) return 'Art nicht in der Liste';
    if ((await liste.locator('input').first().inputValue()) !== 'Probe') return 'falscher Name in der Liste';
    const opt = (await pp.locator('.ph-z select.ph-art').first().locator('option').allTextContents()).map((t) => t.trim());
    if (!opt.includes('◆ Probe')) return 'Auswahlfeld ohne «◆ Probe»: ' + JSON.stringify(opt);
    await zeileArt('aufbau').locator('.ph-art').selectOption('probe');
    await pp.waitForTimeout(300);
    const farben = await pp.evaluate(() => {
      const bg = (s) => { const n = document.querySelector(s); return n ? getComputedStyle(n).backgroundColor : null; };
      return { e: bg('.bz-ph-eigen-1'), a: bg('.bz-ph-aufbau'), t: bg('.bz-phase-eigen-1') };
    });
    if (!farben.e) return 'keine Leiste .bz-ph-eigen-1';
    if (farben.e === farben.a) return 'gleiche Farbe wie Aufbau';
    const m = farben.e.match(/\d+/g).map(Number);
    if (Math.max(...m.slice(0, 3)) - Math.min(...m.slice(0, 3)) < 60) return 'graue Farbe ' + farben.e;
    if (!farben.t || farben.t === 'rgba(0, 0, 0, 0)') return 'keine Tönung im Zeitstrahl';
    const weg = liste.locator('button').filter({ hasText: '×' }).first();
    if (!(await weg.isDisabled())) return 'Löschen nicht gesperrt';
    const grund = (await weg.getAttribute('title')) || '';
    return /Phase/.test(grund) && !/Zeiteintr/.test(grund) ? true : 'Grund: ' + grund;
  });
  await pp.screenshot({ path: join(here, 'shots', 'phasen-eigene-art-dunkel.png') });
  await check('Kopfzeile «heute: …» kennt die eigene Art: data-art eigen-1, Farbe gesetzt und ≠ Aufbau', async () => {
    await pp.clock.setSystemTime(new Date('2026-09-16T10:00:00'));
    await pp.clock.runFor('00:20');
    await pp.waitForTimeout(300);
    const r = await pp.evaluate(() => { const n = document.getElementById('phase-heute'); return { art: n.dataset.art, bg: getComputedStyle(n).backgroundColor, hidden: n.hidden, aufbau: (() => { const t = document.createElement('i'); t.style.background = 'var(--ph-aufbau)'; document.body.append(t); const c = getComputedStyle(t).backgroundColor; t.remove(); return c; })() }; });
    if (r.hidden) return 'Marke versteckt';
    if (r.art !== 'eigen-1') return 'data-art ' + r.art;
    return r.bg && r.bg !== 'rgba(0, 0, 0, 0)' && r.bg !== r.aufbau ? true : 'Farbe ' + r.bg;
  });
  await check('keine JS-Fehler im Phasen-Block', async () => (fehlerP.length ? fehlerP[0] : true));
  await cp.close();
}

console.log('\nMEILENSTEIN OHNE TERMIN DATIEREN (Vorlage, Tabelle und Panel)');
{
  const cm = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  const mp = await cm.newPage();
  const fehlerM = [];
  mp.on('pageerror', (e) => fehlerM.push(e.message));
  await mp.goto(BASE + '/index.html?plan=leer');
  await mp.waitForTimeout(700);
  await mp.locator('#dlg .dlg-f input').first().fill('Meilenstein-Test');
  await mp.locator('#dlg .dlg-act .btn-p').click();
  await mp.waitForTimeout(900);
  await zumPlan(mp);
  await mp.locator('[data-view="tabelle"]').click();
  await mp.waitForTimeout(500);
  const gespeichert = (id) => mp.evaluate(async (i) => {
    await new Promise((r) => setTimeout(r, 1100));
    const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(x)).project.name === 'Meilenstein-Test');
    const t = JSON.parse(localStorage.getItem(k)).tasks.find((x) => x.id === i);
    return [t.start, t.end, t.status, t.progress];
  }, id);
  const msIds = await mp.locator('.tb-r.is-ms').evaluateAll((l) => l.map((r) => r.dataset.id));
  await check('Vorlage: mehrere terminlose Meilensteine in der Tabelle, Status überall «geplant»', async () => {
    if (msIds.length < 2) return msIds.length + ' Meilensteine';
    const st = await mp.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_'));
      return [...new Set(JSON.parse(localStorage.getItem(k)).tasks.map((t) => t.status + ':' + t.progress))];
    });
    return JSON.stringify(st) === '["geplant:0"]' ? true : JSON.stringify(st);
  });
  await check('Tabelle: Meilenstein ohne Termin — Start tippen, ✓ aktiv, speichert Start = Ende, ein ⌘Z macht ihn wieder terminlos', async () => {
    const z = mp.locator(`.tb-r[data-id="${msIds[0]}"]`);
    const f = z.locator('.c-start input');
    await f.fill('2026-12-01T09:00');
    await mp.waitForTimeout(250);
    if (!(await z.locator('.en-ok').isVisible())) return '✓ fehlt';
    if (await z.locator('.en-ok').isDisabled()) return '✓ gesperrt: ' + (await mp.locator('.tb-entwurf-grund td').first().textContent());
    await mp.screenshot({ path: join(here, 'shots', 'edit-meilenstein-entwurf.png') });
    await z.locator('.en-ok').click();
    await mp.waitForTimeout(300);
    const g = await gespeichert(msIds[0]);
    if (g[0] !== '2026-12-01T09:00' || g[1] !== '2026-12-01T09:00') return 'gespeichert: ' + JSON.stringify(g);
    await mp.screenshot({ path: join(here, 'shots', 'edit-meilenstein-datiert.png') });
    await undoOhneFeld(mp);
    const z2 = await gespeichert(msIds[0]);
    return z2[0] === null && z2[1] === null ? true : 'ein ⌘Z: ' + JSON.stringify(z2);
  });
  await check('Tabelle: Start wieder leeren — beide leer, ✓ aktiv (zurück zu «ohne Termin»)', async () => {
    const z = mp.locator(`.tb-r[data-id="${msIds[0]}"]`);
    await z.locator('.c-start input').fill('2026-12-01T09:00');
    await z.locator('.en-ok').click();
    await mp.waitForTimeout(300);
    await z.locator('.c-start input').fill('');
    await mp.waitForTimeout(250);
    if (await z.locator('.en-ok').isDisabled()) return '✓ gesperrt beim Leeren';
    await z.locator('.en-ok').click();
    const g = await gespeichert(msIds[0]);
    return g[0] === null && g[1] === null ? true : JSON.stringify(g);
  });
  await check('Panel: Meilenstein ohne Termin — Start setzen, ✓ speichert Start = Ende', async () => {
    // Terminlose Zeilen haben keinen Balken: das Panel öffnet über die Beschriftung im Gantt.
    const name = (await mp.locator(`.tb-r[data-id="${msIds[1]}"] .c-title input`).inputValue()).trim();
    await mp.locator('[data-view="gantt"]').click();
    await mp.waitForTimeout(500);
    const lab = mp.locator('.bz-lab-task .bz-lab-name', { hasText: name }).first();
    if (!(await lab.count())) return 'Beschriftung «' + name + '» nicht im Gantt';
    await lab.click();
    await mp.waitForTimeout(300);
    const f = mp.locator('.ins-termin input[type=datetime-local]').first();
    await f.fill('2026-12-02T10:30');
    await mp.waitForTimeout(250);
    if (await mp.locator('.ins-termin .en-ok').isDisabled()) return '✓ gesperrt: ' + (await mp.locator('.ins-termin .en-grund').textContent());
    await mp.locator('.ins-termin .en-ok').click();
    const g = await gespeichert(msIds[1]);
    return g[0] === '2026-12-02T10:30' && g[1] === '2026-12-02T10:30' ? true : JSON.stringify(g);
  });
  await check('keine JS-Fehler im Meilenstein-Block', async () => (fehlerM.length ? fehlerM[0] : true));
  await cm.close();
}

console.log('\nABSCHNITT IM PANEL');
// Das Panel zeigt das Abschnittsfeld nur bei Bühnen-Einträgen. Die Festival-
// Vorlage hat keine Bühne, daher der Plan mit Hauptbühne (wie verify-showablauf).
// Der Plan liegt als Testdaten auf dem Server (App liefert keinen mehr mit) und wird zum aktiven Projekt;
// die übrigen Projekte des Kontos bleiben in der Liste.
const { plan: kt } = planSeed('klassentreffen-festival.json');
const ktId = await ctx.planDazu(kt);
await page.evaluate((id) => localStorage.setItem('bzp_active', id), ktId);
await page.goto(BASE + '/index.html?plan=leer&ansicht=show');
await page.waitForSelector('[data-ansicht="show"][aria-pressed="true"]', { timeout: 20000 });
await page.waitForTimeout(900);
await check('eigener Abschnitt «Load-in» erscheint im Panel-Abschnittsfeld', async () => {
  // Der Abschnitt wird im Showablauf-Tabellenfeld angelegt (+ Neu…); danach
  // öffnet der Balken dieses Eintrags das Panel, das den Abschnitt gewählt zeigt.
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(400);
  const titel = await page.locator('.tb-r .c-title input').first().inputValue();
  await page.locator('.tb-r .c-abs select').first().selectOption('__neu__');
  await page.waitForTimeout(400);
  if (!(await page.locator('.tb-neuart').isVisible())) return 'kein Eingabefeld für den Abschnitt';
  await page.locator('.tb-neuart-n').fill('Load-in');
  await page.locator('.tb-neuart .btn-p').click();
  await page.waitForTimeout(500);
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(400);
  await page.locator('.bz-bar', { hasText: titel }).first().click();
  await page.waitForTimeout(300);
  const gewaehlt = await page.locator('#ins select')
    .filter({ has: page.locator('option', { hasText: 'Load-in' }) })
    .first().evaluate((s) => s.selectedOptions[0] && s.selectedOptions[0].textContent.trim());
  return gewaehlt === 'Load-in' ? true : 'Panel-Abschnitt zeigt «' + gewaehlt + '»';
});

console.log('\nZEITUMSTELLUNG');
// Muss der letzte Block bleiben: ändert project.start/end und speichert den Plan.
{
  // Der 25.10.2026 hat 25 Stunden. Mit «Tag = 1440 min» war das Datumsband an diesem Tag
  // eine Stunde zu schmal, und der Tagessprung hielt einen Vorgang um 23:30 (liegt hinter
  // d0 + 1440) für «nicht am Tag». Plan: je Gewerk ein Vorgang am 24.10. (viele Zeilen, so
  // dass gescrollt werden muss), der letzte Gewerk-Vorgang um 23:30 am 25.10., einer am 26.10.
  await page.goto(BASE + '/index.html?plan=leer');
  await page.waitForTimeout(900);
  const letztesGewerk = await (async () => {
    const pl = planSeed('klassentreffen-festival.json').plan;
    const t0 = pl.tasks[0];
    const gw = [...pl.gewerke].sort((a, b) => a.sort - b.sort).filter((g) => g.art === 'gewerk');
    const vor = (id, g, a, e) => ({ ...t0, id, gewerk: g.id, title: 'Z ' + id, start: a, end: e, milestone: false, parent: null, deps: [], fuer: null });
    pl.project = { ...pl.project, start: '2026-10-23T00:00', end: '2026-10-27T00:00' };   // die Achse folgt der Projektspanne

    pl.tasks = gw.map((g, i) => vor('z' + i, g, '2026-10-24T10:00', '2026-10-24T11:00'));
    const last = gw[gw.length - 1];
    pl.tasks.push(vor('zumstellung', last, '2026-10-25T23:30', '2026-10-25T23:45'));
    pl.tasks.push(vor('znach', gw[0], '2026-10-26T10:00', '2026-10-26T11:00'));
    const id = await ctx.planDazu(pl);   // auf den Server; als aktives Projekt öffnen, sonst lädt ?plan=leer ein anderes
    await page.evaluate((i) => localStorage.setItem('bzp_active', i), id);
    return { id: last.id, n: gw.length };
  })();
  await page.goto(BASE + '/index.html?plan=leer&ansicht=bau');
  await page.waitForSelector('.bz-t-major', { timeout: 20000 });
  await page.waitForTimeout(600);
  const springe = async (name) => {
    await page.locator('#tag-wahl').click();
    await page.locator('.mn-i', { hasText: name }).first().click();
    await page.waitForTimeout(500);
  };
  await check('Datumsband am 25.10. ist 25 Stunden breit (1500 min), am 24.10. 24 Stunden', async () => {
    await springe('25.10.');
    const w = (datum) => page.evaluate((d) => {
      const kopf = [...document.querySelectorAll('.bz-t-major')].find((n) => n.textContent.includes(d));
      return kopf ? kopf.getBoundingClientRect().width : null;
    }, datum);
    const b25 = await w('25.10.'), b24 = await w('24.10.');
    if (!b25 || !b24) return 'Band nicht gefunden: 25.=' + b25 + ' 24.=' + b24;
    const px = b24 / 1440;     // der 24.10. ist ein normaler Tag: seine Breite eicht die Skala
    if (Math.abs(b25 - 1500 * px) > 1) return 'Band 25.10. ist ' + (b25 / px).toFixed(1) + ' min breit statt 1500';
    return true;
  });
  await check('Tagessprung auf den 25.10. scrollt zur Gruppenzeile des Vorgangs um 23:30', async () => {
    await springe('25.10.');   // der Check erbt den Sprung nicht vom vorigen
    // Die letzte Gruppe kann nicht bis unter die Achse scrollen (Ende des Inhalts): geprüft wird,
    // dass ihre Zeile im Bild steht (vorher lag sie ~1300 px darunter, außerhalb).
    const r = await page.evaluate((id) => {
      const g = document.querySelector('.bz-lab-group[data-gewerk="' + id + '"]');
      const ax = document.querySelector('.bz-axis'), sc = document.querySelector('.bz-scroll');
      if (!g || !ax || !sc) return null;
      const q = g.getBoundingClientRect();
      return { unterAchse: q.top - ax.getBoundingClientRect().bottom, bisUnten: sc.getBoundingClientRect().bottom - q.bottom };
    }, letztesGewerk.id);
    if (!r) return 'Gruppenzeile/Achse nicht gefunden';
    if (letztesGewerk.n < 8) return 'zu wenige Gewerke, Prüfung nicht aussagekräftig';
    return r.unterAchse >= -1 && r.bisUnten >= -1 ? true : 'Gruppenzeile nicht im Bild: ' + r.unterAchse.toFixed(0) + ' px unter der Achse, ' + r.bisUnten.toFixed(0) + ' px bis zum unteren Rand (' + letztesGewerk.n + ' Gewerke)';
  });
  await check('«+ Phase» vor der Zeitumstellung endet einen KALENDERtag später (24.10. 18:00 → 25.10. 18:00, nicht 17:00)', async () => {
    // Alle fünf Arten belegt → «+ Phase» nimmt «Aufbau»; dessen letzte Phase endet am 24.10. um 18:00.
    await planErsetzen(ctx, page, (pl) => {
      const arten = ['planung', 'vorbereitung', 'aufbau', 'show', 'abbau'];
      pl.phases = arten.map((art, i) => ({ id: 'zp' + i, art, start: '2026-10-23T0' + i + ':00', end: art === 'aufbau' ? '2026-10-24T18:00' : '2026-10-23T0' + i + ':30' }));
    }, BASE + '/index.html?plan=leer&ansicht=bau');
    await page.waitForSelector('.bz-t-major', { timeout: 20000 });
    await page.locator('#rail-ein').click();
    await page.locator('[data-ein="phasen"]').click();
    const vorher = await page.locator('.ph-z').count();
    await page.locator('#ei-ph-add').click();
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => [...document.querySelectorAll('.ph-z')].map((z) => z.querySelector('.ph-bis').value));
    await page.locator('#ein-zu').click();
    if (r.length !== vorher + 1) return 'keine neue Zeile (' + vorher + ' → ' + r.length + ')';
    return r.includes('2026-10-25T18:00') ? true : 'Bis-Werte: ' + r.join(', ');
  });
}

console.log('\nAUSWAHLLISTE (listen-editor.js)');
await check('Personal-Liste getrennt sortieren: ↑ tauscht nur mit Personal, Maschinen bleiben stehen', async () => {
  await page.goto(BASE + '/index.html?plan=leer&ansicht=bau');
  await page.waitForSelector('.bz-t-major', { timeout: 20000 });
  const r = await page.evaluate(async () => {
    const pers = await import('/js/persistence.js');
    const { createStore } = await import('/js/store.js');
    const { mountAuswahlListe } = await import('/js/listen-editor.js');
    const repo = pers.createRepo(window.localStorage);
    const store = createStore(repo.load(repo.getActive()));
    const ids = {};
    for (const [k, label, kind] of [['p1', 'P1', 'personal'], ['m1', 'M1', 'maschine'], ['p2', 'P2', 'personal']]) {
      ids[k] = store.apply({ type: 'addRessource', label, kind }).id;
    }
    const host = document.createElement('div');
    host.id = 'le-test';
    document.body.append(host);
    const liste = mountAuswahlListe(host, { store, send: (c) => store.apply(c), liste: 'ressourcen', kind: 'personal', leerText: 'leer' });
    const namen = () => [...host.querySelectorAll('.tb-verw-n')].map((n) => n.value);
    const vorher = namen();
    host.querySelectorAll('.tb-verw-z')[1].querySelectorAll('.tb-verw-b')[0].click();   // P2 ↑
    const sortiert = [...store.state.project.ressourcen].sort((a, b) => (a.sort ?? 1e9) - (b.sort ?? 1e9)).map((x) => x.label);
    const nachher = namen();
    liste.refresh();
    host.remove();
    return { vorher, nachher, sortiert };
  });
  const ok = r.vorher.join() === 'P1,P2' && r.nachher.join() === 'P2,P1' && r.sortiert.join() === 'P2,M1,P1';
  return ok ? true : JSON.stringify(r);
});

console.log('\nEINRICHTEN ALS SEITE (einrichten.js, Bereich Projekt)');
// Projektfelder aus dem gesicherten Stand lesen (Sichern läuft nach 800 ms).
const projektLesen = async () => {
  await page.waitForTimeout(1100);
  return page.evaluate(async () => {
    const pers = await import('/js/persistence.js');
    const repo = pers.createRepo(window.localStorage);
    return repo.load(repo.getActive()).project;
  });
};
await page.goto(BASE + '/index.html?plan=leer&ansicht=bau');
await page.waitForSelector('.bz-t-major', { timeout: 20000 });
await page.waitForTimeout(500);
await check('Einrichten ist eine Seite: Gantt weg, Schiene gedrückt, fünf Bereiche mit Status', async () => {
  await page.locator('#rail-ein').click();
  await page.waitForTimeout(300);
  if (!(await page.locator('#ein-seite').isVisible())) return '#ein-seite nicht sichtbar';
  if (await page.locator('#bz').isVisible()) return 'der Gantt ist noch sichtbar';
  if ((await page.locator('#rail-ein').getAttribute('aria-pressed')) !== 'true') return '#rail-ein nicht gedrückt';
  const n = await page.locator('.ein-nav button[data-ein]').count();
  if (n !== 5) return n + ' Bereiche statt 5 (Speicherort gehört nicht mehr in die Navigation)';
  const st = (await page.locator('.ein-nav [data-ein="projekt"] .ein-st').textContent()).trim();
  if (st !== '✓') return 'Status Projekt «' + st + '»';
  if (!(await page.locator('.ein-nav [data-ein="projekt"] .ein-st-ok').count())) return 'Klasse ein-st-ok fehlt';
  await page.screenshot({ path: join(here, 'shots', 'ein-seite.png') });
  return true;
});
await check('Zum Plan behält den Ausschnitt (Zoomstufe, Scroll, Tag)', async () => {
  await page.locator('#ein-zu').click();
  await page.waitForTimeout(300);
  await page.locator('#zoom-stufe').click();
  await page.locator('.mn .mn-i', { hasText: 'Stunden' }).click();
  await page.waitForTimeout(400);
  // Einen ANDEREN Tag wählen, sonst beweist der Vergleich nichts (Standard = erster Tag).
  const tagVor = (await page.locator('#tag-wahl').textContent()).trim();
  await page.locator('#tag-wahl').click();
  await page.locator('.mn .mn-i').last().click();
  await page.waitForTimeout(500);
  if ((await page.locator('#tag-wahl').textContent()).trim() === tagVor) return 'Tagwahl hat den Tag nicht geändert';
  await page.locator('.bz-scroll').evaluate((n) => { n.scrollLeft = 1234; n.scrollTop = 300; });
  await page.waitForTimeout(300);
  const lies = () => page.evaluate(() => {
    const n = document.querySelector('.bz-scroll');
    return { l: n.scrollLeft, t: n.scrollTop, z: document.getElementById('zoom-stufe').textContent.trim(), tag: document.getElementById('tag-wahl').textContent.trim() };
  });
  const vor = await lies();
  await page.locator('#rail-ein').click();
  await page.locator('[data-ein="phasen"]').click();
  await page.waitForTimeout(300);
  await page.locator('#ein-zu').click();
  await page.waitForTimeout(700);
  const nach = await lies();
  if (!(await page.locator('#bz').isVisible())) return 'der Plan ist nicht zurück';
  if (Math.abs(nach.l - vor.l) > 2 || Math.abs(nach.t - vor.t) > 2) return `Scroll ${vor.l}/${vor.t} → ${nach.l}/${nach.t}`;
  if (nach.z !== vor.z || nach.tag !== vor.tag) return `Zoom/Tag «${vor.z}/${vor.tag}» → «${nach.z}/${nach.tag}»`;
  if ((await page.locator('#rail-ein').getAttribute('aria-pressed')) === 'true') return '#rail-ein bleibt gedrückt';
  return true;
});
await check('Adresse ändern = ein Undo', async () => {
  await page.locator('#rail-ein').click();
  await page.locator('[data-ein="projekt"]').click();
  const f = page.locator('#ein-adresse');
  await f.fill('Hafenstraße 1');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  if ((await (await projektLesen()).adresse) !== 'Hafenstraße 1') return 'Adresse nicht im Store';
  await undoOhneFeld();
  const p = await projektLesen();
  if (p.adresse) return 'Undo hat die Adresse nicht geleert: «' + p.adresse + '»';
  if ((await f.inputValue()) !== '') return 'Feld zeigt nach Undo noch «' + (await f.inputValue()) + '»';
  return true;
});
await check('Kontakt anlegen, ändern, löschen', async () => {
  await page.locator('#ein-kontakt-add').click();
  await page.locator('.ein-kontakt .k-name').fill('Ann');
  await page.keyboard.press('Tab');
  await page.locator('.ein-kontakt .k-rolle').fill('PL');
  await page.keyboard.press('Tab');
  await page.locator('.ein-kontakt .k-tel').fill('0171');
  await page.keyboard.press('Tab');
  let p = await projektLesen();
  const k = p.kontakte;
  if (k.length !== 1 || k[0].name !== 'Ann' || k[0].rolle !== 'PL' || k[0].tel !== '0171' || !k[0].id) return JSON.stringify(k);
  await page.locator('.ein-kontakt .k-del').click();
  p = await projektLesen();
  if (p.kontakte.length) return 'Kontakt nicht gelöscht';
  if (await page.locator('.ein-kontakte .ein-kontakt').count()) return 'Zeile bleibt stehen';
  return true;
});
await check('leerer Name abgelehnt: Feld springt zurück, Toast, kein Undo-Eintrag', async () => {
  const alt = await page.locator('#ein-name').inputValue();
  const undoVor = await page.locator('#undo').isDisabled();
  await page.locator('#ein-name').fill('');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  if ((await page.locator('#ein-name').inputValue()) !== alt) return 'Feld zeigt «' + (await page.locator('#ein-name').inputValue()) + '»';
  if (await page.locator('#toast').isHidden()) return 'kein Toast';
  if ((await page.locator('#undo').isDisabled()) !== undoVor) return 'Undo-Zustand hat sich geändert';
  return true;
});
await check('kein Neuaufbau unter dem Cursor', async () => {
  await page.waitForTimeout(3500);   // Toast weg
  const kunde = page.locator('#ein-kunde');
  await kunde.click();
  await kunde.pressSequentially('Muster');
  await kunde.evaluate((n) => { n.dataset.markiert = '1'; });
  // Eine Änderung aus einem ANDEREN Feld: ein echter change-Handler, Fokus bleibt in «Kunde».
  await page.evaluate(() => {
    const a = document.getElementById('ein-adresse');
    a.value = 'Elsewhere 7';
    a.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('ein-kunde').focus();
  });
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => {
    const k = document.getElementById('ein-kunde');
    return { same: k.dataset.markiert === '1', fokus: document.activeElement === k, wert: k.value };
  });
  if (!r.same) return 'das Kunde-Feld wurde neu gebaut';
  if (!r.fokus || r.wert !== 'Muster') return 'Fokus/Tippstand verloren: ' + JSON.stringify(r);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  const a = await page.locator('#ein-adresse').inputValue();
  await page.locator('#ein-zu').click();
  return a === 'Elsewhere 7' ? true : 'Adresse nach dem Aufschub «' + a + '»';
});

console.log('\nEINRICHTEN ALS SEITE (Bereich Zeitraum & Phasen)');
await page.goto(BASE + '/index.html?plan=leer&ansicht=bau');
await page.waitForSelector('.bz-t-major', { timeout: 20000 });
// Festwiese-Lage: EINE Phase ragt auf beiden Seiten über den Projektzeitraum hinaus
// (Projekt 06.07. 06:00 – 23.09. 06:00, alle Vorgänge innerhalb).
await festivalMitDaten(page, 'Zeitraum-Test', { loadIn: '2026-09-14T06:00', phasen: [
  { name: 'Planung', start: '2026-06-29T06:00', end: '2026-09-24T18:00' },
  { name: 'Aufbau', start: '2026-09-14T06:00', end: '2026-09-18T06:00' },
  { name: 'Show', start: '2026-09-18T18:00', end: '2026-09-19T02:00' },
] });
await page.waitForTimeout(1200);
await page.locator('#rail-ein').click();
await page.locator('[data-ein="phasen"]').click();
await page.waitForTimeout(300);
const zrProjekt = async () => { await page.waitForTimeout(1100); return page.evaluate(async () => {
  const pers = await import('/js/persistence.js');
  const repo = pers.createRepo(window.localStorage);
  const p = repo.load(repo.getActive());
  return { start: p.project.start, end: p.project.end, tasks: JSON.stringify(p.tasks), phases: JSON.stringify(p.phases) };
}); };
const stZeichen = async () => (await page.locator('.ein-nav [data-ein="phasen"] .ein-st').textContent()).trim();
await check('Zeitraum-Warnung: gelbe Leiste nennt «1 Phase», Status ⚠', async () => {
  if (!(await page.locator('.ein-warn').isVisible())) return '.ein-warn nicht sichtbar';
  const t = (await page.locator('.ein-warn').textContent());
  if (!/1 Phase liegt außerhalb des Zeitraums/.test(t) || /Vorgang/.test(t)) return 'Text «' + t.trim() + '»';
  if ((await stZeichen()) !== '⚠') return 'Status «' + (await stZeichen()) + '»';
  if (!(await page.locator('.ein-zl').isVisible())) return 'Mini-Zeitleiste fehlt';
  if (!(await page.locator('.ein-zl .ein-zl-ph').count())) return 'keine Phasenbalken';
  await page.screenshot({ path: join(here, 'shots', 'ein-zeitraum-warnung.png') });
  return true;
});
await check('Hülle setzen = ein Undo (Start und Ende zusammen)', async () => {
  const alt = await zrProjekt();
  const knopf = page.locator('.ein-warn button');
  if (!/Zeitraum auf 29\.06\. 06:00 – 24\.09\. 18:00 setzen/.test(await knopf.textContent())) return 'Knopf «' + (await knopf.textContent()) + '»';
  await knopf.click();
  const neu = await zrProjekt();
  if (neu.start !== '2026-06-29T06:00' || neu.end !== '2026-09-24T18:00') return 'Zeitraum ' + neu.start + ' – ' + neu.end;
  if (await page.locator('.ein-warn').isVisible()) return 'Warnung bleibt stehen';
  if ((await stZeichen()) !== '✓') return 'Status nach Hülle «' + (await stZeichen()) + '»';
  if ((await page.locator('#ein-start').inputValue()) !== neu.start) return 'Feld Beginn zeigt «' + (await page.locator('#ein-start').inputValue()) + '»';
  await undoOhneFeld();
  const zu = await zrProjekt();
  if (zu.start !== alt.start || zu.end !== alt.end) return 'nach ⌘Z ' + zu.start + ' – ' + zu.end + ' statt ' + alt.start + ' – ' + alt.end;
  if (!(await page.locator('.ein-warn').isVisible())) return 'Warnung nach ⌘Z nicht wieder da';
  if ((await stZeichen()) !== '⚠') return 'Status nach ⌘Z «' + (await stZeichen()) + '»';
  return true;
});
await check('Ende vor Start: Entwurf markiert, ✓ gesperrt mit Grund, Enter speichert nichts, Escape verwirft; kein Undo-Eintrag', async () => {
  // Erst EINE angenommene Änderung (= ein Undo-Eintrag), dann die ungültige: ein
  // einziges ⌘Z muss die angenommene zurücknehmen. Hätte der Versuch einen
  // Eintrag hinterlassen, bliebe das Ende nach dem ⌘Z auf dem neuen Wert stehen.
  const alt = await zrProjekt();
  await page.locator('#ein-ende').fill('2026-09-25T06:00');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const angenommen = await zrProjekt();
  if (angenommen.end !== '2026-09-25T06:00') return 'Vorbedingung: Ende ' + angenommen.end;
  await page.locator('#ein-ende').fill('2026-06-01T06:00');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  if (!(await page.locator('.ein-zr-box.is-entwurf').count())) return 'Entwurf nicht mehr markiert';
  if (!(await page.locator('.ein-zr-box .en-ok').isDisabled())) return '✓ nicht gesperrt';
  if (!/nach dem Start|Ende/.test((await page.locator('.ein-zr-box .en-grund').textContent()) || '')) return 'Grund fehlt';
  const nach = await zrProjekt();
  if (JSON.stringify(nach) !== JSON.stringify(angenommen)) return 'Store hat sich verändert: ' + nach.start + ' – ' + nach.end;
  await page.locator('#ein-ende').press('Escape');
  await page.waitForTimeout(200);
  if ((await page.locator('#ein-ende').inputValue()) !== angenommen.end) return 'Feld zeigt nach Escape «' + (await page.locator('#ein-ende').inputValue()) + '»';
  if (await page.locator('.ein-zr-box.is-entwurf').count()) return 'Entwurf nach Escape offen';
  await undoOhneFeld();
  const zurueck = await zrProjekt();
  return zurueck.end === alt.end ? true : 'ein ⌘Z stellt das Ende nicht zurück (' + zurueck.end + ' statt ' + alt.end + ') — der Versuch hat einen Undo-Eintrag hinterlassen';
});
await check('Zeitraum ändern lässt Vorgänge und Phasen stehen; Warnung folgt dem neuen Zeitraum', async () => {
  const alt = await zrProjekt();
  await page.locator('#ein-ende').fill('2026-09-26T06:00');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const neu = await zrProjekt();
  if (neu.end !== '2026-09-26T06:00') return 'Ende ' + neu.end;
  if (neu.tasks !== alt.tasks || neu.phases !== alt.phases) return 'Vorgänge/Phasen haben sich verändert';
  // Phase beginnt noch vor dem Start: Warnung bleibt, Knopf nennt nur noch den Start-Teil der Hülle.
  if (!(await page.locator('.ein-warn').isVisible())) return 'Warnung weg, obwohl der Start noch zu spät liegt';
  await undoOhneFeld();
  return (await zrProjekt()).end === alt.end ? true : 'Undo stellt das Ende nicht zurück';
});
await check('Projektzeitraum: Beginn UND Ende tippen zeigt ✓ ✗, Enter speichert beide als EIN ⌘Z, Escape verwirft', async () => {
  const alt = await zrProjekt();
  const plus = (v, d) => new Date(new Date(v + ':00Z').getTime() + d * 86400000).toISOString().slice(0, 16);
  const nStart = plus(alt.start, 1), nEnde = plus(alt.end, 2);
  // Escape zuerst: tippen, verwerfen, nichts gespeichert
  await page.locator('#ein-start').fill(nStart);
  await page.waitForTimeout(200);
  if (!(await page.locator('.ein-zr-box.is-entwurf').count())) return 'Entwurf nach dem Tippen nicht markiert';
  if (!(await page.locator('.ein-zr-box .en-ok').isVisible()) || !(await page.locator('.ein-zr-box .en-no').isVisible())) return '✓/✗ nicht sichtbar';
  if (JSON.stringify(await zrProjekt()) !== JSON.stringify(alt)) return 'schon gespeichert';
  await page.locator('#ein-start').press('Escape');
  await page.waitForTimeout(150);
  if ((await page.locator('#ein-start').inputValue()) !== alt.start || await page.locator('.ein-zr-box.is-entwurf').count()) return 'Escape hat nicht verworfen';
  // Beginn tippen, ins Ende klicken, Ende tippen, Enter
  await page.locator('#ein-start').fill(nStart);
  await page.locator('#ein-ende').click();
  await page.locator('#ein-ende').fill(nEnde);
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(here, 'shots', 'edit-zeitraum-entwurf.png') });
  await page.locator('#ein-ende').press('Enter');
  await page.waitForTimeout(300);
  const neu = await zrProjekt();
  if (neu.start !== nStart || neu.end !== nEnde) return 'Zeitraum ' + neu.start + ' – ' + neu.end + ' statt ' + nStart + ' – ' + nEnde;
  if (await page.locator('.ein-zr-box.is-entwurf').count()) return 'Entwurf nach Enter offen';
  await undoOhneFeld();
  const zu = await zrProjekt();
  if (zu.start !== alt.start || zu.end !== alt.end) return 'ein ⌘Z reichte nicht: ' + zu.start + ' – ' + zu.end;
  // und das Feld ist danach wieder bedienbar (der Entwurf lebt weiter)
  await page.locator('#ein-ende').fill(nEnde);
  await page.locator('#ein-ende').press('Enter');
  await page.waitForTimeout(300);
  const nochmal = await zrProjekt();
  await undoOhneFeld();
  return nochmal.end === nEnde ? true : 'zweite Eingabe nicht übernommen: ' + nochmal.end;
});
await check('Projektzeitraum: Beginn NACH dem alten Ende (beide später) und beide früher werden angenommen (Reihenfolge im Batch)', async () => {
  const alt = await zrProjekt();
  const plus = (v, d) => new Date(new Date(v + ':00Z').getTime() + d * 86400000).toISOString().slice(0, 16);
  for (const [name, ds, de] of [['später', 400, 410], ['früher', -400, -390]]) {
    const nS = plus(alt.start, ds), nE = plus(alt.start, de);
    await page.locator('#ein-ende').fill(nE);
    await page.locator('#ein-start').fill(nS);
    await page.locator('#ein-ende').fill(nE);
    await page.locator('#ein-ende').press('Enter');
    await page.waitForTimeout(300);
    const neu = await zrProjekt();
    if (neu.start !== nS || neu.end !== nE) return name + ': ' + neu.start + ' – ' + neu.end + ' statt ' + nS + ' – ' + nE;
    await undoOhneFeld();
    const zu = await zrProjekt();
    if (zu.start !== alt.start || zu.end !== alt.end) return name + ': ein ⌘Z reichte nicht';
  }
  return true;
});
await check('Phase im Einrichten: Von UND Bis tippen, Enter speichert beide, ein ⌘Z stellt beide her', async () => {
  const z = page.locator('#ei-ph-liste .ph-z').first();
  const v0 = await z.locator('.ph-von').inputValue(), b0 = await z.locator('.ph-bis').inputValue();
  const plus = (v, d) => new Date(new Date(v + ':00Z').getTime() + d * 86400000).toISOString().slice(0, 16);
  await z.locator('.ph-von').fill(plus(v0, 1));
  await z.locator('.ph-bis').click();
  await z.locator('.ph-bis').fill(plus(b0, 1));
  await z.locator('.ph-bis').press('Enter');
  await page.waitForTimeout(1300);
  const lies = () => page.evaluate(async () => {
    const pers = await import('/js/persistence.js');
    const repo = pers.createRepo(window.localStorage);
    return repo.load(repo.getActive()).phases.map((p) => [p.start, p.end]);
  });
  const nach = await lies();
  const hat = nach.some(([s2, e2]) => s2 === plus(v0, 1) && e2 === plus(b0, 1));
  if (!hat) return 'nicht gespeichert: ' + JSON.stringify(nach);
  await undoOhneFeld();
  await page.waitForTimeout(1300);
  return (await lies()).some(([s2, e2]) => s2 === v0 && e2 === b0) ? true : 'ein ⌘Z reichte nicht';
});
await check('Phasenliste und «Plan verschieben…» liegen im Bereich 2, nicht mehr in Projekt', async () => {
  const sek = (n) => page.locator(`[data-ein-tab="${n}"]`);
  if (!(await sek('phasen').locator('#plan-verschieben').count())) return '#plan-verschieben nicht in «phasen»';
  if (await sek('projekt').locator('#plan-verschieben').count()) return '#plan-verschieben noch in «projekt»';
  if (!(await sek('phasen').locator('#ei-ph-liste .ph-z').count())) return 'Phasenliste leer';
  return true;
});
console.log('\nEINRICHTEN BEREICHE 3–5 (Gewerke, Personal, Arten) UND PROJEKTMENÜ');
const gwListe = (art = 'gewerk') => page.locator(`.ein-gw-liste[data-art="${art}"]`);
const gwNamen = (art = 'gewerk') => gwListe(art).locator('.ein-gw-n').evaluateAll((l) => l.map((i) => i.value));
const neuName = async (name) => {
  await page.locator('.tb-neuart-n').fill(name);
  await page.locator('.tb-neuart-a .btn-p').click();
  await page.waitForTimeout(300);
};
await einrichten(page, 'baender');
await check('Gewerk umbenennen auf der Seite: der Gantt zeigt den neuen Namen', async () => {
  const z = gwListe().locator('.ein-gw-z').first();
  if (!(await z.count())) return 'keine Gewerk-Zeile';
  await z.locator('.ein-gw-n').fill('Licht & Ton NEU');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  if ((await gwNamen())[0] !== 'Licht & Ton NEU') return 'Liste zeigt «' + (await gwNamen())[0] + '»';
  await zumPlan(page);
  await page.waitForTimeout(300);
  const n = await page.locator('.bz-lab-group .bz-lab-name').first().textContent();
  await einrichten(page, 'baender');
  return n === 'Licht & Ton NEU' ? true : 'Gantt: «' + n + '»';
});
await check('Erster Klick auf ↓ nach Feldwechsel zählt (mouse.down, Pause, mouse.up)', async () => {
  const vor = await gwNamen();
  if (vor.length < 2) return 'weniger als zwei Gewerke';
  // Im Namensfeld des ZWEITEN Gewerks tippen, dann auf ↓ des ERSTEN drücken: das
  // mousedown nimmt den Fokus (focusout → change), der Neubau darf den Knopf
  // nicht austauschen, bevor mouseup kommt — sonst entsteht kein click.
  await gwListe().locator('.ein-gw-z').nth(1).locator('.ein-gw-n').fill(vor[1] + ' x');
  const b = await gwListe().locator('.ein-gw-z').first().locator('.ein-gw-runter').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const nach = await gwNamen();
  if (nach[0] !== vor[1] + ' x' || nach[1] !== vor[0]) return 'Reihenfolge unverändert: ' + nach.slice(0, 2).join('|');
  // Aufräumen: Name zurück, Reihenfolge zurück.
  await gwListe().locator('.ein-gw-z').first().locator('.ein-gw-n').fill(vor[1]);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  await gwListe().locator('.ein-gw-z').first().locator('.ein-gw-runter').click();
  await page.waitForTimeout(300);
  const ende = await gwNamen();
  return ende[0] === vor[0] && ende[1] === vor[1] ? true : 'Aufräumen misslang: ' + ende.slice(0, 2).join('|');
});
await check('Gewerk löschen fragt: Abbrechen behält, Löschen entfernt, ⌘Z holt zurück', async () => {
  await page.locator('#add-gewerk').click();
  await page.waitForTimeout(150);
  await neuName('Wegwerf-Gewerk');
  const vor = await gwNamen();
  if (!vor.includes('Wegwerf-Gewerk')) return 'Gewerk nicht angelegt: ' + vor.join('|');
  const idx = vor.indexOf('Wegwerf-Gewerk');
  const x = gwListe().locator('.ein-gw-z').nth(idx).locator('.ein-gw-x');
  await x.click();
  await page.waitForTimeout(200);
  if (!(await page.locator('.dlg .dlg-h', { hasText: 'Gewerk löschen?' }).isVisible())) return 'keine Rückfrage';
  await page.locator('.dlg .dlg-act .btn', { hasText: 'Abbrechen' }).click();
  await page.waitForTimeout(200);
  if (!(await gwNamen()).includes('Wegwerf-Gewerk')) return 'Abbrechen hat gelöscht';
  await gwListe().locator('.ein-gw-z').nth(idx).locator('.ein-gw-x').click();
  await page.locator('.dlg .dlg-act .btn-danger').click();
  await page.waitForTimeout(300);
  if ((await gwNamen()).includes('Wegwerf-Gewerk')) return 'Löschen hat nichts gelöscht';
  await undoOhneFeld();
  await page.waitForTimeout(300);
  return (await gwNamen()).includes('Wegwerf-Gewerk') ? true : '⌘Z holt das Gewerk nicht zurück';
});
await check('↑ ↓ sortieren (an den Enden gesperrt), Farbfeld trägt die Palettenfarbe', async () => {
  const z = gwListe().locator('.ein-gw-z');
  if (!(await z.first().locator('.ein-gw-hoch').isDisabled())) return '↑ der ersten Zeile nicht gesperrt';
  if (!(await z.last().locator('.ein-gw-runter').isDisabled())) return '↓ der letzten Zeile nicht gesperrt';
  const vor = await gwNamen();
  await z.first().locator('.ein-gw-runter').click();
  await page.waitForTimeout(300);
  const nach = await gwNamen();
  if (nach[0] !== vor[1] || nach[1] !== vor[0]) return 'Reihenfolge ' + vor.slice(0, 2).join('|') + ' → ' + nach.slice(0, 2).join('|');
  await undoOhneFeld();
  await page.waitForTimeout(300);
  if ((await gwNamen())[0] !== vor[0]) return '⌘Z stellt die Reihenfolge nicht her';
  const bg = await gwListe().locator('.ein-gw-farbe').first().evaluate((n) => n.style.getPropertyValue('--gw') || n.style.background || n.getAttribute('style'));
  return /--gw-\d/.test(bg) ? true : 'Farbfeld ohne Palettenfarbe: «' + bg + '»';
});
await check('Schraffur sichtbar: ab dem 11. Gewerk trägt das Farbfeld data-tex', async () => {
  let n = (await gwNamen()).length, i = 0;
  while (n <= HUES && i++ < 20) {
    await page.locator('#add-gewerk').click();
    await page.waitForTimeout(120);
    await neuName('Farbe-' + i);
    n = (await gwNamen()).length;
  }
  const tex = await gwListe().locator('.ein-gw-farbe[data-tex]').count();
  const mit = (await gwListe().locator('.ein-gw-farbe').count());
  await page.screenshot({ path: join(here, 'shots', 'ein-gewerke.png') });
  return tex >= 1 && tex < mit ? true : `${tex} schraffierte von ${mit} Farbfeldern`;
});
await check('Bühnenliste nur mit Bühnen; «+ Bühne» immer; neue Bühne erscheint', async () => {
  if (await gwListe('buehne').isVisible()) return 'Bühnenliste sichtbar, obwohl es keine Bühne gibt';
  if (!(await page.locator('#add-buehne').isVisible())) return '«+ Bühne» fehlt';
  await page.locator('#add-buehne').click();
  await page.waitForTimeout(150);
  await neuName('Hauptbühne');
  if (!(await gwListe('buehne').isVisible())) return 'Bühnenliste bleibt weg';
  if ((await gwNamen('buehne')).join() !== 'Hauptbühne') return 'Bühnen: ' + (await gwNamen('buehne')).join();
  if ((await gwNamen()).includes('Hauptbühne')) return 'die Bühne steht auch unter den Gewerken';
  await undoOhneFeld();
  await page.waitForTimeout(300);
  return (await gwListe('buehne').isVisible()) ? '⌘Z blendet die Bühnenliste nicht aus' : true;
});

await check('Projektmenü in der Kopfzeile: genau die sieben Einträge (Produktionsleitung), alte Knöpfe weg', async () => {
  await zumPlan(page);
  for (const id of ['new-proj', 'proj-menu', 'export', 'import', 'ei-res-verwalten', 'ei-typen-verwalten', 'ei-abschnitte-verwalten']) {
    if (await page.locator('#' + id).count()) return '#' + id + ' steht noch dauerhaft im DOM';
  }
  await page.locator('#proj-knopf').click();
  await page.waitForTimeout(150);
  const ids = await page.locator('.mn .mn-i').evaluateAll((l) => l.map((b) => b.id));
  await page.screenshot({ path: join(here, 'shots', 'proj-menue.png') });
  await page.keyboard.press('Escape');
  return ids.join() === 'new-proj,proj-menu,import,export,mitglieder-oeffnen,konto,abmelden' ? true : 'Einträge: ' + ids.join();
});
// Entfallen: «Speicherort» (#sync-dlg, GitHub-Sync) gibt es seit Mehrbenutzer nicht mehr; der Dialog «Mitglieder» steht in verify-mehrbenutzer.

console.log('\nRESSOURCEN-AUSWAHL (res-picker.js)');
await festivalMitDaten(page, 'Res-Auswahl', { loadIn: '2026-10-05T06:00' });
await page.waitForTimeout(1000);
await zumPlan(page);
await page.locator('[data-view="gantt"]').click();
await page.waitForTimeout(400);
await page.locator('.bz-bar').first().click();
await page.waitForTimeout(300);
// Ausgangslage: Undo-Stapel leer, damit «kein Undo-Eintrag» überhaupt fehlschlagen kann.
for (let i = 0; i < 40 && !(await page.locator('#undo').isDisabled()); i++) await page.locator('#undo').click();
const rpZeilen = () => page.locator('.ins-res-row').count();
const rpOeffne = async (wort) => {
  await page.locator('.ins-res-add', { hasText: wort }).click();
  await page.waitForTimeout(150);
};
await check('Picker: «+ Maschine» öffnet ihn mit 7 Kategorie-Köpfen und fokussiertem Suchfeld', async () => {
  await rpOeffne('Maschine');
  if (!(await page.locator('.rp-pop').isVisible())) return 'Picker nicht sichtbar';
  const koepfe = await page.locator('.rp-kopf').allTextContents();
  if (koepfe.length !== 7) return koepfe.length + ' Köpfe: ' + koepfe.join(' | ');
  if (!(await page.locator('.rp-such').evaluate((n) => n === document.activeElement))) return 'Suchfeld ohne Fokus';
  await page.screenshot({ path: join(here, 'shots', 'rp-offen.png') });
  return true;
});
await check('Picker: «12» tippen → genau 2 Einträge, Kategorien bleiben als Kopf; Enter weist «Scherenbühne 12 m» zu', async () => {
  const vorher = await rpZeilen();
  await page.locator('.rp-such').fill('12');
  await page.waitForTimeout(100);
  const items = await page.locator('.rp-item').allTextContents();
  if (items.length !== 2) return 'Einträge: ' + items.join(' | ');
  if ((await page.locator('.rp-kopf').count()) !== 2) return 'Köpfe nach Filter: ' + (await page.locator('.rp-kopf').count());
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  if (await page.locator('.rp-pop').count()) return 'Picker bleibt nach Enter offen';
  if ((await rpZeilen()) !== vorher + 1) return 'Zuweisungen ' + vorher + ' → ' + (await rpZeilen());
  const txt = (await page.locator('.ins-res-r').last().textContent()).trim();
  if (txt !== 'Scherenbühne 12 m ▾') return 'Zuweisung: «' + txt + '»';
  if (await page.locator('#undo').isDisabled()) return 'Zuweisung ohne Undo-Eintrag';
  return true;
});
await check('Picker: Pfeiltaste ↓ bewegt die Markierung, ↑ zurück', async () => {
  await rpOeffne('Maschine');
  const aktiv = () => page.locator('.rp-item.is-aktiv').first().textContent();
  const a = await aktiv();
  await page.keyboard.press('ArrowDown');
  const b = await aktiv();
  await page.keyboard.press('ArrowUp');
  const c = await aktiv();
  await page.keyboard.press('Escape');
  return (a !== b && a === c) ? true : [a, b, c].join(' / ');
});
await check('Picker: aria-selected folgt der Pfeiltaste (genau eine Option «true», die aktive)', async () => {
  await rpOeffne('Maschine');
  const lies = () => page.locator('.rp-item').evaluateAll((ns) => ({
    sel: ns.filter((n) => n.getAttribute('aria-selected') === 'true').map((n) => n.dataset.rid),
    aktiv: ns.filter((n) => n.classList.contains('is-aktiv')).map((n) => n.dataset.rid),
    ohne: ns.filter((n) => !n.hasAttribute('aria-selected')).length,
  }));
  const a = await lies();
  await page.keyboard.press('ArrowDown');
  const b = await lies();
  await page.keyboard.press('Escape');
  if (a.ohne || b.ohne) return 'Optionen ohne aria-selected: ' + a.ohne + '/' + b.ohne;
  if (a.sel.length !== 1 || b.sel.length !== 1) return 'true-Zahl ' + a.sel.length + '/' + b.sel.length;
  if (a.sel[0] !== a.aktiv[0] || b.sel[0] !== b.aktiv[0]) return 'aria-selected ≠ is-aktiv';
  return a.sel[0] !== b.sel[0] ? true : 'aria-selected wandert nicht mit ↓';
});
await check('Picker: ↑/↓ mit Fokus außerhalb der Box werden nicht verschluckt', async () => {
  await rpOeffne('Maschine');
  const r = await page.evaluate(() => {
    const f = document.createElement('input');
    f.type = 'number'; f.value = '5'; f.id = 'rp-fremd';
    document.body.append(f);
    window.__rpPrevented = null;
    document.addEventListener('keydown', (e) => { window.__rpPrevented = e.defaultPrevented; }, { once: true });
    f.focus();
    return document.activeElement === f;
  });
  if (!r) return 'Fremdfeld ohne Fokus vorbereitet';
  const aktivVor = await page.locator('.rp-item.is-aktiv').first().getAttribute('data-rid');
  await page.keyboard.press('ArrowUp');
  const wert = await page.locator('#rp-fremd').inputValue();
  const prevented = await page.evaluate(() => window.__rpPrevented);
  const aktivNach = await page.locator('.rp-item.is-aktiv').first().getAttribute('data-rid');
  await page.evaluate(() => document.getElementById('rp-fremd').remove());
  await page.keyboard.press('Escape');
  await page.locator('.rp-pop').waitFor({ state: 'detached', timeout: 1000 }).catch(() => {});
  if (prevented) return 'Pfeiltaste außerhalb wurde per preventDefault verschluckt';
  if (wert !== '6') return 'Zahlfeld blieb bei «' + wert + '» (erwartet 6)';
  return aktivVor === aktivNach ? true : 'Picker-Markierung bewegte sich trotz Fokus außerhalb';
});
await check('Picker: baut sich der Anker neu auf (Undo), schließt er; keine Wahl auf toter Zeile', async () => {
  if (await page.locator('#undo').isDisabled()) return 'Vorbedingung: kein Undo-Eintrag da';
  const vorher = await rpZeilen();
  await rpOeffne('Maschine');
  const ankerAlt = await page.evaluate(() => { const a = document.querySelector('.ins-res-add'); a.dataset.alt = '1'; return !!a; });
  // Undo ohne Zeigerereignis (sonst schließt schon der Klick daneben): wie Strg+Z / Sync.
  await page.evaluate(() => document.getElementById('undo').click());
  await page.waitForTimeout(250);
  if (!ankerAlt) return 'Vorbedingung: kein Anker';
  if (await page.locator('[data-alt="1"]').count()) return 'Vorbedingung: Anker wurde nicht neu gebaut';
  if (await page.locator('.rp-pop').count()) return 'Picker bleibt nach Neuaufbau des Ankers offen';
  return (await rpZeilen()) === vorher - 1 ? true : 'Zeilen ' + vorher + ' → ' + (await rpZeilen());
});
await check('Picker: Escape schließt ohne Änderung — keine Zuweisung, kein Undo-Eintrag', async () => {
  await undoOhneFeld();
  await page.waitForTimeout(250);
  if (!(await page.locator('#undo').isDisabled())) return 'Vorbedingung: Undo-Stapel nicht leer';
  const vorher = await rpZeilen();
  await rpOeffne('Maschine');
  await page.locator('.rp-such').fill('Mobil');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  if (await page.locator('.rp-pop').count()) return 'Picker nach Escape offen';
  if ((await rpZeilen()) !== vorher) return 'Zuweisung entstand trotz Escape';
  return (await page.locator('#undo').isDisabled()) ? true : 'Escape hinterließ einen Undo-Eintrag';
});
await check('Picker: Klick außerhalb schließt ohne Änderung', async () => {
  const vorher = await rpZeilen();
  await rpOeffne('Personal');
  await page.mouse.click(5, 300);
  await page.waitForTimeout(150);
  if (await page.locator('.rp-pop').count()) return 'Picker nach Klick daneben offen';
  return (await rpZeilen()) === vorher && (await page.locator('#undo').isDisabled()) ? true : 'Änderung trotz Klick daneben';
});
await check('Picker: Suche ohne Treffer zeigt «Keine Treffer» und «+ Neu…»; Neu fragt Name UND Kategorie', async () => {
  await rpOeffne('Maschine');
  await page.locator('.rp-such').fill('zzzzqq');
  await page.waitForTimeout(100);
  if ((await page.locator('.rp-leer').textContent()).trim() !== 'Keine Treffer') return '«Keine Treffer» fehlt';
  if (!(await page.locator('.rp-neu').isVisible())) return '«+ Neu…» fehlt';
  await page.locator('.rp-neu').click();
  await page.waitForTimeout(150);
  if (!(await page.locator('.tb-neuart').isVisible())) return 'Namensdialog fehlt';
  const opts = await page.locator('.tb-neuart-sel option').allTextContents();
  if (opts.length !== 8) return 'Kategorien: ' + opts.join(' | ');
  if ((await page.locator('.tb-neuart-sel').inputValue()) !== 'eigene-m') return 'Vorgabe ist nicht «Eigene Maschinen»';
  // Persönlicher Stapel Helfer-Kategorie darf NICHT erscheinen (andere Art).
  if (opts.includes('Helfer')) return 'Helfer-Kategorie bei Maschinen';
  await page.locator('.tb-neuart-n').fill('Kettenbagger');
  await page.locator('.tb-neuart-sel').selectOption('sonstiges');
  await page.locator('.tb-neuart-a .btn-p').click();
  await page.waitForTimeout(300);
  const txt = (await page.locator('.ins-res-r').last().textContent()).trim();
  if (txt !== 'Kettenbagger ▾') return 'Zuweisung: «' + txt + '»';
  // Kategorie kam an: unter «Sonstiges» gruppiert.
  await rpOeffne('Maschine');
  await page.locator('.rp-such').fill('Kettenbagger');
  const kopf = await page.locator('.rp-kopf').allTextContents();
  await page.keyboard.press('Escape');
  return kopf.join() === 'Sonstiges' ? true : 'Kopf: ' + kopf.join();
});
await check('Picker: Zeile am Vorgang tauscht die Bezeichnung (aktuelle markiert)', async () => {
  await page.locator('.ins-res-r').last().click();
  await page.waitForTimeout(150);
  if (!(await page.locator('.rp-item.is-aktuell').textContent()).includes('Kettenbagger')) return 'aktuelle nicht markiert';
  await page.locator('.rp-such').fill('Radlader');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const txt = (await page.locator('.ins-res-r').last().textContent()).trim();
  return txt === 'Radlader ▾' ? true : 'Zeile: «' + txt + '»';
});
await check('Tabelle: Kasten «Personal & Maschinen» — Picker darin schließt den Kasten nicht; Escape erst Picker, dann Kasten', async () => {
  await page.locator('[data-view="tabelle"]').click();
  await page.waitForTimeout(400);
  await page.locator('.tb-res-btn').first().click();
  await page.waitForTimeout(200);
  if (!(await page.locator('.tb-res-box').isVisible())) return 'Kasten öffnet nicht';
  await page.locator('.tb-res-box .btn', { hasText: '+ Personal' }).click();
  await page.waitForTimeout(150);
  if (!(await page.locator('.rp-pop').isVisible())) return 'Picker nicht sichtbar';
  if ((await page.locator('.rp-kopf').count()) !== 2) return 'Personal-Köpfe: ' + (await page.locator('.rp-kopf').count()) + ' (erwartet Helfer + Eigenes Personal)';
  await page.locator('.rp-item', { hasText: 'Runner' }).click();
  await page.waitForTimeout(250);
  if (!(await page.locator('.tb-res-box').isVisible())) return 'Klick im Picker schloss den Kasten';
  if (!(await page.locator('.tb-res-pick', { hasText: 'Runner' }).count())) return 'Runner nicht zugewiesen';
  await page.locator('.tb-res-box .btn', { hasText: '+ Maschine' }).click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  if (await page.locator('.rp-pop').count()) return 'Escape ließ den Picker offen';
  if (!(await page.locator('.tb-res-box').isVisible())) return 'Escape schloss auch den Kasten';
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  return (await page.locator('.tb-res-box').count()) ? 'zweites Escape schließt den Kasten nicht' : true;
});
await check('Verwalten-Liste: eingebaute gruppiert und schreibgeschützt (🔒), eigene mit Kategorie darunter bearbeitbar', async () => {
  await einrichten(page, 'res');
  const m = page.locator('.ein-liste[data-kind="maschine"]');
  if ((await m.locator('.tb-verw-fitem').count()) !== 24) return 'eingebaute Maschinen: ' + (await m.locator('.tb-verw-fitem').count());
  if ((await page.locator('.ein-liste[data-kind="personal"] .tb-verw-fitem').count()) !== 6) return 'eingebaute Helfer: ' + (await page.locator('.ein-liste[data-kind="personal"] .tb-verw-fitem').count());
  if (await m.locator('.tb-verw-fest input, .tb-verw-fest button').count()) return 'eingebaute haben Eingabefelder/Knöpfe';
  if (!(await m.locator('.tb-verw-fitem', { hasText: 'Scherenbühne 12 m' }).count())) return 'Scherenbühne 12 m fehlt';
  if (!(await m.locator('.tb-verw-fitem').first().textContent()).includes('🔒')) return 'kein Schloss';
  // Das Namensfeld trägt den Wert als Eigenschaft, nicht als Attribut: per evaluate lesen.
  const kat = await m.locator('.tb-verw-z').evaluateAll((zs) =>
    (zs.find((z) => z.querySelector('.tb-verw-n').value === 'Kettenbagger')?.querySelector('.tb-verw-kat')?.textContent || '').trim());
  if (kat !== 'Sonstiges') return 'Kategorie der eigenen: «' + kat + '»';
  await page.screenshot({ path: join(here, 'shots', 'rp-verwalten.png') });
  return true;
});

// Bereich 4 und 5 brauchen Ressourcen OHNE `kind` (Altdaten): sie zählen als Personal.
await festivalMitDaten(page, 'Bereiche-Test', { loadIn: '2026-10-05T06:00', ressourcen: [
  { id: 'r_alt', label: 'Alt-Eintrag' }, { id: 'r_gabel', label: 'Gabelstapler', kind: 'maschine' }] });
await page.waitForTimeout(1000);
await zumPlan(page);
await einrichten(page, 'res');
const resNamen = (kind) => page.locator(`.ein-liste[data-liste="ressourcen"][data-kind="${kind}"] .tb-verw-n`).evaluateAll((l) => l.map((i) => i.value));
await check('Personal & Maschinen: zwei Listen, Ressource ohne kind steht bei Personal', async () => {
  const p = await resNamen('personal'), m = await resNamen('maschine');
  if (p.join() !== 'Alt-Eintrag') return 'Personal: ' + p.join();
  if (m.join() !== 'Gabelstapler') return 'Maschinen: ' + m.join();
  return true;
});
await check('«+ Personal» / «+ Maschine» legen an, umbenennen und löschen auf der Seite', async () => {
  await page.locator('#ei-res-personal').click();
  await page.waitForTimeout(150);
  await neuName('Rigger');
  if ((await resNamen('personal')).join() !== 'Alt-Eintrag,Rigger') return 'Personal: ' + (await resNamen('personal')).join();
  await page.locator('#ei-res-maschine').click();
  await page.waitForTimeout(150);
  await neuName('Hebebühne');
  if (!(await resNamen('maschine')).includes('Hebebühne')) return 'Maschine fehlt';
  const z = page.locator('.ein-liste[data-kind="personal"] .tb-verw-z').nth(1);
  await z.locator('.tb-verw-n').fill('Rigger 2');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(250);
  if ((await resNamen('personal'))[1] !== 'Rigger 2') return 'Umbenennen: ' + (await resNamen('personal')).join();
  await page.locator('.ein-liste[data-kind="personal"] .tb-verw-z').nth(1).locator('.tb-verw-x').click();
  await page.waitForTimeout(250);
  if ((await resNamen('personal')).includes('Rigger 2')) return 'Löschen ohne Wirkung';
  await page.screenshot({ path: join(here, 'shots', 'ein-res.png') });
  return true;
});
await check('Personal: erster Klick auf ↓ nach Feldwechsel zählt (mouse.down, Pause, mouse.up)', async () => {
  for (const n of ['Klick-A', 'Klick-B']) {
    await page.locator('#ei-res-personal').click();
    await page.waitForTimeout(150);
    await neuName(n);
  }
  const vor = await resNamen('personal');
  const liste = page.locator('.ein-liste[data-kind="personal"]');
  if (vor.join() !== 'Alt-Eintrag,Klick-A,Klick-B') return 'Ausgang: ' + vor.join();
  // Im Namensfeld des ZWEITEN tippen, dann ↓ am ERSTEN drücken (mousedown nimmt den Fokus).
  await liste.locator('.tb-verw-z').nth(1).locator('.tb-verw-n').fill('Klick-A x');
  const b = await liste.locator('.tb-verw-z').first().locator('.tb-verw-b').nth(1).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const nach = await resNamen('personal');
  if (nach.join() !== 'Klick-A x,Alt-Eintrag,Klick-B') return 'Reihenfolge: ' + nach.join();
  // Aufräumen: die zwei angelegten Einträge löschen.
  for (const n of ['Klick-A x', 'Klick-B']) {
    const i = (await resNamen('personal')).indexOf(n);
    await liste.locator('.tb-verw-z').nth(i).locator('.tb-verw-x').click();
    await page.waitForTimeout(250);
  }
  return (await resNamen('personal')).join() === 'Alt-Eintrag' ? true : 'Aufräumen: ' + (await resNamen('personal')).join();
});
await einrichten(page, 'arten');
const listeNamen = (liste) => page.locator(`.ein-liste[data-liste="${liste}"] .tb-verw-n`).evaluateAll((l) => l.map((i) => i.value));
await check('Arten & Abschnitte: «+ Art» und «+ Abschnitt» legen an, Liste zeigt sie, ⌘Z nimmt zurück', async () => {
  await page.locator('#ein-art-add').click();
  await page.waitForTimeout(150);
  await neuName('Pyro-Effekt');
  if (!(await listeNamen('punktTypen')).includes('Pyro-Effekt')) return 'Art fehlt: ' + (await listeNamen('punktTypen')).join();
  await page.locator('#ein-abschnitt-add').click();
  await page.waitForTimeout(150);
  await neuName('Zugabe');
  if (!(await listeNamen('abschnitte')).includes('Zugabe')) return 'Abschnitt fehlt: ' + (await listeNamen('abschnitte')).join();
  await undoOhneFeld();
  await page.waitForTimeout(300);
  if ((await listeNamen('abschnitte')).includes('Zugabe')) return '⌘Z nimmt den Abschnitt nicht zurück';
  await page.screenshot({ path: join(here, 'shots', 'ein-arten.png') });
  return true;
});
await check('Status: Personal & Maschinen und Arten & Abschnitte tragen ✓, sobald etwas drinsteht', async () => {
  const st = async (b) => (await page.locator(`.ein-nav [data-ein="${b}"] .ein-st`).textContent()).trim();
  return (await st('res')) === '✓' && (await st('arten')) === '✓' ? true : `res «${await st('res')}» arten «${await st('arten')}»`;
});
await zumPlan(page);

console.log('\nERSTES EINRICHTEN');
const stufe = async (pg) => pg.locator('.ein-nav [aria-pressed="true"]').getAttribute('data-ein');
const eingerichtetGespeichert = (pg, name = 'Erst-Eins') => pg.evaluate(async (n) => {
  await new Promise((r) => setTimeout(r, 1200));
  const k = Object.keys(localStorage).find((x) => x.startsWith('bzp_p_') && JSON.parse(localStorage.getItem(x)).project.name === n);
  return k ? JSON.parse(localStorage.getItem(k)).project.eingerichtet : 'kein Plan';
}, name);
const neuAnlegen = async (pg, name) => {
  if (await pg.locator('#dlg').isHidden()) await projektMenue(pg, 'new-proj');   // Erststart: der Dialog steht schon
  await pg.waitForTimeout(300);
  await pg.fill('.dlg-f:first-child input', name);
  await pg.locator('.dlg-f:nth-child(2) input').fill('Halle 7');
  await pg.fill('#neu-von', '2027-06-01');
  await pg.fill('#neu-bis', '2027-06-03');
  await pg.locator('.dlg-t[data-k="festival"]').click();
  await pg.locator('.dlg-act .btn-p').click();
  await pg.waitForTimeout(900);
};
const ctxE = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
const pe = await ctxE.newPage();
const fehlerE = [];
pe.on('pageerror', (e) => fehlerE.push(e.message));
await pe.goto(BASE + '/index.html?plan=leer');
await pe.waitForTimeout(900);
await check('Neu führt durch die Schritte: Schrittleiste, Weiter 4x, «Fertig» → Plan, eingerichtet', async () => {
  await neuAnlegen(pe, 'Erst-Eins');
  if (!(await pe.locator('#ein-seite.ein-erst').isVisible())) return 'Seite nicht in .ein-erst offen';
  if ((await stufe(pe)) !== 'projekt') return 'nicht Schritt 1: ' + (await stufe(pe));
  if (!(await pe.locator('#ein-zurueck').isDisabled())) return '«Zurück» in Schritt 1 nicht gesperrt';
  if (await pe.locator('#ein-weiter').isDisabled()) return '«Weiter» trotz Namen gesperrt';
  const waag = await pe.locator('.ein-nav').evaluate((n) => getComputedStyle(n).flexDirection);
  if (waag !== 'row') return 'Schrittleiste nicht waagrecht: ' + waag;
  await pe.screenshot({ path: join(here, 'shots', 'ein-erst-1.png') });
  for (let i = 0; i < 4; i++) { await pe.locator('#ein-weiter').click(); await pe.waitForTimeout(150); }
  if ((await stufe(pe)) !== 'arten') return 'nicht Schritt 5: ' + (await stufe(pe));
  if ((await pe.locator('#ein-zu').textContent()).trim() !== 'Fertig') return '«Fertig» fehlt: ' + (await pe.locator('#ein-zu').textContent());
  if (await pe.locator('#ein-weiter').isVisible()) return '«Weiter» im letzten Schritt sichtbar';
  await pe.screenshot({ path: join(here, 'shots', 'ein-erst-5.png') });
  await pe.locator('#ein-zurueck').click();
  if ((await stufe(pe)) !== 'res') return '«Zurück» führt nicht zu Schritt 4';
  await pe.locator('#ein-weiter').click();
  await pe.locator('#ein-zu').click();
  await pe.waitForTimeout(300);
  if (!(await pe.locator('#bz').isVisible())) return 'Plan nach «Fertig» nicht sichtbar';
  if ((await eingerichtetGespeichert(pe)) !== true) return 'project.eingerichtet nicht true';
  await pe.locator('#rail-ein').click();
  await pe.waitForTimeout(200);
  if (await pe.locator('#ein-seite.ein-erst').count()) return 'erneut geöffnet noch in .ein-erst';
  if ((await pe.locator('.ein-nav').evaluate((n) => getComputedStyle(n).flexDirection)) !== 'column') return 'Seitenleiste nicht senkrecht';
  await zumPlan(pe);
  return true;
});
await check('Abbruch im Schritt 2 zählt als eingerichtet', async () => {
  await neuAnlegen(pe, 'Erst-Zwei');
  await pe.locator('#ein-weiter').click();
  await pe.waitForTimeout(150);
  if ((await stufe(pe)) !== 'phasen') return 'nicht Schritt 2';
  if ((await eingerichtetGespeichert(pe, 'Erst-Zwei')) !== false) return 'vor dem Verlassen nicht false (Messung wäre blind)';
  await pe.locator('#ein-zu').click();
  await pe.waitForTimeout(300);
  if (!(await pe.locator('#bz').isVisible())) return 'Plan nicht sichtbar';
  if ((await eingerichtetGespeichert(pe, 'Erst-Zwei')) !== true) return 'project.eingerichtet nicht true';
  await pe.locator('#rail-ein').click();
  await pe.waitForTimeout(200);
  if (await pe.locator('#ein-seite.ein-erst').count()) return 'nächstes Öffnen wieder geführt';
  await zumPlan(pe);
  return true;
});
await check('Verlassen über die Schiene zählt ebenfalls als eingerichtet', async () => {
  await neuAnlegen(pe, 'Erst-Drei');
  await pe.locator('.rail-m:not(.rail-ein)').first().click();
  await pe.waitForTimeout(300);
  if (await pe.locator('#ein-seite').isVisible()) return 'Seite noch offen';
  return (await eingerichtetGespeichert(pe, 'Erst-Drei')) === true ? true : 'eingerichtet nicht true';
});
await check('Projektwechsel schließt die offene Seite (Import eines anderen Plans)', async () => {
  await pe.locator('#rail-ein').click();
  await pe.waitForTimeout(200);
  if (!(await pe.locator('#ein-seite').isVisible())) return 'Seite nicht offen vor dem Wechsel';
  await festivalMitDaten(pe, 'Erst-Import', { loadIn: '2027-02-01T06:00' });
  await pe.waitForTimeout(1000);
  if (await pe.locator('#ein-seite').isVisible()) return '#ein-seite noch sichtbar';
  if (!(await pe.locator('#bz').isVisible())) return '#bz nicht sichtbar';
  return (await pe.locator('#proj-name').textContent()) === 'Erst-Import' ? true : 'falsches Projekt';
});
await check('Erstes Einrichten ohne JS-Fehler', async () => (fehlerE.length ? fehlerE[0] : true));
await ctxE.close();
{
  const seeden = async (plan, id, live) => {
    const c = await neuerKontext(browser, { timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
    const pid = await c.planDazu(plan);   // Plan liegt auf dem Server, wird aktives Projekt
    await c.addInitScript(([i, l]) => {
      try {
        if (localStorage.getItem('bzp_seeded_plan') === '1') return;
        localStorage.setItem('bzp_seeded_plan', '1');
        localStorage.setItem('bzp_active', i);
        if (l) localStorage.setItem('bzp_live', '1');
      } catch { /* */ }
    }, [pid, live]);
    const p = await c.newPage();
    await p.goto(BASE + '/index.html?plan=leer');
    await p.waitForTimeout(1500);
    return { c, p };
  };
  await check('Bestandsplan öffnet mit Seitenleiste (Klassentreffen-Fixture)', async () => {
    const { plan, id } = planSeed('klassentreffen-festival.json');
    const { c, p } = await seeden(plan, id, false);
    try {
      if (await p.locator('#ein-seite').isVisible()) return 'Seite beim Start offen';
      await p.locator('#rail-ein').click();
      await p.waitForTimeout(200);
      if (await p.locator('#ein-seite.ein-erst').count()) return '.ein-erst bei Bestandsplan';
      return (await p.locator('#ein-seite').isVisible()) ? true : 'Seite nicht offen';
    } finally { await c.close(); }
  });
  await check('Live-Monitor zeigt nie die Seite, auch bei eingerichtet:false', async () => {
    const { plan, id } = planSeed('klassentreffen-festival.json');
    plan.project.eingerichtet = false;
    const { c, p } = await seeden(plan, id + 'x', true);
    try {
      if (await p.locator('#ein-seite').isVisible()) return '#ein-seite sichtbar';
      return (await p.locator('#bz').isVisible()) ? true : '#bz nicht sichtbar';
    } finally { await c.close(); }
  });
}

console.log('\nBEDARF-STATUS (⏳ ✓ ✕, Offene Bedarfe)');
await festivalMitDaten(page, 'Bedarf-Status', { loadIn: '2026-10-05T06:00' });
await page.waitForTimeout(1000);
await zumPlan(page);
await page.locator('[data-view="gantt"]').click();
await page.waitForTimeout(400);
await page.locator('.bz-bar').first().click();
await page.waitForTimeout(300);
const bsOffen = () => page.locator('.bd-oz', { hasText: 'Runner' }).count();
const bsPanel = async () => {   // Gantt, ersten Balken wählen: Panel zeigt dessen Zuweisungen
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(300);
  await page.locator('.bz-bar').first().click();
  await page.waitForTimeout(300);
};
let bsVorher = 0;
await check('Zuweisung anlegen → im Panel ⏳ (Symbol, nicht nur Farbe) mit Klartext im title', async () => {
  await page.locator('.ins-res-add', { hasText: 'Personal' }).click();
  await page.waitForTimeout(150);
  await page.locator('.rp-such').fill('Runner');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const m = page.locator('.ins-res-row .res-st').last();
  if ((await m.textContent()).trim() !== '⏳') return 'Symbol: ' + (await m.textContent());
  if (!(await m.getAttribute('title')).startsWith('Angefragt')) return 'title: ' + (await m.getAttribute('title'));
  return true;
});
await check('«Offene Bedarfe» zeigt die Zeile; «✓ Bestätigen» → Zeile verschwindet, Panel zeigt ✓', async () => {
  await page.locator('[data-view="bedarf"]').click();
  await page.locator('[data-bedarf="personal"]').click();
  await page.waitForTimeout(300);
  bsVorher = await bsOffen();
  if (bsVorher < 1) return 'Runner nicht in «Offene Bedarfe»';
  // Das Raster zeigt nur Bezeichnungen, die im Plan vorkommen (nicht den ganzen Katalog).
  const gruppen = await page.locator('.bd-group').allTextContents();
  if (gruppen.length > 4 || !gruppen.some((g) => g.includes('Runner'))) return 'Raster-Gruppen: ' + gruppen.join(' | ');
  await page.screenshot({ path: join(here, 'shots', 'bedarf-offen.png') });
  await page.locator('#theme-toggle').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(here, 'shots', 'bedarf-offen-dunkel.png') });
  await page.locator('#theme-toggle').click();
  await page.waitForTimeout(200);
  await page.locator('.bd-oz', { hasText: 'Runner' }).last().locator('.bd-ja').click();
  await page.waitForTimeout(300);
  if ((await bsOffen()) !== bsVorher - 1) return 'Zeile blieb: ' + bsVorher + ' → ' + (await bsOffen());
  await bsPanel();
  const m = page.locator('.ins-res-row .res-st').last();
  return (await m.textContent()).trim() === '✓' ? true : 'Panel: ' + (await m.textContent());
});
await check('Anzahl ändern → wieder ⏳; ✓ im Panel, dann ein Undo → ⏳', async () => {
  await page.locator('.ins-res-n').last().fill('3');
  await page.locator('.ins-res-n').last().press('Tab');
  await page.waitForTimeout(300);
  let m = page.locator('.ins-res-row .res-st').last();
  if ((await m.textContent()).trim() !== '⏳') return 'nach Änderung: ' + (await m.textContent());
  await page.locator('.ins-res-row').last().locator('.res-st-b[title="Bestätigen"]').click();
  await page.waitForTimeout(300);
  m = page.locator('.ins-res-row .res-st').last();
  if ((await m.textContent()).trim() !== '✓') return 'nach ✓: ' + (await m.textContent());
  await page.locator('#undo').click();
  await page.waitForTimeout(300);
  m = page.locator('.ins-res-row .res-st').last();
  return (await m.textContent()).trim() === '⏳' ? true : 'nach Undo: ' + (await m.textContent());
});
await check('Ablehnen fragt einen Grund (kein Browser-Dialog); ✕ mit Notiz im title; Zeile fällt aus «Offene Bedarfe»', async () => {
  await page.locator('.ins-res-row').last().locator('.res-st-b[title="Ablehnen"]').click();
  await page.waitForTimeout(200);
  await page.locator('.tb-neuart-n').fill('kein Personal frei');
  await page.locator('.tb-neuart-a .btn-p').click();
  await page.waitForTimeout(300);
  const m = page.locator('.ins-res-row .res-st').last();
  if ((await m.textContent()).trim() !== '✕') return 'Symbol: ' + (await m.textContent());
  if (!(await m.getAttribute('title')).includes('kein Personal frei')) return 'Notiz fehlt im title';
  await page.locator('[data-view="bedarf"]').click();
  await page.waitForTimeout(300);
  return (await bsOffen()) === bsVorher - 1 ? true : 'abgelehnte Zeile noch offen: ' + (await bsOffen());
});
await check('«Alle bestätigen» je Gruppe = EIN Undo-Schritt', async () => {
  const n = await page.locator('.bd-oz').count();
  if (n < 2) return 'weniger als zwei offene Zeilen (' + n + ') — Fixture ohne Bedarf?';
  const g = page.locator('.bd-og').first();
  const inGruppe = await page.evaluate(() => {
    const k = document.querySelector('.bd-og'); let c = 0;
    for (let x = k.nextElementSibling; x && x.classList.contains('bd-oz'); x = x.nextElementSibling) c++;
    return c;
  });
  await g.locator('.bd-alle').click();
  await page.waitForTimeout(300);
  const nach = await page.locator('.bd-oz').count();
  if (nach !== n - inGruppe) return 'offen ' + n + ' → ' + nach + ' (Gruppe ' + inGruppe + ')';
  await page.locator('#undo').click();
  await page.waitForTimeout(300);
  return (await page.locator('.bd-oz').count()) === n ? true : 'ein Undo stellte nicht alle her';
});

console.log('\nENDREVIEW TEIL 1 (leere Bedarfsauswahl, Tab+Enter im Picker)');
await check('Bedarf: Auswahl ohne Bedarf dieser Art → «In dieser Auswahl kein Maschinenbedarf», nicht «Kein Zeitraum»', async () => {
  await bsPanel();
  await page.locator('.ins-res-add', { hasText: 'Maschine' }).click();
  await page.waitForTimeout(150);
  await page.locator('.rp-such').fill('Scheren');
  await page.waitForTimeout(150);
  if (!(await page.locator('.rp-item').count())) return 'Vorbedingung: Picker findet keine Maschine «Scheren»';
  await page.locator('.rp-item').first().click();
  await page.waitForTimeout(300);
  await page.locator('[data-view="bedarf"]').click();
  await page.locator('[data-bedarf="maschine"]').click();
  await page.waitForTimeout(300);
  if (await page.locator('.bd-t').count() === 0) return 'Vorbedingung: Maschinenraster fehlt im Bauzeitenplan: ' + (await page.locator('.bd-empty').allTextContents()).join(' ') + ' / Zeilen ' + (await page.locator('.ins-res-row').count());
  await page.locator('.rail-m', { hasText: 'Showablauf' }).click({ timeout: 5000 });
  await page.waitForTimeout(500);
  const txt = await page.locator('.bd-empty').allTextContents();
  if (!txt.length) return 'kein Leer-Hinweis (Auswahl hat Maschinenbedarf?)';
  if (txt.join(' ').includes('Kein Zeitraum')) return 'falscher Hinweis: ' + txt.join(' ');
  return txt.join(' ').includes('kein Maschinenbedarf') ? true : 'Hinweis: ' + txt.join(' ');
});
await check('Picker: Tab auf einen Eintrag, Enter wählt den fokussierten (nicht die Markierung)', async () => {
  await page.locator('.rail-m', { hasText: 'Bauzeitenplan' }).click({ timeout: 5000 });
  await page.locator('[data-view="gantt"]').click();
  await page.waitForTimeout(300);
  await page.locator('.bz-bar').first().click();
  await page.waitForTimeout(300);
  await page.locator('.ins-res-add', { hasText: 'Personal' }).click();
  await page.waitForTimeout(150);
  const vorher = await page.locator('.ins-res-row').count();
  await page.keyboard.press('Tab');   // Suchfeld → erster Eintrag
  await page.keyboard.press('Tab');   // zweiter Eintrag; die Markierung bleibt auf dem ersten
  const f = await page.evaluate(() => {
    const x = document.activeElement;
    return x && x.classList.contains('rp-item')
      ? { rid: x.dataset.rid, label: x.textContent.replace('✓', '').trim() } : null;
  });
  if (!f) return 'Tab landete nicht auf einem Eintrag';
  const aktiv = await page.locator('.rp-item.is-aktiv').first().getAttribute('data-rid');
  if (f.rid === aktiv) return 'Vorbedingung: fokussierter = markierter Eintrag';
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  if (await page.locator('.rp-pop').count()) return 'Picker nach Enter offen';
  if ((await page.locator('.ins-res-row').count()) !== vorher + 1) return 'keine Zuweisung';
  const zeile = await page.locator('.ins-res-row').last().textContent();
  return zeile.includes(f.label) ? true : 'gewählt wurde «' + zeile.trim() + '», fokussiert war «' + f.label + '»';
});

console.log('\nFREMDE DATEN (res-Anzahl als HTML-Text)');
await check('Text in res[].n wird nicht als HTML ausgeführt, Crew rechnet ihn als 1, nichts geht an den Server zurück', async () => {
  const cx = await browser.newContext({ timezoneId: ZONE, viewport: { width: 1600, height: 950 } });
  try {
    const r = await planLaden(cx, 'klassentreffen-festival.json', { frisch: true });
    stops.push(r.stop);
    const hole = async (coll) => (await r.pb.su('GET', `/api/collections/${coll}/records?perPage=500&filter=` + encodeURIComponent(`plan_id="${r.id}"`))).body.items;
    const gewerke = new Set((await hole('gewerke')).filter((g) => (g.daten.art || 'gewerk') === 'gewerk').map((g) => g.eid));
    const alle = await hole('vorgaenge');
    const eltern = new Set(alle.map((x) => x.daten.parent).filter(Boolean));
    const rec = alle.find((x) => gewerke.has(x.daten.gewerk) && !eltern.has(x.eid) && !x.daten.bereitstellung && x.daten.start);
    if (!rec) return 'Vorbedingung: kein passender Vorgang';
    // Alle anderen auf «geplant»: die Kennzahl «Crew» zählt dann genau diese eine Zeile
    for (const x of alle) {
      if (x !== rec && x.daten.status === 'laeuft') await r.pb.su('PATCH', '/api/collections/vorgaenge/records/' + x.id, { daten: { ...x.daten, status: 'geplant' } });
    }
    const daten = { ...rec.daten, status: 'laeuft', res: [{ rid: 'crew', n: '<img src=x onerror="window.__xss=1">', von: null, bis: null }] };
    const w = await r.pb.su('PATCH', '/api/collections/vorgaenge/records/' + rec.id, { daten });
    if (!w.ok) return 'Schreiben: ' + JSON.stringify(w.body);
    const pg = await cx.newPage();
    const fehler = [];
    pg.on('pageerror', (e) => fehler.push(e.message));
    await pg.goto(BASE + '/index.html?plan=leer');
    await pg.waitForSelector('#kpis .kpi', { timeout: 30000 });
    await pg.waitForTimeout(1500);
    if (await pg.evaluate(() => window.__xss)) return 'eingeschleuster Code lief';
    if (await pg.locator('#kpis img').count()) return 'img in #kpis';
    const crew = await pg.locator('#kpis .kpi', { has: pg.locator('.kpi-k', { hasText: 'Crew' }) }).locator('.kpi-v').textContent();
    if (crew !== '1') return 'Crew: ' + crew;
    if (!(await pg.locator('#legend .legend-i .bz-dot').count())) return 'Legende leer';
    const nach = (await hole('vorgaenge')).find((x) => x.id === rec.id);
    if (nach.updated !== w.body.updated || nach.rev !== w.body.rev) return 'Datensatz wurde beim Laden zurückgeschrieben';
    return fehler.length ? fehler[0] : true;
  } finally { await cx.close(); }
});

if (errors.length) { console.log('\n  ✗ Fehler auf der Seite:'); errors.slice(0, 8).forEach((e) => console.log('      ' + e)); problems += errors.length; }
else console.log('\n  ✓ keine JS-Fehler');

} finally {
  await browser.close().catch(() => {}); server.close();
  for (const st of stops) await st().catch(() => {});
}
console.log(problems ? `\n${problems} Problem(e).\n` : `\nAlle Prüfungen bestanden${skipped ? `, ${skipped} übersprungen` : ''}.\n`);
process.exit(problems ? 1 : 0);
