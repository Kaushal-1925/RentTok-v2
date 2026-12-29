const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Parses a `YYYY-MM-DD` string into a UTC-midnight Date, or null when invalid (e.g. 2026-02-31). */
export function parseDateOnly(value: string): Date | null {
  if (!DATE_ONLY_PATTERN.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString().slice(0, 10) === value ? date : null;
}

export function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Adds calendar months in UTC, clamping to the last day of the target month (Jan 31 + 1 -> Feb 28/29). */
export function addMonthsUtc(date: Date, months: number): Date {
  const zeroBasedMonth = date.getUTCMonth() + months;
  const targetYear = date.getUTCFullYear() + Math.floor(zeroBasedMonth / 12);
  const targetMonth = ((zeroBasedMonth % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(date.getUTCDate(), lastDayOfTargetMonth);
  return new Date(Date.UTC(targetYear, targetMonth, targetDay));
}

/** Inclusive lease end date: `start_date + duration_months - 1 day`. */
export function leaseEndDate(start: Date, durationMonths: number): Date {
  return addDays(addMonthsUtc(start, durationMonths), -1);
}
