import { tenancyDurationMonths, reviewerDisplayName } from './review-mappers';

describe('review mappers', () => {
  it('shortens reviewer names to first name plus last initial', () => {
    expect(reviewerDisplayName('Aarav Sharma')).toBe('Aarav S.');
    expect(reviewerDisplayName('Priya')).toBe('Priya');
    expect(reviewerDisplayName('  Rohan   Kumar  Singh ')).toBe('Rohan S.');
    expect(reviewerDisplayName('')).toBe('Rentok user');
    expect(reviewerDisplayName(null)).toBe('Rentok user');
  });

  it('computes rounded tenancy duration months with a minimum of one', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    expect(tenancyDurationMonths(start, new Date('2026-12-31T00:00:00.000Z'))).toBe(12);
    expect(tenancyDurationMonths(start, new Date('2026-11-30T00:00:00.000Z'))).toBe(11);
    expect(tenancyDurationMonths(start, new Date('2026-01-01T00:00:00.000Z'))).toBe(1);
    expect(tenancyDurationMonths(start, new Date('2026-01-05T00:00:00.000Z'))).toBe(1);
    expect(tenancyDurationMonths(start, null, new Date('2026-01-31T00:00:00.000Z'))).toBe(1);
    expect(tenancyDurationMonths(start, null, new Date('2026-04-01T00:00:00.000Z'))).toBe(3);
  });
});
