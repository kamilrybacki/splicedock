import { describe, expect, it } from 'vitest';
import { openSecret, sealSecret } from '../../../src/services/runtime-settings/secret-box.js';

const TOKEN = 'admin-token-placeholder-aaaaaaaa';
const AAD = 'secret.test';
const PLAIN = 'abuse-ch-key-0123456789';

describe('secret-box', () => {
  it('roundtrips', () => {
    expect(openSecret(sealSecret(PLAIN, TOKEN, AAD), TOKEN, AAD)).toBe(PLAIN);
  });
  it('stores a versioned v1:iv:tag:ct string with no plaintext in it', () => {
    const s = sealSecret(PLAIN, TOKEN, AAD);
    const parts = s.split(':');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    expect(Buffer.from(parts[1] ?? '', 'base64')).toHaveLength(12);
    expect(Buffer.from(parts[2] ?? '', 'base64')).toHaveLength(16);
    expect(s).not.toContain(PLAIN);
    expect(Buffer.from(s, 'utf8').includes(Buffer.from(PLAIN))).toBe(false);
    expect(Buffer.from(parts[3] ?? '', 'base64').includes(Buffer.from(PLAIN))).toBe(false);
  });
  it('uses a fresh random IV per write', () => {
    const a = sealSecret(PLAIN, TOKEN, AAD);
    const b = sealSecret(PLAIN, TOKEN, AAD);
    expect(a).not.toBe(b);
    expect(a.split(':')[1]).not.toBe(b.split(':')[1]);
  });
  it('returns null under a different token (rotated)', () => {
    expect(openSecret(sealSecret(PLAIN, TOKEN, AAD), 'another-token', AAD)).toBeNull();
  });
  it('returns null when moved to a different setting key (AAD mismatch)', () => {
    expect(openSecret(sealSecret(PLAIN, TOKEN, AAD), TOKEN, 'secret.other')).toBeNull();
  });
  it('returns null when any segment is tampered with', () => {
    const [v, iv, tag, ct] = sealSecret(PLAIN, TOKEN, AAD).split(':') as [string, string, string, string];
    const flip = (b64: string): string => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] = (buf[0] ?? 0) ^ 0x01;
      return buf.toString('base64');
    };
    expect(openSecret([v, flip(iv), tag, ct].join(':'), TOKEN, AAD)).toBeNull();
    expect(openSecret([v, iv, flip(tag), ct].join(':'), TOKEN, AAD)).toBeNull();
    expect(openSecret([v, iv, tag, flip(ct)].join(':'), TOKEN, AAD)).toBeNull();
  });
  it.each([[''], ['garbage'], ['v2:a:b:c'], ['v1:a:b'], ['v1:::'], ['v1:AAAA:AAAA:AAAA'], [PLAIN]])('returns null for malformed input %j', (s) => {
    expect(openSecret(s, TOKEN, AAD)).toBeNull();
  });
  it('handles unicode and rejects an empty token', () => {
    expect(openSecret(sealSecret('żółć-ключ', TOKEN, AAD), TOKEN, AAD)).toBe('żółć-ключ');
    expect(() => sealSecret(PLAIN, '', AAD)).toThrow();
    expect(openSecret(sealSecret(PLAIN, TOKEN, AAD), '', AAD)).toBeNull();
  });
});
