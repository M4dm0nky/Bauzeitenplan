// AMK-Plan importieren und im Browser prüfen.
import { firefox } from 'playwright-core';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { mustFirefox, chromiumExe } from './browsers.mjs';
import { createServer } from 'node:http';
import { FIXTURES, planLaden } from './plan-fixture.mjs';
const here = dirname(fileURLToPath(import.meta.url)); const root = join(here, '..');
mkdirSync(join(here, 'shots'), { recursive: true });
const exe = mustFirefox();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const server = createServer((q, s) => {
  const rel = normalize(decodeURIComponent(q.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const f = join(root, /^[\\/]$/.test(rel) ? 'index.html' : rel);
  if (!f.startsWith(root) || !existsSync(f)) { s.writeHead(404); return s.end('x'); }
  s.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
  s.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const b = await firefox.launch({ executablePath: exe });
let stopPb = async () => {};
let bad = 0;
try {
// Uhr auf den Aufbautag stellen, damit die Ansicht sinnvoll steht
const ctx = await b.newContext({ viewport: { width: 1600, height: 950 } });
// Angemeldet, aber ohne Plan: der Import läuft über den Server-Weg (Import-Knopf → planAnlegen)
stopPb = (await planLaden(ctx, null, { frisch: true })).stop;
const p = await ctx.newPage();
await p.clock.install({ time: new Date('2026-07-17T09:40:00') });
const errors = [];
p.on('pageerror', (e) => errors.push('JS: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const zoomWahl = async (pg, z) => { await pg.click('#zoom-stufe'); await pg.locator('.mn .mn-i', { hasText: z[0].toUpperCase() + z.slice(1) }).click(); };
const check = async (name, fn) => {
  let r; try { r = await fn(); } catch (e) { r = 'Ausnahme: ' + e.message; }
  if (r === true) console.log('  ✓ ' + name); else { console.log('  ✗ ' + name + ': ' + r); bad++; }
};

await p.goto('http://127.0.0.1:' + server.address().port + '/index.html?plan=leer');
await p.waitForTimeout(700);

console.log('\nAMK IMPORTIEREN');
await p.locator('.dlg-act .btn', { hasText: 'JSON importieren' }).click();
await p.locator('#import-file').setInputFiles(join(FIXTURES, 'amk-singleshow.json'));
await p.waitForTimeout(1200);

await check('Projekt heißt richtig', async () =>
  (await p.locator('#proj-name').textContent()).includes('WinterMoosKapelle') ? true : 'Name falsch');
await check('8 Gewerke', async () => {
  const n = await p.locator('.legend-i').count();
  return n === 8 ? true : n + ' statt 8';
});
await check('kein Gewerk braucht Schraffur', async () => {
  const n = await p.locator('.legend-i .bz-dot[data-tex]').count();
  return n === 0 ? true : n + ' schraffierte';
});
await check('37 Vorgänge', async () => {
  const t = await p.locator('.kpi', { hasText: 'Vorgänge' }).locator('.kpi-v').textContent();
  return t.trim() === '37' ? true : t;
});
await check('Suche findet einen Zieltermin («Showende», gewerk «projekt») und springt hin', async () => {
  await p.fill('#suche', 'showende');
  await p.waitForTimeout(250);
  const n = await p.locator('#suche-liste .suche-i').count();
  if (n < 1) return 'keine Treffer: ' + (await p.locator('#suche-liste').innerText());
  await p.keyboard.press('Enter');
  await p.waitForTimeout(500);
  const panel = await p.locator('#ins').innerText().catch(() => '');
  return /showende/i.test(panel) ? true : 'Panel ohne «Showende»: ' + panel.slice(0, 60);
});
await check('Plan startet OHNE Konflikte', async () =>
  (await p.locator('#resolve').isHidden()) ? true : 'Konfliktknopf sichtbar');
await check('Balken sind sichtbar (Ansicht steht beim Aufbau)', async () => {
  const vis = await p.locator('.bz-bar').evaluateAll((ns, w) =>
    ns.filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.right > 240 && r.left < w; }).length, 1600);
  return vis >= 8 ? true : `nur ${vis} im Bild`;
});
await check('geschätzte Balken sind gestrichelt markiert', async () => {
  const n = await p.locator('.bz-bar.is-estimated').count();
  return n >= 20 ? true : `nur ${n} markiert (erwartet 25)`;
});
await check('Vorgänge mit PDF-Zeiten sind NICHT markiert', async () => {
  const r = await p.evaluate(() => {
    const bar = [...document.querySelectorAll('.bz-bar')].find((n) =>
      (n.querySelector('.bz-bar-t') || {}).textContent === 'Aufbau LED Backwall');
    return bar ? bar.classList.contains('is-estimated') : 'nicht gefunden';
  });
  return r === false ? true : 'Aufbau LED Backwall ist als Schätzung markiert: ' + r;
});
await check('drei Meilensteine', async () => {
  const n = await p.locator('.bz-ms').count();
  return n === 3 ? true : n + ' statt 3';
});
await zoomWahl(p, 'stunden');
await p.waitForTimeout(300);
await p.click('#now'); await p.waitForTimeout(500);
await p.screenshot({ path: join(here, 'shots', 'amk-aufbau.png') });

console.log('\nQUELLENTREUE IM BROWSER');
await check('Notiz enthält Ansprechpartner und Firma', async () => {
  const id = await p.evaluate(() => {
    const l = [...document.querySelectorAll('.bz-lab-name')].find((x) => x.textContent === 'Motoren LoadIn & Setup');
    return l ? l.closest('.bz-lab').dataset.task : null;
  });
  if (!id) return 'Vorgang nicht gefunden';
  await p.locator(`.bz-lab[data-task="${id}"]`).click();
  await p.waitForTimeout(400);
  const t = await p.locator('.ins-f', { hasText: 'Notiz' }).locator('textarea').inputValue();
  return /Olaf/.test(t) && /TragRig/.test(t) ? true : 'Notiz: ' + t;
});
await check('Häkchen «Dauer geschätzt» ist gesetzt', async () => {
  const c = await p.locator('.ins-check', { hasText: 'Dauer geschätzt' }).locator('input').isChecked();
  return c ? true : 'nicht gesetzt';
});
await p.screenshot({ path: join(here, 'shots', 'amk-panel.png') });

console.log('\nDIE EINE VERKNÜPFUNG AUS DEM PDF');
await zoomWahl(p, 'wochen'); await p.waitForTimeout(300);
await check('«Leitern runter» hat zwei Vorgänger', async () => {
  const id = await p.evaluate(() => {
    const l = [...document.querySelectorAll('.bz-lab-name')].find((x) => x.textContent === 'Leitern runter');
    return l ? l.closest('.bz-lab').dataset.task : null;
  });
  if (!id) return 'nicht gefunden';
  await p.locator(`.bz-lab[data-task="${id}"]`).click();
  await p.waitForTimeout(400);
  const t = await p.locator('.ins-deps').textContent();
  return /Laden an Dock/.test(t) && /Set weg/.test(t) ? true : 'Verknüpfungen: ' + t;
});
await p.screenshot({ path: join(here, 'shots', 'amk-abbau.png') });

if (errors.length) { console.log('\n  ✗ Fehler:'); errors.slice(0, 5).forEach((e) => console.log('      ' + e)); bad += errors.length; }
else console.log('\n  ✓ keine JS-Fehler');
} finally {
  await b.close().catch(() => {}); server.close();
  await stopPb().catch(() => {});
}
console.log(bad ? `\n${bad} Problem(e).\n` : '\nAlle Prüfungen bestanden.\n');
process.exit(bad ? 1 : 0);
