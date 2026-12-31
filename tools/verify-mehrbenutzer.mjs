// Mehrbenutzer-Prüfung im echten Browser (Firefox) gegen eine lokale PocketBase.
//   node tools/verify-mehrbenutzer.mjs [--nur ANMELDUNG|ZWEI_NUTZER|IMPORT|OFFLINE|MONITOR|MONITOR_ABGELAUFEN|ABMELDEN|KOPIEN|ALTE_PLAENE|MITGLIEDER|VERWALTUNG|FIXRUNDE|SAMMELVORGANG|UNDO_BEDARF|START_OFFLINE|ZWEI_TABS|NEU_LADEN|DAUERHAFT_5XX|CHEF_ONLINE|CHEF_OFFLINE|CHEF_BASIS|CHEF_TABS]
// ANMELDUNG: login.html — falsches/richtiges Passwort, «Passwort vergessen», Einladung (neues Konto,
// vorhandenes Konto, ungültig), Passwort zurücksetzen (Mail über einen kleinen lokalen SMTP-Empfänger).
// Task 11 ergänzt weitere Abschnitte in ABSCHNITTE. Alle Passwörter entstehen zur Laufzeit.
import { firefox } from 'playwright-core';
import { createServer } from 'node:http';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { mustFirefox } from './browsers.mjs';
import { smtpEmpfaenger, qp } from './smtp-fang.mjs';
import { createPb } from '../js/pb.js';
import { createServerPlan } from '../js/server.js';
import { createStore } from '../js/store.js';
import { deserialize } from '../js/persistence.js';
import { startePb, kontoAnlegen, anmelden as anmeldenRoh } from './pb-lokal.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const shots = join(here, 'shots');
mkdirSync(shots, { recursive: true });
const exe = mustFirefox();
if (!exe || !existsSync(exe)) { console.error('Firefox nicht gefunden. Einmalig: npx playwright install firefox'); process.exit(1); }

let fehler = 0;
const ok = (b, text, extra = '') => { console.log(`${b ? '✓' : '✗'} ${text}${b ? '' : ' ' + extra}`); if (!b) fehler++; };
const pw = () => 'Pw-' + randomBytes(9).toString('hex'); // ≥ 10 Zeichen

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
function statischerServer() {
  const s = createServer((req, res) => {
    const rel = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    const file = join(root, /^[\\/]$/.test(rel) ? 'index.html' : rel);
    if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(s)));
}

// SMTP-Empfänger (tools/smtp-fang.mjs): sammelt Mails, damit der Reset-Link aus der echten PB-Mail kommt.

async function ANMELDUNG({ pb, base, browser, smtp }) {
  console.log('— ANMELDUNG');
  const api = encodeURIComponent(pb.url);
  const seite = (extra = '') => `${base}/login.html?api=${api}${extra}`;
  const neu = async (scheme = 'dark') => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, serviceWorkers: 'block', colorScheme: scheme });
    const page = await ctx.newPage();
    const posts = [];
    page.on('request', (r) => { if (r.method() === 'POST') posts.push(r.url()); });
    page.on('dialog', (d) => { ok(false, 'Browser-Dialog erschienen: ' + d.type()); d.dismiss(); });
    return { ctx, page, posts };
  };
  const hinweis = (page) => page.locator('#lg-hinweis');
  const text = async (page) => ((await hinweis(page).isVisible()) ? (await hinweis(page).textContent()).trim() : null);
  const auth = (page) => page.evaluate(() => localStorage.getItem('bzp_auth'));
  const mitglied = async (userId, planId) => (await pb.su('GET', `/api/collections/mitglieder/records?filter=${encodeURIComponent(`plan_id="${planId}" && user_id="${userId}"`)}`)).body.items[0];
  const einladung = async (email, extra = {}) => {
    const r = await pb.su('POST', '/api/collections/einladungen/records', { plan_id: 'planA', email, rolle: 'gewerkeleiter', gewerke: ['g1'], token: 'T'.repeat(32), ablauf: '2099-01-01 00:00:00.000Z', ...extra });
    if (!r.ok || !r.body.token) throw new Error('Einladung: ' + JSON.stringify(r.body));
    return r.body;
  };

  const PW = pw();
  const konto = await kontoAnlegen(pb, { email: 'Anna@BZP.test', name: 'Anna', passwort: PW });

  // 1) Falsches Passwort: Hinweis, keine Weiterleitung, nichts gespeichert
  {
    const { ctx, page } = await neu();
    await page.goto(seite());
    await page.fill('#a-email', 'anna@bzp.test'); await page.fill('#a-pw', 'falsch-falsch-1');
    await page.click('#f-anmelden button[type=submit]');
    await hinweis(page).waitFor({ timeout: 8000 });
    ok(/stimmt nicht/.test(await text(page)) && (await hinweis(page).getAttribute('data-art')) === 'fehler', 'falsches Passwort → Hinweis (fehler)', await text(page));
    ok(page.url().includes('login.html'), 'falsches Passwort → keine Weiterleitung', page.url());
    ok((await auth(page)) === null, 'falsches Passwort → bzp_auth leer');
    ok((await page.evaluate(() => getComputedStyle(document.getElementById('lg-hinweis'), '::before').content)).includes('\u2715'), 'Fehlerhinweis trägt ✕ (zweite Kodierung)');
    await page.screenshot({ path: join(shots, 'login.png') }); // dunkel, mit Fehlerhinweis
    await ctx.close();
  }
  // 2) Richtiges Passwort (E-Mail mit Großbuchstaben) → index.html, Projektdialog
  {
    const { ctx, page } = await neu();
    await page.goto(seite());
    await page.fill('#a-email', ' Anna@BZP.test '); await page.fill('#a-pw', PW);
    await page.click('#f-anmelden button[type=submit]');
    await page.waitForURL(/index\.html/, { timeout: 10000 });
    ok(new URL(page.url()).searchParams.get('api') === pb.url, '?api= wird an index.html weitergereicht', page.url());
    const a = JSON.parse(await auth(page) || 'null');
    ok(!!a?.token && a.record?.id === konto.id, 'bzp_auth gespeichert (Token + Konto)');
    // Auf den Dialogkopf selbst warten (Issue #13): unter Last steht die Box vor ihrem Inhalt.
    const dlgKopf = page.locator('#dlg .dlg-h', { hasText: 'Bauzeitenplan' });
    await dlgKopf.waitFor({ timeout: 30000 }).catch(() => {});
    ok(await dlgKopf.isVisible(), 'Projektdialog sichtbar');
    await ctx.close();
  }
  // 3) Passwort vergessen: gleicher Text für bekannte und unbekannte Adresse
  {
    const { ctx, page, posts } = await neu();
    await page.goto(seite());
    await page.click('#a-vergessen');
    ok(await page.locator('#f-vergessen').isVisible() && !(await page.locator('#f-anmelden').isVisible()), '«Passwort vergessen» zeigt das eigene Formular');
    const antworten = [];
    for (const m of ['anna@bzp.test', 'unbekannt@bzp.test']) {
      await page.fill('#v-email', m); await page.click('#f-vergessen button[type=submit]');
      await page.waitForFunction(() => document.getElementById('lg-hinweis').dataset.art === 'ok' && !document.getElementById('lg-hinweis').hidden, null, { timeout: 8000 });
      antworten.push(await text(page));
      await page.evaluate(() => { document.getElementById('lg-hinweis').hidden = true; document.getElementById('lg-hinweis').dataset.art = ''; });
    }
    ok(antworten[0] === 'Wenn die Adresse bekannt ist, kommt eine Mail.' && antworten[0] === antworten[1], 'Antwort immer gleich', JSON.stringify(antworten));
    ok(posts.filter((u) => u.includes('request-password-reset')).length === 2, 'beide Anfragen an request-password-reset');
    await ctx.close();
  }
  // 4) Einladung: neues Konto
  const e1 = await einladung('Neu@BZP.test');
  ok(e1.link.startsWith(`${base}/login.html?einladung=`), 'Einladungslink zeigt auf login.html der App', e1.link);
  {
    const { ctx, page, posts } = await neu();
    await page.goto(seite('&einladung=' + e1.token));
    ok(await page.locator('#f-einladung').isVisible(), 'Einladungslink → Formular Name + Passwort');
    const sendeE = () => page.click('#f-einladung button[type=submit]');
    const vorher = () => posts.filter((u) => u.includes('/api/bzp/einladung')).length;
    await page.fill('#e-name', 'Neu Nutzer'); await page.fill('#e-pw', 'kurz'); await page.fill('#e-pw2', 'kurz'); await sendeE();
    ok(/mindestens 10/.test(await text(page)) && vorher() === 0, 'zu kurzes Passwort → Hinweis, nichts gesendet', await text(page));
    const P = pw();
    await page.fill('#e-pw', P); await page.fill('#e-pw2', P + 'x'); await sendeE();
    ok(/nicht gleich/.test(await text(page)) && vorher() === 0, 'Passwörter verschieden → Hinweis, nichts gesendet', await text(page));
    await page.fill('#e-pw2', P); await sendeE();
    await page.waitForURL(/index\.html/, { timeout: 10000 });
    const a = JSON.parse(await auth(page) || 'null');
    ok(a?.record?.email === 'neu@bzp.test' && a.record.name === 'Neu Nutzer', 'Einladung angenommen → angemeldet als neues Konto');
    const m = await mitglied(a.record.id, 'planA');
    ok(m && m.rolle === 'gewerkeleiter' && JSON.stringify(m.gewerke) === '["g1"]', 'im Plan mit eingeladener Rolle und Gewerken', JSON.stringify(m));
    await page.locator('#dlg .dlg-box').waitFor({ timeout: 10000 });
    await ctx.close();
  }
  // 4b) Fremde Sitzung in bzp_auth vorbelegt (kein Abmelden vorher): Einladung als neues Konto muss trotzdem klappen
  {
    const e = await einladung('frisch@bzp.test', { rolle: 'bearbeiter', gewerke: [] });
    const { ctx, page } = await neu();
    await page.goto(seite());
    await page.evaluate((a) => localStorage.setItem('bzp_auth', JSON.stringify(a)), { token: konto.token, record: { id: konto.id, email: 'anna@bzp.test' } });
    await page.goto(seite('&einladung=' + e.token));
    const P = pw();
    await page.fill('#e-name', 'Frisch'); await page.fill('#e-pw', P); await page.fill('#e-pw2', P);
    await page.click('#f-einladung button[type=submit]');
    await page.waitForURL(/index\.html/, { timeout: 10000 });
    const a = JSON.parse(await auth(page) || 'null');
    ok(a?.record?.email === 'frisch@bzp.test', 'fremde Sitzung vorbelegt → neues Konto ist angemeldet', JSON.stringify(a?.record?.email));
    const m = await mitglied(a?.record?.id, 'planA');
    ok(m && m.rolle === 'bearbeiter', 'fremde Sitzung vorbelegt → Mitgliedschaft mit eingeladener Rolle', JSON.stringify(m));
    await ctx.close();
  }
  // 5) Einladung mit unbekanntem Token → Hinweis, kein Wechsel
  {
    const { ctx, page } = await neu();
    await page.goto(seite('&einladung=' + 'x'.repeat(32)));
    await page.fill('#e-name', 'X'); const P = pw(); await page.fill('#e-pw', P); await page.fill('#e-pw2', P);
    await page.click('#f-einladung button[type=submit]');
    await hinweis(page).waitFor({ timeout: 8000 });
    ok(/unbekannt oder schon verwendet/.test(await text(page)) && page.url().includes('login.html'), 'unbekannter Token → Hinweis des Servers, Seite bleibt', await text(page));
    await ctx.close();
  }
  // 6) Einladung, obwohl das Konto inzwischen existiert → Wechsel auf «mit Konto annehmen»
  {
    const e = await einladung('spaet@bzp.test', { rolle: 'bearbeiter', gewerke: [] });
    const P = pw();
    const spaet = await kontoAnlegen(pb, { email: 'spaet@bzp.test', name: 'Spät', passwort: P });
    const { ctx, page } = await neu();
    await page.goto(seite('&einladung=' + e.token));
    await page.fill('#e-name', 'Spät'); const Q = pw(); await page.fill('#e-pw', Q); await page.fill('#e-pw2', Q);
    await page.click('#f-einladung button[type=submit]');
    await page.locator('#f-anmelden').waitFor({ state: 'visible', timeout: 8000 });
    ok(/schon ein Konto/.test(await text(page)) && /annehmen/.test(await page.locator('#a-knopf').textContent()), 'vorhandenes Konto → Anmeldeformular «Anmelden und annehmen»', await text(page));
    await page.fill('#a-email', 'spaet@bzp.test'); await page.fill('#a-pw', P);
    await page.click('#f-anmelden button[type=submit]');
    await page.waitForURL(/index\.html/, { timeout: 10000 });
    const m = await mitglied(spaet.id, 'planA');
    ok(m && m.rolle === 'bearbeiter', 'vorhandenes Konto: nach Anmeldung im Plan mit Rolle', JSON.stringify(m));
    await ctx.close();
  }
  // 7) Passwort zurücksetzen mit dem Token aus der echten Mail
  {
    const r = await pb.su('PATCH', '/api/settings', { smtp: { enabled: true, host: '127.0.0.1', port: smtp.port, tls: false, username: '', password: '' }, meta: { senderAddress: 'bzp@bzp.test', senderName: 'BZP' } });
    if (!r.ok) throw new Error('SMTP setzen: ' + JSON.stringify(r.body));
    // eigenes Konto: PocketBase sendet an dieselbe Adresse höchstens alle 2 Minuten eine Reset-Mail (Schritt 3 hat Anna verbraucht)
    const PWB = pw();
    await kontoAnlegen(pb, { email: 'berta@bzp.test', name: 'Berta', passwort: PWB });
    const { ctx, page } = await neu();
    await page.goto(seite());
    await page.click('#a-vergessen');
    await page.fill('#v-email', 'berta@bzp.test'); await page.click('#f-vergessen button[type=submit]');
    const bis = Date.now() + 10000;
    while (!smtp.mails.length && Date.now() < bis) await new Promise((x) => setTimeout(x, 100));
    ok(smtp.mails.length === 1, 'PocketBase hat die Reset-Mail gesendet');
    const m = qp(smtp.mails[0] || '').match(/login\.html\?reset=([A-Za-z0-9._-]+)/);
    ok(!!m, 'Mail enthält Link auf login.html?reset=…');
    const neuesPw = pw();
    await page.goto(seite('&reset=' + (m ? m[1] : 'x')));
    ok(await page.locator('#f-reset').isVisible(), '?reset= → Formular «Neues Passwort»');
    await page.fill('#r-pw', neuesPw); await page.fill('#r-pw2', neuesPw + 'x'); await page.click('#f-reset button[type=submit]');
    ok(/nicht gleich/.test(await text(page)), 'Reset: Passwörter verschieden → Hinweis', await text(page));
    await page.fill('#r-pw2', neuesPw); await page.click('#f-reset button[type=submit]');
    await page.locator('#f-fertig').waitFor({ state: 'visible', timeout: 8000 });
    ok((await page.evaluate(() => getComputedStyle(document.getElementById('lg-hinweis'), '::before').content)).includes('\u2713'), 'Erfolgshinweis trägt ✓');
    ok(/geändert/.test(await text(page)) && (await hinweis(page).getAttribute('data-art')) === 'ok', 'Reset → «Passwort geändert» (ok)', await text(page));
    let alt = true, neuOk = false;
    try { await anmeldenRoh(pb.url, 'berta@bzp.test', PWB); } catch { alt = false; }
    try { await anmeldenRoh(pb.url, 'berta@bzp.test', neuesPw); neuOk = true; } catch { /* bleibt false */ }
    ok(!alt && neuOk, 'altes Passwort ungültig, neues gilt');
    await page.click('#z-anmelden');
    await page.locator('#f-anmelden').waitFor({ state: 'visible', timeout: 8000 });
    ok(true, '«Zur Anmeldung» führt zurück');
    // ungültiger/benutzter Token → Hinweis
    await page.goto(seite('&reset=' + (m ? m[1] : 'x')));
    await page.fill('#r-pw', neuesPw); await page.fill('#r-pw2', neuesPw); await page.click('#f-reset button[type=submit]');
    await hinweis(page).waitFor({ timeout: 8000 });
    ok(/ungültig oder abgelaufen/.test(await text(page)) && (await hinweis(page).getAttribute('data-art')) === 'fehler', 'benutzter/ungültiger Reset-Link → Hinweis (fehler)', await text(page));
    await ctx.close();
  }
  // 7b) E-Mail bestätigen mit dem Token aus der echten Mail (?verify=)
  {
    // kontoAnlegen setzt verified=true (dann sendet PocketBase nichts): eigenes Konto auf false stellen
    const k = await kontoAnlegen(pb, { email: 'carla@bzp.test', name: 'Carla', passwort: pw() });
    ok((await pb.su('PATCH', `/api/collections/users/records/${k.id}`, { verified: false })).ok, 'Konto auf verified=false gestellt');
    const vorher = smtp.mails.length;
    const anf = await fetch(pb.url + '/api/collections/users/request-verification', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'carla@bzp.test' }) });
    ok(anf.status === 204, 'request-verification angenommen', String(anf.status));
    const bis = Date.now() + 10000;
    while (smtp.mails.length <= vorher && Date.now() < bis) await new Promise((x) => setTimeout(x, 100));
    const m = qp(smtp.mails[vorher] || '').match(/login\.html\?verify=([A-Za-z0-9._-]+)/);
    ok(!!m, 'Mail enthält Link auf login.html?verify=…');
    const { ctx, page } = await neu();
    await page.goto(seite('&verify=' + (m ? m[1] : 'x')));
    await page.locator('#f-fertig').waitFor({ state: 'visible', timeout: 8000 });
    ok(/E-Mail-Adresse ist bestätigt/.test(await text(page)) && (await hinweis(page).getAttribute('data-art')) === 'ok', '?verify= (gültig) → «E-Mail-Adresse ist bestätigt» (ok)', await text(page));
    ok((await pb.su('GET', `/api/collections/users/records/${k.id}`)).body.verified === true, 'verified am Konto ist true');
    await page.goto(seite('&verify=x'));
    await hinweis(page).waitFor({ timeout: 8000 });
    ok(/ungültig oder abgelaufen/.test(await text(page)) && (await hinweis(page).getAttribute('data-art')) === 'fehler', '?verify=x (ungültig) → Hinweis (fehler)', await text(page));
    await page.screenshot({ path: join(shots, 'login-verify-fehler.png') });
    await ctx.close();
  }
  // 8) Hell: die Seite lädt und der Kontrast der Karte stimmt grob (Text ≠ Grund)
  {
    const { ctx, page } = await neu('light');
    await page.goto(seite());
    const f = await page.evaluate(() => { const k = getComputedStyle(document.querySelector('.lg-karte')); return [k.backgroundColor, getComputedStyle(document.querySelector('.lg-titel')).color]; });
    ok(f[0] !== f[1], 'hell: Karte und Titel unterscheiden sich', f.join(' / '));
    await page.screenshot({ path: join(shots, 'login-hell.png') });
    await ctx.close();
  }
}

// ── Hilfen für ZWEI NUTZER / IMPORT ──────────────────────────────────────────
const fixturePfad = (n) => join(here, 'fixtures', n + '.json');
const fixturePlan = (n) => deserialize(readFileSync(fixturePfad(n), 'utf8')).plan;
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
// Node-seitiger Client (Plan anlegen); Token nur im Speicher dieses Prozesses
async function nodeClient(pb, email, passwort) {
  const a = await anmeldenRoh(pb.url, email, passwort);
  const m = new Map([['bzp_auth', JSON.stringify({ token: a.token, record: a.record })]]);
  const sp = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  return createPb({ basis: pb.url, fetch, speicher: sp, autostart: false });
}
// Browserkontext, bereits angemeldet (bzp_auth wie nach login.html); blockRealtime kappt die SSE-Strecke
async function nutzer(browser, pb, email, passwort, { blockRealtime = false, batchMs = 0, batchHalt = false, batchSchalter = false, live = false } = {}) {
  const a = await anmeldenRoh(pb.url, email, passwort);
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: 'block', acceptDownloads: true });
  await ctx.addInitScript((v) => { try { if (!localStorage.getItem('bzp_seeded')) { localStorage.setItem('bzp_seeded', '1'); localStorage.setItem('bzp_auth', v); } } catch (e) { /* egal */ } }, JSON.stringify({ token: a.token, record: a.record }));
  // Realtime stumm: die Verbindung steht (PB_CONNECT, Abo), aber Datenereignisse kommen nie an. Die Strecke ganz
  // zu kappen (route abort) meldet «getrennt» → die App geht offline, lädt beim Wiederverbinden neu und sähe den Konflikt nie.
  if (blockRealtime) await ctx.addInitScript(() => { const E = window.EventSource; window.EventSource = class extends E { addEventListener(n, f, o) { if (n === 'PB_CONNECT') super.addEventListener(n, f, o); } }; });
  // Senden verzögern: fetch an /api/batch im Seitenkontext aufhalten. (page.route würde in Firefox auch die
  // Realtime-Strecke (EventSource) puffern; hier läuft sie unberührt.)
  if (batchMs) await ctx.addInitScript((ms) => { const f = window.fetch.bind(window); window.fetch = (u, o) => (String(u && u.url || u).includes('/api/batch') ? new Promise((r) => setTimeout(r, ms)).then(() => f(u, o)) : f(u, o)); }, batchMs);
  // Senden anhalten, bis der Test es freigibt (window.__batchHalt = false): lastunabhängig, anders als ein fester Zeitverzug.
  if (batchHalt) await ctx.addInitScript(() => { window.__batchHalt = true; const f = window.fetch.bind(window); window.fetch = async (u, o) => { if (String(u && u.url || u).includes('/api/batch')) while (window.__batchHalt) await new Promise((r) => setTimeout(r, 50)); return f(u, o); }; });
  // Netzfehler beim Senden nachstellen: solange window.__batchNetz gesetzt ist, scheitert /api/batch wie ohne Netz
  // (Realtime bleibt unberührt, anders als bei page.route).
  if (batchSchalter) await ctx.addInitScript(() => { const f = window.fetch.bind(window); window.fetch = (u, o) => (window.__batchNetz && String(u && u.url || u).includes('/api/batch') ? Promise.reject(new TypeError('NetworkError')) : f(u, o)); });
  if (live) await ctx.addInitScript(() => { try { if (!localStorage.getItem('bzp_live_seed')) { localStorage.setItem('bzp_live_seed', '1'); localStorage.setItem('bzp_live', '1'); } } catch (e) { /* egal */ } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => { ok(false, 'Browser-Dialog erschienen: ' + d.type()); d.dismiss(); });
  page.on('pageerror', (e) => ok(false, 'Seitenfehler: ' + e.message));
  return { ctx, page };
}
const appUrl = (base, pb, extra = '') => `${base}/index.html?api=${encodeURIComponent(pb.url)}${extra}`;
async function planOeffnen(page, base, pb) {
  await page.goto(appUrl(base, pb, '&plan=leer'));
  await page.waitForFunction(() => (document.getElementById('proj-name')?.textContent || '').trim().length > 1, null, { timeout: 15000 });
  await page.locator('[data-view="tabelle"]').click();
  try { await page.locator('.tb-r .c-title input').first().waitFor({ timeout: 10000 }); }
  catch (e) { await page.screenshot({ path: join(shots, '_fehler.png') }); console.log('  URL ' + page.url() + ' | ' + (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)); throw e; }
}
const titel = (page, id) => page.locator(`tr[data-id="${id}"] .c-title input`);
async function titelSetzen(page, id, text) {
  const f = titel(page, id);
  await f.fill(text);
  await f.press('Tab');
  await page.evaluate(() => document.activeElement?.blur());
}
const gesendet = (page) => page.waitForFunction(() => document.getElementById('sync-state')?.dataset.state === 'ok' && /gesendet/.test(document.getElementById('sync-state').textContent), null, { timeout: 10000 });
const wertBis = async (page, id, erwartet, ms = 3000) => {
  try { await page.waitForFunction(([i, w]) => document.querySelector(`tr[data-id="${i}"] .c-title input`)?.value === w, [id, erwartet], { timeout: ms }); return true; } catch { return false; }
};
const dlgKnopf = (page, text) => page.locator('.dlg:not([hidden]) .btn', { hasText: text });
async function serverTitel(pb, planId, id) {
  const r = await pb.su('GET', `/api/collections/vorgaenge/records?filter=${encodeURIComponent(`plan_id="${planId}" && eid="${id}"`)}`);
  return r.body.items[0]?.daten?.title;
}

async function ZWEI_NUTZER({ pb, base, browser }) {
  console.log('— ZWEI NUTZER');
  const PW = pw();
  const pl = await kontoAnlegen(pb, { email: 'pl@bzp.test', name: 'Paula', passwort: PW, produktionsleitung: true });
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  const KT = fixturePlan('klassentreffen-festival');
  const ang = await createServerPlan({ pb: await nodeClient(pb, 'pl@bzp.test', PW), planId: null }).planAnlegen(KT);
  ok(ang.ok, 'Plan über den Server angelegt', JSON.stringify(ang).slice(0, 200));
  const planId = ang.planId;
  const m = await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  ok(m.ok, 'bearb ist Bearbeiter im Plan');
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW); ctxs.push(B.ctx);
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);
    const ids = await A.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const [X, Y, Z] = ids.slice(2, 5);
    const orig = {}; for (const i of [X, Y, Z]) orig[i] = await titel(A.page, i).inputValue();
    await warte(1500); // Realtime-Handshake
    ok((await A.page.locator('#sync-state').textContent()).includes('gesendet'), 'A: Speicherstand «gesendet» nach dem Laden');
    ok((await A.page.locator('#sync-state').getAttribute('data-state')) === 'ok', 'A: Speicherstand grün (data-state ok)');

    // 1) A ändert X → B sieht es ≤ 3 s, ohne Undo-Eintrag bei B
    await titelSetzen(A.page, X, 'A: neuer Titel');
    await gesendet(A.page);
    ok(await wertBis(B.page, X, 'A: neuer Titel'), 'B sieht As Änderung binnen 3 s (Realtime)');
    ok(await B.page.locator('#undo').isDisabled(), 'B: kein Undo-Eintrag durch die Fremdänderung');
    ok((await serverTitel(pb, planId, X)) === 'A: neuer Titel', 'Server hat As Titel');
    ok(!(await A.page.locator('.dlg:not([hidden])').count()), 'A: kein Dialog');

    // 2) B ändert anderen Vorgang Y → kein Dialog, A sieht es
    await titelSetzen(B.page, Y, 'B: anderer Vorgang');
    await gesendet(B.page);
    ok(await wertBis(A.page, Y, 'B: anderer Vorgang'), 'A sieht Bs Änderung an Y');
    ok(!(await A.page.locator('.dlg:not([hidden])').count()) && !(await B.page.locator('.dlg:not([hidden])').count()), 'verschiedene Vorgänge → kein Konfliktdialog');

    // 3) A macht seine Änderung an X rückgängig → Bs Änderung an Y bleibt
    await A.page.keyboard.press('Control+z');
    ok(await wertBis(A.page, X, orig[X]), 'A: ⌘Z nimmt As Änderung an X zurück');
    await A.page.waitForTimeout(500);
    ok((await titel(A.page, Y).inputValue()) === 'B: anderer Vorgang', 'A: Bs Änderung an Y bleibt nach ⌘Z');
    await gesendet(A.page);
    ok(await wertBis(B.page, X, orig[X]), 'B sieht As Rücknahme');
    ok((await serverTitel(pb, planId, Y)) === 'B: anderer Vorgang', 'Server: Y bleibt Bs Titel');

    // 4) Konflikt: C (Bearbeiter, Realtime gekappt) ändert dasselbe wie A
    const C = await nutzer(browser, pb, 'bearb@bzp.test', PW, { blockRealtime: true }); ctxs.push(C.ctx);
    await planOeffnen(C.page, base, pb);
    await titelSetzen(A.page, X, 'A: Konfliktwert');
    await gesendet(A.page);
    await warte(1500);
    ok((await titel(C.page, X).inputValue()) === orig[X], 'C: ohne Realtime noch der alte Titel (Strecke wirklich gekappt)');
    await titelSetzen(C.page, X, 'C: mein Wert');
    await C.page.locator('.dlg:not([hidden]) .dlg-h').first().waitFor({ timeout: 10000 });
    const kt = (await C.page.locator('.dlg:not([hidden]) .dlg-h').first().textContent()).trim();
    ok(/wurde gerade von jemand anderem geändert/.test(kt), 'C: Konfliktdialog «… wurde gerade von … geändert»', kt);
    ok(await dlgKnopf(C.page, 'Ihre Fassung nehmen').isVisible() && await dlgKnopf(C.page, 'Meine behalten').isVisible() && await dlgKnopf(C.page, 'Abbrechen').isVisible(), 'C: Knöpfe Ihre Fassung nehmen / Meine behalten / Abbrechen');
    await C.page.screenshot({ path: join(shots, 'mehrbenutzer-konflikt.png') });
    await dlgKnopf(C.page, 'Ihre Fassung nehmen').click();
    ok(await wertBis(C.page, X, 'A: Konfliktwert'), 'C: «Ihre Fassung nehmen» zeigt As Wert');
    await gesendet(C.page);
    ok((await serverTitel(pb, planId, X)) === 'A: Konfliktwert', 'Server behält As Wert');
    // «Meine behalten»
    await titelSetzen(A.page, Y, 'A: zweiter Konflikt');
    await gesendet(A.page);
    await titelSetzen(C.page, Y, 'C: ich bleibe');
    await dlgKnopf(C.page, 'Meine behalten').waitFor({ timeout: 10000 });
    await dlgKnopf(C.page, 'Meine behalten').click();
    await gesendet(C.page);
    ok((await titel(C.page, Y).inputValue()) === 'C: ich bleibe', 'C: «Meine behalten» bleibt stehen');
    ok((await serverTitel(pb, planId, Y)) === 'C: ich bleibe', 'Server: Cs Fassung nach «Meine behalten»');
    ok(await wertBis(A.page, Y, 'C: ich bleibe', 10000), 'A bekommt Cs Fassung per Realtime');

    // 5) Undo-Konflikt: A ändert Z, B ändert Z danach, A macht rückgängig
    await titelSetzen(A.page, Z, 'A: Z eins');
    await gesendet(A.page);
    ok(await wertBis(B.page, Z, 'A: Z eins'), 'B sieht Z');
    await titelSetzen(B.page, Z, 'B: Z zwei');
    await gesendet(B.page);
    ok(await wertBis(A.page, Z, 'B: Z zwei'), 'A sieht Bs Z');
    await A.page.keyboard.press('Control+z');
    await A.page.locator('.dlg:not([hidden]) .dlg-h').first().waitFor({ timeout: 5000 });
    const ut = (await A.page.locator('.dlg:not([hidden])').first().textContent());
    ok(/wurde inzwischen von jemand anderem geändert\. Trotzdem zurücknehmen\?/.test(ut), 'A: Undo-Konflikt «… Trotzdem zurücknehmen?»', ut.slice(0, 200));
    await dlgKnopf(A.page, 'Trotzdem zurücknehmen').click();
    ok(await wertBis(A.page, Z, orig[Z]), 'A: erzwungenes Undo setzt Z zurück');
    await gesendet(A.page);
    ok((await serverTitel(pb, planId, Z)) === orig[Z], 'Server: Z zurückgesetzt');
    // Abbrechen lässt Bs Wert
    await titelSetzen(A.page, Z, 'A: Z drei'); await gesendet(A.page);
    ok(await wertBis(B.page, Z, 'A: Z drei'), 'B sieht As Z drei, bevor er selbst ändert');   // sonst ändert B auf altem Inhalt: das ist (seit C1) ein Konflikt, kein stilles Überschreiben
    await titelSetzen(B.page, Z, 'B: Z vier'); await gesendet(B.page);
    await wertBis(A.page, Z, 'B: Z vier');
    await A.page.keyboard.press('Control+z');
    await A.page.locator('.dlg-act .btn', { hasText: 'Abbrechen' }).click();
    ok((await titel(A.page, Z).inputValue()) === 'B: Z vier', 'A: Undo-Konflikt «Abbrechen» ändert nichts');
    // 6) Fremdänderung überschreibt keine offene eigene Änderung (Realtime LÄUFT bei E, nur dessen Senden ist verzögert)
    const E = await nutzer(browser, pb, 'bearb@bzp.test', PW, { batchHalt: true }); ctxs.push(E.ctx);
    await planOeffnen(E.page, base, pb);
    await warte(1500);
    await titelSetzen(E.page, X, 'E: mein Wert');          // Senden steht, bis der Test es freigibt
    // Zweimal: das Ereignis mit der rev, die Es eigenes Senden erwartet (Echo-Schlüssel), schluckt server.js;
    // erst das zweite (rev+2) kommt als Fremdereignis bei E an.
    await titelSetzen(A.page, X, 'A: kommt dazwischen');
    await gesendet(A.page);
    await titelSetzen(A.page, X, 'A: und nochmal');
    await gesendet(A.page);
    // Beide Änderungen müssen WIRKLICH auf dem Server stehen, bevor E sendet (gesendet() kann vor dem Senden schon grün sein)
    let sv = null; for (let i = 0; i < 100 && sv !== 'A: und nochmal'; i++) { sv = await serverTitel(pb, planId, X); if (sv !== 'A: und nochmal') await warte(100); }
    ok(sv === 'A: und nochmal', 'Server: As zwei Änderungen stehen, bevor E sendet', sv);
    await warte(1500);                                      // As Ereignis ist längst bei E angekommen
    ok((await titel(E.page, X).inputValue()) === 'E: mein Wert', 'E: Realtime-Ereignis überschreibt die offene eigene Änderung nicht');
    await E.page.evaluate(() => { window.__batchHalt = false; });   // jetzt darf E senden: Konflikt
    await E.page.locator('.dlg:not([hidden]) .dlg-h').first().waitFor({ timeout: 10000 });
    ok(/wurde gerade von jemand anderem geändert/.test(await E.page.locator('.dlg:not([hidden]) .dlg-h').first().textContent()), 'E: Konfliktdialog');
    ok((await titel(E.page, X).inputValue()) === 'E: mein Wert', 'E: Bildschirm zeigt im Dialog den eigenen Wert');
    await dlgKnopf(E.page, 'Meine behalten').click();
    await gesendet(E.page);
    await warte(1200);
    ok((await titel(E.page, X).inputValue()) === 'E: mein Wert', 'E: nach «Meine behalten» zeigt der Bildschirm den eigenen Wert');
    ok((await serverTitel(pb, planId, X)) === 'E: mein Wert', 'Server: Es Wert nach «Meine behalten»');
    ok(await wertBis(A.page, X, 'E: mein Wert'), 'A sieht Es Wert');
    // Ein Betrachter darf nicht ändern
    const betr = await kontoAnlegen(pb, { email: 'betr@bzp.test', name: 'Bea', passwort: PW });
    await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: betr.id, rolle: 'betrachter', gewerke: [] });
    const D = await nutzer(browser, pb, 'betr@bzp.test', PW); ctxs.push(D.ctx);
    await planOeffnen(D.page, base, pb);
    ok(await markeBis(D.page, '👁 Nur ansehen'), 'Betrachter: Marke «👁 Nur ansehen»', await markeText(D.page));
    ok(await titel(D.page, X).evaluate((n) => n.readOnly), 'Betrachter: Titelfeld schreibgeschützt');
    // Die Sperre der Oberfläche umgehen: der Store lehnt trotzdem ab (Meldung statt Änderung)
    await titel(D.page, X).evaluate((n) => { n.readOnly = false; }); await titelSetzen(D.page, X, 'Betrachter darf nicht');
    await D.page.locator('#toast').waitFor({ state: 'visible', timeout: 3000 });
    ok(/Nur ansehen: du bist Betrachter/.test(await D.page.locator('#toast').textContent()), 'Betrachter: Store lehnt ab «Nur ansehen: du bist Betrachter.»');
    await warte(800);
    ok((await serverTitel(pb, planId, X)) === 'E: mein Wert', 'Betrachter: Server unverändert');
    await A.page.screenshot({ path: join(shots, 'mehrbenutzer-kopfzeile.png') });
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

async function IMPORT({ pb, base, browser }) {
  console.log('— IMPORT');
  const PW = pw();
  const pl = await kontoAnlegen(pb, { email: 'pl@bzp.test', name: 'Paula', passwort: PW, produktionsleitung: true });
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  const AMK = fixturePlan('amk-singleshow');
  const ctxs = [];
  try {
    const P = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(P.ctx);
    await P.page.goto(appUrl(base, pb));
    await P.page.locator('#dlg .dlg-box').waitFor({ timeout: 15000 });
    await P.page.locator('#neu-import').waitFor();
    ok(await P.page.locator('#neu-import').isEnabled(), 'pl: Import-Knopf aktiv');
    await P.page.setInputFiles('#import-file', fixturePfad('amk-singleshow'));
    await P.page.waitForFunction((n) => (document.getElementById('proj-name')?.textContent || '').includes(n), AMK.project.name, { timeout: 20000 });
    ok(true, 'pl: AMK importiert und geöffnet');
    const plaene = await pb.su('GET', '/api/collections/plaene/records');
    const rec = plaene.body.items[0];
    ok(plaene.body.items.length === 1 && rec.plan_id !== AMK.project.id, 'Server: ein Plan mit NEUER plan_id', rec?.plan_id);
    const lokal = await P.page.evaluate(() => Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
    const tok = JSON.parse(lokal.find(([k]) => k === 'bzp_auth')[1]).token;
    ok(lokal.filter(([k]) => k !== 'bzp_auth').every(([, v]) => !v.includes(tok)), 'lokale Kopie enthält kein Token');
    ok(lokal.some(([k]) => k === 'bzp_p_' + rec.plan_id), 'lokale Kopie (für den Druck) liegt unter der neuen plan_id');
    const dl = P.page.waitForEvent('download');
    await P.page.locator('#proj-knopf').click(); await P.page.locator('.mn #export').click();
    const d = await dl; const txt = readFileSync(await d.path(), 'utf8');
    ok(!txt.includes(tok) && !/"token"/.test(txt), 'Export enthält kein Token');
    // Projektdialog von pl: Rolle Besitzer
    await P.page.locator('#proj-knopf').click(); await P.page.locator('.mn #proj-menu').click();
    await P.page.locator('.dlg-open').first().waitFor();
    ok(/Besitzer/.test(await P.page.locator('.dlg-open-m').first().textContent()) && (await P.page.locator('.dlg-open-n').first().textContent()).includes(AMK.project.name), 'pl: AMK im Dialog mit Rolle 👑 Besitzer');
    await P.page.screenshot({ path: join(shots, 'mehrbenutzer-projektdialog.png') });
    // bearb: Mitglied → sieht den Plan; darf nicht anlegen/importieren/löschen
    await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: rec.plan_id, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW); ctxs.push(B.ctx);
    await B.page.goto(appUrl(base, pb));
    await B.page.locator('.dlg-open').first().waitFor({ timeout: 15000 });
    ok((await B.page.locator('.dlg-open-n').first().textContent()).includes(AMK.project.name) && /Bearbeiter/.test(await B.page.locator('.dlg-open-m').first().textContent()), 'bearb: AMK im Dialog mit Rolle ✏ Bearbeiter');
    ok(await B.page.locator('#neu-import').isDisabled() && await B.page.locator('#neu-anlegen').isDisabled(), 'bearb: Neu und Import gesperrt (mit Grund)');
    ok(!(await B.page.locator('.dlg-del').count()), 'bearb: kein Löschen-Knopf');
    // Löschen durch den Besitzer
    await P.page.locator('.dlg-del').first().click();
    await dlgKnopf(P.page, 'Löschen').click();
    await P.page.waitForFunction(() => !document.querySelector('.dlg-open'), null, { timeout: 10000 });
    ok((await pb.su('GET', '/api/collections/plaene/records')).body.items.length === 0, 'Server: Plan nach Löschen weg');
    // Abmelden führt zur Anmeldeseite
    await P.page.locator('#dlg-abmelden').click();
    await P.page.waitForURL(/login\.html/, { timeout: 10000 });
    ok((await P.page.evaluate(() => localStorage.getItem('bzp_auth'))) === null, 'Abmelden: bzp_auth geleert → login.html');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// ── OFFLINE / MONITOR / ABMELDEN (Task 10) ───────────────────────────────────
const marke = (page) => page.locator('#hd-offline');
const markeText = async (page) => ((await marke(page).isVisible()) ? (await marke(page).textContent()).trim() : null);
const nurAnsicht = (page) => page.evaluate(() => document.body.classList.contains('nur-ansicht'));
async function markeBis(page, text, ms = 8000) {
  try { await page.waitForFunction((t) => { const m = document.getElementById('hd-offline'); return m && !m.hidden && m.dataset.an !== '0' && m.textContent.trim() === t; }, text, { timeout: ms }); return true; } catch { return false; }
}
async function markeWeg(page, ms = 20000) {
  try { await page.waitForFunction(() => document.getElementById('hd-offline')?.hidden === true, null, { timeout: ms }); return true; } catch { return false; }
}
async function planAnlegenFuer(pb, PW, plan = fixturePlan('klassentreffen-festival')) {
  await kontoAnlegen(pb, { email: 'pl@bzp.test', name: 'Paula', passwort: PW, produktionsleitung: true });
  const ang = await createServerPlan({ pb: await nodeClient(pb, 'pl@bzp.test', PW), planId: null }).planAnlegen(plan);
  if (!ang.ok) throw new Error('Plan anlegen: ' + JSON.stringify(ang).slice(0, 200));
  return ang.planId;
}
async function serverStart(pb, planId, id) {
  const r = await pb.su('GET', `/api/collections/vorgaenge/records?filter=${encodeURIComponent(`plan_id="${planId}" && eid="${id}"`)}`);
  return r.body.items[0]?.daten?.start;
}

async function OFFLINE({ pb, base, browser }) {
  console.log('— OFFLINE');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW, { batchSchalter: true }); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW); ctxs.push(B.ctx);
    await A.page.clock.install({ time: new Date('2026-08-21T10:00:00') });   // Uhr stellen (Jetzt-Linie mitten im Plan)
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);
    await warte(1500);
    ok(!(await marke(A.page).isVisible()) && !(await nurAnsicht(A.page)), 'online: keine Marke, nicht nur Ansicht');
    const ids = await A.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const [X] = ids.slice(2, 3);

    // 1) Änderung kurz vor dem Abbruch: Senden scheitert am Netz → bleibt in der Warteschlange
    await A.page.evaluate(() => { window.__batchNetz = true; });
    await titelSetzen(A.page, X, 'A: kurz vor Abbruch');
    // Entprellt: sobald «nur Ansicht» gilt, ist die Marke noch unsichtbar (visibility:hidden, 3 s), erscheint dann aber
    await A.page.waitForFunction(() => document.body.classList.contains('nur-ansicht'), null, { timeout: 8000 });
    ok(!(await marke(A.page).isVisible()), 'Marke erscheint nicht sofort (entprellt 3 s)');
    ok(await markeBis(A.page, '📡 Offline – nur Ansicht'), 'Netzfehler beim Senden → Marke «📡 Offline – nur Ansicht»', await markeText(A.page));
    ok((await A.page.locator('#sync-state').textContent()).includes('offen (1)'), 'Speicherstand «⚠ offen (1)»', await A.page.locator('#sync-state').textContent());
    ok(await nurAnsicht(A.page), 'body.nur-ansicht gesetzt');
    ok((await titel(B.page, X).inputValue()) !== 'A: kurz vor Abbruch', 'B sieht die Änderung noch nicht');

    // 2) Verbindung wirklich weg (Browser offline): Ansicht, Ziehen, Felder, Uhr
    await A.ctx.setOffline(true);
    await A.page.locator('[data-view="gantt"]').click();
    await A.page.locator('.bz-bar[data-task]:not(.is-summary)').first().waitFor({ timeout: 10000 });
    await warte(1500);   // Gantt hat sich eingepasst
    ok(await markeBis(A.page, '📡 Offline – nur Ansicht'), 'Marke bleibt offline');
    const bar = await A.page.evaluate(async () => {
      const L = Math.ceil(document.querySelector('.bz-side').getBoundingClientRect().right) + 30;
      for (const n of document.querySelectorAll('.bz-bar[data-task]:not(.is-summary)')) {
        n.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((r) => requestAnimationFrame(r));
        const r = n.getBoundingClientRect();
        if (r.width >= 60 && r.left > L && r.right < innerWidth - 100 && r.top > 140 && r.bottom < innerHeight - 100) return { id: n.dataset.task, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    });
    ok(!!bar, 'ein Balken im Bild');
    // Erst auswählen: das Panel öffnet sich, der Gantt passt sich neu ein. Danach neu messen.
    await A.page.mouse.click(bar.x, bar.y); await warte(1200);
    const bar2 = await A.page.locator(`.bz-bar[data-task="${bar.id}"]`).evaluate((n) => { n.scrollIntoView({ block: 'center', inline: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    bar.x = bar2.x; bar.y = bar2.y;
    const links = () => A.page.locator(`.bz-bar[data-task="${bar.id}"]`).evaluate((n) => parseFloat(n.style.left));
    const vorher = await links();
    const startVorher = await serverStart(pb, planId, bar.id);
    await A.page.evaluate(() => { const t = document.getElementById('toast'); t.hidden = true; t.textContent = ''; });
    await A.page.mouse.move(bar.x, bar.y); await A.page.mouse.down();
    await A.page.mouse.move(bar.x + 6, bar.y, { steps: 2 }); await A.page.mouse.move(bar.x + 90, bar.y, { steps: 6 });
    await A.page.mouse.up(); await warte(300);
    const nachher = await links();
    ok(Math.abs(nachher - vorher) < 0.5, 'Ziehen eines Balkens ändert nichts (Balken steht)', vorher + ' → ' + nachher);
    ok((await A.page.locator('#toast').isHidden()), 'Ziehen: gar nicht erst begonnen (kein Fehlerhinweis)', await A.page.locator('#toast').textContent());
    ok((await serverStart(pb, planId, bar.id)) === startVorher, 'Server: Termin unverändert');
    await A.page.locator(`.bz-bar[data-task="${bar.id}"]`).click({ force: true });
    await A.page.locator('#ins input').first().waitFor({ timeout: 5000 });
    const offeneFelder = await A.page.$$eval('#ins input:not([type=hidden]), #ins textarea, #ins select', (fs) => fs.filter((f) => !(f.readOnly || f.disabled)).map((f) => f.id || f.name || f.className || f.type));
    ok(offeneFelder.length === 0, 'Panel: alle Felder schreibgeschützt/gesperrt', offeneFelder.join(','));
    const jetzt = () => A.page.locator('.bz-now').evaluate((n) => parseFloat(n.style.left));
    const j0 = await jetzt();
    await A.page.clock.fastForward('30:00'); await warte(400);
    const j1 = await jetzt();
    ok(j1 > j0 + 0.5, 'Jetzt-Linie wandert offline mit der gestellten Uhr', `${j0} → ${j1}`);
    await A.page.screenshot({ path: join(shots, 'offline.png') });
    await A.page.locator('[data-view="tabelle"]').click();
    await A.page.locator('.tb-r .c-title input').first().waitFor({ timeout: 5000 });
    ok(await titel(A.page, ids[0]).evaluate((n) => n.readOnly), 'Tabelle: Titelfeld schreibgeschützt');

    // 3) Wieder online: Marke weg, Warteschlange kommt bei B an, Bearbeiten geht wieder
    await A.page.evaluate(() => { window.__batchNetz = false; });
    await A.ctx.setOffline(false);
    ok(await markeWeg(A.page), 'wieder online → Marke weg');
    ok(!(await nurAnsicht(A.page)), 'wieder online → nicht mehr nur Ansicht');
    ok(await wertBis(B.page, X, 'A: kurz vor Abbruch', 15000), 'die Änderung aus der Warteschlange kommt bei B an');
    ok((await serverTitel(pb, planId, X)) === 'A: kurz vor Abbruch', 'Server hat die Änderung');
    await gesendet(A.page);
    ok(!(await titel(A.page, X).evaluate((n) => n.readOnly)), 'Tabelle: Titelfeld wieder bearbeitbar');
    await titelSetzen(A.page, X, 'A: wieder online'); await gesendet(A.page);
    ok(await wertBis(B.page, X, 'A: wieder online'), 'nach dem Wiederverbinden geht Bearbeiten und Realtime wieder');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

async function MONITOR({ pb, base, browser }) {
  console.log('— MONITOR');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const KT = fixturePlan('klassentreffen-festival');
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW, { live: true });
  try {
    // 1) Mit Netz öffnen: die lokale Kopie entsteht (ohne Token)
    await planOeffnen(P.page, base, pb);
    await warte(1500);
    const kopie = await P.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('bzp_p_')).map((k) => localStorage.getItem(k)));
    const auth = await P.page.evaluate(() => JSON.parse(localStorage.getItem('bzp_auth')));
    ok(kopie.length === 1 && !kopie[0].includes(auth.token), 'lokale Kopie vorhanden, ohne Token');
    const sichtbar = (page) => page.evaluate(() => document.querySelectorAll('[data-task], .tb-r').length);
    // 2) PocketBase weg, Monitor (bzp_live=1) neu laden: Plan mit Marke, nie login.html
    await pb.stop();
    await P.page.goto(appUrl(base, pb));
    ok(await markeBis(P.page, '📡 Offline – nur Ansicht', 15000), 'ohne Netz: Monitor zeigt «📡 Offline – nur Ansicht»', await markeText(P.page));
    ok(!P.page.url().includes('login.html') && !(await P.page.locator('#dlg:not([hidden])').count()), 'kein login.html, kein Projektdialog', P.page.url());
    ok((await P.page.locator('#proj-name').textContent()).includes(KT.project.name) && (await sichtbar(P.page)) > 0, 'der Plan steht da (aus der lokalen Kopie)');
    ok(await nurAnsicht(P.page), 'nur Ansicht');
    await P.page.screenshot({ path: join(shots, 'monitor-offline.png') });
  } finally { await P.ctx.close().catch(() => {}); }
}

// Anmeldung abgelaufen: eigener Lauf mit lebendiger PB (der 401 kommt vom Server)
async function MONITOR_ABGELAUFEN({ pb, base, browser }) {
  console.log('— MONITOR (Anmeldung abgelaufen)');
  const PW = pw();
  await planAnlegenFuer(pb, PW);
  const KT = fixturePlan('klassentreffen-festival');
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW, { live: true });
  try {
    await planOeffnen(P.page, base, pb);
    await warte(1500);
    const konto = await P.page.evaluate(() => JSON.parse(localStorage.getItem('bzp_auth')).record);
    const abgelaufen = () => P.page.evaluate((r) => localStorage.setItem('bzp_auth', JSON.stringify({ token: 'abgelaufen.x.y', record: r })), konto);
    await abgelaufen();
    await P.page.goto(appUrl(base, pb));
    ok(await markeBis(P.page, '🔑 Anmeldung abgelaufen – lokale Kopie', 15000), 'Live-Monitor: «🔑 Anmeldung abgelaufen – lokale Kopie»', await markeText(P.page));
    ok(!P.page.url().includes('login.html'), 'Live-Monitor springt nicht auf login.html', P.page.url());
    ok((await P.page.locator('#proj-name').textContent()).includes(KT.project.name), 'der Plan steht da');
    ok(await nurAnsicht(P.page), 'nur Ansicht');
    ok((await P.page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('bzp_p_')))), 'lokale Kopie bleibt bei abgelaufener Anmeldung');
    await P.page.screenshot({ path: join(shots, 'monitor-abgelaufen.png') });
    // Gegenprobe: ohne Live-Monitor geht es auf login.html — und bleibt dort (keine Schleife zurück nach index.html)
    await P.page.evaluate(() => localStorage.setItem('bzp_live', '0'));
    await abgelaufen();
    await P.page.goto(appUrl(base, pb));
    await P.page.waitForURL(/login\.html/, { timeout: 10000 });
    await warte(2500);
    ok(P.page.url().includes('login.html'), 'ohne Live: abgelaufene Anmeldung → login.html, keine Schleife', P.page.url());
    ok(await P.page.locator('#f-anmelden').isVisible(), 'login.html zeigt das Anmeldeformular');
  } finally { await P.ctx.close().catch(() => {}); }
}

async function ABMELDEN({ pb, base, browser }) {
  console.log('— ABMELDEN');
  const PW = pw();
  await planAnlegenFuer(pb, PW);
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW, { live: true });
  try {
    await planOeffnen(P.page, base, pb);
    await warte(1500);
    const kopien = () => P.page.evaluate(() => Object.keys(localStorage).filter((k) => k === 'bzp_active' || k.startsWith('bzp_p_') || (k === 'bzp_projects' && localStorage.getItem(k) !== '[]')));
    ok((await kopien()).length >= 2, 'vor dem Abmelden: lokale Kopie vorhanden', (await kopien()).join(','));
    await P.page.locator('#proj-knopf').click();
    await P.page.locator('.mn #abmelden').click();
    await P.page.waitForURL(/login\.html/, { timeout: 10000 });
    await warte(1500);   // pagehide darf nichts zurückschreiben
    ok((await kopien()).length === 0, 'manuelles Abmelden löscht die lokalen Kopien', (await kopien()).join(','));
    ok((await P.page.evaluate(() => localStorage.getItem('bzp_auth'))) === null, 'und das Token');
  } finally { await P.ctx.close().catch(() => {}); }
}

// ── KOPIEN: geteilter Rechner — nach abgelaufener Anmeldung sieht der nächste Nutzer keine Plankopien des vorigen ──
// 401 = Token am Server ungültig (dieselbe Konto-id, wie in echt); «B meldet sich an» läuft über login.html.
async function KOPIEN({ pb, base, browser }) {
  console.log('— KOPIEN');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const KT = fixturePlan('klassentreffen-festival').project.name;
  const fremd = await kontoAnlegen(pb, { email: 'fremd@bzp.test', name: 'Berta', passwort: PW });
  const fremdAuth = await anmeldenRoh(pb.url, 'fremd@bzp.test', PW);
  const ALT = fixturePlan('amk-singleshow');
  const altId = ALT.project.id;
  const api = encodeURIComponent(pb.url);
  const loginUrl = (extra = '') => `${base}/login.html?api=${api}${extra}`;
  const anmeldenForm = async (page, email) => {
    await page.goto(loginUrl());
    await page.fill('#a-email', email); await page.fill('#a-pw', PW);
    await page.click('#f-anmelden button[type=submit]');
    await page.waitForURL(/index\.html/, { timeout: 10000 });
  };
  const ablaufen = (page) => page.evaluate(() => { const a = JSON.parse(localStorage.getItem('bzp_auth')); a.token = 'abgelaufen.x.y'; localStorage.setItem('bzp_auth', JSON.stringify(a)); });
  const zustand = (page) => page.evaluate(([p, a]) => ({
    kopie: localStorage.getItem('bzp_p_' + p) !== null, ck: localStorage.getItem('bzp_ck_' + p) !== null,
    alt: localStorage.getItem('bzp_p_' + a) !== null, q: localStorage.getItem('bzp_q_' + p), auth: localStorage.getItem('bzp_auth'),
  }), [planId, altId]);
  const druck = async (page) => {
    await page.goto(`${base}/print.html?api=${api}`);
    await page.locator('#sheets .pr-sheet').first().waitFor({ timeout: 15000 });
    return page.locator('body').innerText();
  };
  const altSeed = (ctx) => ctx.addInitScript(([id, plan, name]) => {
    try {
      if (localStorage.getItem('bzp_alt_seed')) return;
      localStorage.setItem('bzp_alt_seed', '1');
      localStorage.setItem('bzp_p_' + id, plan);
      localStorage.setItem('bzp_projects', JSON.stringify([{ id, name, venue: 'Outdoor', modified: new Date().toISOString(), remoteSha: null, dirty: false }]));
    } catch (e) { /* egal */ }
  }, [altId, JSON.stringify(ALT), ALT.project.name]);
  const ctxs = [];
  const neu = async (opt) => { const n = await nutzer(browser, pb, 'pl@bzp.test', PW, opt); ctxs.push(n.ctx); return n; };
  const kopieBis = async (page) => { await planOeffnen(page, base, pb); await page.waitForFunction((p) => localStorage.getItem('bzp_p_' + p) !== null, planId, { timeout: 10000 }); };
  try {
    // 1) A → 401 → A: die Kopie bleibt
    {
      const { ctx, page } = await neu();
      await altSeed(ctx);
      await kopieBis(page);
      await ablaufen(page);
      await page.goto(appUrl(base, pb));
      await page.waitForURL(/login\.html/, { timeout: 10000 });
      let z = await zustand(page);
      ok(z.kopie && z.auth === null, 'A nach 401: Kopie noch da, Anmeldung weg', JSON.stringify(z));
      ok(/Bitte zuerst in der App anmelden\./.test(await druck(page)), 'print.html ohne Anmeldung mit vorhandener Kopie: «Bitte zuerst in der App anmelden.»');
      await anmeldenForm(page, 'pl@bzp.test');
      await warte(800);
      ok((await zustand(page)).kopie, 'A → 401 → A: Kopie bleibt');
      ok((await druck(page)).includes(KT), 'A angemeldet: print.html zeigt den Plan');

      // 2) A → 401 → B (kein Mitglied), angemeldet über login.html mit ungültiger Einladung: die App startet nie
      await page.goto(appUrl(base, pb));
      await ablaufen(page);
      await page.goto(appUrl(base, pb));
      await page.waitForURL(/login\.html/, { timeout: 10000 });
      ok((await zustand(page)).kopie, 'vor B: Kopie von A vorhanden');
      await page.goto(loginUrl('&einladung=' + 'x'.repeat(32)));
      await page.click('#e-konto');
      await page.fill('#a-email', 'fremd@bzp.test'); await page.fill('#a-pw', PW);
      await page.click('#f-anmelden button[type=submit]');
      await page.locator('#lg-hinweis').waitFor({ timeout: 8000 });
      z = await zustand(page);
      ok(!z.kopie, 'login.html (Einladung scheitert): Kopie von A ist trotzdem weg', JSON.stringify(z));
      ok(z.alt, 'der alte lokale Plan bleibt');
      await anmeldenForm(page, 'fremd@bzp.test');
      const text = await druck(page);
      ok(!text.includes(KT) && /Kein Projekt in diesem Browser/.test(text), 'B: print.html zeigt nichts von A', text.slice(0, 200));
      await ctx.close();
    }
    // 2b) B steht ohne login.html in bzp_auth: auch der Start der App räumt
    {
      const { page } = await neu();
      await kopieBis(page);
      await page.goto(loginUrl());
      ok((await zustand(page)).kopie, 'vor dem Start als B: Kopie von A vorhanden');
      await page.evaluate((v) => localStorage.setItem('bzp_auth', v), JSON.stringify({ token: fremdAuth.token, record: fremdAuth.record }));
      await page.goto(appUrl(base, pb));
      await page.locator('#dlg .dlg-h').first().waitFor({ timeout: 15000 });
      ok(!(await zustand(page)).kopie, 'Start der App als B: Kopie von A weg');
    }
    // 3) Live-Monitor nach 401: Plan bleibt, print.html zeigt ihn
    {
      const { page } = await neu({ live: true });
      await kopieBis(page);
      await ablaufen(page);
      await page.goto(appUrl(base, pb));
      ok(await markeBis(page, '🔑 Anmeldung abgelaufen – lokale Kopie', 15000), 'Live-Monitor nach 401: lokale Kopie', await markeText(page));
      const z = await zustand(page);
      ok(z.kopie && z.auth === null, 'Live-Monitor: Kopie da, Anmeldung weg', JSON.stringify(z));
      ok((await druck(page)).includes(KT), 'Live-Monitor: print.html zeigt den Plan');
    }
    // 4) Offener Tab von A: «Anmeldung abgelaufen»-Dialog offen, B meldet sich in einem zweiten Tab an, A klickt «Kopie ansehen»
    {
      const { ctx, page } = await neu();
      await altSeed(ctx);
      await ctx.addInitScript(() => { const f = window.fetch.bind(window); window.fetch = (u, o) => (window.__batch401 && String(u && u.url || u).includes('/api/batch') ? Promise.resolve(new Response('{}', { status: 401 })) : f(u, o)); });
      await kopieBis(page);
      const X = await page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input'))[2].dataset.id);
      await warte(1200);
      await page.evaluate(() => { window.__batch401 = true; });
      await titelSetzen(page, X, 'A: ungesendet');
      await dlgKnopf(page, 'Kopie ansehen').waitFor({ timeout: 15000 });
      const T2 = await ctx.newPage();
      await anmeldenForm(T2, 'fremd@bzp.test');
      await T2.locator('#dlg .dlg-h').first().waitFor({ timeout: 15000 });
      ok(!(await zustand(T2)).kopie, 'B im zweiten Tab: Kopie von A weg');
      await dlgKnopf(page, 'Kopie ansehen').click();
      await warte(1500);
      const z = await zustand(T2);
      ok(!z.kopie && z.alt, 'offener Tab von A: «Kopie ansehen» schreibt nichts zurück, alter Plan bleibt', JSON.stringify(z));
    }
    // 5) Offener Tab von A, noch angemeldet: laufender Kopien-Timer nach Wechsel des Kopien-Nutzers
    {
      const { page } = await neu();
      await kopieBis(page);
      const X = await page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input'))[2].dataset.id);
      await warte(1500);
      // B hat sich angemeldet (Marke gewechselt, Kopie weg), das storage-Ereignis ist in diesem Tab noch nicht angekommen
      await page.evaluate(([p, b]) => { localStorage.setItem('bzp_kopie_nutzer', b); localStorage.removeItem('bzp_p_' + p); }, [planId, fremd.id]);
      await titelSetzen(page, X, 'A: später Timer'); await gesendet(page); await warte(1500);
      ok(!(await zustand(page)).kopie, 'offener Tab von A: der Kopien-Timer schreibt nichts, wenn ein anderer angemeldet ist');
      // Spätes storage-Ereignis: die Kopie, die jetzt B gehört, bleibt B erhalten
      await page.evaluate(([p, v]) => {
        localStorage.setItem('bzp_p_' + p, '{"project":{"id":"' + p + '","name":"von B"}}');
        localStorage.setItem('bzp_auth', v);
        window.dispatchEvent(new StorageEvent('storage', { key: 'bzp_auth' }));
      }, [planId, JSON.stringify({ token: fremdAuth.token, record: fremdAuth.record })]);
      await page.waitForURL(/login\.html/, { timeout: 10000 });
      await warte(800);
      ok((await zustand(page)).kopie, 'spätes Aufräumen im Tab von A lässt die Kopie von B stehen');
    }
    // 5b) Offener Tab von A mit Ungesendetem, B meldet sich an: keine Browser-Rückfrage, die A's Plan stehen ließe
    {
      const { ctx, page } = await neu();
      await ctx.addInitScript(() => { const f = window.fetch.bind(window); window.fetch = (u, o) => (window.__haengt && String(u && u.url || u).includes('/api/batch') ? new Promise(() => {}) : f(u, o)); });
      await kopieBis(page);
      const X = await page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input'))[2].dataset.id);
      await warte(1200);
      const fragen = [];
      page.on('dialog', (d) => { fragen.push(d.type()); d.dismiss().catch(() => {}); });
      await page.evaluate(() => { window.__haengt = true; });
      await titelSetzen(page, X, 'A: hängt');
      await warte(800);
      ok(await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), 'Ausgangslage: Tab von A hat Ungesendetes (Rückfrage wäre aktiv)');
      await page.evaluate(([b, v]) => {
        localStorage.setItem('bzp_kopie_nutzer', b);
        localStorage.setItem('bzp_auth', v);
        window.dispatchEvent(new StorageEvent('storage', { key: 'bzp_auth' }));
      }, [fremd.id, JSON.stringify({ token: fremdAuth.token, record: fremdAuth.record })]).catch(() => {});
      const weg = await page.waitForURL(/login\.html/, { timeout: 8000 }).then(() => true, () => false);
      ok(weg && !fragen.length, 'offener Tab von A mit Ungesendetem: weg ohne Rückfrage, sobald B angemeldet ist', JSON.stringify(fragen));
    }
    // 6) Chef-Schlange überlebt A → B → A und wird danach gesendet
    {
      const { ctx, page } = await neu();
      await kopieBis(page);
      const X = await page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input'))[3].dataset.id);
      await warte(1500);
      await page.locator('#chef').click();
      await dlgKnopf(page, 'Chef-Modus einschalten').click();
      await page.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
      await ctx.route(pb.url + '/**', (r) => r.abort());
      await titelSetzen(page, X, 'Chef offline');
      await page.waitForFunction((k) => (JSON.parse(localStorage.getItem(k) || 'null')?.q?.length || 0) === 1, 'bzp_q_' + planId, { timeout: 20000 });
      await page.waitForFunction((p) => localStorage.getItem('bzp_ck_' + p) !== null, planId, { timeout: 10000 });
      ok((await zustand(page)).ck, 'vor B: Chef-Kopie und Warteschlange vorhanden');
      await page.goto(loginUrl());
      await ctx.unroute(pb.url + '/**');
      await ablaufen(page);
      await page.goto(appUrl(base, pb));
      await page.waitForURL(/login\.html/, { timeout: 10000 });
      await anmeldenForm(page, 'fremd@bzp.test');
      await page.locator('#dlg .dlg-h').first().waitFor({ timeout: 15000 });
      let z = await zustand(page);
      ok(!z.kopie && !z.ck && z.q !== null, 'B: Kopie und Chef-Kopie weg, Warteschlange bleibt', JSON.stringify({ kopie: z.kopie, ck: z.ck, q: !!z.q }));
      ok((await serverTitel(pb, planId, X)) !== 'Chef offline', 'Server hat die Chef-Änderung noch nicht');
      await anmeldenForm(page, 'pl@bzp.test');
      await planOeffnen(page, base, pb);
      let da = false;
      for (let i = 0; i < 75 && !da; i++) { da = (await serverTitel(pb, planId, X)) === 'Chef offline'; if (!da) await warte(400); }
      ok(da, 'A wieder angemeldet: die Chef-Änderung kommt beim Server an', await serverTitel(pb, planId, X));
    }
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// ── ALTE_PLAENE: Pläne der bisherigen Fassung (nur im Browser) schützen und zum Hochladen anbieten ──
// Sie liegen im alten Format im localStorage (Plan + Indexeintrag ohne Marke `server`). Manuelles Abmelden löscht nur
// Kopien von Server-Plänen; der Projektdialog bietet «Auf den Server übernehmen» und «Exportieren» an.
async function ALTE_PLAENE({ pb, base, browser }) {
  console.log('— ALTE PLÄNE');
  const PW = pw();
  const serverPlan = await planAnlegenFuer(pb, PW);           // pl: ein echter Server-Plan (Klassentreffen)
  await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  const ALT = fixturePlan('amk-singleshow');
  const altId = ALT.project.id;
  const seed = (ctx) => ctx.addInitScript(([id, plan, name]) => {
    try {   // genau einmal je Kontext, so wie die bisherige Fassung ihn ablegte (kein `server` im Index)
      if (localStorage.getItem('bzp_alt_seed')) return;
      localStorage.setItem('bzp_alt_seed', '1');
      localStorage.setItem('bzp_p_' + id, plan);
      localStorage.setItem('bzp_projects', JSON.stringify([{ id, name, venue: 'Outdoor', modified: new Date().toISOString(), remoteSha: null, dirty: false }]));
    } catch (e) { /* egal */ }
  }, [altId, JSON.stringify(ALT), ALT.project.name]);
  const ls = (page) => page.evaluate(() => ({ keys: Object.keys(localStorage), idx: JSON.parse(localStorage.getItem('bzp_projects') || '[]') }));
  const ctxs = [];
  try {
    // 1. Anmelden: der alte Plan steht im eigenen Abschnitt, daneben der Server-Plan unter «Öffnen»
    const P = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(P.ctx);
    await seed(P.ctx);
    await P.page.goto(appUrl(base, pb));
    await P.page.locator('.dlg-open').first().waitFor({ timeout: 15000 });
    const zeile = P.page.locator(`#alt-plaene .alt-zeile[data-alt-id="${altId}"]`);
    ok(await zeile.count() === 1 && (await zeile.textContent()).includes(ALT.project.name), 'alter Plan steht im Abschnitt «Pläne aus der bisherigen Version»');
    ok(/nur in diesem Browser/.test(await P.page.locator('#alt-plaene .dlg-h3').textContent()), 'Überschrift nennt «nur in diesem Browser»');
    ok(/Outdoor/.test(await zeile.textContent()) && /2026/.test(await zeile.textContent()), 'Zeile zeigt Ort und Zeitraum', (await zeile.textContent()));
    ok(await zeile.locator('.alt-ueb').isEnabled() && await zeile.locator('.alt-exp').isEnabled(), 'pl: Übernehmen und Exportieren aktiv');
    await P.page.screenshot({ path: join(shots, 'mehrbenutzer-alte-plaene.png') });
    // Exportieren: JSON-Sicherung ohne Token, der Plan bleibt lokal
    const dl = P.page.waitForEvent('download');
    await zeile.locator('.alt-exp').click();
    const txt = readFileSync(await (await dl).path(), 'utf8');
    ok(JSON.parse(txt).project.name === ALT.project.name && !/"token"/.test(txt), 'Exportieren: JSON-Sicherung des alten Plans');
    ok((await ls(P.page)).keys.includes('bzp_p_' + altId), 'Exportieren lässt den Plan stehen');
    // 2. Server-Plan öffnen (es entsteht die Server-Kopie), dann manuell abmelden
    await P.page.locator(`.dlg-open[data-plan-id="${serverPlan}"]`).click();
    await P.page.waitForFunction(() => (document.getElementById('proj-name')?.textContent || '').trim().length > 1, null, { timeout: 15000 });
    await warte(1200);
    let l = await ls(P.page);
    ok(l.idx.find((x) => x.id === serverPlan)?.server === true && !l.idx.find((x) => x.id === altId)?.server, 'Index: Server-Kopie markiert, alter Plan nicht');
    await P.page.locator('#proj-knopf').click(); await P.page.locator('.mn #abmelden').click();
    await P.page.waitForURL(/login\.html/, { timeout: 10000 });
    await warte(1500);
    l = await ls(P.page);
    ok(!l.keys.includes('bzp_p_' + serverPlan) && !l.idx.some((x) => x.id === serverPlan), 'Abmelden: Server-Kopie weg');
    ok(l.keys.includes('bzp_p_' + altId) && l.idx.some((x) => x.id === altId), 'Abmelden: alter lokaler Plan ist noch da');
    ok(l.keys.includes('bzp_auth') === false, 'Abmelden: Token weg');
    // 3. Erneut anmelden: noch im Abschnitt; Übernehmen → liegt auf dem Server, lokal weg
    const a = await anmeldenRoh(pb.url, 'pl@bzp.test', PW);
    await P.page.evaluate((v) => localStorage.setItem('bzp_auth', v), JSON.stringify({ token: a.token, record: a.record }));
    await P.page.goto(appUrl(base, pb));
    await P.page.locator('#alt-plaene').waitFor({ timeout: 15000 });
    const vorher = (await pb.su('GET', '/api/collections/plaene/records')).body.items.length;
    await P.page.locator(`#alt-plaene .alt-zeile[data-alt-id="${altId}"] .alt-ueb`).click();
    await P.page.waitForFunction((n) => (document.getElementById('proj-name')?.textContent || '').includes(n), ALT.project.name, { timeout: 25000 });
    const plaene = (await pb.su('GET', '/api/collections/plaene/records')).body.items;
    ok(plaene.length === vorher + 1, 'Server: ein Plan mehr', vorher + ' → ' + plaene.length);
    const neu = plaene.find((x) => x.plan_id !== serverPlan);
    ok(!!neu && neu.plan_id !== altId, 'Server: neue plan_id (nicht die alte lokale)', neu?.plan_id);
    const vg = await pb.su('GET', `/api/collections/vorgaenge/records?perPage=1&filter=${encodeURIComponent(`plan_id="${neu?.plan_id}"`)}`);
    ok((vg.body.totalItems || 0) === ALT.tasks.length, 'Server: alle Vorgänge des alten Plans angekommen', `${vg.body.totalItems} von ${ALT.tasks.length}`);
    await warte(1200);
    l = await ls(P.page);
    ok(!l.keys.includes('bzp_p_' + altId) && !l.idx.some((x) => x.id === altId), 'lokal: alter Eintrag nach bestätigtem Erfolg entfernt');
    ok(l.idx.find((x) => x.id === neu.plan_id)?.server === true, 'lokal: die neue Kopie ist als Server-Kopie markiert');
    await P.page.locator('#proj-knopf').click(); await P.page.locator('.mn #proj-menu').click();
    await P.page.locator('.dlg-open').first().waitFor();
    ok(await P.page.locator('#alt-plaene').count() === 0, 'Projektdialog: Abschnitt verschwunden');

    // 3b. Übernahme gelingt, das Öffnen scheitert (nach dem Anlegen kein Lesen mehr): kein Doppelgänger, Eintrag weg, ein Plan
    const Q = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(Q.ctx);
    await seed(Q.ctx);
    await Q.ctx.addInitScript(() => { const f = window.fetch.bind(window); window.__nachBatch = false;
      window.fetch = (u, o) => { const url = String(u && u.url || u);
        if (window.__nachBatch && /\/api\/collections\//.test(url)) return Promise.reject(new TypeError('NetworkError'));
        const r = f(u, o); if (/\/api\/batch/.test(url)) r.then(() => { window.__nachBatch = true; }, () => {}); return r; }; });
    await Q.page.goto(appUrl(base, pb));
    await Q.page.locator('#alt-plaene').waitFor({ timeout: 15000 });
    const n0 = (await pb.su('GET', '/api/collections/plaene/records')).body.items.length;
    await Q.page.locator(`#alt-plaene .alt-zeile[data-alt-id="${altId}"] .alt-ueb`).click();
    await dlgKnopf(Q.page, 'OK').waitFor({ timeout: 25000 });   // «Nicht geöffnet»: das Laden scheitert
    await dlgKnopf(Q.page, 'OK').click();
    ok(await toastBis(Q.page, /auf den Server übernommen – unter Projekte/, 8000), 'Öffnen gescheitert: Toast «unter Projekte zu finden»');
    ok((await pb.su('GET', '/api/collections/plaene/records')).body.items.length === n0 + 1, 'Öffnen gescheitert: genau ein neuer Plan auf dem Server');
    l = await ls(Q.page);
    ok(!l.keys.includes('bzp_p_' + altId) && !l.idx.some((x) => x.id === altId), 'Öffnen gescheitert: lokaler Eintrag trotzdem entfernt (kein Doppelgänger bei Wiederholung)');
    await Q.page.evaluate(() => { window.__nachBatch = false; });
    await Q.page.goto(appUrl(base, pb));
    await Q.page.locator('.dlg-open').first().waitFor({ timeout: 15000 });
    ok(await Q.page.locator('#alt-plaene').count() === 0, 'Öffnen gescheitert: Abschnitt weg, der Plan steht unter «Öffnen»');
    // Für 4b: ein Kontext, der vor dem Ausfall geladen hat
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    await A.ctx.addInitScript(([id, plan, name]) => { try { localStorage.setItem('bzp_p_' + id, plan);
      localStorage.setItem('bzp_projects', JSON.stringify([{ id, name, venue: 'Outdoor', modified: new Date().toISOString(), remoteSha: null, dirty: false }])); } catch (e) { /* egal */ } },
      [altId, JSON.stringify(ALT), ALT.project.name]);
    await A.page.goto(appUrl(base, pb));
    await A.page.locator('#alt-plaene').waitFor({ timeout: 15000 });

    // 4. Ohne Recht zum Anlegen: Übernehmen gesperrt (mit Grund), Exportieren bleibt. Ein alter Plan ist nie die Offline-Kopie:
    //    der Live-Monitor ohne Server-Plan öffnet ihn nicht, sondern zeigt den Dialog.
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW, { live: true }); ctxs.push(B.ctx);
    await seed(B.ctx);
    await B.page.goto(appUrl(base, pb, '&plan=leer'));
    await B.page.locator('#alt-plaene').waitFor({ timeout: 15000 });
    const bz = B.page.locator(`#alt-plaene .alt-zeile[data-alt-id="${altId}"]`);
    ok(await bz.locator('.alt-ueb').isDisabled() && /Produktionsleitung/.test(await bz.locator('.alt-ueb').getAttribute('title')), 'bearb: Übernehmen gesperrt, Grund im title');
    ok(await bz.locator('.alt-exp').isEnabled(), 'bearb: Exportieren bleibt');
    ok((await B.page.locator('#proj-name').textContent() || '').trim().length <= 1, 'Live-Monitor: der alte Plan wird nicht als Offline-Kopie geöffnet');
    // Ohne Netz (Server aus) und ohne Server-Kopie: der alte Plan erscheint nie als «Offline – nur Ansicht»
    await pb.stop();
    await B.page.goto(appUrl(base, pb, '&plan=leer'));
    await warte(3000);
    ok(await markeText(B.page) === null && !(await B.page.evaluate(() => document.body.classList.contains('nur-ansicht'))), 'ohne Netz: kein «Offline – nur Ansicht» mit dem alten Plan', await markeText(B.page));
    ok(!(await B.page.locator('#proj-name').textContent() || '').includes(ALT.project.name), 'ohne Netz: der alte Plan wird nicht als Kopie angezeigt');
    // 4b. Übernehmen ohne Verbindung scheitert: der alte Plan bleibt in localStorage und im Abschnitt
    await A.page.locator(`#alt-plaene .alt-zeile[data-alt-id="${altId}"] .alt-ueb`).click();
    ok(await toastBis(A.page, /Keine Verbindung/, 15000), 'Übernehmen ohne Netz: Fehlermeldung');
    l = await ls(A.page);
    ok(l.keys.includes('bzp_p_' + altId) && l.idx.some((x) => x.id === altId), 'Übernehmen ohne Netz: alter Plan liegt noch in localStorage');
    ok(await A.page.locator(`#alt-plaene .alt-zeile[data-alt-id="${altId}"]`).count() === 1, 'Übernehmen ohne Netz: Abschnitt steht noch');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// ── MITGLIEDER / VERWALTUNG (Task 11) ─────────────────────────────────────────
const toastText = (page) => page.evaluate(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : null; });
const toastBis = async (page, re, ms = 6000) => { try { await page.waitForFunction((r) => { const t = document.getElementById('toast'); return t && !t.hidden && new RegExp(r).test(t.textContent); }, re.source, { timeout: ms }); return true; } catch { return false; } };
async function menueOeffnen(page) { await page.locator('#proj-knopf').click(); await page.locator('.mn').waitFor({ timeout: 5000 }); }
async function menueZu(page) { await page.keyboard.press('Escape'); await page.locator('.mn').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {}); }

async function MITGLIEDER({ smtp, pb, base, browser }) {
  console.log('— MITGLIEDER');
  const PW = pw();
  const plId = await planAnlegenFuer(pb, PW);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  await kontoAnlegen(pb, { email: 'vorhanden@bzp.test', name: 'Vera', passwort: PW });
  await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: plId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  const LICHT = 't149', TON = 't151'; // Fixture: g2 Licht, g3 Ton
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW); ctxs.push(B.ctx);
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);

    // bearb: kein «Mitglieder…», kein «Verwaltung…»
    await menueOeffnen(B.page);
    ok((await B.page.locator('#mitglieder-oeffnen').count()) === 0, 'Bearbeiter sieht «Mitglieder…» nicht');
    ok((await B.page.locator('#verwaltung-oeffnen').count()) === 0, 'Bearbeiter sieht «Verwaltung…» nicht');
    await menueZu(B.page);

    // pl: Dialog, Eingaben prüfen
    await menueOeffnen(A.page);
    ok((await A.page.locator('#mitglieder-oeffnen').count()) === 1 && (await A.page.locator('#verwaltung-oeffnen').count()) === 0, 'Produktionsleitung sieht «Mitglieder…», nicht «Verwaltung…»');
    await A.page.locator('#mitglieder-oeffnen').click();
    const dlg = A.page.locator('#mg-dlg');
    await dlg.locator('#mg-einladen').waitFor({ timeout: 8000 });
    ok((await dlg.locator('[data-mitglied]').count()) === 1 && /Ben/.test(await dlg.locator('[data-mitglied]').textContent()), 'Liste zeigt Ben als Mitglied');
    ok((await dlg.locator('[data-besitzer]').count()) === 1, 'Besitzer steht als eigene Zeile (ohne Entfernen)');
    const einladungenZahl = async () => (await pb.su('GET', '/api/collections/einladungen/records')).body.totalItems;
    await dlg.locator('#mg-mail').fill('kaputt');
    await dlg.locator('#mg-einladen').click();
    ok(/gültige E-Mail/.test(await dlg.locator('.mg-fehler').textContent()) && (await einladungenZahl()) === 0, 'ungültige Adresse → Hinweis, nichts angelegt');
    await dlg.locator('#mg-mail').fill('Neuling@BZP.test');
    await dlg.locator('#mg-rolle-neu').selectOption('gewerkeleiter');
    await dlg.locator('#mg-einladen').click();
    ok(/mindestens ein Gewerk/.test(await dlg.locator('.mg-fehler').textContent()) && (await einladungenZahl()) === 0, 'Gewerkeleiter ohne Gewerk → Hinweis, nichts angelegt');
    await dlg.locator('.mg-einladen .mg-chip[data-gewerk="g2"]').click();
    ok((await dlg.locator('.mg-einladen .mg-chip[data-gewerk="g2"]').getAttribute('aria-pressed')) === 'true', 'Chip «Licht» gewählt (aria-pressed)');
    await dlg.locator('#mg-einladen').click();
    await dlg.locator('#mg-link').waitFor({ timeout: 8000 });
    const link = await dlg.locator('#mg-link').inputValue();
    ok(link.startsWith(`${base}/login.html?einladung=`), 'Einladungslink steht im Feld', link);
    ok((await dlg.locator('#mg-kopieren').count()) === 1, '«Kopieren» neben dem Link');
    await dlg.locator('#mg-kopieren').click();
    ok(await dlg.locator('.mg-link .mg-leer').textContent() !== '', 'Kopieren meldet «Kopiert.» oder «Markiert»', await dlg.locator('.mg-link .mg-leer').textContent());
    const token = new URL(link).searchParams.get('einladung');
    const speicher = await A.page.evaluate(() => JSON.stringify({ ...localStorage }));
    ok(!speicher.includes(token), 'Einladungstoken steht in keinem localStorage-Eintrag (Plan, Kopie, Export)');
    ok((await dlg.locator('[data-einladung]').count()) === 1 && /neuling@bzp\.test/.test(await dlg.locator('[data-einladung]').textContent()), 'offene Einladung steht in der Liste');
    const eRec = (await pb.su('GET', '/api/collections/einladungen/records')).body.items[0];
    ok(eRec.rolle === 'gewerkeleiter' && JSON.stringify(eRec.gewerke) === '["g2"]' && eRec.email === 'neuling@bzp.test', 'Einladung am Server: Rolle, Gewerk Licht, E-Mail klein', JSON.stringify(eRec));
    ok((await A.page.locator('#undo').isDisabled()), 'Einladen schafft keinen Undo-Eintrag');
    await A.page.emulateMedia({ colorScheme: 'dark' });
    await A.page.screenshot({ path: join(shots, 'mitglieder.png') });   // dunkel, mit Link und offener Einladung
    await A.page.emulateMedia({ colorScheme: 'light' });

    // vorhandenes Konto → direkt Mitglied
    await dlg.locator('#mg-mail').fill('vorhanden@bzp.test');
    await dlg.locator('#mg-rolle-neu').selectOption('betrachter');
    await dlg.locator('#mg-einladen').click();
    ok(await toastBis(A.page, /vorhanden@bzp\.test ist jetzt Mitglied/), 'vorhandenes Konto: Toast «… ist jetzt Mitglied.»', await toastText(A.page));
    await dlg.locator('[data-mitglied]', { hasText: 'Vera' }).waitFor({ timeout: 5000 });
    ok(true, 'Vera erscheint sofort in der Liste');
    await A.page.screenshot({ path: join(shots, 'mitglieder-2.png') });

    // Neuling nimmt an (zweiter, frischer Kontext) und arbeitet als Gewerkeleiter Licht
    const C = { ctx: await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: 'block' }) }; ctxs.push(C.ctx);
    C.page = await C.ctx.newPage();
    C.page.on('dialog', (d) => { ok(false, 'Browser-Dialog erschienen: ' + d.type()); d.dismiss(); });
    C.page.on('pageerror', (e) => ok(false, 'Seitenfehler: ' + e.message));
    await C.page.goto(link.replace(/^[^?]*/, `${base}/login.html`) + '&api=' + encodeURIComponent(pb.url));
    const PWC = pw();
    await C.page.fill('#e-name', 'Nele Neu'); await C.page.fill('#e-pw', PWC); await C.page.fill('#e-pw2', PWC);
    await C.page.click('#f-einladung button[type=submit]');
    await C.page.waitForURL(/index\.html/, { timeout: 10000 });
    await planOeffnen(C.page, base, pb);
    await warte(1200);
    ok((await C.page.locator('#undo').isDisabled()), 'C: Undo leer vor der ersten Änderung');
    // Ton (fremdes Gewerk) → Toast, kein Undo-Eintrag
    await titelSetzen(C.page, TON, 'Ton von Licht');
    ok(await toastBis(C.page, /Nur Licht darfst du ändern\./), 'C: Ton-Vorgang ändern → Toast «Nur Licht darfst du ändern.»', await toastText(C.page));
    ok(await C.page.locator('#undo').isDisabled(), 'C: abgelehnte Änderung hinterlässt keinen Undo-Eintrag');
    ok((await serverTitel(pb, plId, TON)) !== 'Ton von Licht', 'C: Server hat den Ton-Vorgang nicht geändert');
    // Licht (eigenes Gewerk) → geht
    await titelSetzen(C.page, LICHT, 'Licht von Nele');
    await gesendet(C.page);
    ok((await serverTitel(pb, plId, LICHT)) === 'Licht von Nele', 'C: Licht-Vorgang ändern gelingt, Server hat ihn');
    ok(!(await C.page.locator('#undo').isDisabled()), 'C: Licht-Änderung steht im Undo');
    await menueOeffnen(C.page);
    ok((await C.page.locator('#mitglieder-oeffnen').count()) === 0, 'Gewerkeleiter sieht «Mitglieder…» nicht');
    await menueZu(C.page);

    // pl ändert Neles Rolle auf Betrachter; zweiter Versuch von C wird abgelehnt und zieht die neue Rolle nach
    await dlg.locator('#mg-fertig').click();      // Liste ist veraltet (Nele kam dazu): Dialog neu öffnen
    await menueOeffnen(A.page); await A.page.locator('#mitglieder-oeffnen').click();
    await dlg.locator('#mg-einladen').waitFor({ timeout: 8000 });
    const nele = dlg.locator('[data-mitglied]', { hasText: 'Nele Neu' });
    await nele.locator('.mg-rolle').selectOption('betrachter');
    await nele.locator('.mg-speichern').click();
    ok(await toastBis(A.page, /Nele Neu: Rolle gespeichert/), 'pl: Rolle ändern → Toast');
    const nm = (await pb.su('GET', '/api/collections/mitglieder/records?filter=' + encodeURIComponent('rolle="betrachter" && plan_id="' + plId + '"'))).body.items;
    ok(nm.length === 2, 'Server: Nele und Vera sind Betrachter', String(nm.length));
    await dlg.locator('#mg-fertig').click();
    await titelSetzen(C.page, LICHT, 'Licht nochmal');
    await dlgKnopf(C.page, 'OK').waitFor({ timeout: 8000 });
    await dlgKnopf(C.page, 'OK').click();
    await C.page.waitForFunction(() => document.body.classList.contains('nur-ansicht'), null, { timeout: 8000 });
    ok(true, 'C: nach der abgelehnten Änderung gilt die neue Rolle (nur Ansicht)');

    // Entfernen über askDialog; Zurückziehen
    await menueOeffnen(A.page); await A.page.locator('#mitglieder-oeffnen').click();
    const d2 = A.page.locator('#mg-dlg'); await d2.locator('#mg-einladen').waitFor({ timeout: 8000 });
    await d2.locator('[data-mitglied]', { hasText: 'Vera' }).locator('.mg-weg').click();
    await A.page.locator('.dlg-act .btn', { hasText: 'Abbrechen' }).click();
    ok((await d2.locator('[data-mitglied]', { hasText: 'Vera' }).count()) === 1, 'Entfernen → Abbrechen lässt Vera drin');
    await d2.locator('[data-mitglied]', { hasText: 'Vera' }).locator('.mg-weg').click();
    await A.page.locator('.dlg-act .btn-danger', { hasText: 'Entfernen' }).click();
    await d2.locator('[data-mitglied]', { hasText: 'Vera' }).waitFor({ state: 'detached', timeout: 6000 });
    ok(true, 'Entfernen bestätigt → Vera weg');
    await d2.locator('#mg-mail').fill('offen@bzp.test');
    await d2.locator('#mg-einladen').click();
    await d2.locator('[data-einladung]', { hasText: 'offen@bzp.test' }).waitFor({ timeout: 6000 });
    await d2.locator('[data-einladung]', { hasText: 'offen@bzp.test' }).locator('.mg-weg').click();
    await A.page.locator('.dlg-act .btn-danger', { hasText: 'Zurückziehen' }).click();
    await d2.locator('[data-einladung]', { hasText: 'offen@bzp.test' }).waitFor({ state: 'detached', timeout: 6000 });
    ok(true, 'Einladung zurückgezogen (über askDialog)');

    // Mailversand an: kein Link im Dialog, der Token steht nur in der Mail
    const se = await pb.su('PATCH', '/api/settings', { smtp: { enabled: true, host: '127.0.0.1', port: smtp.port, tls: false, username: '', password: '' }, meta: { senderAddress: 'bzp@bzp.test', senderName: 'BZP' } });
    ok(se.ok, 'SMTP eingeschaltet (lokaler Fänger)', JSON.stringify(se.body).slice(0, 200));
    await d2.locator('#mg-mail').fill('post@bzp.test');
    await d2.locator('#mg-einladen').click();
    await d2.locator('[data-einladung]', { hasText: 'post@bzp.test' }).waitFor({ timeout: 8000 });
    const unterwegs = await d2.locator('.mg-link').textContent();
    ok(unterwegs === 'Einladung an post@bzp.test ist per E-Mail unterwegs (14 Tage gültig).', 'SMTP an: Dialog meldet «… ist per E-Mail unterwegs (14 Tage gültig).»', unterwegs);
    ok((await d2.locator('#mg-link, #mg-kopieren').count()) === 0 && !/[?&]einladung=/.test(await d2.innerHTML()), 'SMTP an: kein Link-Feld, kein Link im Dialog');
    const bisMail = Date.now() + 10000;
    while (!smtp.mails.length && Date.now() < bisMail) await warte(100);
    ok(/login\.html\?einladung=[A-Za-z0-9]{32}/.test(qp(smtp.mails[0] || '')), 'SMTP an: die Mail enthält den Einladungslink');
    await A.page.screenshot({ path: join(shots, 'mitglieder-mail.png') });
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

async function VERWALTUNG({ pb, base, browser }) {
  console.log('— VERWALTUNG');
  const PW = pw();
  const plId = await planAnlegenFuer(pb, PW);
  const sa = await kontoAnlegen(pb, { email: 'sa@bzp.test', name: 'Sabine', passwort: PW, superadmin: true });
  const nu = await kontoAnlegen(pb, { email: 'nutzer@bzp.test', name: 'Nora', passwort: PW });
  void sa;
  const ctxs = [];
  try {
    const N0 = await nutzer(browser, pb, 'nutzer@bzp.test', PW); ctxs.push(N0.ctx);
    await N0.page.goto(appUrl(base, pb, '&plan=leer'));
    await N0.page.locator('#neu-anlegen').waitFor({ timeout: 10000 });
    ok(await N0.page.locator('#neu-anlegen').isDisabled(), 'Nutzer ohne Flag: «Projekt anlegen» gesperrt');
    const S = await nutzer(browser, pb, 'sa@bzp.test', PW); ctxs.push(S.ctx);
    await planOeffnen(S.page, base, pb);
    await menueOeffnen(S.page);
    ok((await S.page.locator('#verwaltung-oeffnen').count()) === 1, 'Superadmin sieht «Verwaltung…»');
    await S.page.locator('#verwaltung-oeffnen').click();
    const v = S.page.locator('#vw-dlg');
    await v.locator('#vw-fertig').waitFor({ timeout: 8000 });
    ok((await v.locator('[data-plan]').count()) === 1 && /Paula/.test(await v.locator('[data-plan]').textContent()), 'Pläne mit Besitzer (Paula) gelistet');
    const zeile = v.locator(`[data-konto="${nu.id}"]`);
    ok(!(await zeile.locator('.mg-leitung').isChecked()), 'Konto Nora: Schalter Produktionsleitung aus');
    await zeile.locator('.mg-leitung').check();
    ok(await toastBis(S.page, /Nora darf jetzt Pläne anlegen/), 'Schalter an → Toast', await toastText(S.page));
    const rec = (await pb.su('GET', `/api/collections/users/records/${nu.id}`)).body;
    ok(rec.produktionsleitung === true, 'Server: produktionsleitung gesetzt');
    await S.page.screenshot({ path: join(shots, 'verwaltung.png') });
    // Nora lädt neu: «Neu» geht jetzt (Anmeldung wird beim Laden erneuert)
    await N0.page.goto(appUrl(base, pb, '&plan=leer'));
    await N0.page.locator('#neu-anlegen').waitFor({ timeout: 10000 });
    ok(!(await N0.page.locator('#neu-anlegen').isDisabled()), 'Nora kann nach dem Schalter «Projekt anlegen»');
    void plId;
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}


// ── Fix-Runde nach dem Gesamtreview (C1, C2, I1–I3, I5–I7) ─────────────────────────────────────
const nurAnsichtBis = async (page, ms) => { // war «nur Ansicht» irgendwann in den nächsten ms an?
  const ende = Date.now() + ms;
  while (Date.now() < ende) { if (await nurAnsicht(page)) return true; await warte(250); }
  return false;
};
const dlgOffen = (page) => page.locator('.dlg:not([hidden])').count();
const esMerken = (ctx) => ctx.addInitScript(() => { const E = window.EventSource; window.__es = []; window.EventSource = class extends E { constructor(...a) { super(...a); window.__es.push(this); } }; });
// Die Realtime-Verbindung wie nach 300 s Ruhe verlieren: der Browser-Strom schließt, `error` kommt an
const stromAbbrechen = (page) => page.evaluate(() => { const es = window.__es[window.__es.length - 1]; es.close(); es.dispatchEvent(new Event('error')); });

async function FIXRUNDE({ pb, base, browser }) {
  console.log('— FIXRUNDE (C1 Basis, C2 Karenz, I2 5xx, I3 Ladefehler)');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  const ctxs = [];
  try {
    // ── C1: Basis steht beim Bearbeiten fest, nicht erst wenn die Reihe dran ist ──
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW, { batchMs: 3500 }); ctxs.push(B.ctx);
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);
    await warte(1500);
    const ids = await A.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const [X, Y] = ids.slice(2, 4);
    await titelSetzen(B.page, Y, 'B: Y zuerst');       // Batch 1 ist 3,5 s unterwegs
    await warte(400);
    await titelSetzen(B.page, X, 'B: X dahinter');     // wartet in der Reihe hinter Batch 1
    await warte(600);
    await titelSetzen(A.page, X, 'A: X dazwischen');   // A ändert X, solange B noch wartet
    await gesendet(A.page);
    await B.page.locator('.dlg:not([hidden]) .dlg-h').first().waitFor({ timeout: 20000 }).catch(() => {});
    const kt = (await B.page.locator('.dlg:not([hidden]) .dlg-h').count()) ? (await B.page.locator('.dlg:not([hidden]) .dlg-h').first().textContent()).trim() : '';
    ok(/wurde gerade von jemand anderem geändert/.test(kt), 'C1: B sendet nach As Änderung auf alter Basis → Konfliktdialog statt stillem Überschreiben', kt || 'kein Dialog');
    ok((await serverTitel(pb, planId, X)) === 'A: X dazwischen', 'C1: Server: As Änderung ist nicht überschrieben', await serverTitel(pb, planId, X));
    if (kt) { await dlgKnopf(B.page, 'Ihre Fassung nehmen').click(); await gesendet(B.page); }
    ok(await wertBis(B.page, X, 'A: X dazwischen', 5000), 'C1: B zeigt nach «Ihre Fassung nehmen» As Wert');
    ok(await wertBis(B.page, Y, 'B: Y zuerst', 3000), 'C1: Bs Änderung an Y bleibt');

    // ── C2: Realtime-Abbruch allein ist nicht «offline» (PocketBase schließt nach 300 s Ruhe) ──
    const K = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(K.ctx);
    await esMerken(K.ctx);
    await planOeffnen(K.page, base, pb);
    await warte(1500);
    const n0 = await K.page.evaluate(() => window.__es.length);
    await stromAbbrechen(K.page);
    ok(!(await nurAnsichtBis(K.page, 8000)), 'C2: Stromabbruch mit schnellem Neuaufbau (< 10 s) löst KEIN «nur Ansicht» aus');
    ok((await K.page.evaluate(() => window.__es.length)) > n0, 'C2: die Verbindung wurde neu aufgebaut');
    await warte(1500);
    await titelSetzen(K.page, X, 'K: tippen nach Abbruch'); await gesendet(K.page);
    ok((await serverTitel(pb, planId, X)) === 'K: tippen nach Abbruch', 'C2: Eingabe nach dem Abbruch kommt an');
    // Gegenprobe: bleibt die Verbindung > 10 s weg, ist es offline (und kommt zurück)
    await K.page.route('**/api/realtime', (r) => r.abort());
    await stromAbbrechen(K.page);
    ok(!(await nurAnsichtBis(K.page, 6000)), 'C2: nach 6 s ohne Strom noch nicht offline (Karenz 10 s)');
    ok(await nurAnsichtBis(K.page, 12000), 'C2: nach der Karenz ohne Verbindung → «nur Ansicht»');
    await K.page.unroute('**/api/realtime');
    ok(await markeWeg(K.page, 60000), 'C2: Strom wieder da → Marke weg');

    // ── I2: 503 beim Senden ist vorübergehend ──
    let n503 = 0;
    await B.page.route('**/api/batch', (r) => (n503++ < 2 ? r.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' }) : r.continue()));
    await titelSetzen(B.page, Y, 'B: nach 503');
    await warte(1500);
    ok(!(await dlgOffen(B.page)), 'I2: bei 503 kein «Nicht gespeichert»-Dialog', await B.page.locator('.dlg:not([hidden])').first().textContent().catch(() => ''));
    ok((await titel(B.page, Y).inputValue()) === 'B: nach 503', 'I2: die Änderung bleibt sichtbar (nicht zurückgenommen)');
    await gesendet(B.page).catch(() => {});
    ok((await serverTitel(pb, planId, Y)) === 'B: nach 503', 'I2: nach den Wiederholungen liegt sie auf dem Server', await serverTitel(pb, planId, Y));
    ok(n503 >= 3, 'I2: der Server wurde mehrfach versucht', String(n503));
    await B.page.unroute('**/api/batch');

    // ── I3: Ladefehler nach dem Wiederverbinden bleibt nicht liegen ──
    const T = await nutzer(browser, pb, 'bearb@bzp.test', PW, { blockRealtime: true }); ctxs.push(T.ctx);   // T erfährt Änderungen nur durchs Laden
    await planOeffnen(T.page, base, pb);
    await warte(1500);
    await T.ctx.setOffline(true);
    await warte(600);
    await titelSetzen(A.page, X, 'A: während T offline');   // T verpasst das Realtime-Ereignis
    await gesendet(A.page);
    const bis = Date.now() + 26000;   // länger als jeder Auslöser eines späteren Ladens (Wiederverbinden, Realtime-Neuaufbau)
    await T.page.route('**/api/collections/plaene/records**', (r) => (Date.now() < bis ? r.fulfill({ status: 503, contentType: 'text/plain', body: 'x' }) : r.continue()));
    await T.ctx.setOffline(false);
    ok(await wertBis(T.page, X, 'A: während T offline', 55000), 'I3: nach 503 beim Laden nach dem Wiederverbinden wird erneut geladen, T sieht As Änderung');
    await T.page.unroute('**/api/collections/plaene/records**');
    ok(await markeWeg(T.page, 20000), 'I3: Marke weg');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// I1: zwei Nutzer ändern verschiedene Kinder eines Sammelvorgangs → kein Konflikt am Elternvorgang
async function SAMMELVORGANG({ pb, base, browser }) {
  console.log('— SAMMELVORGANG (I1)');
  const PW = pw();
  const st = createStore(fixturePlan('klassentreffen-festival'));
  const g = st.state.gewerke[0].id;
  const e = st.apply({ type: 'addTask', task: { gewerk: g, title: 'Sammel-E', start: '2026-07-13T08:00', end: '2026-07-13T09:00' } }).id;
  const k1 = st.apply({ type: 'addTask', task: { gewerk: g, parent: e, title: 'Kind-1', start: '2026-07-13T08:00', end: '2026-07-13T10:00' } }).id;
  const k2 = st.apply({ type: 'addTask', task: { gewerk: g, parent: e, title: 'Kind-2', start: '2026-07-13T09:00', end: '2026-07-13T12:00' } }).id;
  const planId = await planAnlegenFuer(pb, PW, st.state);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW, { blockRealtime: true }); ctxs.push(B.ctx);   // B erfährt von As Änderung nichts: die rev der Hülle ist bei B veraltet
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);
    await warte(1500);
    const feld = (page, id, f) => page.locator(`.tb-r[data-id="${id}"] .c-${f} input`);
    const setze = async (page, id, f, wert) => { await feld(page, id, f).fill(wert); await page.locator(`.tb-r[data-id="${id}"] .en-ok`).click(); };
    await setze(A.page, k1, 'start', '2026-07-13T06:00'); await gesendet(A.page);
    await setze(B.page, k2, 'end', '2026-07-13T14:00');
    await warte(2500);
    ok(!(await dlgOffen(B.page)), 'I1: kein Dialog bei B, obwohl A ein anderes Kind geändert hat', await B.page.locator('.dlg:not([hidden]) .dlg-h').first().textContent().catch(() => ''));
    await gesendet(B.page).catch(() => {});
    const daten = async (id) => (await pb.su('GET', `/api/collections/vorgaenge/records?filter=${encodeURIComponent(`plan_id="${planId}" && eid="${id}"`)}`)).body.items[0].daten;
    ok((await daten(k1)).start === '2026-07-13T06:00', 'I1: Server: As Änderung an Kind-1 bleibt', (await daten(k1)).start);
    ok((await daten(k2)).end === '2026-07-13T14:00', 'I1: Server: Bs Änderung an Kind-2 ist angekommen', (await daten(k2)).end);
    // Die Hülle stimmt bei beiden (A bekommt Bs Kind per Realtime; ein frischer Stand rechnet sie neu)
    await warte(1500);
    ok((await feld(A.page, e, 'start').inputValue()) === '2026-07-13T06:00' && (await feld(A.page, e, 'end').inputValue()) === '2026-07-13T14:00', 'I1: A: Hülle 06:00–14:00', await feld(A.page, e, 'start').inputValue() + ' – ' + await feld(A.page, e, 'end').inputValue());
    await planOeffnen(B.page, base, pb);   // frisch laden
    await B.page.locator(`.tb-r[data-id="${e}"]`).waitFor({ timeout: 10000 });
    ok((await feld(B.page, e, 'start').inputValue()) === '2026-07-13T06:00' && (await feld(B.page, e, 'end').inputValue()) === '2026-07-13T14:00', 'I1: B (frisch geladen): Hülle 06:00–14:00');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// I7: Undo nach einer Zeitänderung mit bestätigtem Bedarf klappt auch ohne Leitungsrecht
async function UNDO_BEDARF({ pb, base, browser }) {
  console.log('— UNDO BEDARF (I7)');
  const PW = pw();
  const plan = fixturePlan('klassentreffen-festival');
  const ziel = plan.tasks.find((t) => t.start && t.end && !t.parent && !plan.tasks.some((k) => k.parent === t.id));
  ziel.res = [{ rid: 'crew', n: 2, von: null, bis: null, status: 'bestaetigt', bestaetigtAm: '2026-09-01T10:00:00.000Z', notiz: 'Zusage' }];
  const planId = await planAnlegenFuer(pb, PW, plan);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  const B = await nutzer(browser, pb, 'bearb@bzp.test', PW);
  try {
    await planOeffnen(B.page, base, pb);
    await warte(1500);
    const daten = async () => (await pb.su('GET', `/api/collections/vorgaenge/records?filter=${encodeURIComponent(`plan_id="${planId}" && eid="${ziel.id}"`)}`)).body.items[0].daten;
    ok((await daten()).res[0].status === 'bestaetigt', 'Vorbedingung: Bedarf bestätigt auf dem Server');
    const row = B.page.locator(`.tb-r[data-id="${ziel.id}"]`);
    const start0 = await row.locator('.c-start input').inputValue();
    const d = new Date(start0 + ':00Z'); d.setUTCHours(d.getUTCHours() - 1);
    await row.locator('.c-start input').fill(d.toISOString().slice(0, 16));
    await row.locator('.en-ok').click();
    await gesendet(B.page);
    const nach = await daten();
    ok(nach.start !== ziel.start && nach.res[0].status === undefined, 'Zeit verschoben, Bedarf wieder «angefragt» (Server)', JSON.stringify(nach.res));
    await B.page.evaluate(() => document.activeElement?.blur());
    await B.page.keyboard.press('Control+z');
    const toast = await B.page.waitForFunction(() => { const t = document.getElementById('toast'); return t && !t.hidden && t.textContent ? t.textContent : null; }, null, { timeout: 4000 }).then((h) => h.jsonValue()).catch(() => null);
    await warte(1500);
    ok(!(await dlgOffen(B.page)), 'I7: ⌘Z → kein «Nicht gespeichert»-Dialog', await B.page.locator('.dlg:not([hidden])').first().textContent().catch(() => ''));
    await gesendet(B.page).catch(() => {});
    const zurueck = await daten();
    ok(zurueck.start === ziel.start, 'I7: die Zeit ist auf dem Server zurück', zurueck.start + ' vs ' + ziel.start);
    ok(zurueck.res[0].status === undefined && zurueck.res[0].notiz === undefined, 'I7: der Bedarf bleibt «angefragt» (Status nicht wiederhergestellt)', JSON.stringify(zurueck.res));
    ok(/angefragt/.test(toast || ''), 'I7: Toast sagt, dass der Bedarf angefragt bleibt', String(toast));
  } finally { await B.ctx.close().catch(() => {}); }
}

// I5: Start ohne Netz zeigt für JEDEN Start die lokale Kopie (nicht nur beim Live-Monitor)
async function START_OFFLINE({ pb, base, browser }) {
  console.log('— START OHNE NETZ (I5)');
  const PW = pw();
  await planAnlegenFuer(pb, PW);
  const KT = fixturePlan('klassentreffen-festival');
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW);   // KEIN Live-Monitor
  try {
    await planOeffnen(P.page, base, pb);
    await warte(1500);
    ok((await P.page.evaluate(() => localStorage.getItem('bzp_live'))) !== '1', 'Vorbedingung: kein Live-Monitor');
    await pb.stop();
    for (const [name, url] of [['normaler Start', appUrl(base, pb)], ['?plan=leer', appUrl(base, pb, '&plan=leer')]]) {
      await P.page.goto(url);
      ok(await markeBis(P.page, '📡 Offline – nur Ansicht', 20000), `I5: ${name} ohne Netz → «📡 Offline – nur Ansicht»`, await markeText(P.page));
      ok(!P.page.url().includes('login.html') && !(await P.page.locator('#dlg:not([hidden])').count()), `I5: ${name}: kein login.html, kein Projektdialog`, P.page.url());
      ok((await P.page.locator('#proj-name').textContent()).includes(KT.project.name), `I5: ${name}: der Plan steht da (aus der lokalen Kopie)`);
    }
    // Ohne Kopie bleibt es beim bisherigen Weg (Projektdialog mit Fehlermeldung)
    await P.page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k !== 'bzp_auth' && k !== 'bzp_seeded') localStorage.removeItem(k); });
    await P.page.goto(appUrl(base, pb));
    await P.page.locator('#dlg .dlg-sub', { hasText: 'Keine Verbindung' }).waitFor({ timeout: 15000 }).catch(() => {});
    ok(await P.page.locator('#dlg .dlg-sub', { hasText: 'Keine Verbindung' }).isVisible(), 'I5: ohne Kopie: Projektdialog nennt «Keine Verbindung»');
  } finally { await P.ctx.close().catch(() => {}); }
}

// NEU_LADEN: Neu laden im selben Tab öffnet den Plan des Tabs wieder (sessionStorage `bzp_tab_plan`), ein neuer Tab
// und ein neuer Login zeigen den Projektdialog. Alles OHNE `?plan=leer`.
async function NEU_LADEN({ pb, base, browser }) {
  console.log('— NEU LADEN (Plan des Tabs)');
  const PW = pw();
  await planAnlegenFuer(pb, PW);
  const KT = fixturePlan('klassentreffen-festival');
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW);
  try {
    const dialog = (page) => page.locator('#dlg:not([hidden])').count();
    const planDa = async (page) => { try { await page.waitForFunction((n) => (document.getElementById('proj-name')?.textContent || '').includes(n), KT.project.name, { timeout: 15000 }); return true; } catch { return false; } };
    const dialogDa = async (page) => { try { await page.locator('#dlg:not([hidden]) .dlg-open').first().waitFor({ timeout: 15000 }); return true; } catch { return false; } };
    // Start: der Projektdialog, Plan darüber öffnen
    await P.page.goto(appUrl(base, pb));
    ok(await dialogDa(P.page), 'NL: frischer Start zeigt den Projektdialog');
    await P.page.locator('#dlg .dlg-open').first().click();
    ok(await planDa(P.page), 'NL: Plan über den Dialog geöffnet');
    // Neu laden
    await P.page.reload();
    ok(await planDa(P.page), 'NL: Neu laden → derselbe Plan offen');
    ok((await dialog(P.page)) === 0, 'NL: Neu laden → kein Projektdialog');
    // Zurück und wieder vor
    await P.page.goto('about:blank');
    await P.page.goBack();
    ok(await planDa(P.page), 'NL: about:blank → Zurück → Plan offen');
    ok((await dialog(P.page)) === 0, 'NL: about:blank → Zurück → kein Projektdialog');
    // Gegenprobe 1: neuer Tab im selben Kontext (gleicher localStorage, leerer sessionStorage)
    const p2 = await P.ctx.newPage();
    p2.on('pageerror', (e) => ok(false, 'Seitenfehler (Tab 2): ' + e.message));
    await p2.goto(appUrl(base, pb));
    ok(await dialogDa(p2), 'NL: neuer Tab zeigt den Projektdialog');
    ok((await p2.evaluate(() => (document.getElementById('proj-name')?.textContent || '').trim())) !== KT.project.name, 'NL: neuer Tab öffnet keinen Plan von allein');
    await p2.close();
    // Gegenprobe 2: abmelden → neu anmelden → Dialog
    await P.page.locator('#proj-knopf').click();
    await P.page.locator('.mn #abmelden').click();
    await P.page.waitForURL(/login\.html/, { timeout: 10000 });
    await P.page.fill('#a-email', 'pl@bzp.test'); await P.page.fill('#a-pw', PW);
    await P.page.click('#f-anmelden button[type=submit]');
    await P.page.waitForURL(/index\.html/, { timeout: 15000 });
    ok(await dialogDa(P.page), 'NL: nach Abmelden und neuer Anmeldung der Projektdialog');
    ok((await dialog(P.page)) === 1, 'NL: Dialog sichtbar, Plan nicht von allein geöffnet');
  } finally { await P.ctx.close().catch(() => {}); }
}

// I6: geteilter Rechner, zwei Tabs: Abmelden in Tab 1 beendet auch Tab 2
async function ZWEI_TABS({ pb, base, browser }) {
  console.log('— ZWEI TABS (I6)');
  const PW = pw();
  await planAnlegenFuer(pb, PW);
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW);
  try {
    const p1 = P.page, p2 = await P.ctx.newPage();
    p2.on('pageerror', (e) => ok(false, 'Seitenfehler (Tab 2): ' + e.message));
    await planOeffnen(p1, base, pb);
    await planOeffnen(p2, base, pb);
    await warte(1500);
    const kopien = () => p1.evaluate(() => Object.keys(localStorage).filter((k) => k === 'bzp_active' || k.startsWith('bzp_p_') || (k === 'bzp_projects' && localStorage.getItem(k) !== '[]')));
    ok((await kopien()).length >= 2, 'Vorbedingung: lokale Kopie vorhanden');
    await p1.locator('#proj-knopf').click();
    await p1.locator('.mn #abmelden').click();
    await p1.waitForURL(/login\.html/, { timeout: 10000 });
    await p2.waitForURL(/login\.html/, { timeout: 10000 }).catch(() => {});
    ok(p2.url().includes('login.html'), 'I6: Tab 2 ist nach dem Abmelden in Tab 1 auf login.html', p2.url());
    await warte(2000);   // nichts darf zurückschreiben (Erneuerung, Kopie)
    ok((await kopien()).length === 0, 'I6: keine lokale Kopie mehr', (await kopien()).join(','));
    ok((await p1.evaluate(() => localStorage.getItem('bzp_auth'))) === null, 'I6: kein Token im Speicher');
  } finally { await P.ctx.close().catch(() => {}); }
}

// Dauerhafter 5xx blockiert die Warteschlange nicht still: nach 10 erfolglosen Runden fragt die App
async function DAUERHAFT_5XX({ pb, base, browser }) {
  console.log('— DAUERHAFTER 5XX');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const P = await nutzer(browser, pb, 'pl@bzp.test', PW);
  try {
    await P.page.clock.install({ time: new Date('2026-08-21T10:00:00') });   // injizierte Uhr: Backoff und 15-s-Timer laufen per fastForward
    await planOeffnen(P.page, base, pb);
    await warte(1500);
    const ids = await P.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const X = ids[2];
    const orig = await titel(P.page, X).inputValue();
    let anzahl = 0;
    await P.page.route('**/api/batch', (r) => { anzahl++; return r.fulfill({ status: 503, contentType: 'text/plain', body: 'x' }); });
    await titelSetzen(P.page, X, 'P: bleibt offen');
    const frage = async () => {
      for (let i = 0; i < 80; i++) {
        if (await P.page.locator('.dlg:not([hidden]) .dlg-h', { hasText: 'Speichern gelingt nicht' }).count()) return true;
        await P.page.clock.fastForward(20000); await warte(120);
      }
      return false;
    };
    ok(await frage(), 'nach vielen erfolglosen Runden fragt die App «Speichern gelingt nicht»');
    const t = await P.page.locator('.dlg:not([hidden])').first().textContent();
    ok(/lehnt das Speichern anhaltend ab \(1 Änderung offen\)/.test(t), 'Text nennt die Zahl offener Änderungen', t.slice(0, 200));
    ok(await dlgKnopf(P.page, 'Weiter versuchen').isVisible() && await dlgKnopf(P.page, 'Neu laden (Änderungen verwerfen)').isVisible(), 'Knöpfe «Weiter versuchen» und «Neu laden (Änderungen verwerfen)»');
    ok(anzahl >= 10, 'der Server wurde wiederholt versucht', String(anzahl));
    await P.page.keyboard.press('Escape');   // Escape = weiter versuchen, nichts wird verworfen
    await warte(300);
    ok(!(await dlgOffen(P.page)), 'Escape schließt den Dialog');
    ok((await titel(P.page, X).inputValue()) === 'P: bleibt offen' && /offen \(1\)/.test(await P.page.locator('#sync-state').textContent()), 'Escape verwirft nichts: Änderung sichtbar, «offen (1)»', await P.page.locator('#sync-state').textContent());
    await P.page.unroute('**/api/batch');
    for (let i = 0; i < 30 && (await serverTitel(pb, planId, X)) !== 'P: bleibt offen'; i++) { await P.page.clock.fastForward(20000); await warte(300); }
    ok((await serverTitel(pb, planId, X)) === 'P: bleibt offen', 'nach «Weiter versuchen» (Server wieder da) kommt die Änderung an');
    // «Neu laden»: ausdrücklich verwerfen
    await P.page.route('**/api/batch', (r) => r.fulfill({ status: 503, contentType: 'text/plain', body: 'x' }));
    await titelSetzen(P.page, X, 'P: wird verworfen');
    ok(await frage(), 'zweiter Lauf: die Frage erscheint wieder');
    await dlgKnopf(P.page, 'Neu laden (Änderungen verwerfen)').click();
    await P.page.unroute('**/api/batch');
    ok(await wertBis(P.page, X, 'P: bleibt offen', 10000), 'Neu laden zeigt den Serverstand, die ungesendete Änderung ist weg');
    ok((await serverTitel(pb, planId, X)) === 'P: bleibt offen', 'Server unverändert');
    void orig;
  } finally { await P.ctx.close().catch(() => {}); }
}

// ── CHEF_ONLINE (#15 Task 2): Chef-Modus online — Knopf, Sperre, Anzeige, 423 beim Senden, Sperre lösen ──
async function CHEF_ONLINE({ pb, base, browser }) {
  console.log('— CHEF-MODUS ONLINE');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  await kontoAnlegen(pb, { email: 'sa@bzp.test', name: 'Sabine', passwort: PW, superadmin: true });
  const m = await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] });
  ok(m.ok, 'bearb ist Bearbeiter im Plan');
  // C: Superadmin UND Mitglied «produktionsleitung» (nicht Besitzer): der Server lässt ihn sperren, der Knopf muss da sein
  const sapl = await kontoAnlegen(pb, { email: 'sapl@bzp.test', name: 'Sven', passwort: PW, superadmin: true });
  ok((await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: sapl.id, rolle: 'produktionsleitung', gewerke: [] })).ok, 'C (Superadmin) ist Mitglied produktionsleitung');
  const chefAm = async () => (await pb.su('GET', `/api/collections/plaene/records?filter=${encodeURIComponent(`plan_id="${planId}"`)}`)).body.items[0]?.chef;
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW, { batchHalt: true }); ctxs.push(B.ctx);
    const C = await nutzer(browser, pb, 'sapl@bzp.test', PW); ctxs.push(C.ctx);
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb), planOeffnen(C.page, base, pb)]);
    const ids = await A.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const [X, Y, Z] = ids.slice(2, 5);
    const orig = await titel(A.page, X).inputValue();
    await warte(1500); // Realtime-Handshake
    ok(await A.page.locator('#chef').isVisible(), 'A (Besitzer): Knopf «Chef-Modus» sichtbar');
    ok(!(await B.page.locator('#chef').isVisible()), 'B (Bearbeiter): kein Chef-Knopf');
    ok(!(await A.page.locator('#hd-chef').isVisible()), 'A: Marke «Chef-Modus» zunächst weg');
    ok(await C.page.locator('#chef').isVisible() && !(await C.page.locator('#chef').isDisabled()), 'C (Superadmin + Mitglied produktionsleitung): Chef-Knopf sichtbar und frei');
    // Offline: Knopf gesperrt, mit Grund; wieder online: frei
    await A.ctx.setOffline(true);
    await A.page.waitForFunction(() => document.getElementById('chef')?.disabled === true, null, { timeout: 25000 }).catch(() => {});
    ok(await A.page.locator('#chef').isDisabled() && /nur mit Verbindung/.test((await A.page.locator('#chef').getAttribute('title')) || ''), 'A offline: Chef-Knopf gesperrt, Titel «nur mit Verbindung»', await A.page.locator('#chef').getAttribute('title'));
    await A.ctx.setOffline(false);
    await A.page.waitForFunction(() => document.getElementById('chef')?.disabled === false, null, { timeout: 40000 }).catch(() => {});
    ok(!(await A.page.locator('#chef').isDisabled()), 'A wieder online: Chef-Knopf frei');
    // B ändert X, die Sendung wird gehalten (__batchHalt)
    await titelSetzen(B.page, X, 'B: kurz vor der Sperre');
    await warte(300);
    // A schaltet ein: Rückfrage, dann Sperre
    await A.page.locator('#chef').click();
    await dlgKnopf(A.page, 'Chef-Modus einschalten').waitFor({ timeout: 5000 });
    ok(/ohne Internet weiterarbeiten/.test(await A.page.locator('.dlg:not([hidden])').first().textContent()), 'A: Rückfrage nennt Folgen (andere nur Ansicht, Offline-Hinweis)');
    await dlgKnopf(A.page, 'Chef-Modus einschalten').click();
    await A.page.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
    ok(await toastBis(B.page, /Paula hat den Chef-Modus eingeschaltet/, 8000), 'B: Toast nennt den echten Namen (Paula), nicht «jemand anderes»', await toastText(B.page));
    ok(/Chef-Modus/.test(await A.page.locator('#hd-chef').textContent()) && (await A.page.locator('#chef').getAttribute('aria-pressed')) === 'true', 'A: Marke «👑 Chef-Modus», Knopf gedrückt');
    ok((await chefAm()) !== '' && (await chefAm()) != null, 'Server: plaene.chef gesetzt');
    ok(await markeBis(B.page, '🔒 Gesperrt – Paula bearbeitet', 8000), 'B sieht «🔒 Gesperrt – Paula bearbeitet»', await markeText(B.page));
    ok(await B.page.locator('body.nur-ansicht').count() === 1, 'B: body.nur-ansicht gesetzt');
    ok(await titel(B.page, Y).evaluate((n) => n.readOnly), 'B: Felder schreibgeschützt');
    ok(!(await B.page.locator('#chef').isVisible()), 'B: weiter kein Chef-Knopf');
    ok(await C.page.locator('#chef').isDisabled() && /Paula/.test((await C.page.locator('#chef').getAttribute('title')) || ''), 'C: Chef-Knopf gesperrt, Titel nennt Paula als Chef', await C.page.locator('#chef').getAttribute('title'));
    ok(await markeBis(C.page, '🔒 Gesperrt – Paula bearbeitet', 8000), 'C (Superadmin): ebenfalls gesperrt, mit Namen', await markeText(C.page));
    // B erlaubt seine gehaltene Sendung: der Server antwortet 423 → Toast, Änderung weg, kein Konflikt-Dialog
    await B.page.evaluate(() => { window.__batchHalt = false; });
    ok(await toastBis(B.page, /Plan gesperrt \(Chef-Modus\) – Änderung nicht gespeichert/, 8000), 'B: Toast «Plan gesperrt (Chef-Modus) – Änderung nicht gespeichert»', await toastText(B.page));
    ok(await wertBis(B.page, X, orig, 8000), 'B: Titel zeigt wieder den Serverstand', await titel(B.page, X).inputValue());
    ok((await serverTitel(pb, planId, X)) === orig, 'Server: Bs Änderung nicht gespeichert');
    ok(!(await B.page.locator('.dlg:not([hidden])').count()), 'B: kein Konflikt-/Fehlerdialog');
    ok(/gesendet/.test(await B.page.locator('#sync-state').textContent()), 'B: nichts bleibt «offen»', await B.page.locator('#sync-state').textContent());
    // B umgeht die Feldsperre (readOnly weg) und tippt: die Vorabprüfung lehnt ab, es wird nichts gesendet
    let batches = 0; B.page.on('request', (rq) => { if (rq.url().includes('/api/batch')) batches++; });
    await B.page.evaluate((i) => { const f = document.querySelector(`tr[data-id="${i}"] .c-title input`); f.readOnly = false; }, Z);
    await titelSetzen(B.page, Z, 'B: umgangen');
    ok(await toastBis(B.page, /Plan gesperrt: Paula bearbeitet \(Chef-Modus\)/, 5000), 'B: Vorabprüfung zeigt «Plan gesperrt: Paula bearbeitet (Chef-Modus)»', await toastText(B.page));
    await warte(800);
    ok(batches === 0 && (await serverTitel(pb, planId, Z)) !== 'B: umgangen', 'B: nichts gesendet, Server unverändert', String(batches));
    // A ändert, B sieht es live
    await titelSetzen(A.page, Y, 'A: als Chef');
    await gesendet(A.page);
    ok(await wertBis(B.page, Y, 'A: als Chef'), 'B sieht die Änderung des Chefs live');
    // Marken ansehen (hell + dunkel)
    for (const th of ['light', 'dark']) {
      for (const [n, P] of [['A', A.page], ['B', B.page]]) {
        await P.evaluate((t) => { document.documentElement.dataset.theme = t; }, th);
        await P.locator('.hd-bar').screenshot({ path: join(shots, `chef-${n}-${th}.png`) });
      }
    }
    await A.page.evaluate(() => { delete document.documentElement.dataset.theme; }); await B.page.evaluate(() => { delete document.documentElement.dataset.theme; });
    // A beendet: B kann wieder
    await A.page.locator('#chef').click();
    await A.page.waitForFunction(() => document.getElementById('hd-chef')?.hidden === true, null, { timeout: 8000 });
    ok((await chefAm()) === '', 'Server: chef wieder leer');
    await warte(1200);   // ein zweiter Toast (Realtime-Echo) hätte den ersten inzwischen ersetzt
    ok((await toastText(A.page)) === 'Chef-Modus beendet', 'A: genau ein Toast «Chef-Modus beendet»', await toastText(A.page));
    ok(await markeWeg(B.page, 8000), 'B: Marke «Gesperrt» weg');
    ok(!(await titel(B.page, Z).evaluate((n) => n.readOnly)), 'B: Felder wieder frei');
    await titelSetzen(B.page, Z, 'B: nach dem Chef');
    await warte(100);
    ok((await serverTitel(pb, planId, Z)) === 'B: nach dem Chef' || await (async () => { for (let i = 0; i < 30; i++) { if ((await serverTitel(pb, planId, Z)) === 'B: nach dem Chef') return true; await warte(200); } return false; })(), 'B: Änderung kommt wieder beim Server an');
    // Superadmin löst eine fremde Sperre in «Verwaltung…»
    await A.page.locator('#chef').click();
    await dlgKnopf(A.page, 'Chef-Modus einschalten').click();
    await A.page.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
    const S = await nutzer(browser, pb, 'sa@bzp.test', PW); ctxs.push(S.ctx);
    await planOeffnen(S.page, base, pb);
    ok(await markeBis(S.page, '🔒 Gesperrt – Paula bearbeitet', 8000), 'Superadmin: ebenfalls gesperrt (Server 423 gilt für alle)', await markeText(S.page));
    ok(!(await S.page.locator('#chef').isVisible()), 'Superadmin: kein Chef-Knopf (nur lösen in Verwaltung)');
    await menueOeffnen(S.page);
    await S.page.locator('#verwaltung-oeffnen').click();
    const v = S.page.locator('#vw-dlg');
    await v.locator('#vw-fertig').waitFor({ timeout: 8000 });
    ok(/Chef-Modus: Paula/.test(await v.locator('.mg-zeile[data-plan]').textContent()), 'Verwaltung: «Chef-Modus: Paula seit …» beim Plan');
    await S.page.screenshot({ path: join(shots, 'chef-verwaltung.png') });
    await v.locator('.mg-chef-los').click();
    await dlgKnopf(S.page, 'Sperre lösen').last().click();
    ok(await toastBis(S.page, /Sperre von .* gelöst/, 8000), 'Verwaltung: Toast «Sperre gelöst»', await toastText(S.page));
    ok((await chefAm()) === '', 'Server: Sperre gelöst');
    await A.page.waitForFunction(() => document.getElementById('hd-chef')?.hidden === true, null, { timeout: 8000 });
    ok(await toastBis(A.page, /Chef-Modus wurde vom Superadmin beendet/, 5000), 'A: Toast «Chef-Modus wurde vom Superadmin beendet»', await toastText(A.page));
    ok(await markeWeg(B.page, 8000), 'B: weiter frei');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// ── CHEF_OFFLINE (#15 Task 3): Chef arbeitet offline weiter, Änderungen überleben Neu laden, Konflikt mit neuem Chef ──
// «Offline» = die Server-Anfragen der Seite werden abgebrochen (ctx.route), nicht ctx.setOffline: ein Neu laden ohne Netz
// muss die App-Dateien noch vom lokalen Webserver holen können.
async function CHEF_OFFLINE({ pb, base, browser }) {
  console.log('— CHEF-MODUS OFFLINE');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  ok((await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] })).ok, 'B ist Bearbeiter im Plan');
  const planRec = async () => (await pb.su('GET', `/api/collections/plaene/records?filter=${encodeURIComponent(`plan_id="${planId}"`)}`)).body.items[0];
  const netzWeg = (ctx) => ctx.route(pb.url + '/**', (r) => r.abort());
  const netzDa = (ctx) => ctx.unroute(pb.url + '/**');
  const chefTextBis = async (page, re, ms = 25000) => { try { await page.waitForFunction((r) => { const m = document.getElementById('hd-chef'); return m && !m.hidden && new RegExp(r).test(m.textContent); }, re.source, { timeout: ms }); return true; } catch { return false; } };
  const chefText = (page) => page.locator('#hd-chef').textContent().catch(() => null);
  const serverBis = async (id, erwartet, ms = 40000) => { for (let t = 0; t < ms; t += 400) { if ((await serverTitel(pb, planId, id)) === erwartet) return true; await warte(400); } return false; };
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW); ctxs.push(B.ctx);
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);
    const ids = await A.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const [X, Y, Z] = ids.slice(2, 5);
    const origX = await titel(A.page, X).inputValue(), origZ = await titel(A.page, Z).inputValue();
    await warte(1500);
    // A schaltet den Chef-Modus ein (online)
    await A.page.locator('#chef').click();
    await dlgKnopf(A.page, 'Chef-Modus einschalten').click();
    await A.page.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
    ok(await markeBis(B.page, '🔒 Gesperrt – Paula bearbeitet', 8000), 'B ist gesperrt', await markeText(B.page));

    // ── 1. Offline weiterarbeiten, Neu laden überlebt ──
    await netzWeg(A.ctx);
    await titelSetzen(A.page, X, 'Offline 1');
    ok(await chefTextBis(A.page, /Chef-Modus · offline – wird beim nächsten Netz gesendet \(1\)/), 'A offline: Marke «👑 Chef-Modus · offline – wird beim nächsten Netz gesendet (1)»', await chefText(A.page));
    ok(await A.page.locator('body.nur-ansicht').count() === 0 && !(await titel(A.page, Y).evaluate((n) => n.readOnly)), 'A offline als Chef: NICHT «nur Ansicht», Felder bearbeitbar');
    ok(/offen \(1\)/.test(await A.page.locator('#sync-state').textContent()), 'A: Speicherstand zählt «offen (1)»', await A.page.locator('#sync-state').textContent());
    ok(!(await A.page.locator('#hd-offline').isVisible()), 'A: keine «Offline – nur Ansicht»-Marke');
    ok((await serverTitel(pb, planId, X)) === origX, 'Server hat die Offline-Änderung noch nicht');
    for (const th of ['light', 'dark']) {
      await A.page.evaluate((t) => { document.documentElement.dataset.theme = t; }, th);
      await A.page.locator('.hd-bar').screenshot({ path: join(shots, `chef-offline-${th}.png`) });
    }
    await A.page.evaluate(() => { delete document.documentElement.dataset.theme; });
    // Neu laden (weiter ohne Netz): Änderung noch da, bearbeitbar, Chef
    await A.page.reload();
    await A.page.locator('[data-view="tabelle"]').click({ timeout: 20000 });
    await A.page.locator(`tr[data-id="${X}"] .c-title input`).waitFor({ timeout: 20000 }).catch(async (e) => { console.log('  DEBUG ' + A.page.url() + ' | ' + (await A.page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)); await A.page.screenshot({ path: join(shots, '_fehler.png') }); throw e; });
    ok((await titel(A.page, X).inputValue()) === 'Offline 1', 'A nach Neu laden (offline): die Änderung steht noch da', await titel(A.page, X).inputValue());
    ok(await chefTextBis(A.page, /Chef-Modus · offline – wird beim nächsten Netz gesendet \(1\)/, 15000), 'A nach Neu laden: Marke zählt weiter (1)', await chefText(A.page));
    ok(await A.page.locator('body.nur-ansicht').count() === 0 && !(await titel(A.page, Y).evaluate((n) => n.readOnly)), 'A nach Neu laden: bearbeitbar');
    await titelSetzen(A.page, Y, 'Offline 2');
    ok(await chefTextBis(A.page, /\(2\)/, 8000), 'A: zweite Offline-Änderung → (2)', await chefText(A.page));
    ok((await serverTitel(pb, planId, X)) === origX, 'Server immer noch unverändert');
    // B bleibt gesperrt
    ok(await markeBis(B.page, '🔒 Gesperrt – Paula bearbeitet', 3000), 'B während As Offline-Phase weiter gesperrt', await markeText(B.page));
    // Netz zurück: beide Änderungen kommen an
    await netzDa(A.ctx);
    ok(await serverBis(X, 'Offline 1') && await serverBis(Y, 'Offline 2'), 'Netz zurück: beide Offline-Änderungen beim Server', `${await serverTitel(pb, planId, X)} | ${await serverTitel(pb, planId, Y)}`);
    await A.page.waitForFunction(() => /gesendet/.test(document.getElementById('sync-state')?.textContent || ''), null, { timeout: 30000 });
    ok(!/offline/.test((await chefText(A.page)) || ''), 'A: Marke wieder «👑 Chef-Modus» (nicht offline)', await chefText(A.page));
    ok(await wertBis(B.page, X, 'Offline 1', 8000) && await wertBis(B.page, Y, 'Offline 2', 8000), 'B sieht die Offline-Änderungen live');
    ok(await markeBis(B.page, '🔒 Gesperrt – Paula bearbeitet', 3000), 'B weiter gesperrt');
    ok((await A.page.evaluate((p) => localStorage.getItem('bzp_q_' + p), planId)) === null, 'A: gespeicherte Warteschlange nach dem Senden leer');
    // A beendet: B kann
    await A.page.locator('#chef').click();
    await A.page.waitForFunction(() => document.getElementById('hd-chef')?.hidden === true, null, { timeout: 8000 });
    ok(await markeWeg(B.page, 8000), 'A beendet: B frei');

    // ── Kein Chef offline: weiter «nur Ansicht» ──
    await netzWeg(B.ctx);
    // (Das Beenden löst bei B ein Nachladen aus: das scheitert ohne Netz → offline erkannt)
    ok(await markeBis(B.page, '📡 Offline – nur Ansicht', 25000), 'B (kein Chef) offline: «📡 Offline – nur Ansicht»', await markeText(B.page));
    ok(await titel(B.page, Y).evaluate((n) => n.readOnly), 'B offline: Felder gesperrt');
    await netzDa(B.ctx);
    ok(await markeWeg(B.page, 40000), 'B wieder online: Marke weg');

    // ── 2. Sperre inzwischen bei jemand anderem: nichts geht still verloren ──
    await A.page.locator('#chef').click();
    await dlgKnopf(A.page, 'Chef-Modus einschalten').click();
    await A.page.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
    await netzWeg(A.ctx);
    await titelSetzen(A.page, Z, 'Verloren?');
    ok(await chefTextBis(A.page, /offline.*\(1\)/), 'A: wieder offline mit einer wartenden Änderung', await chefText(A.page));
    // Der Superadmin löst, Ben (B) wird Chef (am Server gesetzt)
    ok((await pb.su('PATCH', `/api/collections/plaene/records/${(await planRec()).id}`, { chef: '' })).ok, 'Sperre gelöst (Superadmin)');
    ok((await pb.su('PATCH', `/api/collections/plaene/records/${(await planRec()).id}`, { chef: bearb.id })).ok, 'Ben ist jetzt Chef');
    await netzDa(A.ctx);
    const dlg = A.page.locator('.dlg:not([hidden])').filter({ hasText: 'Offline-Änderungen nicht übernommen' });
    await dlg.waitFor({ timeout: 40000 });
    const text = await dlg.textContent();
    ok(/Deine Offline-Änderungen \(1\) konnten nicht übernommen werden, weil Ben jetzt bearbeitet/.test(text), 'A: Dialog nennt Anzahl und Namen', text.replace(/\s+/g, ' ').slice(0, 200));
    ok((await serverTitel(pb, planId, Z)) !== 'Verloren?', 'Server: Offline-Änderung NICHT durchgeschlagen (Ben ist Chef)');
    ok((await A.page.evaluate((p) => localStorage.getItem('bzp_q_' + p), planId)) !== null, 'A: Warteschlange bleibt gespeichert, solange der Dialog offen ist');
    // Als Datei sichern: Download
    const [dl] = await Promise.all([A.page.waitForEvent('download', { timeout: 10000 }), dlgKnopf(A.page, 'Als Datei sichern').click()]);
    const pfad = await dl.path();
    const inhalt = readFileSync(pfad, 'utf8');
    ok(/\.json$/i.test(dl.suggestedFilename()) && inhalt.includes('Verloren?'), 'Als Datei sichern: JSON-Download mit der Offline-Änderung', dl.suggestedFilename());
    ok(await dlg.isVisible(), 'A: Dialog bleibt nach dem Sichern offen (erst «Verwerfen» entscheidet)');
    await screenshotDialog(A.page);
    await dlgKnopf(A.page, 'Verwerfen').click();
    await dlg.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    ok(await wertBis(A.page, Z, origZ, 15000), 'Verwerfen: A zeigt wieder den Serverstand', await titel(A.page, Z).inputValue());
    ok((await A.page.evaluate((p) => localStorage.getItem('bzp_q_' + p), planId)) === null, 'Verwerfen: gespeicherte Warteschlange gelöscht');
    ok(await markeBis(A.page, '🔒 Gesperrt – Ben bearbeitet', 15000), 'A: jetzt gesperrt («Ben bearbeitet»)', await markeText(A.page));
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}
const screenshotDialog = (page) => page.screenshot({ path: join(shots, 'chef-offline-dialog.png') }).catch(() => {});

// ── CHEF_BASIS (#15 Review): Neu laden ohne Netz behält die Basis-rev → ein inzwischen geänderter Vorgang wird Konflikt ──
async function CHEF_BASIS({ pb, base, browser }) {
  console.log('— CHEF-MODUS: BASIS NACH START OHNE NETZ');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const bearb = await kontoAnlegen(pb, { email: 'bearb@bzp.test', name: 'Ben', passwort: PW });
  ok((await pb.su('POST', '/api/collections/mitglieder/records', { plan_id: planId, user_id: bearb.id, rolle: 'bearbeiter', gewerke: [] })).ok, 'B ist Bearbeiter');
  const planRec = async () => (await pb.su('GET', `/api/collections/plaene/records?filter=${encodeURIComponent(`plan_id="${planId}"`)}`)).body.items[0];
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const B = await nutzer(browser, pb, 'bearb@bzp.test', PW); ctxs.push(B.ctx);
    await Promise.all([planOeffnen(A.page, base, pb), planOeffnen(B.page, base, pb)]);
    const ids = await A.page.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const X = ids[3];
    await warte(1500);
    await A.page.locator('#chef').click();
    await dlgKnopf(A.page, 'Chef-Modus einschalten').click();
    await A.page.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
    await gesendet(A.page);
    await warte(1200);   // die Kopie (mit den gemerkten Fassungen) wird entprellt geschrieben
    await A.ctx.route(pb.url + '/**', (r) => r.abort());
    await A.page.reload();
    await A.page.locator('[data-view="tabelle"]').click({ timeout: 20000 });
    await A.page.waitForFunction(() => /offline/.test(document.getElementById('hd-chef')?.textContent || '') && !document.getElementById('hd-chef').hidden, null, { timeout: 20000 }).catch(async (e) => { console.log('  DEBUG ' + (await A.page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 400)); throw e; });
    await titelSetzen(A.page, X, 'A offline nach Neustart');
    ok(await A.page.waitForFunction(() => /\(1\)/.test(document.getElementById('hd-chef')?.textContent || ''), null, { timeout: 8000 }).then(() => true, () => false), 'A: Offline-Änderung nach dem Neustart ohne Netz steht (1)');
    // Der Superadmin löst, Ben ändert denselben Vorgang (rev steigt)
    ok((await pb.su('PATCH', `/api/collections/plaene/records/${(await planRec()).id}`, { chef: '' })).ok, 'Sperre gelöst');
    await B.page.waitForFunction(() => !document.body.classList.contains('nur-ansicht'), null, { timeout: 10000 });
    await titelSetzen(B.page, X, 'B inzwischen');
    ok(await (async () => { for (let i = 0; i < 40; i++) { if ((await serverTitel(pb, planId, X)) === 'B inzwischen') return true; await warte(250); } return false; })(), 'Server: Bens Änderung steht');
    await A.ctx.unroute(pb.url + '/**');
    const dlg = A.page.locator('.dlg:not([hidden])').filter({ has: A.page.locator('.btn', { hasText: 'Meine behalten' }) });
    await dlg.waitFor({ timeout: 40000 }).catch(() => {});
    ok(await dlg.isVisible(), 'A: Konfliktdialog («Meine behalten»), KEIN stilles Überschreiben');
    ok((await serverTitel(pb, planId, X)) === 'B inzwischen', 'Server: Bens Stand ist nicht überschrieben', String(await serverTitel(pb, planId, X)));
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

// ── CHEF_TABS (#15 Review): genau ein Tab besitzt die gespeicherte Warteschlange ──
async function CHEF_TABS({ pb, base, browser }) {
  console.log('— CHEF-MODUS: ZWEI TABS');
  const PW = pw();
  const planId = await planAnlegenFuer(pb, PW);
  const key = 'bzp_q_' + planId;
  const serverRev = async (id) => (await pb.su('GET', `/api/collections/vorgaenge/records?filter=${encodeURIComponent(`plan_id="${planId}" && eid="${id}"`)}`)).body.items[0]?.rev;
  const ctxs = [];
  try {
    const A = await nutzer(browser, pb, 'pl@bzp.test', PW); ctxs.push(A.ctx);
    const P1 = A.page;
    await planOeffnen(P1, base, pb);
    const P2 = await A.ctx.newPage();
    P2.on('dialog', (d) => { ok(false, 'Browser-Dialog (Tab 2): ' + d.type()); d.dismiss(); });
    P2.on('pageerror', (e) => ok(false, 'Seitenfehler (Tab 2): ' + e.message));
    const ids = await P1.$$eval('.tb-r', (rs) => rs.filter((r) => r.querySelector('.c-title input')).slice(0, 8).map((r) => r.dataset.id));
    const X = ids[3];
    const rev0 = await serverRev(X);
    await warte(1200);
    await P1.locator('#chef').click();
    await dlgKnopf(P1, 'Chef-Modus einschalten').click();
    await P1.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 8000 });
    await planOeffnen(P2, base, pb);
    await P2.waitForFunction(() => !document.getElementById('hd-chef')?.hidden, null, { timeout: 10000 });
    await A.ctx.route(pb.url + '/**', (r) => r.abort());
    await titelSetzen(P1, X, 'Tab 1 offline');
    await P1.waitForFunction(() => /\(1\)/.test(document.getElementById('hd-chef')?.textContent || ''), null, { timeout: 25000 });
    ok(JSON.parse(await P1.evaluate((k) => localStorage.getItem(k), key) || 'null')?.q?.length === 1, 'Tab 1 (Besitzer): Warteschlange gespeichert (1)');
    await P2.evaluate(() => window.dispatchEvent(new Event('offline')));   // Tab 2 hat nichts gesendet und merkt den Netzverlust sonst erst nach der Karenz
    ok(await markeBis(P2, '👑 Chef-Modus läuft in einem anderen Tab', 40000), 'Tab 2 offline: «👑 Chef-Modus läuft in einem anderen Tab»', await markeText(P2));
    ok(await titel(P2, X).evaluate((n) => n.readOnly), 'Tab 2: Felder gesperrt (nur lesend)');
    ok(JSON.parse(await P2.evaluate((k) => localStorage.getItem(k), key) || 'null')?.q?.length === 1, 'Tab 2 hat die Warteschlange von Tab 1 NICHT gelöscht oder überschrieben');
    // Tab 2 lädt neu (ohne Netz): bleibt nur lesend, fasst die Schlange nicht an
    await P2.reload();
    await P2.locator('[data-view="tabelle"]').click({ timeout: 20000 });
    ok(await markeBis(P2, '👑 Chef-Modus läuft in einem anderen Tab', 20000), 'Tab 2 nach Neu laden: weiter nur lesend', await markeText(P2));
    ok(JSON.parse(await P2.evaluate((k) => localStorage.getItem(k), key) || 'null')?.q?.length === 1, 'Tab 2 nach Neu laden: Schlange unberührt');
    // Tab 1 schließt: Tab 2 übernimmt, holt die Schlange und kann bearbeiten
    await P1.close();
    await P2.waitForFunction(() => /\(1\)/.test(document.getElementById('hd-chef')?.textContent || '') && !document.body.classList.contains('nur-ansicht'), null, { timeout: 20000 }).catch(() => {});
    ok(!(await P2.evaluate(() => document.body.classList.contains('nur-ansicht'))), 'Tab 2 übernimmt den Besitz: bearbeitbar', await markeText(P2));
    ok((await titel(P2, X).inputValue()) === 'Tab 1 offline', 'Tab 2 zeigt die übernommene Offline-Änderung', await titel(P2, X).inputValue());
    // Netz zurück: genau EIN Senden
    await A.ctx.unroute(pb.url + '/**');
    ok(await (async () => { for (let i = 0; i < 100; i++) { if ((await serverTitel(pb, planId, X)) === 'Tab 1 offline') return true; await warte(400); } return false; })(), 'Netz zurück: die Änderung kommt beim Server an');
    await gesendet(P2);
    ok((await serverRev(X)) === rev0 + 1, 'genau EINMAL gesendet (rev +1, kein Doppelsenden)', `${rev0} → ${await serverRev(X)}`);
    ok((await P2.evaluate((k) => localStorage.getItem(k), key)) === null, 'Schlange danach leer');
  } finally { for (const c of ctxs) await c.close().catch(() => {}); }
}

const ABSCHNITTE = { ANMELDUNG, ZWEI_NUTZER, IMPORT, OFFLINE, MONITOR, MONITOR_ABGELAUFEN, ABMELDEN, KOPIEN, ALTE_PLAENE, MITGLIEDER, VERWALTUNG, FIXRUNDE, SAMMELVORGANG, UNDO_BEDARF, START_OFFLINE, ZWEI_TABS, NEU_LADEN, DAUERHAFT_5XX, CHEF_ONLINE, CHEF_OFFLINE, CHEF_BASIS, CHEF_TABS };
const i = process.argv.indexOf('--nur');
const nur = i > 0 ? (process.argv[i + 1] || '').toUpperCase().replace(' ', '_') : null;
if (nur && !ABSCHNITTE[nur]) { console.error('Unbekannter Abschnitt: ' + nur + ' (' + Object.keys(ABSCHNITTE).join(', ') + ')'); process.exit(2); }

let server, browser, pb, smtp;
try {
  server = await statischerServer();
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = await firefox.launch({ executablePath: exe });
  for (const [n, f] of Object.entries(ABSCHNITTE)) {
    if (nur && nur !== n) continue;
    smtp = await smtpEmpfaenger();
    pb = await startePb({ origins: base, appUrl: base }); // frischer Server je Abschnitt
    try { await f({ pb, base, browser, smtp }); } catch (e) { console.log('  PB-Log: ' + pb.log().slice(-800)); throw e; } finally { await pb.stop(); pb = null; smtp.schliessen(); }
  }
} catch (e) { console.log('✗ Abbruch: ' + (e.stack || e.message).split('\n').slice(0, 4).join(' | ')); fehler++; }
finally {
  if (pb) await pb.stop();
  if (browser) await browser.close();
  if (server) server.close();
}
console.log(fehler ? `\n${fehler} Fehler` : '\nAlle Prüfungen grün');
process.exit(fehler ? 1 : 0);
