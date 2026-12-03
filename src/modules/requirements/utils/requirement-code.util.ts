import { RequirementType } from '../entities/requirement.entity';

/** Max length of the `requirements.code` column. */
export const REQUIREMENT_CODE_MAX_LENGTH = 30;

/**
 * Valid code: a letter-led prefix and one or more dash-separated segments.
 * Examples: RF-11, RNF-22, RF-FISCAL-03.
 */
export const REQUIREMENT_CODE_PATTERN = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/;

export const REQUIREMENT_CODE_PREFIX: Record<RequirementType, string> = {
  [RequirementType.FUNCTIONAL]: 'RF',
  [RequirementType.NON_FUNCTIONAL]: 'RNF',
};

/** Trim and uppercase a user-provided code. */
export function normalizeRequirementCode(code: string): string {
  return code.trim().toUpperCase();
}

export function isValidRequirementCode(code: string): boolean {
  return (
    code.length > 0 &&
    code.length <= REQUIREMENT_CODE_MAX_LENGTH &&
    REQUIREMENT_CODE_PATTERN.test(code)
  );
}

/**
 * Next sequential code for a type, given every code already used in the
 * project (deleted ones included, so codes are never silently reused).
 * Only codes shaped exactly `PREFIX-<digits>` take part in the sequence.
 */
export function nextRequirementCode(
  type: RequirementType,
  existingCodes: readonly string[],
): string {
  const prefix = REQUIREMENT_CODE_PREFIX[type];
  const sequencePattern = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  for (const code of existingCodes) {
    const match = sequencePattern.exec(code.toUpperCase());
    if (match) {
      max = Math.max(max, Number.parseInt(match[1], 10));
    }
  }
  return `${prefix}-${String(max + 1).padStart(2, '0')}`;
}

/** Type implied by a code prefix, or null when the prefix is not RF/RNF. */
export function inferRequirementType(code: string): RequirementType | null {
  const prefix = code.split('-')[0];
  if (prefix === 'RF') return RequirementType.FUNCTIONAL;
  if (prefix === 'RNF') return RequirementType.NON_FUNCTIONAL;
  return null;
}
