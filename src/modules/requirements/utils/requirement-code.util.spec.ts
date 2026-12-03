import { RequirementType } from '../entities/requirement.entity';
import {
  inferRequirementType,
  isValidRequirementCode,
  nextRequirementCode,
  normalizeRequirementCode,
} from './requirement-code.util';

describe('requirement-code.util', () => {
  describe('normalizeRequirementCode', () => {
    it('trims and uppercases', () => {
      expect(normalizeRequirementCode('  rf-11 ')).toBe('RF-11');
    });
  });

  describe('isValidRequirementCode', () => {
    it.each(['RF-01', 'RNF-22', 'RF-FISCAL-03', 'SEC-1', 'RF-R01'])(
      'accepts %s',
      (code) => {
        expect(isValidRequirementCode(code)).toBe(true);
      },
    );

    it.each([
      '',
      'RF',
      'RF-',
      '-01',
      'RF 01',
      'RF--01',
      '1RF-01',
      'rf-01',
      'RF-01-',
      'RF_01',
      `RF-${'1'.repeat(28)}`,
    ])('rejects %p', (code) => {
      expect(isValidRequirementCode(code)).toBe(false);
    });

    it('accepts exactly 30 characters', () => {
      expect(isValidRequirementCode(`RF-${'1'.repeat(27)}`)).toBe(true);
    });
  });

  describe('nextRequirementCode', () => {
    it('starts at 01 for each type', () => {
      expect(nextRequirementCode(RequirementType.FUNCTIONAL, [])).toBe('RF-01');
      expect(nextRequirementCode(RequirementType.NON_FUNCTIONAL, [])).toBe(
        'RNF-01',
      );
    });

    it('continues after the highest number, ignoring gaps', () => {
      expect(
        nextRequirementCode(RequirementType.FUNCTIONAL, [
          'RF-01',
          'RF-07',
          'RF-03',
        ]),
      ).toBe('RF-08');
    });

    it('does not mix RF and RNF sequences', () => {
      expect(
        nextRequirementCode(RequirementType.FUNCTIONAL, ['RNF-40', 'RF-02']),
      ).toBe('RF-03');
      expect(
        nextRequirementCode(RequirementType.NON_FUNCTIONAL, [
          'RF-40',
          'RNF-02',
        ]),
      ).toBe('RNF-03');
    });

    it('ignores codes outside the PREFIX-number sequence', () => {
      expect(
        nextRequirementCode(RequirementType.FUNCTIONAL, [
          'RF-FISCAL-09',
          'RF-R50',
          'XRF-90',
          'RF-05',
        ]),
      ).toBe('RF-06');
    });

    it('reads existing codes case-insensitively', () => {
      expect(nextRequirementCode(RequirementType.FUNCTIONAL, ['rf-09'])).toBe(
        'RF-10',
      );
    });

    it('grows beyond two digits', () => {
      expect(nextRequirementCode(RequirementType.FUNCTIONAL, ['RF-99'])).toBe(
        'RF-100',
      );
    });
  });

  describe('inferRequirementType', () => {
    it('maps RF and RNF prefixes', () => {
      expect(inferRequirementType('RF-01')).toBe(RequirementType.FUNCTIONAL);
      expect(inferRequirementType('RNF-01')).toBe(
        RequirementType.NON_FUNCTIONAL,
      );
    });

    it('returns null for other prefixes', () => {
      expect(inferRequirementType('SEC-01')).toBeNull();
    });
  });
});
