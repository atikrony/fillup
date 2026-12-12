import { generatePassword, passwordStrength } from '../lib/generator.js';
import { siteKey, hostnameOf, isWebUrl, isSecureUrl, originOf, normalizeLoginUrl } from '../lib/domain.js';
import { MIN_MASTER_LENGTH } from '../lib/crypto.js';

const $ = (id) => document.getElementById(id);
const isTab = new URLSearchParams(location.search).has('tab');

const state = {
  vault: null,
  settings: null,
  tab: null, // { id, url, site, secure } of the page the popup was opened on
  editingLogin: null,
  editingIdentity: null
};

// ───────────────────────────── utils ─────────────────────────────

async function send(type, data = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...data });
  if (!res) throw new Error('No response from FillUp.');
  if (!res.ok) throw new Error(res.error || 'Something went wrong.');
  return res;
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) el.append(c);
  return el;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error-toast', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

function modal(text, { input = false, placeholder = '', okLabel = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    const box = $('modal');
    const inp = $('modal-input');
    const ok = $('modal-ok');
    const cancel = $('modal-cancel');
    const previousFocus = document.activeElement;
    $('modal-text').textContent = text;
    inp.hidden = !input;
    inp.value = '';
    inp.placeholder = placeholder;
    ok.textContent = okLabel;
    ok.className = danger ? 'btn danger-btn' : 'btn primary';
    box.hidden = false;
    (input ? inp : ok).focus();

    const done = (val) => {
      box.hidden = true;
      ok.onclick = cancel.onclick = inp.onkeydown = box.onclick = box.onkeydown = null;
      if (previousFocus && previousFocus.focus) previousFocus.focus();
      resolve(val);
    };
    ok.onclick = () => done(input ? inp.value : true);
    cancel.onclick = () => done(input ? null : false);
    box.onclick = (e) => { if (e.target === box) done(input ? null : false); };
    box.onkeydown = (e) => {
      if (e.key === 'Escape') done(input ? null : false);
      if (e.key === 'Enter' && e.target === inp) ok.click();
    };
  });
}

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text || '');
    toast(`${label} copied`);
    send('touch').catch(() => {});
  } catch {
    toast('Could not copy', true);
  }
}

async function busy(button, label, fn) {
  const old = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = old;
  }
}

function paintMeter(barEl, labelEl, pw) {
  const s = passwordStrength(pw);
  const colors = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#10b981'];
  barEl.style.width = pw ? `${(s.score + 1) * 20}%` : '0';
  barEl.style.background = colors[s.score];
  if (labelEl) labelEl.textContent = pw ? `Strength: ${s.label}` : '';
}

function faviconUrl(url) {
  if (!isWebUrl(url)) return null;
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', url);
  u.searchParams.set('size', '32');
  return u.toString();
}

function avatar(text, url) {
  const letter = (text || '?').trim().charAt(0).toUpperCase() || '?';
  const box = h('div', { class: 'avatar', 'data-letter': letter }, letter);
  const src = faviconUrl(url);
  if (src) {
    const img = h('img', { src, alt: '' });
    img.onload = () => { if (img.naturalWidth > 1) box.replaceChildren(img); };
  }
  return box;
}

const formatDate = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

// ───────────────────────────── views ─────────────────────────────

function showView(name) {
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.id !== `view-${name}`));
  const auto = document.querySelector(`#view-${name} [autofocus]`);
  if (auto) setTimeout(() => auto.focus(), 30);
}

function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => {
    const active = b.dataset.tab === name;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.id !== `panel-${name}`));
  if (name === 'generator' && !$('gen-output').textContent) regen();
  if (name === 'logins') $('login-search').focus();
}

async function loadVault() {
  state.vault = (await send('getVault')).vault;
}

function renderSiteLabel() {
  const label = $('site-label');
  label.replaceChildren();
  label.classList.remove('insecure');
  if (state.tab) {
    if (!state.tab.secure) {
      label.classList.add('insecure');
      label.textContent = `⚠ Not secure · ${hostnameOf(state.tab.url)}`;
      label.title = 'This page uses http. FillUp asks before filling here.';
    } else {
      label.textContent = hostnameOf(state.tab.url);
    }
  } else {
    label.textContent = isTab ? 'Vault manager' : 'No website open';
  }
}

async function enterMain(tab = 'logins') {
  await loadVault();
  send('touch').catch(() => {});
  renderSiteLabel();
  $('btn-expand').hidden = isTab;
  renderAll();
  showView('main');
  showTab(tab);
}

function renderAll() {
  renderLogins();
  renderIdentities();
  renderSettings();
}

// Runs a fill, asking the user about any warning the background raises (another site's login,
// an http page, a form that submits over http), then retrying with that warning confirmed.
async function runFill(type, data) {
  const confirmed = [];
  for (let i = 0; i < 4; i++) {
    const r = await send(type, { tabId: state.tab.id, ...data, confirmed });
    if (!r.confirm) return r;
    const ok = await modal(r.message, { okLabel: 'Fill anyway', danger: true });
    if (!ok) return null;
    confirmed.push(r.confirm);
  }
  return null;
}

// ───────────────────────────── logins ─────────────────────────────

function loginItem(login) {
  return h('li', { class: 'item' },
    avatar(login.name || login.url, login.url),
    h('div', { class: 'meta', title: 'Edit', role: 'button', tabindex: '0', onclick: () => openLoginEditor(login),
      onkeydown: (e) => { if (e.key === 'Enter') openLoginEditor(login); } },
    h('b', {}, login.name || hostnameOf(login.url) || '(untitled)'),
    h('span', {}, login.username || hostnameOf(login.url) || '—')
    ),
    h('div', { class: 'actions' },
      state.tab ? h('button', { class: 'btn primary sm', title: 'Fill on this page', onclick: () => fillLogin(login.id) }, 'Fill') : null,
      h('button', { class: 'icon-btn', title: 'Copy username', 'aria-label': 'Copy username', onclick: () => copy(login.username, 'Username') }, '👤'),
      h('button', { class: 'icon-btn', title: 'Copy password', 'aria-label': 'Copy password', onclick: () => copy(login.password, 'Password') }, '🔑')
    )
  );
}

function renderLogins() {
  const q = $('login-search').value.trim().toLowerCase();
  const logins = [...state.vault.logins].sort((a, b) =>
    (a.name || a.url || '').localeCompare(b.name || b.url || '', undefined, { sensitivity: 'base' }));

  const suggested = state.tab && state.tab.site
    ? logins.filter((l) => siteKey(l.url) === state.tab.site).sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
    : [];
  $('suggested-wrap').hidden = !suggested.length || !!q;
  $('suggested-list').replaceChildren(...suggested.map(loginItem));

  const filtered = q
    ? logins.filter((l) => [l.name, l.url, l.username, l.notes].some((f) => (f || '').toLowerCase().includes(q)))
    : logins;
  $('login-list').replaceChildren(...filtered.map(loginItem));
  $('login-empty').hidden = !!state.vault.logins.length;
}

async function fillLogin(id) {
  try {
    const r = await runFill('fillLogin', { id });
    if (!r) return;
    if (r.filled) window.close();
    else toast('No login fields found on this page', true);
  } catch (e) {
    toast(e.message, true);
  }
}

function renderHistory(login) {
  const history = login?.history || [];
  $('lf-history-wrap').hidden = !history.length;
  $('lf-history-wrap').open = false;
  $('lf-history-count').textContent = String(history.length);
  $('lf-history').replaceChildren(...history.map((entry) => {
    const code = h('code', {}, '••••••••••');
    let shown = false;
    return h('li', { class: 'item' },
      h('div', { class: 'meta' }, code, h('span', {}, `Replaced ${formatDate(entry.changed)}`)),
      h('div', { class: 'actions' },
        h('button', {
          type: 'button', class: 'icon-btn', title: 'Show', 'aria-label': 'Show old password',
          onclick: () => { shown = !shown; code.textContent = shown ? entry.password : '••••••••••'; }
        }, '👁'),
        h('button', { type: 'button', class: 'icon-btn', title: 'Copy', 'aria-label': 'Copy old password', onclick: () => copy(entry.password, 'Old password') }, '🔑')
      )
    );
  }));
}

function openLoginEditor(login = null) {
  state.editingLogin = login;
  $('login-form-title').textContent = login ? 'Edit login' : 'Add login';
  $('lf-name').value = login?.name || (state.tab ? hostnameOf(state.tab.url).replace(/^www\./, '') : '');
  $('lf-url').value = login?.url || (state.tab ? originOf(state.tab.url) : '');
  $('lf-username').value = login?.username || '';
  $('lf-password').value = login?.password || '';
  $('lf-password').type = 'password';
  $('lf-notes').value = login?.notes || '';
  $('lf-error').textContent = '';
  $('lf-delete').hidden = !login;
  renderHistory(login);
  paintMeter($('lf-meter-bar'), null, $('lf-password').value);
  showView('login');
  $(login ? 'lf-username' : 'lf-name').focus();
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = normalizeLoginUrl($('lf-url').value);
  if (url === null) {
    $('lf-error').textContent = 'Enter a valid website address, for example https://example.com.';
    $('lf-url').focus();
    return;
  }
  const login = {
    id: state.editingLogin?.id,
    name: $('lf-name').value.trim(),
    url,
    username: $('lf-username').value,
    password: $('lf-password').value,
    notes: $('lf-notes').value
  };
  if (!login.name && !login.url) {
    $('lf-error').textContent = 'Enter a name or a website.';
    return;
  }
  try {
    await send('upsertLogin', { login });
    await enterMain('logins');
    toast('Login saved');
  } catch (err) {
    $('lf-error').textContent = err.message;
  }
});

$('lf-delete').addEventListener('click', async () => {
  const l = state.editingLogin;
  if (!l || !(await modal(`Delete the login "${l.name || l.url}"? This cannot be undone.`, { okLabel: 'Delete', danger: true }))) return;
  try {
    await send('deleteLogin', { id: l.id });
    await enterMain('logins');
    toast('Login deleted');
  } catch (err) {
    toast(err.message, true);
  }
});

$('lf-generate').addEventListener('click', () => {
  $('lf-password').value = generatePassword(genOptions());
  $('lf-password').type = 'text';
  paintMeter($('lf-meter-bar'), null, $('lf-password').value);
});
$('lf-password').addEventListener('input', () => paintMeter($('lf-meter-bar'), null, $('lf-password').value));
$('login-search').addEventListener('input', renderLogins);
$('btn-add-login').addEventListener('click', () => openLoginEditor());

// ───────────────────────────── identities ─────────────────────────────

function identityTitle(i) {
  const name = [i.firstName, i.lastName].filter(Boolean).join(' ');
  return i.label || name || i.email || '(untitled)';
}

function renderIdentities() {
  const list = state.vault.identities;
  $('identity-empty').hidden = !!list.length;
  $('identity-list').replaceChildren(...list.map((i) => {
    const name = [i.firstName, i.lastName].filter(Boolean).join(' ');
    const sub = [i.label ? name : '', i.city, i.email].filter(Boolean).join(' · ') || '—';
    return h('li', { class: 'item' },
      h('div', { class: 'avatar' }, identityTitle(i).charAt(0).toUpperCase()),
      h('div', { class: 'meta', title: 'Edit', role: 'button', tabindex: '0', onclick: () => openIdentityEditor(i),
        onkeydown: (e) => { if (e.key === 'Enter') openIdentityEditor(i); } },
      h('b', {}, identityTitle(i), i.isDefault ? h('span', { class: 'badge' }, 'default') : null),
      h('span', {}, sub)
      ),
      h('div', { class: 'actions' },
        state.tab ? h('button', { class: 'btn primary sm', title: 'Fill this page', onclick: () => fillIdentity(i.id) }, 'Fill') : null
      )
    );
  }));
}

async function fillIdentity(id) {
  try {
    const r = await runFill('fillIdentity', { id });
    if (!r) return;
    if (r.filled) window.close();
    else toast('No matching form fields found on this page', true);
  } catch (e) {
    toast(e.message, true);
  }
}

function openIdentityEditor(identity = null) {
  state.editingIdentity = identity;
  $('identity-form-title').textContent = identity ? 'Edit identity' : 'Add identity';
  document.querySelectorAll('#identity-form [data-f]').forEach((inp) => (inp.value = identity?.[inp.dataset.f] || ''));
  $('if-default').checked = identity ? !!identity.isDefault : !state.vault.identities.length;
  $('if-error').textContent = '';
  $('if-delete').hidden = !identity;
  showView('identity');
  document.querySelector('#identity-form [data-f="label"]').focus();
}

$('identity-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const identity = { id: state.editingIdentity?.id, isDefault: $('if-default').checked };
  document.querySelectorAll('#identity-form [data-f]').forEach((inp) => (identity[inp.dataset.f] = inp.value.trim()));
  try {
    await send('upsertIdentity', { identity });
    await enterMain('identities');
    toast('Identity saved');
  } catch (err) {
    $('if-error').textContent = err.message;
  }
});

$('if-delete').addEventListener('click', async () => {
  const i = state.editingIdentity;
  if (!i || !(await modal(`Delete the identity "${identityTitle(i)}"?`, { okLabel: 'Delete', danger: true }))) return;
  try {
    await send('deleteIdentity', { id: i.id });
    await enterMain('identities');
    toast('Identity deleted');
  } catch (err) {
    toast(err.message, true);
  }
});

$('btn-add-identity').addEventListener('click', () => openIdentityEditor());

// ───────────────────────────── generator ─────────────────────────────

const GEN_KEY = 'fillup.generator';

function genOptions() {
  return {
    length: Number($('gen-length').value),
    upper: $('gen-upper').checked,
    lower: $('gen-lower').checked,
    digits: $('gen-digits').checked,
    symbols: $('gen-symbols').checked,
    avoidAmbiguous: $('gen-ambiguous').checked
  };
}

function regen() {
  const opts = genOptions();
  localStorage.setItem(GEN_KEY, JSON.stringify(opts));
  $('gen-length-label').textContent = opts.length;
  const pw = generatePassword(opts);
  $('gen-output').textContent = pw;
  paintMeter($('gen-meter-bar'), null, pw);
}

(function restoreGenerator() {
  try {
    const o = JSON.parse(localStorage.getItem(GEN_KEY) || '{}');
    if (o.length) $('gen-length').value = o.length;
    for (const k of ['upper', 'lower', 'digits', 'symbols']) if (k in o) $(`gen-${k}`).checked = !!o[k];
    if ('avoidAmbiguous' in o) $('gen-ambiguous').checked = !!o.avoidAmbiguous;
  } catch { /* ignore */ }
})();

$('gen-length').addEventListener('input', regen);
['gen-upper', 'gen-lower', 'gen-digits', 'gen-symbols', 'gen-ambiguous'].forEach((id) => $(id).addEventListener('change', regen));
$('gen-regen').addEventListener('click', regen);
$('gen-copy').addEventListener('click', () => copy($('gen-output').textContent, 'Password'));

// ───────────────────────────── settings ─────────────────────────────

function renderSettings() {
  const s = state.settings;
  $('set-autolock').value = String(s.autoLockMinutes);
  $('set-syslock').checked = s.lockOnSystemLock;
  $('set-offer').checked = s.offerToSave;
  const never = state.vault.neverSave;
  $('never-card').hidden = !never.length;
  $('never-list').replaceChildren(...never.map((d) =>
    h('li', {}, d, h('button', {
      title: 'Remove', 'aria-label': `Remove ${d}`,
      onclick: async () => {
        await send('removeNeverSave', { domain: d });
        await loadVault();
        renderSettings();
      }
    }, '×'))));
}

async function saveSettings() {
  try {
    const { settings } = await send('saveSettings', {
      settings: {
        autoLockMinutes: Number($('set-autolock').value),
        lockOnSystemLock: $('set-syslock').checked,
        offerToSave: $('set-offer').checked
      }
    });
    state.settings = settings;
    toast('Settings saved');
  } catch (err) {
    toast(err.message, true);
  }
}
['set-autolock', 'set-syslock', 'set-offer'].forEach((id) => $(id).addEventListener('change', saveSettings));

$('btn-shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

$('change-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('chg-error');
  err.textContent = '';
  const next = $('chg-new').value;
  if (next.length < MIN_MASTER_LENGTH) {
    err.textContent = `Use at least ${MIN_MASTER_LENGTH} characters.`;
    return;
  }
  if (next !== $('chg-new2').value) {
    err.textContent = 'The new passwords do not match.';
    return;
  }
  const btn = e.submitter || e.target.querySelector('button');
  await busy(btn, 'Re-encrypting…', async () => {
    try {
      await send('changePassword', { current: $('chg-current').value, next });
      e.target.reset();
      toast('Master password changed');
    } catch (ex) {
      err.textContent = ex.message;
    }
  });
});

$('btn-export').addEventListener('click', async () => {
  try {
    const { backup } = await send('exportBackup');
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `fillup-backup-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Backup exported');
  } catch (e) {
    toast(e.message, true);
  }
});

$('btn-import').addEventListener('click', () => {
  // A file picker closes the popup, so importing happens in a full tab.
  if (!isTab) {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html?tab=1#import') });
    window.close();
    return;
  }
  $('import-form').hidden = !$('import-form').hidden;
});

$('import-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('import-error');
  err.textContent = '';
  const file = $('import-file').files[0];
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) {
    err.textContent = 'That file is too large to be a FillUp backup.';
    return;
  }
  const btn = e.submitter || e.target.querySelector('button');
  await busy(btn, 'Decrypting…', async () => {
    try {
      const backup = JSON.parse(await file.text());
      const r = await send('importBackup', { backup, password: $('import-pw').value });
      e.target.reset();
      e.target.hidden = true;
      await loadVault();
      renderAll();
      toast(`Imported: ${r.added} new, ${r.updated} updated, ${r.skipped} already up to date`);
    } catch (ex) {
      err.textContent = ex instanceof SyntaxError ? 'That file is not valid JSON.' : ex.message;
    }
  });
});

async function eraseVault(message) {
  const typed = await modal(message, { input: true, placeholder: 'DELETE', okLabel: 'Erase everything', danger: true });
  if (typed !== 'DELETE') return;
  try {
    await send('reset');
    state.vault = null;
    showView('setup');
  } catch (err) {
    toast(err.message, true);
  }
}

$('btn-reset').addEventListener('click', () =>
  eraseVault('This permanently deletes every login and identity. Type DELETE to confirm.'));

$('btn-forgot').addEventListener('click', () =>
  eraseVault('Your master password cannot be recovered: it is the only key to your encrypted data. ' +
    'You can erase the vault and start over (a backup file can be imported again if you remember its password). ' +
    'Type DELETE to erase.'));

// ───────────────────────────── setup / unlock / lock ─────────────────────────────

$('setup-pw').addEventListener('input', () => paintMeter($('setup-meter-bar'), $('setup-meter-label'), $('setup-pw').value));

$('setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('setup-error');
  err.textContent = '';
  const pw = $('setup-pw').value;
  if (pw.length < MIN_MASTER_LENGTH) { err.textContent = `Use at least ${MIN_MASTER_LENGTH} characters. A short sentence works well.`; return; }
  if (pw !== $('setup-pw2').value) { err.textContent = 'The passwords do not match.'; return; }
  if (passwordStrength(pw).score < 2 && !(await modal('This master password is easy to guess. Use it anyway?', { okLabel: 'Use anyway', danger: true }))) return;
  const btn = e.submitter || e.target.querySelector('button[type=submit]');
  await busy(btn, 'Creating encrypted vault…', async () => {
    try {
      await send('setup', { password: pw });
      e.target.reset();
      paintMeter($('setup-meter-bar'), $('setup-meter-label'), '');
      await enterMain('identities');
      toast('Vault created. Add your details first.');
    } catch (ex) {
      err.textContent = ex.message;
    }
  });
});

$('unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('unlock-error');
  err.textContent = '';
  const btn = e.submitter || e.target.querySelector('button[type=submit]');
  await busy(btn, 'Unlocking…', async () => {
    try {
      await send('unlock', { password: $('unlock-pw').value });
      e.target.reset();
      await enterMain(location.hash === '#import' ? 'settings' : 'logins');
      if (location.hash === '#import') $('import-form').hidden = false;
    } catch (ex) {
      err.textContent = ex.message;
      $('unlock-pw').select();
    }
  });
});

$('btn-lock').addEventListener('click', async () => {
  await send('lock');
  state.vault = null;
  showView('unlock');
});

$('btn-expand').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html?tab=1') });
  window.close();
});

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.querySelectorAll('.back').forEach((b) => b.addEventListener('click', () => {
  showView('main');
  renderAll();
}));
document.querySelectorAll('.eye').forEach((b) => b.addEventListener('click', () => {
  const inp = $(b.dataset.target);
  inp.type = inp.type === 'password' ? 'text' : 'password';
}));

// If the vault locks while this page is open (auto-lock, computer locked), show the lock screen.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && 'keyB64' in changes && !changes.keyB64.newValue && state.vault) {
    state.vault = null;
    $('modal').hidden = true;
    showView('unlock');
  }
});

// ───────────────────────────── start ─────────────────────────────

(async function init() {
  if (isTab) document.body.classList.add('tab-mode');
  if (!isTab) {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (t && isWebUrl(t.url)) state.tab = { id: t.id, url: t.url, site: siteKey(t.url), secure: isSecureUrl(t.url) };
  }
  try {
    const st = await send('status');
    state.settings = st.settings;
    if (!st.initialized) showView('setup');
    else if (!st.unlocked) showView('unlock');
    else {
      await enterMain(location.hash === '#import' ? 'settings' : 'logins');
      if (location.hash === '#import') $('import-form').hidden = false;
    }
  } catch (e) {
    document.body.textContent = `FillUp failed to start: ${e.message}`;
  }
})();
