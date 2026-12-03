import { createHash, randomBytes, randomInt } from 'crypto';

/**
 * RFC 8628 §6.1 recommended charset: consonants only, so codes are easy to
 * read and type and never spell words; no 0/O or 1/I confusion.
 */
export const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export const USER_CODE_LENGTH = 8;
export const DEVICE_REFRESH_TOKEN_PREFIX = 'thd_';

const USER_CODE_PATTERN = new RegExp(
  `^[${USER_CODE_ALPHABET}]{${USER_CODE_LENGTH}}$`,
);

/** Uniformly random user code (no modulo bias: randomInt is unbiased). */
export function generateUserCode(): string {
  let code = '';
  for (let i = 0; i < USER_CODE_LENGTH; i++) {
    code += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  }
  return code;
}

export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Accepts any case, spaces and dashes; null when it cannot be a user code. */
export function normalizeUserCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  return USER_CODE_PATTERN.test(code) ? code : null;
}

/** 256-bit secret the device polls with; only its hash is stored. */
export function generateDeviceCode(): string {
  return randomBytes(32).toString('base64url');
}

export function generateDeviceRefreshToken(): string {
  return DEVICE_REFRESH_TOKEN_PREFIX + randomBytes(48).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
