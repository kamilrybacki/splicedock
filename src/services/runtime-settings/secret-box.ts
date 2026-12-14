// Pure authenticated encryption for secrets stored in runtime_settings.
// AES-256-GCM, key derived (HKDF-SHA256) from the admin token. The setting key is bound as AAD so
// a ciphertext copied to another row does not open. Stored form: v1:<iv>:<tag>:<ct> (base64).

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const INFO = 'splicedock/secrets/v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function deriveKey(token: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(token, 'utf8'), Buffer.alloc(0), INFO, KEY_BYTES));
}

export function sealSecret(plain: string, token: string, aad: string): string {
  if (token === '') throw new Error('secret-box: empty key material');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(token), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

/** Returns null on ANY failure (malformed, wrong token, wrong aad, tampered): callers treat it as unreadable. */
export function openSecret(stored: string, token: string, aad: string): string | null {
  if (token === '') return null;
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  try {
    const iv = Buffer.from(parts[1] as string, 'base64');
    const tag = Buffer.from(parts[2] as string, 'base64');
    const ct = Buffer.from(parts[3] as string, 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(token), iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
