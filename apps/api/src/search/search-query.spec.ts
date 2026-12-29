import { AppException } from '../common/http';
import { escapeLikePattern, normalizeSearchQuery } from './search-query';

function expectBadRequest(run: () => unknown): AppException {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppException);
    const exception = error as AppException;
    expect(exception.status).toBe(400);
    expect(exception.code).toBe('VALIDATION_ERROR');
    return exception;
  }
  throw new Error('Expected normalizeSearchQuery to throw');
}

describe('normalizeSearchQuery', () => {
  it('defaults to newest-first with limit 20', () => {
    const normalized = normalizeSearchQuery({});
    expect(normalized.sort).toBe('newest');
    expect(normalized.limit).toBe(20);
    expect(normalized.coordinates).toBeUndefined();
    expect(normalized.propertyTypes).toEqual([]);
  });

  it('defaults to relevance when a query term is present', () => {
    expect(normalizeSearchQuery({ q: '2bhk indiranagar' }).sort).toBe('relevance');
  });

  it('dedupes repeatable filters and builds coordinates only when complete', () => {
    const normalized = normalizeSearchQuery({
      property_type: ['flat', 'flat', 'pg'],
      bedrooms: [2, 2, 0],
      amenities: ['wifi', 'wifi'],
      latitude: 12.97,
      longitude: 77.64,
      radius_km: 5,
    });
    expect(normalized.propertyTypes).toEqual(['flat', 'pg']);
    expect(normalized.bedrooms).toEqual([2, 0]);
    expect(normalized.amenities).toEqual(['wifi']);
    expect(normalized.coordinates).toEqual({ latitude: 12.97, longitude: 77.64, radiusKm: 5 });
  });

  it('rejects partial coordinate combinations', () => {
    expect(expectBadRequest(() => normalizeSearchQuery({ latitude: 12.97 })).details?.[0]?.field).toBe('longitude');
    expect(expectBadRequest(() => normalizeSearchQuery({ latitude: 12.97, longitude: 77.64 })).details?.[0]?.field).toBe(
      'radius_km',
    );
    expect(expectBadRequest(() => normalizeSearchQuery({ radius_km: 5 })).details?.[0]?.field).toBe('radius_km');
  });

  it('rejects inverted rent ranges and impossible dates', () => {
    expect(
      expectBadRequest(() => normalizeSearchQuery({ min_rent_paise: 200, max_rent_paise: 100 })).details?.[0]?.field,
    ).toBe('min_rent_paise');
    expect(
      expectBadRequest(() => normalizeSearchQuery({ available_from: '2026-02-31' })).details?.[0]?.field,
    ).toBe('available_from');
  });

  it('requires q for relevance and coordinates for distance sorting', () => {
    expect(expectBadRequest(() => normalizeSearchQuery({ sort: 'relevance' })).details?.[0]?.field).toBe('sort');
    expect(expectBadRequest(() => normalizeSearchQuery({ sort: 'distance' })).details?.[0]?.field).toBe('sort');
    expect(
      normalizeSearchQuery({ sort: 'distance', latitude: 12.97, longitude: 77.64, radius_km: 10 }).sort,
    ).toBe('distance');
  });
});

describe('escapeLikePattern', () => {
  it('escapes LIKE wildcards and escape characters', () => {
    expect(escapeLikePattern('100%_match\\')).toBe('100\\%\\_match\\\\');
  });
});
