import {
  DEVICE_REFRESH_TOKEN_PREFIX,
  USER_CODE_ALPHABET,
  formatUserCode,
  generateDeviceCode,
  generateDeviceRefreshToken,
  generateUserCode,
  hashToken,
  normalizeUserCode,
} from './device-code.util';

describe('device code utils', () => {
  it('uses an alphabet without vowels or ambiguous characters', () => {
    expect(USER_CODE_ALPHABET).toBe('BCDFGHJKLMNPQRSTVWXZ');
    for (const ch of 'AEIOUY01') {
      expect(USER_CODE_ALPHABET).not.toContain(ch);
    }
  });

  it('generates 8-letter user codes from the alphabet, uniformly', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const code = generateUserCode();
      expect(code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
      for (const ch of code) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    expect(counts.size).toBe(20);
    // 16000 letters / 20 = 800 expected each; allow wide margin
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(600);
      expect(n).toBeLessThan(1000);
    }
  });

  it('formats as XXXX-XXXX', () => {
    expect(formatUserCode('WDJBMJHT')).toBe('WDJB-MJHT');
  });

  it.each([
    ['WDJB-MJHT', 'WDJBMJHT'],
    ['wdjb-mjht', 'WDJBMJHT'],
    ['  wdjb mjht ', 'WDJBMJHT'],
    ['WDJBMJHT', 'WDJBMJHT'],
  ])('normalizes %p', (input, expected) => {
    expect(normalizeUserCode(input)).toBe(expected);
  });

  it.each(['WDJB-MJH', 'WDJB-MJHTX', 'WDJA-MJHT', 'WDJB-MJH1', '', '--------'])(
    'rejects malformed user code %p',
    (input) => {
      expect(normalizeUserCode(input)).toBeNull();
    },
  );

  it('generates long random device codes and refresh tokens', () => {
    const a = generateDeviceCode();
    const b = generateDeviceCode();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43);
    const r = generateDeviceRefreshToken();
    expect(r.startsWith(DEVICE_REFRESH_TOKEN_PREFIX)).toBe(true);
    expect(r.length).toBeGreaterThanOrEqual(64);
  });

  it('hashes with sha256 hex', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
