// Mutation check: puts each fixed vulnerability back, one at a time, into a temporary copy of
// the extension and confirms that a test fails. A mutant that passes every test means the suite
// no longer guards that fix.
//
//   node tests/mutants.mjs            all 9 mutants (a few minutes: most run the e2e suite)
//   node tests/mutants.mjs M2,M5      only these
//
// If a mutant reports "code not found", the code it changes was edited: update its from/to below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.join(here, '..');
const SKIP = new Set(['node_modules', 'dist', 'artifacts', '.git', 'keys']); // keys: never copy the CRX signing key

const mutants = [
  { id: 'M1', what: 'capture any password value (no trusted-input gate)', file: 'content.js', suite: 'e2e',
    from: 'const typed = [...typedPasswords].filter((i) => i.value && typedValue.get(i) === i.value);',
    to: "const typed = collect(document, 'input').filter((i) => i.type === 'password' && i.value);" },
  { id: 'M2', what: 'no warning on http pages', file: 'background.js', suite: 'e2e',
    from: "  if (!isSecureUrl(tab.url)) needed.push('insecure-page');\n  else if (frames.some((f) => f.insecureForm)) needed.push('insecure-form');\n  const ask = firstUnconfirmed(needed, confirmed, { loginSite, pageSite });",
    to: "  if (frames.some((f) => f.insecureForm)) needed.push('insecure-form');\n  const ask = firstUnconfirmed(needed, confirmed, { loginSite, pageSite });" },
  { id: 'M3', what: 'old visibility check (size only)', file: 'content.js', suite: 'e2e',
    from: "if (rect.width < 10 || rect.height < 8) return false; // too small for a person to use",
    to: "if (rect.width < 4 || rect.height < 4) return false; return getComputedStyle(el).visibility !== 'hidden';" },
  { id: 'M4', what: 'two-label domain matching (no Public Suffix List)', file: 'lib/domain.js', suite: 'unit',
    from: 'return registrableDomain(host) || host;', to: "return host.replace(/^www\\./, '').split('.').slice(-2).join('.');" },
  { id: 'M5', what: 'no insecure form-action check', file: 'background.js', suite: 'e2e',
    from: "  else if (frames.some((f) => f.insecureForm)) needed.push('insecure-form');\n  const ask = firstUnconfirmed(needed, confirmed, { loginSite, pageSite });",
    to: "  const ask = firstUnconfirmed(needed, confirmed, { loginSite, pageSite });" },
  { id: 'M6', what: 'fill every frame regardless of site', file: 'background.js', suite: 'e2e',
    from: '.filter((r) => r.documentId && r.result && isWebUrl(r.result.href) && siteKey(r.result.href) === pageSite &&',
    to: '.filter((r) => r.documentId && r.result && isWebUrl(r.result.href) &&' },
  { id: 'M7', what: 'import overwrites newer items', file: 'background.js', suite: 'e2e',
    from: '} else if (item.updated > (v[list][idx].updated || 0)) {', to: '} else if (true) {' },
  { id: 'M8', what: 'no iteration bound on backups', file: 'background.js', suite: 'e2e',
    from: 'iterations < KDF_MIN_ITERATIONS || iterations > KDF_MAX_ITERATIONS ||', to: 'iterations < 1 ||' },
  { id: 'M9', what: 'extension CSP allows network requests', file: 'manifest.json', suite: 'e2e',
    from: "connect-src 'none';", to: 'connect-src *;' }
];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    e.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
  }
}

const only = process.argv[2] ? process.argv[2].split(',') : null;
const unknown = (only || []).filter((id) => !mutants.some((m) => m.id === id));
if (unknown.length) { console.error(`Unknown mutant: ${unknown.join(', ')}`); process.exit(2); }
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fillup-mutants-'));
let problems = 0;
try {
  for (const m of mutants) {
    if (only && !only.includes(m.id)) continue;
    const dir = path.join(work, m.id);
    copyDir(PROJECT, dir);
    const file = path.join(dir, m.file);
    const src = fs.readFileSync(file, 'utf8');
    if (!src.includes(m.from)) { problems++; console.log(`${m.id} ${m.what}: code not found in ${m.file}`); continue; }
    fs.writeFileSync(file, src.replace(m.from, m.to));
    const args = m.suite === 'unit' ? [path.join(dir, 'tests', 'unit.mjs')] : [path.join(here, 'e2e.mjs'), dir];
    const r = spawnSync(process.execPath, args, {
      cwd: PROJECT, encoding: 'utf8', timeout: 240000,
      env: { ...process.env, FILLUP_ARTIFACTS: path.join(dir, 'artifacts') }
    });
    const out = (r.stdout || '') + (r.stderr || '');
    const failures = out.split('\n').filter((l) => l.includes('✗') || /AssertionError/.test(l)).map((l) => l.trim());
    // Caught means a test assertion failed, not that the suite crashed or timed out.
    const verdict = r.status === 0 ? 'NOT CAUGHT' : failures.length ? 'caught' : 'ERROR (the suite did not run to a test failure)';
    if (verdict !== 'caught') problems++;
    console.log(`${m.id} ${m.what}: ${verdict}`);
    for (const l of (failures.length ? failures : out.trim().split('\n').slice(-4)).slice(0, 4)) console.log(`    ${l}`);
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(problems ? `\n${problems} mutant(s) not caught or not run` : '\nall mutants caught');
if (problems) process.exit(1);
