// Cryptographically secure password generator + a simple strength estimate.

const SETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/~'
};
const AMBIGUOUS = /[Il1O0o|]/g;

// Uniform random integer in [0, max) using rejection sampling (no modulo bias).
function randInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}

export function generatePassword(opts = {}) {
  const { length = 20, lower = true, upper = true, digits = true, symbols = true, avoidAmbiguous = false } = opts;
  let pools = Object.entries({ lower, upper, digits, symbols })
    .filter(([, on]) => on)
    .map(([name]) => (avoidAmbiguous ? SETS[name].replace(AMBIGUOUS, '') : SETS[name]));
  if (!pools.length) pools = [SETS.lower];

  const len = Math.max(4, Math.min(128, length | 0));
  const all = pools.join('');
  // One character from every selected set, the rest from the combined pool.
  const chars = pools.map((p) => p[randInt(p.length)]);
  while (chars.length < len) chars.push(all[randInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function passwordStrength(pw) {
  if (!pw) return { score: 0, label: '' };
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 32;
  const unique = new Set(pw).size;
  const effectiveLen = Math.min(pw.length, unique * 2);
  const bits = effectiveLen * Math.log2(Math.max(pool, 2));
  const score = bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
  return { score, bits: Math.round(bits), label: ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'][score] };
}
