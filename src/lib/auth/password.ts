import 'server-only';
import crypto from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const HEX_REGEX = /^[0-9a-f]+$/i;
const DIGITS_REGEX = /^\d+$/;

export function hashPassword(password: string): string {
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    throw new Error('Password must be between 1 and 128 characters');
  }

  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const derived = crypto
    .scryptSync(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
    .toString('hex');

  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    return false;
  }
  if (typeof storedHash !== 'string' || storedHash.length === 0) {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 6) {
    return false;
  }

  const [algorithm, nStr, rStr, pStr, saltHex, expectedHex] = parts;
  if (algorithm !== 'scrypt') {
    return false;
  }

  if (!DIGITS_REGEX.test(nStr) || !DIGITS_REGEX.test(rStr) || !DIGITS_REGEX.test(pStr)) {
    return false;
  }

  const N = Number.parseInt(nStr, 10);
  const r = Number.parseInt(rStr, 10);
  const p = Number.parseInt(pStr, 10);

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 65536 ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 8
  ) {
    return false;
  }

  if (
    saltHex.length !== SALT_BYTES * 2 ||
    !HEX_REGEX.test(saltHex) ||
    expectedHex.length !== KEY_LENGTH * 2 ||
    !HEX_REGEX.test(expectedHex)
  ) {
    return false;
  }

  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (expectedBuf.length !== KEY_LENGTH) {
      return false;
    }

    const derivedBuf = crypto.scryptSync(password, saltHex, KEY_LENGTH, { N, r, p });

    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}
