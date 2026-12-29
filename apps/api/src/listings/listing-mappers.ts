import type {
  FurnishingStatus,
  ListingCategory,
  ListingStatus,
  MaintenanceFrequency,
  Prisma,
  PropertyType,
  UnitType,
  VerificationStatus,
} from '@prisma/client';
import { formatDateOnly } from '../common/date-only';
import type { StorageService } from '../storage';
import { LISTING_PHOTO_BUCKET, variantPath } from './photo-validation';
import type {
  LandlordCardDto,
  ListingPhotoDto,
  OwnerListingDto,
  PublicListingDto,
  RatingSummaryDto,
  RentableUnitDto,
  UnitAvailabilityDto,
} from './dto/listing-responses.dto';

export interface RatingSummary {
  avg: number;
  count: number;
}

export interface ListingPhotoLike {
  id: string;
  listingId: string;
  storagePath: string;
  displayOrder: number;
}

export interface RentableUnitLike {
  id: string;
  label: string;
  unitType: UnitType;
  monthlyRentOverridePaise: bigint | null;
  occupancyLimit: number | null;
  isActive: boolean;
}

export interface LandlordProfileLike {
  fullName: string;
  avatarUrl: string | null;
  verificationStatus: VerificationStatus;
  createdAt: Date;
}

export interface LandlordLike {
  id: string;
  profile: LandlordProfileLike | null;
}

export interface ListingLike {
  id: string;
  landlordId: string;
  title: string;
  description: string;
  propertyType: PropertyType;
  listingCategory: ListingCategory;
  addressLine: string;
  locality: string;
  landmark: string | null;
  city: string;
  district: string;
  state: string;
  postalCode: string;
  country: string;
  latitude: number;
  longitude: number;
  monthlyRentPaise: bigint;
  securityDepositPaise: bigint;
  maintenanceChargePaise: bigint;
  maintenanceFrequency: MaintenanceFrequency;
  currency: string;
  bedrooms: number | null;
  bathrooms: number | null;
  furnishingStatus: FurnishingStatus;
  floorNumber: number | null;
  totalFloors: number | null;
  areaSqft: number | null;
  amenities: string[];
  houseRules: string | null;
  tenantPreferences: Prisma.JsonValue | null;
  availableFrom: Date;
  minimumStayMonths: number | null;
  occupancyLimit: number;
  utilitiesIncluded: boolean;
  utilitiesNotes: string | null;
  status: ListingStatus;
  rejectionReason: string | null;
  requiresReview: boolean;
  viewCount: number;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListingRelations {
  photos: ListingPhotoLike[];
  units: RentableUnitLike[];
  landlord: LandlordLike;
}

export const LISTING_INCLUDE = {
  photos: { orderBy: { displayOrder: 'asc' } },
  units: { orderBy: [{ label: 'asc' }, { id: 'asc' }] },
  landlord: {
    select: {
      id: true,
      accountStatus: true,
      profile: { select: { fullName: true, avatarUrl: true, verificationStatus: true, createdAt: true } },
    },
  },
} satisfies Prisma.ListingInclude;

export type ListingWithRelations = Prisma.ListingGetPayload<{ include: typeof LISTING_INCLUDE }>;

export function defaultRatingSummary(): RatingSummary {
  return { avg: 0, count: 0 };
}

/** 3-decimal coordinate rounding for public payloads (~110 m precision). */
export function roundCoordinate(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export function roundDistanceKm(distanceMeters: number): number {
  return Math.round((distanceMeters / 1000) * 100) / 100;
}

export function effectiveRentPaise(
  listing: { monthlyRentPaise: bigint },
  unit: { monthlyRentOverridePaise: bigint | null },
): number {
  return Number(unit.monthlyRentOverridePaise ?? listing.monthlyRentPaise);
}

export function tenantPreferencesToJson(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  return null;
}

export function toListingPhotoDto(storage: StorageService, photo: ListingPhotoLike): ListingPhotoDto {
  const url = (variant: 'full' | 'medium' | 'thumb'): string =>
    storage.publicUrl(LISTING_PHOTO_BUCKET, variantPath(photo.storagePath, variant));
  return {
    id: photo.id,
    listing_id: photo.listingId,
    url: url('full'),
    thumb_url: url('thumb'),
    medium_url: url('medium'),
    display_order: photo.displayOrder,
  };
}

export function toRentableUnitDto(
  listing: { monthlyRentPaise: bigint },
  unit: RentableUnitLike,
): RentableUnitDto {
  return {
    id: unit.id,
    label: unit.label,
    unit_type: unit.unitType,
    monthly_rent_override_paise:
      unit.monthlyRentOverridePaise === null ? null : Number(unit.monthlyRentOverridePaise),
    effective_rent_paise: effectiveRentPaise(listing, unit),
    occupancy_limit: unit.occupancyLimit,
    is_active: unit.isActive,
  };
}

export function toLandlordCard(landlord: LandlordLike, fallbackJoinedAt: Date): LandlordCardDto {
  const profile = landlord.profile;
  return {
    id: landlord.id,
    full_name: profile?.fullName ?? 'Rentok landlord',
    avatar_url: profile?.avatarUrl ?? null,
    verification_status: profile?.verificationStatus ?? 'unverified',
    member_since: (profile?.createdAt ?? fallbackJoinedAt).toISOString(),
  };
}

function toRatingSummaryDto(summary: RatingSummary): RatingSummaryDto {
  return { avg: summary.avg, count: summary.count };
}

function publicFields(
  storage: StorageService,
  listing: ListingLike,
  relations: ListingRelations,
  ratingSummary: RatingSummary,
): PublicListingDto {
  const photos = [...relations.photos]
    .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id))
    .map((photo) => toListingPhotoDto(storage, photo));
  const units = relations.units
    .filter((unit) => unit.isActive)
    .map((unit) => toRentableUnitDto(listing, unit));
  return {
    id: listing.id,
    title: listing.title,
    description: listing.description,
    property_type: listing.propertyType,
    listing_category: listing.listingCategory,
    locality: listing.locality,
    landmark: listing.landmark,
    city: listing.city,
    district: listing.district,
    state: listing.state,
    postal_code: listing.postalCode,
    country: listing.country,
    approx_latitude: roundCoordinate(listing.latitude),
    approx_longitude: roundCoordinate(listing.longitude),
    monthly_rent_paise: Number(listing.monthlyRentPaise),
    security_deposit_paise: Number(listing.securityDepositPaise),
    maintenance_charge_paise: Number(listing.maintenanceChargePaise),
    maintenance_frequency: listing.maintenanceFrequency,
    currency: listing.currency,
    bedrooms: listing.bedrooms,
    bathrooms: listing.bathrooms,
    furnishing_status: listing.furnishingStatus,
    floor_number: listing.floorNumber,
    total_floors: listing.totalFloors,
    area_sqft: listing.areaSqft,
    amenities: listing.amenities,
    house_rules: listing.houseRules,
    tenant_preferences: tenantPreferencesToJson(listing.tenantPreferences),
    available_from: formatDateOnly(listing.availableFrom),
    minimum_stay_months: listing.minimumStayMonths,
    occupancy_limit: listing.occupancyLimit,
    utilities_included: listing.utilitiesIncluded,
    utilities_notes: listing.utilitiesNotes,
    status: listing.status,
    photos,
    units,
    rating_summary: toRatingSummaryDto(ratingSummary),
    landlord: toLandlordCard(relations.landlord, listing.createdAt),
    published_at: listing.publishedAt ? listing.publishedAt.toISOString() : null,
    created_at: listing.createdAt.toISOString(),
    updated_at: listing.updatedAt.toISOString(),
  };
}

/** Privacy-preserving public listing payload (no address_line, no exact coordinates). */
export function toPublicListingDto(
  storage: StorageService,
  listing: ListingLike,
  relations: ListingRelations,
  ratingSummary: RatingSummary = defaultRatingSummary(),
  distanceKm?: number,
): PublicListingDto {
  const dto = publicFields(storage, listing, relations, ratingSummary);
  return distanceKm === undefined ? dto : { ...dto, distance_km: distanceKm };
}

/** Full owner/admin payload: adds exact address, exact coordinates, moderation fields and counts. */
export function toOwnerListingDto(
  storage: StorageService,
  listing: ListingLike,
  relations: ListingRelations,
  ratingSummary: RatingSummary,
  counts: { views: number; favorites: number },
): OwnerListingDto {
  const dto = publicFields(storage, listing, relations, ratingSummary);
  return {
    ...dto,
    units: relations.units.map((unit) => toRentableUnitDto(listing, unit)),
    address_line: listing.addressLine,
    latitude: listing.latitude,
    longitude: listing.longitude,
    rejection_reason: listing.rejectionReason,
    requires_review: listing.requiresReview,
    views_count: counts.views,
    favorites_count: counts.favorites,
  };
}

export function toUnitAvailabilityDto(
  listing: { monthlyRentPaise: bigint },
  unit: RentableUnitLike,
  availability: { isAvailable: boolean; nextAvailableDate: string | null },
): UnitAvailabilityDto {
  return {
    unit_id: unit.id,
    label: unit.label,
    unit_type: unit.unitType,
    is_available: availability.isAvailable,
    next_available_date: availability.nextAvailableDate,
    effective_rent_paise: effectiveRentPaise(listing, unit),
  };
}

export function relationsFromListing(listing: ListingWithRelations): ListingRelations {
  return { photos: listing.photos, units: listing.units, landlord: listing.landlord };
}
