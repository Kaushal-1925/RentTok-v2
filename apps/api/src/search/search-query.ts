import type { FurnishingStatus, PropertyType } from '@prisma/client';
import { parseDateOnly } from '../common/date-only';
import { AppException, type ErrorDetail } from '../common/http';
import type { TenantType } from '../listings/listings.constants';
import type { SearchListingsQueryDto } from './search-query.dto';

export const SEARCH_SORTS = ['relevance', 'newest', 'price_asc', 'price_desc', 'distance'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

export interface SearchCoordinates {
  latitude: number;
  longitude: number;
  radiusKm: number;
}

export interface NormalizedSearchQuery {
  q?: string;
  city?: string;
  locality?: string;
  postalCode?: string;
  coordinates?: SearchCoordinates;
  minRentPaise?: number;
  maxRentPaise?: number;
  propertyTypes: PropertyType[];
  bedrooms: number[];
  furnishing: FurnishingStatus[];
  amenities: string[];
  availableFrom?: string;
  tenantType?: TenantType;
  sort: SearchSort;
  limit: number;
}

/** Escapes LIKE wildcards so user input is matched literally inside `%...%`. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function unique<T>(values: T[] | undefined): T[] {
  return values === undefined ? [] : [...new Set(values)];
}

/**
 * Cross-field validation + defaults for listing search. Throws a 400 VALIDATION_ERROR listing
 * every invalid combination (coordinates all-or-none, rent range, sort prerequisites, dates).
 */
export function normalizeSearchQuery(query: SearchListingsQueryDto): NormalizedSearchQuery {
  const errors: ErrorDetail[] = [];
  const { latitude, longitude, radius_km: radiusKm } = query;
  const hasBothCoords = latitude !== undefined && longitude !== undefined;

  if ((latitude === undefined) !== (longitude === undefined)) {
    errors.push({
      field: latitude === undefined ? 'latitude' : 'longitude',
      code: 'coords_incomplete',
      issue: 'latitude and longitude must be provided together',
    });
  }
  if (radiusKm !== undefined && !hasBothCoords) {
    errors.push({
      field: 'radius_km',
      code: 'coords_required',
      issue: 'radius_km requires latitude and longitude',
    });
  }
  if (hasBothCoords && radiusKm === undefined) {
    errors.push({
      field: 'radius_km',
      code: 'radius_required',
      issue: 'radius_km is required when latitude and longitude are provided',
    });
  }
  if (
    query.min_rent_paise !== undefined &&
    query.max_rent_paise !== undefined &&
    query.min_rent_paise > query.max_rent_paise
  ) {
    errors.push({
      field: 'min_rent_paise',
      code: 'range_invalid',
      issue: 'min_rent_paise must not exceed max_rent_paise',
    });
  }
  if (query.available_from !== undefined && parseDateOnly(query.available_from) === null) {
    errors.push({
      field: 'available_from',
      code: 'isDateString',
      issue: 'available_from must be a valid date in YYYY-MM-DD format',
    });
  }

  const sort: SearchSort = query.sort ?? (query.q !== undefined ? 'relevance' : 'newest');
  if (sort === 'relevance' && query.q === undefined) {
    errors.push({
      field: 'sort',
      code: 'q_required',
      issue: "sort=relevance requires the 'q' search term",
    });
  }
  if (sort === 'distance' && !hasBothCoords) {
    errors.push({
      field: 'sort',
      code: 'coords_required',
      issue: 'sort=distance requires latitude, longitude and radius_km',
    });
  }

  if (errors.length > 0) {
    throw AppException.badRequest('Invalid search filters', 'VALIDATION_ERROR', errors);
  }

  const coordinates: SearchCoordinates | undefined =
    latitude !== undefined && longitude !== undefined && radiusKm !== undefined
      ? { latitude, longitude, radiusKm }
      : undefined;

  return {
    ...(query.q !== undefined ? { q: query.q } : {}),
    ...(query.city !== undefined ? { city: query.city } : {}),
    ...(query.locality !== undefined ? { locality: query.locality } : {}),
    ...(query.postal_code !== undefined ? { postalCode: query.postal_code } : {}),
    ...(coordinates !== undefined ? { coordinates } : {}),
    ...(query.min_rent_paise !== undefined ? { minRentPaise: query.min_rent_paise } : {}),
    ...(query.max_rent_paise !== undefined ? { maxRentPaise: query.max_rent_paise } : {}),
    propertyTypes: unique(query.property_type) as PropertyType[],
    bedrooms: unique(query.bedrooms),
    furnishing: unique(query.furnishing) as FurnishingStatus[],
    amenities: unique(query.amenities),
    ...(query.available_from !== undefined ? { availableFrom: query.available_from } : {}),
    ...(query.tenant_type !== undefined ? { tenantType: query.tenant_type } : {}),
    sort,
    limit: query.limit ?? 20,
  };
}
