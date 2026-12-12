// Unit tests for the pure modules (crypto, domain matching, generator). Run: node tests/unit.mjs
import assert from 'node:assert/strict';
import * as c from '../lib/crypto.js';
import * as d from '../lib/domain.js';
import * as g from '../lib/generator.js';

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

console.log('crypto');
await test('round trip, wrong key and tampering are rejected', async () => {
  const salt = c.randomBytes(16);
  const key = await c.importAesKey(await c.deriveKeyBytes('correct horse battery', salt));
  const data = { logins: [{ u: 'ä😀' }], identities: [] };
  const sealed = await c.encryptJSON(key, data);
  assert.deepEqual(await c.decryptJSON(key, sealed), data);
  const wrong = await c.importAesKey(await c.deriveKeyBytes('wrong', salt));
  await assert.rejects(c.decryptJSON(wrong, sealed));
  const bytes = c.fromB64(sealed.ct);
  bytes[3] ^= 1;
  await assert.rejects(c.decryptJSON(key, { ...sealed, ct: c.toB64(bytes) }));
});
await test('every save uses a fresh IV', async () => {
  const key = await c.importAesKey(c.randomBytes(32));
  const a = await c.encryptJSON(key, { x: 1 });
  const b = await c.encryptJSON(key, { x: 1 });
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

console.log('domain matching');
await test('registrable domains follow the Public Suffix List', () => {
  const cases = {
    'mail.google.com': 'google.com',
    'www.amazon.co.uk': 'amazon.co.uk',
    'a.b.example.de': 'example.de',
    'foo.bar.kawasaki.jp': 'foo.bar.kawasaki.jp', // *.kawasaki.jp
    'city.kawasaki.jp': 'city.kawasaki.jp', // !city.kawasaki.jp
    'a.city.kawasaki.jp': 'city.kawasaki.jp',
    'www.ck': 'www.ck', // !www.ck
    'you.github.io': 'you.github.io', // private section
    'deep.you.github.io': 'you.github.io',
    'github.io': null, // a public suffix itself
    'com': null,
    'example.unknowntld': 'example.unknowntld' // default rule "*"
  };
  for (const [host, want] of Object.entries(cases)) assert.equal(d.registrableDomain(host), want, host);
});
await test('shared hosting tenants never share a site key', () => {
  for (const [a, b] of [
    ['https://you.github.io', 'https://attacker.github.io'],
    ['https://myapp.herokuapp.com', 'https://evil.herokuapp.com'],
    ['https://site.netlify.app', 'https://other.netlify.app'],
    ['https://x.blogspot.com', 'https://y.blogspot.com'],
    ['http://localhost:3000', 'http://localhost:8080'],
    ['http://192.168.1.1/', 'http://192.168.1.2/']
  ]) assert.notEqual(d.siteKey(a), d.siteKey(b), `${a} vs ${b}`);
});
await test('subdomains of one site share a key', () => {
  assert.equal(d.siteKey('https://mail.google.com/x'), 'google.com');
  assert.equal(d.siteKey('accounts.google.com'), 'google.com');
  assert.equal(d.siteKey('https://www.amazon.co.uk/'), 'amazon.co.uk');
  assert.equal(d.siteKey('http://localhost:3000/a'), 'localhost:3000');
  assert.equal(d.siteKey('localhost:3000'), 'localhost:3000');
  assert.equal(d.siteKey('https://münchen.de'), 'xn--mnchen-3ya.de');
  assert.equal(d.siteKey(''), '');
  assert.equal(d.siteKey('javascript:alert(1)'), '');
});
await test('secure pages: https and loopback only', () => {
  assert.equal(d.isSecureUrl('https://example.com'), true);
  assert.equal(d.isSecureUrl('http://example.com'), false);
  assert.equal(d.isSecureUrl('http://localhost:3000'), true);
  assert.equal(d.isSecureUrl('http://127.0.0.1/'), true);
  assert.equal(d.isSecureUrl('http://[::1]:8080/'), true);
  assert.equal(d.isSecureUrl('http://test.localhost/'), true);
  assert.equal(d.isSecureUrl('http://192.168.1.1/'), false);
});
await test('login URLs are validated and cleaned', () => {
  assert.equal(d.normalizeLoginUrl('example.com'), 'https://example.com');
  assert.equal(d.normalizeLoginUrl('http://example.com/login?x=1#y'), 'http://example.com/login?x=1');
  assert.equal(d.normalizeLoginUrl('https://user:pw@example.com/'), 'https://example.com');
  assert.equal(d.normalizeLoginUrl('localhost:3000'), 'https://localhost:3000');
  assert.equal(d.normalizeLoginUrl(''), '');
  assert.equal(d.normalizeLoginUrl('foo bar'), null);
  assert.equal(d.normalizeLoginUrl('javascript:alert(1)'), null);
  assert.equal(d.normalizeLoginUrl('mailto:a@b.c'), null);
  assert.equal(d.normalizeLoginUrl('ftp://example.com'), null);
});

console.log('generator');
await test('passwords include every selected character set', () => {
  for (let i = 0; i < 300; i++) {
    const pw = g.generatePassword({ length: 16 });
    assert.equal(pw.length, 16);
    assert.ok(/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw) && /[^a-zA-Z0-9]/.test(pw), pw);
  }
  assert.ok(!/[Il1O0o|]/.test(g.generatePassword({ length: 64, avoidAmbiguous: true })));
  assert.equal(g.generatePassword({ length: 12, lower: false, upper: false, digits: false, symbols: false }).length, 12);
});
await test('strength meter ranks obvious cases', () => {
  assert.ok(g.passwordStrength('password').score <= 1);
  assert.equal(g.passwordStrength(g.generatePassword({ length: 24 })).score, 4);
});

console.log(`\n${passed} unit tests passed`);
