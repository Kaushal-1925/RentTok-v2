export const INDIA_E164_PATTERN = /^\+91[6-9]\d{9}$/;

/**
 * Normalizes common Indian mobile number inputs (spaces, dashes, +91 / 91 / 0 prefixes, or a bare
 * 10-digit number) into E.164 `+91XXXXXXXXXX`. Returns `undefined` when the number is invalid.
 */
export function normalizeIndiaPhone(raw: string): string | undefined {
  const compact = raw.replace(/[\s\-()]/g, '');
  let national: string | undefined;
  if (/^\+91[6-9]\d{9}$/.test(compact)) {
    national = compact.slice(3);
  } else if (/^91[6-9]\d{9}$/.test(compact)) {
    national = compact.slice(2);
  } else if (/^0[6-9]\d{9}$/.test(compact)) {
    national = compact.slice(1);
  } else if (/^[6-9]\d{9}$/.test(compact)) {
    national = compact;
  }
  if (!national) {
    return undefined;
  }
  const e164 = `+91${national}`;
  return INDIA_E164_PATTERN.test(e164) ? e164 : undefined;
}

/** GoTrue stores phone numbers as digits without the leading `+` (e.g. `919812345678`). */
export function toGotruePhone(e164: string): string {
  return e164.replace(/^\+/, '');
}

/** Converts a GoTrue phone claim (`919812345678`) back into E.164 (`+919812345678`). */
export function fromGotruePhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null;
  }
  const compact = raw.trim().replace(/^\+/, '');
  const e164 = `+${compact}`;
  return INDIA_E164_PATTERN.test(e164) ? e164 : null;
}
