import {
  KDF_ITERATIONS, KDF_MIN_ITERATIONS, KDF_MAX_ITERATIONS, MIN_MASTER_LENGTH,
  toB64, fromB64, randomBytes, deriveKeyBytes, importAesKey, encryptJSON, decryptJSON
} from './lib/crypto.js';
import { siteKey, isWebUrl, isSecureUrl, originOf, normalizeLoginUrl } from './lib/domain.js';

/*
 * Storage layout
 *   chrome.storage.local   vault     { version, kdf: {iterations, salt}, iv, ct }  ← encrypted, on disk
 *                          settings  { autoLockMinutes, lockOnSystemLock, offerToSave } (not secret)
 *                          security  { failCount, lockUntil }  (brute-force throttling)
 *   chrome.storage.session keyB64    derived AES key while unlocked. RAM only, wiped when the
 *                                    browser closes, unreadable by content scripts.
 *                          pending:<tabId>  a captured login waiting for "Save?" (RAM only, 2 min)
 */

const local = chrome.storage.local;
const session = chrome.storage.session;

const DEFAULT_SETTINGS = { autoLockMinutes: 15, lockOnSystemLock: true, offerToSave: true };
const PENDING_TTL_MS = 2 * 60 * 1000;
const HISTORY_LIMIT = 5;

// Never expose session storage (the key, pending passwords) to content scripts.
session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

// ───────────────────────────── helpers ─────────────────────────────

const emptyVault = () => ({ logins: [], identities: [], neverSave: [] });
const now = () => Date.now();
const uuid = () => crypto.randomUUID();
const str = (v, max = 2000) => (v == null ? '' : String(v)).slice(0, max);
const num = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

async function getSettings() {
  const { settings } = await local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function getStoredVault() {
  const { vault } = await local.get('vault');
  return vault || null;
}

let cachedKey = null;
let cachedKeyB64 = null;

async function getKey() {
  const { keyB64 } = await session.get('keyB64');
  if (!keyB64) {
    cachedKey = cachedKeyB64 = null;
    return null;
  }
  if (keyB64 !== cachedKeyB64) {
    cachedKey = await importAesKey(fromB64(keyB64));
    cachedKeyB64 = keyB64;
  }
  return cachedKey;
}

async function requireKey() {
  const key = await getKey();
  if (!key) throw new Error('Vault is locked.');
  return key;
}

async function setSessionKey(bytes) {
  await session.set({ keyB64: toB64(bytes) });
  bytes.fill(0);
}

// All vault writes run one at a time so concurrent saves never overwrite each other.
// Never call serialized() from inside another serialized() job.
let queue = Promise.resolve();
function serialized(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function normalizeVault(data) {
  const v = {
    logins: Array.isArray(data?.logins) ? data.logins : [],
    identities: Array.isArray(data?.identities) ? data.identities : [],
    neverSave: Array.isArray(data?.neverSave) ? data.neverSave.filter((s) => typeof s === 'string') : []
  };
  for (const l of v.logins) if (!Array.isArray(l.history)) l.history = [];
  return v;
}

async function readVault() {
  const key = await requireKey();
  const stored = await getStoredVault();
  if (!stored) throw new Error('No vault found.');
  return normalizeVault(await decryptJSON(key, stored));
}

function mutateVault(fn) {
  return serialized(async () => {
    const key = await requireKey();
    const stored = await getStoredVault();
    const data = normalizeVault(await decryptJSON(key, stored));
    const result = await fn(data);
    const sealed = await encryptJSON(key, data);
    await local.set({ vault: { ...stored, ...sealed } });
    refreshActiveBadge();
    return result;
  });
}

function validateMaster(password) {
  if (typeof password !== 'string' || password.length < MIN_MASTER_LENGTH) {
    throw new Error(`Master password must be at least ${MIN_MASTER_LENGTH} characters.`);
  }
}

function newKdf(salt) {
  return { name: 'PBKDF2-SHA256', iterations: KDF_ITERATIONS, salt: toB64(salt) };
}

// ───────────────────────────── lock / unlock ─────────────────────────────

async function setup(password) {
  validateMaster(password);
  return serialized(async () => {
    if (await getStoredVault()) throw new Error('A vault already exists.');
    const salt = randomBytes(16);
    const bytes = await deriveKeyBytes(password, salt, KDF_ITERATIONS);
    const sealed = await encryptJSON(await importAesKey(bytes), emptyVault());
    await local.set({ vault: { version: 1, kdf: newKdf(salt), ...sealed }, security: { failCount: 0, lockUntil: 0 } });
    await setSessionKey(bytes);
    await scheduleAutoLock();
    return {};
  });
}

async function checkThrottle() {
  const { security = {} } = await local.get('security');
  if (security.lockUntil && now() < security.lockUntil) {
    const s = Math.ceil((security.lockUntil - now()) / 1000);
    throw new Error(`Too many failed attempts. Try again in ${s}s.`);
  }
  return security;
}

async function unlock(password) {
  const security = await checkThrottle();
  const stored = await getStoredVault();
  if (!stored) throw new Error('No vault found.');
  const bytes = await deriveKeyBytes(String(password || ''), fromB64(stored.kdf.salt), stored.kdf.iterations);
  try {
    await decryptJSON(await importAesKey(bytes), stored);
  } catch {
    bytes.fill(0);
    const failCount = (security.failCount || 0) + 1;
    const lockUntil = failCount >= 5 ? now() + Math.min(30000 * 2 ** (failCount - 5), 15 * 60000) : 0;
    await local.set({ security: { failCount, lockUntil } });
    throw new Error(failCount >= 5
      ? `Wrong master password. Locked for ${Math.round((lockUntil - now()) / 1000)}s.`
      : 'Wrong master password.');
  }
  await local.set({ security: { failCount: 0, lockUntil: 0 } });
  await setSessionKey(bytes);
  await scheduleAutoLock();
  refreshActiveBadge();
  return {};
}

async function lock() {
  const all = await session.get(null);
  await session.remove(Object.keys(all)); // the key and any captured passwords
  cachedKey = cachedKeyB64 = null;
  await chrome.alarms.clear('autolock');
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((t) => chrome.action.setBadgeText({ tabId: t.id, text: '' }).catch(() => {})));
  return {};
}

async function scheduleAutoLock() {
  if (!(await getKey())) return {};
  const { autoLockMinutes } = await getSettings();
  if (autoLockMinutes > 0) {
    await chrome.alarms.create('autolock', { delayInMinutes: Math.max(0.5, autoLockMinutes) });
  } else {
    await chrome.alarms.clear('autolock');
  }
  return {};
}

async function changePassword(current, next) {
  validateMaster(next);
  return serialized(async () => {
    const stored = await getStoredVault();
    const oldBytes = await deriveKeyBytes(String(current || ''), fromB64(stored.kdf.salt), stored.kdf.iterations);
    let data;
    try {
      data = await decryptJSON(await importAesKey(oldBytes), stored);
    } catch {
      throw new Error('Current master password is incorrect.');
    }
    const salt = randomBytes(16);
    const bytes = await deriveKeyBytes(next, salt, KDF_ITERATIONS);
    const sealed = await encryptJSON(await importAesKey(bytes), data);
    await local.set({ vault: { version: 1, kdf: newKdf(salt), ...sealed } });
    await setSessionKey(bytes);
    return {};
  });
}

async function resetVault() {
  await serialized(() => local.remove(['vault', 'security']));
  await lock();
  return {};
}

// ───────────────────────────── vault items ─────────────────────────────

function cleanHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((e) => e && typeof e.password === 'string' && e.password)
    .slice(0, HISTORY_LIMIT)
    .map((e) => ({ password: str(e.password, 1000), changed: num(e.changed) }));
}

function cleanLoginFields(l) {
  return {
    name: str(l.name, 200).trim(),
    url: normalizeLoginUrl(str(l.url, 2000)) || '',
    username: str(l.username, 500),
    password: str(l.password, 1000),
    notes: str(l.notes, 10000)
  };
}

const IDENTITY_FIELDS = [
  'label', 'title', 'firstName', 'middleName', 'lastName', 'email', 'phone', 'company',
  'street', 'houseNumber', 'address2', 'zip', 'city', 'state', 'country', 'birthday'
];
function cleanIdentity(i) {
  const out = {};
  for (const f of IDENTITY_FIELDS) out[f] = str(i[f], 500).trim();
  if (out.birthday && !/^\d{4}-\d{2}-\d{2}$/.test(out.birthday)) out.birthday = '';
  out.isDefault = !!i.isDefault;
  return out;
}

// Keeps the previous password so an accidental or forged update never loses it.
function changePasswordOf(login, password) {
  if (login.password && login.password !== password) {
    login.history = [{ password: login.password, changed: now() }, ...cleanHistory(login.history)].slice(0, HISTORY_LIMIT);
  }
  login.password = password;
}

function upsertLogin(input) {
  if (!input || typeof input !== 'object') throw new Error('Invalid login.');
  if (normalizeLoginUrl(str(input.url, 2000)) === null) throw new Error('Enter a valid website address (http or https).');
  const data = cleanLoginFields(input);
  if (!data.name && !data.url) throw new Error('Enter a name or a website.');
  return mutateVault((v) => {
    const existing = input.id && v.logins.find((l) => l.id === input.id);
    if (existing) {
      const { password, ...rest } = data;
      Object.assign(existing, rest, { updated: now() });
      changePasswordOf(existing, password);
    } else {
      v.logins.push({ id: uuid(), ...data, history: [], created: now(), updated: now(), lastUsed: 0 });
    }
    return {};
  });
}

function upsertIdentity(input) {
  if (!input || typeof input !== 'object') throw new Error('Invalid identity.');
  return mutateVault((v) => {
    const data = cleanIdentity(input);
    let target = input.id && v.identities.find((i) => i.id === input.id);
    if (target) Object.assign(target, data, { updated: now() });
    else v.identities.push((target = { id: uuid(), ...data, created: now(), updated: now() }));
    if (target.isDefault) v.identities.forEach((i) => { if (i !== target) i.isDefault = false; });
    return {};
  });
}

const deleteItem = (list, id) => mutateVault((v) => {
  v[list] = v[list].filter((x) => x.id !== id);
  return {};
});

// ───────────────────────────── backup ─────────────────────────────

async function exportBackup() {
  await requireKey(); // only while unlocked
  const stored = await getStoredVault();
  return { backup: { format: 'fillup-backup', exported: new Date().toISOString(), ...stored } };
}

async function importBackup(backup, password) {
  if (!backup || backup.format !== 'fillup-backup' || !backup.kdf || typeof backup.ct !== 'string' || typeof backup.iv !== 'string') {
    throw new Error('This is not a FillUp backup file.');
  }
  const { iterations, salt } = backup.kdf;
  if (!Number.isInteger(iterations) || iterations < KDF_MIN_ITERATIONS || iterations > KDF_MAX_ITERATIONS || typeof salt !== 'string') {
    throw new Error('This backup uses unsupported encryption settings.');
  }
  let data;
  try {
    const bytes = await deriveKeyBytes(String(password || ''), fromB64(salt), iterations);
    data = normalizeVault(await decryptJSON(await importAesKey(bytes), backup));
  } catch {
    throw new Error('Wrong password for this backup (or the file is damaged).');
  }

  const asLogin = (x) => ({
    id: str(x.id, 100) || uuid(), ...cleanLoginFields(x), history: cleanHistory(x.history),
    created: num(x.created), updated: num(x.updated), lastUsed: num(x.lastUsed)
  });
  const asIdentity = (x) => ({ id: str(x.id, 100) || uuid(), ...cleanIdentity(x), created: num(x.created), updated: num(x.updated) });

  return mutateVault((v) => {
    const counts = { added: 0, updated: 0, skipped: 0 };
    const merge = (list, convert) => {
      for (const raw of data[list]) {
        if (!raw || typeof raw !== 'object') continue;
        const item = convert(raw);
        const idx = v[list].findIndex((x) => x.id === item.id);
        if (idx < 0) {
          v[list].push(item);
          counts.added++;
        } else if (item.updated > (v[list][idx].updated || 0)) {
          v[list][idx] = item; // the backup's copy is newer
          counts.updated++;
        } else {
          counts.skipped++; // keep the newer copy already in the vault
        }
      }
    };
    const hadDefault = v.identities.find((i) => i.isDefault);
    merge('logins', asLogin);
    merge('identities', asIdentity);
    const keepDefault = hadDefault && v.identities.includes(hadDefault) ? hadDefault : v.identities.find((i) => i.isDefault);
    v.identities.forEach((i) => { i.isDefault = i === keepDefault; });
    v.neverSave = [...new Set([...v.neverSave, ...data.neverSave.map((s) => str(s, 300))])];
    return counts;
  });
}

// ───────────────────────────── autofill ─────────────────────────────

const CONFIRM_TEXT = {
  mismatch: ({ loginSite, pageSite }) => (loginSite
    ? `This login is saved for ${loginSite}, but this page is ${pageSite}. Fill it anyway?`
    : `This login has no website saved. Fill it on ${pageSite}?`),
  'insecure-page': ({ pageSite }) =>
    `${pageSite} is not using a secure connection (http). Anyone on your network could read what you fill in. Fill anyway?`,
  'insecure-form': ({ pageSite }) =>
    `A form on ${pageSite} would send your data over an insecure connection (http). Fill anyway?`
};

// Finds the frames that may receive data: the content script is injected (no-op if present),
// then each frame reports its URL and whether its form submits over http. Only documents on the
// page's own site (and, on a secure page, only secure documents) qualify. Ads and other cross-site
// iframes never receive data.
async function probeFrames(tabId, pageUrl, kind) {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] }).catch(() => {});
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (k) => ({ href: location.href, insecureForm: !!(window.__fillup && window.__fillup.probe(k)) }),
      args: [kind]
    });
  } catch {
    throw new Error("FillUp can't fill on this page.");
  }
  const pageSite = siteKey(pageUrl);
  const pageSecure = isSecureUrl(pageUrl);
  return results
    .filter((r) => r.documentId && r.result && isWebUrl(r.result.href) && siteKey(r.result.href) === pageSite &&
      (!pageSecure || isSecureUrl(r.result.href)))
    .map((r) => ({ documentId: r.documentId, insecureForm: r.result.insecureForm }));
}

// Fills by documentId, not frameId: a frame that navigated since the probe is a new document
// and cannot receive the data.
async function fillDocuments(tabId, frames, kind, payload) {
  if (!frames.length) return 0;
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, documentIds: frames.map((f) => f.documentId) },
      func: (k, p) => (window.__fillup ? window.__fillup.fill(k, p) : 0),
      args: [kind, payload]
    });
  } catch {
    throw new Error('The page changed while filling. Please try again.');
  }
  return results.reduce((n, r) => n + (typeof r.result === 'number' ? r.result : 0), 0);
}

async function pageOf(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isWebUrl(tab.url)) throw new Error("FillUp can't fill on this page.");
  return tab;
}

function firstUnconfirmed(needed, confirmed, context) {
  const code = needed.find((c) => !(Array.isArray(confirmed) && confirmed.includes(c)));
  return code ? { confirm: code, message: CONFIRM_TEXT[code](context) } : null;
}

async function fillLogin(tabId, id, confirmed) {
  const tab = await pageOf(tabId);
  const vault = await readVault();
  const login = vault.logins.find((l) => l.id === id);
  if (!login) throw new Error('Login not found.');
  const pageSite = siteKey(tab.url);
  const loginSite = siteKey(login.url);
  const frames = await probeFrames(tabId, tab.url, 'login');

  const needed = [];
  if (loginSite !== pageSite) needed.push('mismatch');
  if (!isSecureUrl(tab.url)) needed.push('insecure-page');
  else if (frames.some((f) => f.insecureForm)) needed.push('insecure-form');
  const ask = firstUnconfirmed(needed, confirmed, { loginSite, pageSite });
  if (ask) return ask;

  const filled = await fillDocuments(tabId, frames, 'login', { username: login.username, password: login.password });
  if (filled) {
    mutateVault((v) => {
      const l = v.logins.find((x) => x.id === id);
      if (l) l.lastUsed = now();
    }).catch(() => {});
  }
  scheduleAutoLock();
  return { filled };
}

async function fillIdentity(tabId, id, confirmed) {
  const tab = await pageOf(tabId);
  const vault = await readVault();
  const identity = vault.identities.find((i) => i.id === id);
  if (!identity) throw new Error('Identity not found.');
  const pageSite = siteKey(tab.url);
  const frames = await probeFrames(tabId, tab.url, 'identity');

  const needed = [];
  if (!isSecureUrl(tab.url)) needed.push('insecure-page');
  else if (frames.some((f) => f.insecureForm)) needed.push('insecure-form');
  const ask = firstUnconfirmed(needed, confirmed, { pageSite });
  if (ask) return ask;

  const filled = await fillDocuments(tabId, frames, 'identity', identity);
  scheduleAutoLock();
  return { filled };
}

function matchingLogins(vault, url) {
  const site = siteKey(url);
  if (!site) return [];
  return vault.logins
    .filter((l) => siteKey(l.url) === site)
    .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
}

// ───────────────────────────── "save this login?" ─────────────────────────────

const pendingKey = (tabId) => `pending:${tabId}`;
const publicPending = (p) => ({ site: p.site, username: p.username, isUpdate: !!p.existingId });

async function onCaptured(msg, sender) {
  const tabId = sender.tab?.id;
  const url = sender.url;
  if (tabId == null || !isWebUrl(url)) return {};
  if (typeof msg.password !== 'string' || typeof msg.username !== 'string') return {};
  if (!(await getSettings()).offerToSave || !(await getKey())) return {};
  const password = str(msg.password, 1000);
  const username = str(msg.username, 500).trim();
  if (!password) return {};

  const vault = await readVault();
  const site = siteKey(url);
  if (!site || vault.neverSave.includes(site)) return {};
  const sameSite = vault.logins.filter((l) => siteKey(l.url) === site);
  const existing = sameSite.find((l) => l.username === username);
  if (existing && existing.password === password) return {};
  if (!existing && sameSite.some((l) => l.password === password)) return {};

  const pending = { site, origin: originOf(url), username, password, existingId: existing?.id || null, ts: now() };
  await session.set({ [pendingKey(tabId)]: pending });
  chrome.alarms.create('pending-cleanup', { delayInMinutes: PENDING_TTL_MS / 60000 + 0.5 });
  chrome.tabs.sendMessage(tabId, { type: 'fillup:showSaveBar', ...publicPending(pending) }, { frameId: 0 }).catch(() => {});
  return {};
}

async function getPending(tabId) {
  const key = pendingKey(tabId);
  const { [key]: p } = await session.get(key);
  if (!p) return null;
  if (now() - p.ts > PENDING_TTL_MS || !(await getKey())) {
    await session.remove(key);
    return null;
  }
  return p;
}

// Removes captured passwords nobody acted on, so they don't sit in memory until the vault locks.
async function cleanupPending() {
  const all = await session.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith('pending:'));
  const expired = keys.filter((k) => !all[k] || now() - all[k].ts > PENDING_TTL_MS);
  if (expired.length) await session.remove(expired);
  if (keys.length > expired.length) chrome.alarms.create('pending-cleanup', { delayInMinutes: 1 });
}

async function onPendingAction(action, tabId) {
  const p = await getPending(tabId);
  await session.remove(pendingKey(tabId));
  if (!p) return {};
  if (action === 'save') {
    await mutateVault((v) => {
      const existing = p.existingId && v.logins.find((l) => l.id === p.existingId);
      if (existing) {
        changePasswordOf(existing, p.password);
        existing.updated = now();
      } else {
        v.logins.push({
          id: uuid(), name: p.site, url: p.origin, username: p.username, password: p.password, notes: '',
          history: [], created: now(), updated: now(), lastUsed: now()
        });
      }
    });
  } else if (action === 'never') {
    await mutateVault((v) => {
      if (!v.neverSave.includes(p.site)) v.neverSave.push(p.site);
    });
  }
  return {};
}

// ───────────────────────────── badge ─────────────────────────────

async function updateBadge(tabId, url) {
  try {
    if (!(await getKey()) || !isWebUrl(url)) {
      await chrome.action.setBadgeText({ tabId, text: '' });
      return;
    }
    const n = matchingLogins(await readVault(), url).length;
    await chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' });
  } catch {
    /* tab closed or vault locked */
  }
}

async function refreshActiveBadge() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  if (tab) updateBadge(tab.id, tab.url);
}

// ───────────────────────────── message routing ─────────────────────────────

// Only the extension's own pages (popup, or the popup opened as a tab) may call these.
const PRIVILEGED = {
  status: async () => ({
    initialized: !!(await getStoredVault()),
    unlocked: !!(await getKey()),
    settings: await getSettings()
  }),
  setup: (m) => setup(m.password),
  unlock: (m) => unlock(m.password),
  lock: () => lock(),
  touch: () => scheduleAutoLock(),
  getVault: async () => ({ vault: await readVault() }),
  upsertLogin: (m) => upsertLogin(m.login),
  deleteLogin: (m) => deleteItem('logins', m.id),
  upsertIdentity: (m) => upsertIdentity(m.identity),
  deleteIdentity: (m) => deleteItem('identities', m.id),
  removeNeverSave: (m) => mutateVault((v) => {
    v.neverSave = v.neverSave.filter((d) => d !== m.domain);
    return {};
  }),
  saveSettings: async (m) => {
    const s = { ...(await getSettings()) };
    const input = m.settings || {};
    if ('autoLockMinutes' in input) s.autoLockMinutes = Math.min(24 * 60, Math.max(0, Number(input.autoLockMinutes) || 0));
    if ('lockOnSystemLock' in input) s.lockOnSystemLock = !!input.lockOnSystemLock;
    if ('offerToSave' in input) s.offerToSave = !!input.offerToSave;
    await local.set({ settings: s });
    await scheduleAutoLock();
    return { settings: s };
  },
  changePassword: (m) => changePassword(m.current, m.next),
  exportBackup: () => exportBackup(),
  importBackup: (m) => importBackup(m.backup, m.password),
  reset: () => resetVault(),
  fillLogin: (m) => fillLogin(m.tabId, m.id, m.confirmed),
  fillIdentity: (m) => fillIdentity(m.tabId, m.id, m.confirmed)
};

// What a web page's content script may ask for. It never receives vault contents, and only the
// top frame may see or answer the "save login" prompt.
const FROM_CONTENT = {
  'fillup:captured': (m, s) => onCaptured(m, s),
  'fillup:getPending': async (m, s) => {
    if (s.frameId !== 0) return { pending: null };
    const p = await getPending(s.tab.id);
    return { pending: p ? publicPending(p) : null };
  },
  'fillup:pendingAction': (m, s) => {
    if (s.frameId !== 0 || !['save', 'never', 'dismiss'].includes(m.action)) return {};
    return onPendingAction(m.action, s.tab.id);
  }
};

const isExtensionPage = (sender) =>
  sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== 'string') return false;
  let handler;
  if (isExtensionPage(sender) && Object.hasOwn(PRIVILEGED, msg.type)) handler = PRIVILEGED[msg.type];
  else if (sender.tab && !isExtensionPage(sender) && Object.hasOwn(FROM_CONTENT, msg.type)) handler = FROM_CONTENT[msg.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then((res) => sendResponse({ ok: true, ...(res || {}) }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});

// ───────────────────────────── events ─────────────────────────────

chrome.runtime.onInstalled.addListener(({ reason }) => {
  chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html?tab=1') });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'autolock') lock();
  else if (alarm.name === 'pending-cleanup') cleanupPending();
});

chrome.idle.onStateChanged.addListener(async (state) => {
  if (state === 'locked' && (await getSettings()).lockOnSystemLock) lock();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then((t) => updateBadge(t.id, t.url)).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' || info.url) updateBadge(tabId, tab.url);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  session.remove(pendingKey(tabId)).catch(() => {});
});

// Keyboard shortcuts never fill when a warning would be needed (insecure page or form,
// another site's login). They open the popup instead, where the user can decide.
chrome.commands.onCommand.addListener(async (command, tab) => {
  const openPopup = () => chrome.action.openPopup().catch(() => {});
  try {
    tab = tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (!tab || !isWebUrl(tab.url)) return;
    if (!(await getKey())) return openPopup();
    const vault = await readVault();
    let result = null;
    if (command === 'fill-login') {
      const [best] = matchingLogins(vault, tab.url);
      if (best) result = await fillLogin(tab.id, best.id, []);
    } else if (command === 'fill-identity') {
      const identity = vault.identities.find((i) => i.isDefault) || vault.identities[0];
      if (identity) result = await fillIdentity(tab.id, identity.id, []);
    }
    if (!result || result.confirm) openPopup();
  } catch {
    /* page not fillable */
  }
});
