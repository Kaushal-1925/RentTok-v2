import { addDays, addMonthsUtc, formatDateOnly, leaseEndDate, parseDateOnly, startOfUtcDay } from './date-only';

describe('date-only helpers', () => {
  it('parses valid calendar dates and rejects impossible ones', () => {
    expect(formatDateOnly(parseDateOnly('2026-02-28') ?? new Date())).toBe('2026-02-28');
    expect(parseDateOnly('2026-02-31')).toBeNull();
    expect(parseDateOnly('28-02-2026')).toBeNull();
  });

  it('adds calendar months across year boundaries', () => {
    expect(formatDateOnly(addMonthsUtc(parseDateOnly('2026-01-01') ?? new Date(), 11))).toBe('2026-12-01');
    expect(formatDateOnly(addMonthsUtc(parseDateOnly('2026-12-15') ?? new Date(), 1))).toBe('2027-01-15');
    expect(formatDateOnly(addMonthsUtc(parseDateOnly('2026-12-15') ?? new Date(), 12))).toBe('2027-12-15');
  });

  it('clamps to the last day of shorter months and handles leap years', () => {
    expect(formatDateOnly(addMonthsUtc(parseDateOnly('2026-01-31') ?? new Date(), 1))).toBe('2026-02-28');
    expect(formatDateOnly(addMonthsUtc(parseDateOnly('2028-01-31') ?? new Date(), 1))).toBe('2028-02-29');
    expect(formatDateOnly(addMonthsUtc(parseDateOnly('2026-03-31') ?? new Date(), 1))).toBe('2026-04-30');
  });

  it('computes inclusive lease end dates as start + duration - 1 day', () => {
    expect(formatDateOnly(leaseEndDate(parseDateOnly('2026-03-01') ?? new Date(), 1))).toBe('2026-03-31');
    expect(formatDateOnly(leaseEndDate(parseDateOnly('2026-03-01') ?? new Date(), 11))).toBe('2027-01-31');
    expect(formatDateOnly(leaseEndDate(parseDateOnly('2026-01-01') ?? new Date(), 12))).toBe('2026-12-31');
    expect(formatDateOnly(leaseEndDate(parseDateOnly('2026-01-31') ?? new Date(), 1))).toBe('2026-02-27');
  });

  it('normalizes timestamps to UTC midnight', () => {
    const instant = new Date('2026-07-04T18:45:12.000Z');
    expect(formatDateOnly(startOfUtcDay(instant))).toBe('2026-07-04');
    expect(formatDateOnly(addDays(startOfUtcDay(instant), -5))).toBe('2026-06-29');
  });
});
