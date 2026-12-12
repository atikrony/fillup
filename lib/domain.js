// Site matching. A login belongs to a "site key":
//   - normal hosts: the registrable domain from the Public Suffix List, so mail.google.com and
//     accounts.google.com share "google.com", while you.github.io and attacker.github.io do not.
//   - IP addresses and single-label hosts (localhost): the exact host plus port.
import { PSL_RULES } from './psl-data.js';

const RULES = new Set();
const WILDCARDS = new Set(); // "*.foo.bar" is stored as "foo.bar"
const EXCEPTIONS = new Set(); // "!city.kawasaki.jp" is stored as "city.kawasaki.jp"
for (const rule of PSL_RULES.split('\n')) {
  if (rule.startsWith('!')) EXCEPTIONS.add(rule.slice(1));
  else if (rule.startsWith('*.')) WILDCARDS.add(rule.slice(2));
  else if (rule) RULES.add(rule);
}

/** Registrable domain (eTLD+1) of an ASCII hostname, or null if the host is itself a public suffix. */
export function registrableDomain(host) {
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  const labels = host.split('.');
  if (!host || labels.some((l) => !l)) return null;

  let suffix = null;
  // An exception rule always wins; its public suffix is the rule minus its first label.
  for (let i = 0; i < labels.length; i++) {
    if (EXCEPTIONS.has(labels.slice(i).join('.'))) {
      suffix = labels.slice(i + 1).join('.');
      break;
    }
  }
  // Otherwise the matching rule with the most labels wins (scan from the longest candidate).
  if (suffix === null) {
    for (let i = 0; i < labels.length; i++) {
      const candidate = labels.slice(i).join('.');
      const parent = labels.slice(i + 1).join('.');
      if (RULES.has(candidate) || (parent && WILDCARDS.has(parent))) {
        suffix = candidate;
        break;
      }
    }
  }
  if (suffix === null) suffix = labels[labels.length - 1]; // default rule "*"

  const suffixLabels = suffix ? suffix.split('.').length : 0;
  if (labels.length <= suffixLabels) return null;
  return labels.slice(labels.length - suffixLabels - 1).join('.');
}

/** Parses an http(s) URL; scheme-less input ("example.com") is treated as https. */
export function parseWebUrl(input) {
  if (!input) return null;
  const s = String(input).trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^:/]+:\d+(\/|$)/.test(s) ? s : 'https://' + s);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null;
    return u;
  } catch {
    return null;
  }
}

export function isWebUrl(url) {
  return /^https?:\/\//i.test(url || '') && !!parseWebUrl(url);
}

const isIp = (host) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');

export function isLoopbackHost(host) {
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host) || host === '[::1]';
}

/** True for https pages and for loopback addresses (which browsers also treat as secure). */
export function isSecureUrl(url) {
  const u = parseWebUrl(url);
  return !!u && (u.protocol === 'https:' || isLoopbackHost(u.hostname));
}

export function hostnameOf(url) {
  const u = parseWebUrl(url);
  return u ? u.hostname : '';
}

export function siteKey(url) {
  const u = parseWebUrl(url);
  if (!u) return '';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isIp(host) || !host.includes('.')) return u.port ? `${host}:${u.port}` : host;
  return registrableDomain(host) || host;
}

export function originOf(url) {
  const u = parseWebUrl(url);
  return u ? u.origin : '';
}

/**
 * Cleans a website address typed into the login editor. Returns '' for empty input and null if
 * the address is not a usable http(s) URL. Credentials embedded in the URL are dropped.
 */
export function normalizeLoginUrl(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/\s/.test(s)) return null;
  const u = parseWebUrl(s);
  if (!u || !/^[a-z0-9._[\]:-]+$/i.test(u.hostname)) return null;
  u.username = '';
  u.password = '';
  u.hash = '';
  return u.pathname === '/' && !u.search ? u.origin : u.href;
}
