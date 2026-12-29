import { parseDateOnly } from './date-only';
import { AppException } from './http/app-exception';

/** Trims optional free text; blank input is stored as null. */
export function normalizeOptionalText(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Parses a `YYYY-MM-DD` field into a UTC-midnight Date, rejecting impossible calendar dates. */
export function parseRequiredDateOnly(value: string, field: string): Date {
  const parsed = parseDateOnly(value);
  if (parsed === null) {
    throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
      { field, code: 'invalid_date', issue: `${field} must be a valid calendar date in YYYY-MM-DD format` },
    ]);
  }
  return parsed;
}
