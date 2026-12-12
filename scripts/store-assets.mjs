// Generates the Chrome Web Store images from the real extension UI (fictional demo data):
//   store/images/screenshot-1..5.png (1280x800), promo-small.png (440x280), promo-marquee.png (1400x560)
//
//   node scripts/store-assets.mjs [extensionDir]      (BROWSER=<path> as for the e2e tests)
import { chromium } from 'playwright-core';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.resolve(process.argv[2] || root);
const OUT = path.join(root, 'store', 'images');
const BROWSER = process.env.BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium'
].find((p) => fs.existsSync(p));
fs.mkdirSync(OUT, { recursive: true });

const PAGE_CSS = `body{margin:0;font:15px/1.5 "Segoe UI",system-ui,sans-serif;background:#f6f7fb;color:#1f2937}
  .wrap{max-width:560px;margin:0 auto;padding:28px 32px}
  h1{font-size:22px;margin:0 0 4px} p.sub{color:#6b7280;margin:0 0 20px}
  .card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:22px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
  label{display:block;font-size:13px;color:#4b5563;margin:0 0 4px}
  input,select{width:100%;box-sizing:border-box;font:inherit;padding:9px 11px;border:1px solid #d1d5db;border-radius:9px;background:#fff;margin-bottom:12px}
  .row{display:flex;gap:12px}.row>div{flex:1}.row>.sm{flex:0 0 90px}
  button{font:inherit;font-weight:600;border:0;border-radius:9px;padding:11px 16px;background:#0f766e;color:#fff;width:100%}
  .brand{font-weight:700;color:#0f766e;margin-bottom:18px}`;

const pages = {
  '/checkout': `<!doctype html><html lang="en"><head><style>${PAGE_CSS}</style></head><body><div class="wrap">
    <div class="brand">● Acme Store</div><h1>Shipping details</h1><p class="sub">Where should we send your order?</p>
    <form class="card">
      <div class="row"><div><label>First name</label><input autocomplete="given-name"></div><div><label>Last name</label><input autocomplete="family-name"></div></div>
      <label>Email</label><input type="email" autocomplete="email">
      <label>Phone</label><input type="tel" autocomplete="tel">
      <div class="row"><div><label>Street</label><input name="street"></div><div class="sm"><label>No.</label><input name="house_number"></div></div>
      <div class="row"><div class="sm"><label>ZIP code</label><input autocomplete="postal-code"></div><div><label>City</label><input autocomplete="address-level2"></div></div>
      <label>Country</label><select autocomplete="country"><option value="">Select…</option><option>Austria</option><option>Germany</option><option>Switzerland</option></select>
      <button type="button">Continue to payment</button>
    </form></div></body></html>`,
  '/signin': `<!doctype html><html lang="en"><head><style>${PAGE_CSS}</style></head><body><div class="wrap">
    <div class="brand">● Acme Store</div><h1>Sign in</h1><p class="sub">Welcome back! Sign in to see your orders.</p>
    <form class="card" action="/account"><label>Email</label><input name="email" type="email" autocomplete="username">
      <label>Password</label><input name="password" type="password" autocomplete="current-password">
      <button type="submit">Sign in</button></form></div></body></html>`,
  '/account': `<!doctype html><html lang="en"><head><style>${PAGE_CSS}</style></head><body><div class="wrap">
    <div class="brand">● Acme Store</div><h1>Hi Jamie 👋</h1><p class="sub">You're signed in. Your recent orders:</p>
    <div class="card">Order #10482 · Wireless headphones · Delivered<br><br>Order #10417 · Desk lamp · Delivered</div></div></body></html>`
};
const server = http.createServer((req, res) => {
  const p = pages[new URL(req.url, 'http://x').pathname];
  res.writeHead(p ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  res.end(p || 'not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
// The demo shop is served as acme-store.example (mapped to this machine), so every label in the
// screenshots shows that name. It is plain http, so fills pass the 'insecure-page' confirmation.
const BASE = `http://acme-store.example:${server.address().port}`;
const SHOP = 'https://acme-store.example';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fillup-assets-'));
const ctx = await chromium.launchPersistentContext(dir, {
  executablePath: BROWSER, headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--host-resolver-rules=MAP acme-store.example 127.0.0.1']
});
const png = (buf) => `data:image/png;base64,${buf.toString('base64')}`;

try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const POPUP = `chrome-extension://${extId}/popup/popup.html`;
  const admin = await ctx.newPage();
  await admin.goto(`${POPUP}?tab=1`);
  await admin.fill('#setup-pw', 'demo master password 2026');
  await admin.fill('#setup-pw2', 'demo master password 2026');
  await admin.click('#setup-form button[type=submit]');
  await admin.waitForSelector('#view-main:not([hidden])');
  const send = (type, data = {}) => admin.evaluate(([t, d]) => chrome.runtime.sendMessage({ type: t, ...d }), [type, data]);

  await send('upsertIdentity', { identity: { label: 'Personal', firstName: 'Jamie', lastName: 'Becker', email: 'jamie.becker@example.com',
    phone: '+49 30 1234567', street: 'Lindenstraße', houseNumber: '24', zip: '10969', city: 'Berlin', country: 'Germany', birthday: '1991-06-14', isDefault: true } });
  await send('upsertIdentity', { identity: { label: 'Work', firstName: 'Jamie', lastName: 'Becker', email: 'j.becker@northlight.example',
    company: 'Northlight GmbH', phone: '+49 30 7654321', street: 'Friedrichstraße', houseNumber: '68', zip: '10117', city: 'Berlin', country: 'Germany' } });
  const logins = [
    ['Acme Store', SHOP, 'jamie.becker@example.com'],
    ['Acme Store (business)', SHOP, 'orders@northlight.example'],
    ['Nimbus Mail', 'https://mail.nimbus.example', 'jamie.becker'],
    ['Harbor Bank', 'https://online.harborbank.example', 'JBECKER-1991'],
    ['Pixel Forum', 'https://forum.pixel.example', 'jamieb'],
    ['Cloudnote', 'https://cloudnote.example', 'jamie.becker@example.com'],
    ['Trailhead Tickets', 'https://trailhead.example', 'jamie.becker@example.com']
  ];
  for (const [name, url, username] of logins) {
    await send('upsertLogin', { login: { name, url, username, password: `Demo-${name.length}-pass!x7` } });
  }

  // A page for the popup to "belong" to.
  const shop = await ctx.newPage();
  await shop.setViewportSize({ width: 760, height: 640 });
  await shop.goto(`${BASE}/checkout`);
  const shopTabId = await admin.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(u)).id, `${BASE}/checkout`);

  // Popup screenshots at 2x, opened "on" acme-store.example.
  async function popupShot(prepare) {
    const p = await ctx.newPage();
    await p.setViewportSize({ width: 380, height: 600 });
    await p.addInitScript((fake) => {
      const orig = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (q) => (q && q.active ? [fake] : orig(q));
    }, { id: shopTabId, url: SHOP + '/checkout' });
    await p.goto(POPUP);
    await p.waitForSelector('#view-main:not([hidden]), #view-unlock:not([hidden])');
    await p.evaluate(() => { document.getElementById('site-label').textContent = 'acme-store.example'; });
    if (prepare) await prepare(p);
    await p.evaluate(() => document.querySelectorAll('.avatar[data-letter]').forEach((a) => { a.textContent = a.dataset.letter; }));
    await p.waitForTimeout(150);
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 380, height: 600, deviceScaleFactor: 2, mobile: false });
    const buf = await p.screenshot();
    await p.close();
    return buf;
  }

  const popLogins = await popupShot(null);
  const popIdentities = await popupShot((p) => p.click('[data-tab=identities]'));
  const popGenerator = await popupShot(async (p) => {
    await p.click('[data-tab=generator]');
    await p.evaluate(() => { document.getElementById('gen-output').textContent = 'q7#Vt2!mRz9@Lp4&Kd8w'; });
  });
  const popEditLogin = await popupShot(async (p) => {
    await p.click('#suggested-list .meta');
    await p.click('#view-login .eye');
  });

  // Real fill on the checkout page.
  const identities = (await send('getVault')).vault.identities;
  await send('fillIdentity', { tabId: shopTabId, id: identities.find((i) => i.label === 'Personal').id, confirmed: ['insecure-page'] });
  const pageCheckout = await shop.screenshot();

  // Save bar after signing in.
  const signin = await ctx.newPage();
  await signin.setViewportSize({ width: 760, height: 520 });
  await signin.goto(`${BASE}/signin`);
  await signin.type('[name=email]', 'jamie@becker-family.example');
  await signin.type('[name=password]', 'a-new-strong-password');
  await Promise.all([signin.waitForURL('**/account**'), signin.click('button[type=submit]')]);
  await signin.waitForTimeout(700);
  const pageSaveBar = await signin.screenshot();

  await send('lock');
  const popLocked = await popupShot(null);

  // ───────────── compose ─────────────
  const icon = png(fs.readFileSync(path.join(EXT, 'icons', 'icon128.png')));
  const BG = 'background:radial-gradient(1200px 600px at 85% 20%,#312e81 0%,rgba(49,46,129,0) 60%),linear-gradient(135deg,#0b0f19 0%,#111827 55%,#1e1b4b 100%);';
  const FONT = "font-family:'Segoe UI',system-ui,-apple-system,sans-serif;";
  const browserFrame = (img, url, w, h, x, y) => `
    <div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 30px 60px rgba(0,0,0,.45)">
      <div style="height:34px;background:#e5e7eb;display:flex;align-items:center;gap:7px;padding:0 12px">
        <i style="width:11px;height:11px;border-radius:50%;background:#f87171;display:block"></i><i style="width:11px;height:11px;border-radius:50%;background:#fbbf24;display:block"></i><i style="width:11px;height:11px;border-radius:50%;background:#34d399;display:block"></i>
        <div style="margin-left:14px;flex:1;height:22px;border-radius:7px;background:#fff;color:#374151;font-size:12px;display:flex;align-items:center;padding:0 10px">🔒 ${url}</div>
      </div>
      <img src="${img}" style="display:block;width:${w}px;height:${h}px;object-fit:cover;object-position:top">
    </div>`;
  const popupFrame = (img, x, y, scale = 1) => `<img src="${img}" style="position:absolute;left:${x}px;top:${y}px;width:${380 * scale}px;height:${600 * scale}px;border-radius:16px;border:1px solid #374151;box-shadow:0 30px 70px rgba(0,0,0,.6)">`;
  const copy = (title, text, bullets = []) => `
    <div style="position:absolute;left:72px;top:0;bottom:0;width:400px;display:flex;flex-direction:column;justify-content:center">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:22px"><img src="${icon}" style="width:40px;height:40px;margin:-5px"><span style="font-weight:700;font-size:20px;color:#c7d2fe">FillUp</span></div>
      <div style="font-size:42px;line-height:1.12;font-weight:700;letter-spacing:-.02em;color:#fff">${title}</div>
      <div style="font-size:18px;line-height:1.55;color:#cbd5e1;margin-top:18px">${text}</div>
      ${bullets.length ? `<ul style="list-style:none;padding:0;margin:22px 0 0;font-size:16px;color:#e5e7eb;line-height:2">${bullets.map((b) => `<li><span style="color:#818cf8;margin-right:10px">✓</span>${b}</li>`).join('')}</ul>` : ''}
    </div>`;

  async function render(file, width, height, body) {
    const p = await ctx.newPage();
    await p.setViewportSize({ width, height });
    await p.setContent(`<!doctype html><html><body style="margin:0;width:${width}px;height:${height}px;position:relative;overflow:hidden;${BG}${FONT}">${body}</body></html>`);
    await p.waitForTimeout(200);
    await p.screenshot({ path: path.join(OUT, file) });
    await p.close();
    console.log(`  store/images/${file}`);
  }

  await render('screenshot-1.png', 1280, 800,
    copy('Fill any form in one click', 'Save your name, email, phone and address once. FillUp fills checkout and sign-up forms instantly, English and German forms included.') +
    browserFrame(png(pageCheckout), 'acme-store.example/checkout', 560, 472, 500, 150) + popupFrame(png(popIdentities), 840, 100));
  await render('screenshot-2.png', 1280, 800,
    copy('Your logins, ready when you are', 'FillUp shows the logins saved for the site you are on. One click fills them in, or press Alt+Shift+L.') +
    popupFrame(png(popLogins), 520, 130, 0.9) + popupFrame(png(popEditLogin), 886, 130, 0.9));
  await render('screenshot-3.png', 1280, 800,
    copy('Saves logins as you sign in', 'Sign in as usual and FillUp offers to save the login. Change a password and it offers to update it, keeping the old one in history.') +
    browserFrame(png(pageSaveBar), 'acme-store.example/account', 700, 479, 520, 160));
  await render('screenshot-4.png', 1280, 800,
    copy('Strong, unique passwords', 'Generate passwords with the length and characters each site needs, straight from the toolbar or while saving a login.') +
    popupFrame(png(popGenerator), 760, 100));
  await render('screenshot-5.png', 1280, 800,
    copy('Private by design', 'Everything is encrypted on your device with your master password. No account, no cloud, no tracking.', [
      'AES-256-GCM encryption, 600,000-round PBKDF2 key',
      'Works offline: FillUp makes no network requests',
      'Auto-lock, and warnings before filling on http pages'
    ]) + popupFrame(png(popLocked), 760, 100));

  await render('promo-small.png', 440, 280, `
    <div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
      <img src="${icon}" style="width:96px;height:96px;margin-bottom:6px">
      <div style="font-size:34px;font-weight:700;color:#fff;letter-spacing:-.01em">FillUp</div>
      <div style="font-size:15px;color:#c7d2fe;margin-top:4px">Encrypted autofill &amp; passwords</div>
    </div>`);
  await render('promo-marquee.png', 1400, 560, `
    <div style="position:absolute;left:90px;top:0;bottom:0;width:560px;display:flex;flex-direction:column;justify-content:center">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px"><img src="${icon}" style="width:56px;height:56px;margin:-7px"><span style="font-weight:700;font-size:26px;color:#c7d2fe">FillUp</span></div>
      <div style="font-size:48px;line-height:1.1;font-weight:700;color:#fff;letter-spacing:-.02em">Forms and logins, filled in a click.</div>
      <div style="font-size:20px;color:#cbd5e1;margin-top:16px">Encrypted on your device. No account, no cloud.</div>
    </div>
    ${browserFrame(png(pageCheckout), 'acme-store.example/checkout', 470, 396, 760, 110)}
    <img src="${png(popIdentities)}" style="position:absolute;left:1040px;top:60px;width:300px;height:474px;border-radius:14px;border:1px solid #374151;box-shadow:0 30px 70px rgba(0,0,0,.6)">`);
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
