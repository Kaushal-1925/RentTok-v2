const DAY_MS = 86_400_000;
const DAYS_PER_MONTH = 30.44;

/** Public reviewer card name: first name plus the last name's initial (never the full name). */
export function reviewerDisplayName(fullName: string | null | undefined): string {
  const parts = (fullName ?? '').trim().split(/\s+/).filter((part) => part.length > 0);
  const first = parts[0];
  if (first === undefined) {
    return 'Rentok user';
  }
  const last = parts[parts.length - 1];
  if (parts.length === 1 || last === undefined) {
    return first;
  }
  return `${first} ${last.charAt(0).toUpperCase()}.`;
}

/** Completed tenancy duration in months, rounded from calendar days and always at least one. */
export function tenancyDurationMonths(start: Date, end: Date | null, now: Date = new Date()): number {
  const effectiveEnd = end ?? now;
  const days = Math.max(0, (effectiveEnd.getTime() - start.getTime()) / DAY_MS);
  return Math.max(1, Math.round(days / DAYS_PER_MONTH));
}
