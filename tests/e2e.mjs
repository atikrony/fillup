// End-to-end tests: loads the extension into a real Chromium browser and drives it.
//
//   node tests/e2e.mjs [extensionDir]        (default: the project folder)
//   node tests/e2e.mjs --packaged            (dist/fillup-<version>/ for the manifest's current version)
//
// Branded Google Chrome 137+ ignores --load-extension, so these tests run in Microsoft Edge,
// Chromium, or Chrome for Testing. Set BROWSER=<path to the executable> to choose one.
// Screenshots and the exported backup go to tests/artifacts/, or to FILLUP_ARTIFACTS if set.
import { chromium } from 'playwright-core';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
function extensionDir(arg) {
  if (arg !== '--packaged') return path.resolve(arg || ROOT);
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const dir = path.join(ROOT, 'dist', `fillup-${version}`);
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) throw new Error(`No build at ${dir}. Run npm run package first.`);
  return dir;
}
const EXT = extensionDir(process.argv[2]);
const ARTIFACTS = path.resolve(process.env.FILLUP_ARTIFACTS || path.join(here, 'artifacts'));
console.log(`extension: ${EXT}`);
const BROWSER = process.env.BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium'
].find((p) => fs.existsSync(p));
if (!BROWSER) throw new Error('No browser found. Set BROWSER to an Edge, Chromium or Chrome for Testing executable.');
fs.mkdirSync(ARTIFACTS, { recursive: true });

// ───────────── test pages ─────────────

let PORT = 0;
const LOCAL = () => `http://localhost:${PORT}`; // secure context (loopback)
const INSECURE = () => `http://site.fillup.test:${PORT}`; // plain http, mapped to 127.0.0.1
const CROSS = () => `http://evil.test:${PORT}`; // another site, mapped to 127.0.0.1

const pages = {
  '/identity': () => `<!doctype html><html lang="de"><body><form id="main">
    <label for="a">Vorname</label><input id="a" name="first_name">
    <input name="lastName" placeholder="Nachname">
    <input type="email" name="mail">
    <label>Telefon <input name="tel_number"></label>
    <input name="strasse" placeholder="Straße"> <input name="hausnummer" placeholder="Nr.">
    <input name="plz"> <input name="ort" aria-label="Ort">
    <select name="land"><option value="">--</option><option value="AT">Österreich</option><option value="DE">Deutschland</option></select>
    <input type="date" name="geburtsdatum">
    <input type="search" name="q" placeholder="Suche">
    <input name="coupon" placeholder="Gutschein">
    <!-- invisible fields that a malicious form could use to harvest data -->
    <input name="hidden_opacity" placeholder="Telefon" style="opacity:0">
    <input name="hidden_offscreen" placeholder="Straße" style="position:absolute;left:-9999px;top:0">
    <input name="hidden_clip" placeholder="Ort" style="position:absolute;clip:rect(0 0 0 0);width:40px;height:20px">
    <div style="height:0;overflow:hidden"><input name="hidden_overflow" type="email" placeholder="E-Mail"></div>
    <div style="opacity:0.05"><input name="hidden_parent_opacity" type="date" placeholder="Geburtsdatum"></div>
    <input name="hidden_sronly" placeholder="Vorname" style="position:absolute;width:1px;height:1px;overflow:hidden">
    <div style="visibility:hidden"><input name="hidden_visibility" placeholder="Nachname"></div>
  </form>
  <form id="f2"><input autocomplete="shipping street-address" id="full"><input autocomplete="name" id="nm"></form>
  <form id="limits">
    <input type="number" name="num_zip" placeholder="ZIP">
    <input name="short_phone" placeholder="Phone" maxlength="8">
    <input name="zip5" placeholder="Postal code" maxlength="5">
  </form>
  <iframe name="same" src="/frame" style="width:400px;height:120px"></iframe>
  <iframe name="cross" src="${CROSS()}/frame" style="width:400px;height:120px"></iframe>
  <iframe name="cross_secure" src="http://127.0.0.1:${PORT}/frame" style="width:400px;height:120px"></iframe>
  </body></html>`,
  '/frame': () => `<!doctype html><body><form><input name="f_first" placeholder="First name"><input name="f_email" type="email"></form></body>`,
  '/login': () => `<!doctype html><body><form action="/welcome" method="get">
    <input name="user" placeholder="Email or username"><input type="password" name="pw">
    <button type="submit">Sign in</button></form></body>`,
  '/login-insecure-action': () => `<!doctype html><body><form action="${INSECURE()}/welcome" method="post">
    <input name="user" autocomplete="username"><input type="password" name="pw">
    <button type="submit">Sign in</button></form></body>`,
  // A newsletter box earlier on the page must not receive the username.
  '/formless': () => `<!doctype html><body>
    <form id="news"><input type="email" name="newsletter" autocomplete="email" placeholder="Your email for our newsletter"><button>Subscribe</button></form>
    <div><input name="user" placeholder="Username"><input type="password" name="pw"><button>Sign in</button></div></body>`,
  '/two-step': () => `<!doctype html><body>
    <form id="news"><input type="email" name="newsletter" placeholder="Your email for our newsletter"><button>Subscribe</button></form>
    <form id="signin"><input name="login_id" placeholder="Username or customer number"><button>Next</button></form></body>`,
  '/forge': () => `<!doctype html><body><form id="f" action="/welcome" method="get">
    <input name="user"><input type="password" name="pw"><button type="submit">Sign in</button></form></body>`,
  '/welcome': () => '<!doctype html><body><h1>Welcome</h1></body>',
  '/welcome-csp': () => '<!doctype html><body><h1>Strict CSP page</h1></body>'
};

const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const page = pages[p];
  const headers = { 'content-type': 'text/html; charset=utf-8' };
  if (p === '/welcome-csp') headers['content-security-policy'] = "default-src 'none'; style-src 'none'";
  res.writeHead(page ? 200 : 404, headers);
  res.end(page ? page() : 'not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
PORT = server.address().port;

// ───────────── runner ─────────────

const results = [];
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e });
    console.log(`  ✗ ${name}\n      ${String(e.message || e).split('\n').join('\n      ')}`);
  }
}

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fillup-e2e-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  executablePath: BROWSER,
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--host-resolver-rules=MAP *.test 127.0.0.1'
  ]
});

const MASTER = 'correct horse battery staple';
let popup;
let sw;
const send = (type, data = {}) => popup.evaluate(([t, d]) => chrome.runtime.sendMessage({ type: t, ...d }), [type, data]);
const tabIdOf = (prefix) => popup.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(u))?.id, prefix);
const values = (frame) => frame.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('input,select')].map((e) => [e.name || e.id, e.value])));
const pendingKeys = async () => Object.keys(await sw.evaluate(() => chrome.storage.session.get(null))).filter((k) => k.startsWith('pending:'));

async function clickSaveBar(page) {
  await page.waitForFunction(() => {
    const host = document.documentElement.lastElementChild;
    return host && host.tagName === 'DIV' && host.style.position === 'fixed';
  }, null, { timeout: 5000 });
  const box = await page.evaluate(() => {
    const r = document.documentElement.lastElementChild.getBoundingClientRect();
    return { x: r.right, y: r.bottom };
  });
  await page.mouse.click(box.x - 45, box.y - 30); // primary button, bottom-right of the bar
  await page.waitForTimeout(400);
}

console.log(`FillUp e2e: ${EXT}\nbrowser: ${BROWSER}\n`);
try {
  sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  popup = await ctx.newPage();
  const consoleErrors = [];
  popup.on('pageerror', (e) => consoleErrors.push(e.message));
  popup.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await popup.goto(`chrome-extension://${extId}/popup/popup.html?tab=1`);

  console.log('setup');
  await step('rejects a master password shorter than 12 characters', async () => {
    await popup.fill('#setup-pw', 'short-pw');
    await popup.fill('#setup-pw2', 'short-pw');
    await popup.click('#setup-form button[type=submit]');
    assert.match(await popup.textContent('#setup-error'), /12 characters/);
  });
  await step('creates the encrypted vault', async () => {
    await popup.fill('#setup-pw', MASTER);
    await popup.fill('#setup-pw2', MASTER);
    await popup.click('#setup-form button[type=submit]');
    await popup.waitForSelector('#view-main:not([hidden])');
  });

  let vault;
  await step('adds an identity in the UI and logins through the API', async () => {
    await popup.click('[data-tab=identities]');
    await popup.click('#btn-add-identity');
    const ident = { firstName: 'Max', lastName: 'Mustermann', email: 'max@example.de', phone: '+49 151 1234567',
      street: 'Musterstraße', houseNumber: '12', zip: '10115', city: 'Berlin', country: 'Deutschland', birthday: '1990-04-05' };
    for (const [k, v] of Object.entries(ident)) await popup.fill(`[data-f="${k}"]`, v);
    await popup.click('#identity-form button[type=submit]');
    await popup.waitForSelector('#identity-list .item');
    for (const login of [
      { name: 'Local', url: LOCAL(), username: 'max@example.de', password: 'pa$$w0rd-1' },
      { name: 'Other', url: 'https://other.example', username: 'o', password: 'p' },
      { name: 'Insecure site', url: 'https://site.fillup.test', username: 'ins', password: 'ins-pw' }
    ]) assert.ok((await send('upsertLogin', { login })).ok);
    vault = (await send('getVault')).vault;
    assert.equal(vault.logins.length, 3);
    assert.equal(vault.identities[0].isDefault, true);
  });

  await step('login editor rejects an invalid website address', async () => {
    await popup.click('[data-tab=logins]');
    await popup.click('#btn-add-login');
    await popup.fill('#lf-name', 'Broken');
    await popup.fill('#lf-url', 'foo bar');
    await popup.click('#login-form button[type=submit]');
    assert.match(await popup.textContent('#lf-error'), /valid website/);
    assert.equal((await send('upsertLogin', { login: { name: 'x', url: 'javascript:alert(1)' } })).ok, false);
    await popup.click('#view-login .back');
  });

  await step('vault is encrypted at rest', async () => {
    const raw = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null)));
    for (const secret of ['Muster', 'pa$$w0rd', 'max@example', 'ins-pw']) assert.ok(!raw.includes(secret), secret);
  });

  console.log('identity fill');
  const page = await ctx.newPage();
  await page.goto(`${LOCAL()}/identity`);
  await page.frame({ name: 'cross' }).waitForLoadState();
  await page.frame({ name: 'cross_secure' }).waitForLoadState();
  await step('fills visible fields correctly (German form, select, date)', async () => {
    const r = await send('fillIdentity', { tabId: await tabIdOf(`${LOCAL()}/identity`), id: vault.identities[0].id });
    assert.ok(r.ok && r.filled > 0, JSON.stringify(r));
    const v = await values(page.mainFrame());
    const expect = {
      first_name: 'Max', lastName: 'Mustermann', mail: 'max@example.de', tel_number: '+49 151 1234567',
      strasse: 'Musterstraße', hausnummer: '12', plz: '10115', ort: 'Berlin', land: 'DE', geburtsdatum: '1990-04-05',
      full: 'Musterstraße 12', nm: 'Max Mustermann', q: '', coupon: ''
    };
    for (const [k, want] of Object.entries(expect)) assert.equal(v[k], want, k);
  });
  await step('never fills invisible fields (opacity, off-screen, clipped, 1px, hidden parent)', async () => {
    const v = await values(page.mainFrame());
    for (const k of Object.keys(v).filter((k) => k.startsWith('hidden_'))) assert.equal(v[k], '', k);
  });
  await step('respects number fields and maxlength', async () => {
    const v = await values(page.mainFrame());
    assert.equal(v.num_zip, '10115');
    assert.equal(v.zip5, '10115');
    assert.equal(v.short_phone, '', 'a phone number that does not fit is skipped, not truncated');
  });
  await step('fills same-site iframes but never cross-site iframes', async () => {
    assert.equal((await values(page.frame({ name: 'same' }))).f_first, 'Max');
    for (const name of ['cross', 'cross_secure']) { // http frame, and a secure (loopback) frame of another site
      const cross = await values(page.frame({ name }));
      assert.equal(cross.f_first, '', name);
      assert.equal(cross.f_email, '', name);
    }
  });

  console.log('login fill and network safety');
  await step('fills the matching login', async () => {
    await page.goto(`${LOCAL()}/login`);
    const r = await send('fillLogin', { tabId: await tabIdOf(`${LOCAL()}/login`), id: vault.logins.find((l) => l.name === 'Local').id });
    assert.equal(r.filled, 2);
    assert.equal(await page.inputValue('[name=user]'), 'max@example.de');
    assert.equal(await page.inputValue('[name=pw]'), 'pa$$w0rd-1');
  });
  await step('puts the username in the login field, not a newsletter box', async () => {
    const id = vault.logins.find((l) => l.name === 'Local').id;
    await page.goto(`${LOCAL()}/formless`);
    assert.equal((await send('fillLogin', { tabId: await tabIdOf(`${LOCAL()}/formless`), id })).filled, 2);
    assert.equal(await page.inputValue('[name=user]'), 'max@example.de');
    assert.equal(await page.inputValue('[name=newsletter]'), '');
    await page.goto(`${LOCAL()}/two-step`);
    assert.equal((await send('fillLogin', { tabId: await tabIdOf(`${LOCAL()}/two-step`), id })).filled, 1);
    assert.equal(await page.inputValue('[name=login_id]'), 'max@example.de');
    assert.equal(await page.inputValue('[name=newsletter]'), '');
  });
  await step('asks before filling another site\'s login', async () => {
    await page.goto(`${LOCAL()}/login`);
    const tabId = await tabIdOf(`${LOCAL()}/login`);
    const other = vault.logins.find((l) => l.name === 'Other').id;
    const r = await send('fillLogin', { tabId, id: other });
    assert.equal(r.confirm, 'mismatch');
    assert.equal(await page.inputValue('[name=pw]'), '');
    assert.equal((await send('fillLogin', { tabId, id: other, confirmed: ['mismatch'] })).filled, 2);
    // A login with no website saved is never filled silently either.
    assert.ok((await send('upsertLogin', { login: { name: 'No website', url: '', username: 'n', password: 'n' } })).ok);
    const noUrl = (await send('getVault')).vault.logins.find((l) => l.name === 'No website');
    const r2 = await send('fillLogin', { tabId, id: noUrl.id });
    assert.equal(r2.confirm, 'mismatch');
    assert.match(r2.message, /no website saved/);
    await send('deleteLogin', { id: noUrl.id });
  });
  await step('asks before filling on an http page (https login, http page)', async () => {
    await page.goto(`${INSECURE()}/login`);
    const tabId = await tabIdOf(`${INSECURE()}/login`);
    const id = vault.logins.find((l) => l.name === 'Insecure site').id;
    const r = await send('fillLogin', { tabId, id });
    assert.equal(r.confirm, 'insecure-page', JSON.stringify(r));
    assert.match(r.message, /not using a secure connection/);
    assert.equal(await page.inputValue('[name=pw]'), '');
    assert.equal((await send('fillLogin', { tabId, id, confirmed: ['insecure-page'] })).filled, 2);
    const ir = await send('fillIdentity', { tabId, id: vault.identities[0].id });
    assert.equal(ir.confirm, 'insecure-page', 'identity fill asks too');
  });
  await step('asks before filling a form that submits over http', async () => {
    await page.goto(`${LOCAL()}/login-insecure-action`);
    const tabId = await tabIdOf(`${LOCAL()}/login-insecure-action`);
    const id = vault.logins.find((l) => l.name === 'Local').id;
    const r = await send('fillLogin', { tabId, id });
    assert.equal(r.confirm, 'insecure-form', JSON.stringify(r));
    assert.equal(await page.inputValue('[name=pw]'), '');
  });

  console.log('saving logins');
  await step('offers to save a login the user typed, and saves it', async () => {
    await page.goto(`${LOCAL()}/login`);
    await page.type('[name=user]', 'new-user');
    await page.type('[name=pw]', 'brand-new-pass');
    await Promise.all([page.waitForURL('**/welcome**'), page.click('button[type=submit]')]);
    assert.equal((await pendingKeys()).length, 1);
    await page.screenshot({ path: path.join(ARTIFACTS, 'save-bar.png') });
    await clickSaveBar(page);
    const logins = (await send('getVault')).vault.logins;
    assert.ok(logins.some((l) => l.username === 'new-user' && l.password === 'brand-new-pass'));
    assert.equal((await pendingKeys()).length, 0, 'pending password removed after saving');
  });
  await step('ignores credentials planted by page scripts (no fake "update password")', async () => {
    await page.goto(`${LOCAL()}/forge`);
    await Promise.all([
      page.waitForURL('**/welcome**'),
      page.evaluate(() => {
        document.querySelector('[name=user]').value = 'max@example.de';
        document.querySelector('[name=pw]').value = 'attacker-chosen';
        document.getElementById('f').requestSubmit();
      })
    ]);
    await page.waitForTimeout(300);
    assert.equal((await pendingKeys()).length, 0);
  });
  await step('updating a password keeps the old one in history', async () => {
    await page.goto(`${LOCAL()}/login`);
    await page.type('[name=user]', 'max@example.de');
    await page.type('[name=pw]', 'pa$$w0rd-2');
    await Promise.all([page.waitForURL('**/welcome**'), page.click('button[type=submit]')]);
    await clickSaveBar(page);
    const login = (await send('getVault')).vault.logins.find((l) => l.name === 'Local');
    assert.equal(login.password, 'pa$$w0rd-2');
    assert.equal(login.history[0].password, 'pa$$w0rd-1');
  });
  await step('save bar works on pages with a strict Content-Security-Policy', async () => {
    await page.goto(`${LOCAL()}/login`);
    await page.type('[name=user]', 'csp-user');
    await page.type('[name=pw]', 'csp-pass-123');
    await page.evaluate(() => { document.querySelector('form').action = '/welcome-csp'; });
    await Promise.all([page.waitForURL('**/welcome-csp**'), page.click('button[type=submit]')]);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ARTIFACTS, 'save-bar-strict-csp.png') });
    await clickSaveBar(page);
    assert.ok((await send('getVault')).vault.logins.some((l) => l.username === 'csp-user'));
  });

  console.log('lock, unlock, throttling');
  await step('locks, rejects a wrong password, unlocks', async () => {
    await send('lock');
    assert.equal((await send('getVault')).ok, false);
    await popup.waitForSelector('#view-unlock:not([hidden])');
    assert.equal((await send('unlock', { password: 'wrong-password' })).ok, false);
    assert.equal((await send('unlock', { password: MASTER })).ok, true);
  });
  await step('throttles after 5 wrong passwords', async () => {
    await send('lock');
    let r;
    for (let i = 0; i < 5; i++) r = await send('unlock', { password: `wrong-${i}` });
    assert.match(r.error, /Locked for 30s/);
    r = await send('unlock', { password: MASTER });
    assert.match(r.error, /Too many failed attempts/);
    await sw.evaluate(() => chrome.storage.local.set({ security: { failCount: 0, lockUntil: 0 } }));
    assert.equal((await send('unlock', { password: MASTER })).ok, true);
  });

  console.log('backup');
  await step('export downloads an encrypted file (extension CSP allows it)', async () => {
    await popup.reload();
    await popup.waitForSelector('#view-main:not([hidden])');
    await popup.click('[data-tab=settings]');
    const [download] = await Promise.all([popup.waitForEvent('download'), popup.click('#btn-export')]);
    const file = path.join(ARTIFACTS, 'backup.json');
    await download.saveAs(file);
    const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(backup.format, 'fillup-backup');
    assert.ok(!JSON.stringify(backup).includes('Muster'));
  });
  await step('import keeps newer items and restores deleted ones', async () => {
    const { backup } = await send('exportBackup');
    const before = (await send('getVault')).vault;
    const local = before.logins.find((l) => l.name === 'Local');
    await send('upsertLogin', { login: { ...local, notes: 'edited after the backup' } });
    const other = before.logins.find((l) => l.name === 'Other');
    await send('deleteLogin', { id: other.id });
    const r = await send('importBackup', { backup, password: MASTER });
    assert.ok(r.ok, r.error);
    assert.equal(r.added, 1);
    const after = (await send('getVault')).vault;
    assert.equal(after.logins.find((l) => l.id === local.id).notes, 'edited after the backup');
    assert.ok(after.logins.some((l) => l.id === other.id));
  });
  await step('rejects crafted backups quickly (huge iteration count)', async () => {
    const { backup } = await send('exportBackup');
    const t = Date.now();
    const r = await send('importBackup', { backup: { ...backup, kdf: { ...backup.kdf, iterations: 1e12 } }, password: MASTER });
    assert.equal(r.ok, false);
    assert.match(r.error, /unsupported/);
    assert.ok(Date.now() - t < 2000);
  });
  await step('changing the master password re-encrypts the vault', async () => {
    assert.ok((await send('changePassword', { current: MASTER, next: 'an entirely new master pw' })).ok);
    await send('lock');
    assert.equal((await send('unlock', { password: MASTER })).ok, false);
    assert.equal((await send('unlock', { password: 'an entirely new master pw' })).ok, true);
  });

  console.log('isolation');
  await step('web pages have no channel to the extension', async () => {
    await page.goto(`${LOCAL()}/welcome`);
    assert.ok(await page.evaluate(() => typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage));
  });
  await step('the popup ran without console errors', async () => {
    assert.deepEqual(consoleErrors, []);
  });
  // Runs after the console check: the blocked request logs a CSP error in the popup.
  await step('extension pages and the service worker cannot make network requests', async () => {
    const tryFetch = (url) => fetch(url).then(() => 'allowed', () => 'blocked');
    const url = `${LOCAL()}/welcome`; // reachable: host permissions let extension pages skip CORS
    const got = { popup: await popup.evaluate(tryFetch, url), serviceWorker: await sw.evaluate(tryFetch, url) };
    assert.deepEqual(got, { popup: 'blocked', serviceWorker: 'blocked' });
  });
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} e2e tests passed`);
if (failed.length) process.exit(1);
