import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '@/lib/auth/password';

describe('password hashing and verification', () => {
  it('hashes password in scrypt$16384$8$1$<salt>$<hash> format with unique salts', () => {
    const hashA = hashPassword('correct-horse-battery-staple');
    const hashB = hashPassword('correct-horse-battery-staple');

    expect(hashA).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hashB).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hashA).not.toBe(hashB);
  });

  it('verifies matching passwords including leading/trailing spaces', () => {
    const password = '  padded passphrase 2026!  ';
    const stored = hashPassword(password);

    expect(verifyPassword(password, stored)).toBe(true);
    expect(verifyPassword(password.trim(), stored)).toBe(false);
  });

  it('rejects wrong, empty, oversized, and malformed hashes without throwing', () => {
    const stored = hashPassword('valid-password-123');

    expect(verifyPassword('wrong-password-123', stored)).toBe(false);
    expect(verifyPassword('', stored)).toBe(false);
    expect(verifyPassword('a'.repeat(129), stored)).toBe(false);
    expect(verifyPassword('valid-password-123', '')).toBe(false);
    expect(verifyPassword('valid-password-123', 'scrypt$16384$8$1$short$deadbeef')).toBe(false);
    expect(verifyPassword('valid-password-123', 'bcrypt$10$invalid')).toBe(false);
    expect(verifyPassword('valid-password-123', 'scrypt$16384$8$1$zzzz$zzzz')).toBe(false);

    // Truncated digests and non-numeric scrypt parameters derived from a real hash
    const [, nStr, rStr, pStr, saltHex, digestHex] = stored.split('$');
    expect(
      verifyPassword(
        'valid-password-123',
        `scrypt$${nStr}$${rStr}$${pStr}$${saltHex}$${digestHex.slice(0, 64)}`
      )
    ).toBe(false);
    expect(
      verifyPassword(
        'valid-password-123',
        `scrypt$${nStr}$${rStr}$${pStr}$${saltHex}$${digestHex.slice(0, 2)}`
      )
    ).toBe(false);
    expect(
      verifyPassword(
        'valid-password-123',
        `scrypt$${nStr}$${rStr}$${pStr}$${saltHex.slice(0, 16)}$${digestHex}`
      )
    ).toBe(false);
    expect(
      verifyPassword(
        'valid-password-123',
        `scrypt$16384abc$${rStr}$${pStr}$${saltHex}$${digestHex}`
      )
    ).toBe(false);
    expect(
      verifyPassword(
        'valid-password-123',
        `scrypt$${nStr}$8abc$${pStr}$${saltHex}$${digestHex}`
      )
    ).toBe(false);
    expect(
      verifyPassword(
        'valid-password-123',
        `scrypt$${nStr}$${rStr}$1abc$${saltHex}$${digestHex}`
      )
    ).toBe(false);
  });

  it('throws on empty or oversized passwords during hashing', () => {
    expect(() => hashPassword('')).toThrow();
    expect(() => hashPassword('x'.repeat(129))).toThrow();
  });
});
