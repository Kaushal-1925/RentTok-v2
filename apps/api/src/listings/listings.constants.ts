import {
  FurnishingStatus,
  ListingCategory,
  ListingStatus,
  MaintenanceFrequency,
  PropertyType,
  UnitType,
} from '@prisma/client';

export const PROPERTY_TYPES = Object.values(PropertyType);
export const LISTING_CATEGORIES = Object.values(ListingCategory);
export const MAINTENANCE_FREQUENCIES = Object.values(MaintenanceFrequency);
export const FURNISHING_STATUSES = Object.values(FurnishingStatus);
export const UNIT_TYPES = Object.values(UnitType);
export const LISTING_STATUSES = Object.values(ListingStatus);

export const TENANT_TYPES = ['family', 'bachelor', 'student', 'working_professional', 'any'] as const;
export type TenantType = (typeof TENANT_TYPES)[number];

export const AMENITIES = [
  'wifi',
  'air_conditioning',
  'power_backup',
  'water_supply_24x7',
  'lift',
  'covered_parking',
  'two_wheeler_parking',
  'gated_society',
  'security_guard',
  'cctv',
  'gym',
  'swimming_pool',
  'clubhouse',
  'park',
  'balcony',
  'washing_machine',
  'fridge',
  'modular_kitchen',
  'geyser',
  'meals',
  'laundry',
  'housekeeping',
  'pet_friendly',
] as const;
export type Amenity = (typeof AMENITIES)[number];

/** Edits to these fields on a live listing send it back to moderation. */
export const COMMERCIAL_FIELD_KEYS = [
  'property_type',
  'listing_category',
  'address_line',
  'locality',
  'landmark',
  'city',
  'district',
  'state',
  'postal_code',
  'latitude',
  'longitude',
  'monthly_rent_paise',
  'security_deposit_paise',
  'maintenance_charge_paise',
  'maintenance_frequency',
] as const;

/** Statuses in which an owner may still edit or attach photos. */
export const EDITABLE_LISTING_STATUSES: readonly ListingStatus[] = [
  'draft',
  'pending_review',
  'active',
  'paused',
  'rejected',
];

/** Statuses in which photos may be uploaded or removed (archived/rented are frozen). */
export const PHOTO_MUTABLE_STATUSES: readonly ListingStatus[] = EDITABLE_LISTING_STATUSES;

/** Statuses that block DELETE with 409 (use status transitions / archive first). */
export const UNDELETABLE_LISTING_STATUSES: readonly ListingStatus[] = ['active', 'pending_review', 'paused'];

export const SEARCH_RATE_LIMIT = process.env.NODE_ENV === 'test' ? 10_000 : 60;
export const PHOTO_UPLOAD_RATE_LIMIT = process.env.NODE_ENV === 'test' ? 10_000 : 20;
export const RATE_LIMIT_WINDOW_MS = 60_000;
