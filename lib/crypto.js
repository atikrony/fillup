// Vault cryptography (Web Crypto only).
//
//   master password --PBKDF2-SHA256 (600 000 iterations, 16-byte random salt)--> 256-bit key
//   vault JSON      --AES-256-GCM (fresh 12-byte IV on every save)-------------> ciphertext
//
// AES-GCM is authenticated, so a wrong password (or tampered data) fails to decrypt.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const KDF_ITERATIONS = 600000;
// Accepted range when reading a backup, so a crafted file cannot hang the extension.
export const KDF_MIN_ITERATIONS = 100000;
export const KDF_MAX_ITERATIONS = 10000000;
// Enforced when a master password is created or changed, never when unlocking.
export const MIN_MASTER_LENGTH = 12;

export function toB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function fromB64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export async function deriveKeyBytes(password, salt, iterations = KDF_ITERATIONS) {
  const material = await crypto.subtle.importKey(
    'raw', enc.encode(String(password).normalize('NFC')), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, 256
  );
  return new Uint8Array(bits);
}

export function importAesKey(bytes) {
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptJSON(key, value) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)));
  return { iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJSON(key, { iv, ct }) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct));
  return JSON.parse(dec.decode(pt));
}
