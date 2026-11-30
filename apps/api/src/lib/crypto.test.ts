import { describe, expect, it } from 'vitest';
import { encrypt, decrypt, hashPassword, verifyPassword, passwordIssues, randomPassword, sha256, safeEqual } from './crypto.js';

describe('password hashing', () => {
  it('verifies the correct password and rejects a wrong one', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple!9');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyPassword(hash, 'CorrectHorseBatteryStaple!9')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'wrong-password-123')).resolves.toBe(false);
  });

  it('rejects malformed hashes instead of throwing', async () => {
    await expect(verifyPassword('not-a-hash', 'anything')).resolves.toBe(false);
  });

  it('applies the configured password policy', () => {
    expect(passwordIssues('short')).not.toHaveLength(0);
    expect(passwordIssues('onlylowercase1234')).not.toHaveLength(0);
    expect(passwordIssues('StrongPassword!2026')).toHaveLength(0);
  });
});

describe('secret encryption', () => {
  it('round-trips UTF-8 secrets', () => {
    const plain = 'pässwörd-🔐-with spaces';
    const sealed = encrypt(plain);
    expect(sealed).not.toContain(plain);
    expect(decrypt(sealed)).toBe(plain);
  });

  it('rejects tampered ciphertext', () => {
    const sealed = encrypt('sensitive');
    const raw = Buffer.from(sealed, 'base64');
    raw[raw.length - 1] = raw[raw.length - 1]! ^ 0xff;
    expect(() => decrypt(raw.toString('base64'))).toThrow();
  });
});

describe('tokens', () => {
  it('generates random passwords with the requested length', () => {
    const a = randomPassword(32);
    const b = randomPassword(32);
    expect(a).toHaveLength(32);
    expect(a).not.toBe(b);
  });

  it('compares equal hashes safely', () => {
    expect(safeEqual(sha256('abc'), sha256('abc'))).toBe(true);
    expect(safeEqual(sha256('abc'), sha256('abd'))).toBe(false);
  });
});
