import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  FurnishingStatus,
  ListingCategory,
  ListingStatus,
  MaintenanceFrequency,
  PropertyType,
  UnitType,
  VerificationStatus,
} from '@prisma/client';
import {
  FURNISHING_STATUSES,
  LISTING_CATEGORIES,
  LISTING_STATUSES,
  MAINTENANCE_FREQUENCIES,
  PROPERTY_TYPES,
  UNIT_TYPES,
} from '../listings.constants';

export class ListingPhotoDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  listing_id: string;

  @ApiProperty({ description: 'Full-size WebP (max 1600px)' })
  url: string;

  @ApiProperty({ description: 'Thumbnail WebP (max 400px)' })
  thumb_url: string;

  @ApiProperty({ description: 'Medium WebP (max 800px)' })
  medium_url: string;

  @ApiProperty()
  display_order: number;
}

export class LandlordCardDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  full_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;

  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verification_status: VerificationStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  member_since: string;
}

export class RatingSummaryDto {
  @ApiProperty({ description: 'Average rating rounded to 2 decimals (0 when count is 0)' })
  avg: number;

  @ApiProperty()
  count: number;
}

export class RentableUnitDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  label: string;

  @ApiProperty({ enum: UNIT_TYPES })
  unit_type: UnitType;

  @ApiProperty({ nullable: true, type: Number, description: 'Unit-specific rent override in paise' })
  monthly_rent_override_paise: number | null;

  @ApiProperty({ description: 'Rent actually charged for this unit in paise (override or listing rent)' })
  effective_rent_paise: number;

  @ApiProperty({ nullable: true, type: Number })
  occupancy_limit: number | null;

  @ApiProperty()
  is_active: boolean;
}

export class PublicListingDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ enum: PROPERTY_TYPES })
  property_type: PropertyType;

  @ApiProperty({ enum: LISTING_CATEGORIES })
  listing_category: ListingCategory;

  @ApiProperty()
  locality: string;

  @ApiProperty({ nullable: true, type: String })
  landmark: string | null;

  @ApiProperty()
  city: string;

  @ApiProperty()
  district: string;

  @ApiProperty()
  state: string;

  @ApiProperty()
  postal_code: string;

  @ApiProperty()
  country: string;

  @ApiProperty({ description: 'Latitude rounded to 3 decimals (privacy-preserving)' })
  approx_latitude: number;

  @ApiProperty({ description: 'Longitude rounded to 3 decimals (privacy-preserving)' })
  approx_longitude: number;

  @ApiProperty()
  monthly_rent_paise: number;

  @ApiProperty()
  security_deposit_paise: number;

  @ApiProperty()
  maintenance_charge_paise: number;

  @ApiProperty({ enum: MAINTENANCE_FREQUENCIES })
  maintenance_frequency: MaintenanceFrequency;

  @ApiProperty()
  currency: string;

  @ApiProperty({ nullable: true, type: Number })
  bedrooms: number | null;

  @ApiProperty({ nullable: true, type: Number })
  bathrooms: number | null;

  @ApiProperty({ enum: FURNISHING_STATUSES })
  furnishing_status: FurnishingStatus;

  @ApiProperty({ nullable: true, type: Number })
  floor_number: number | null;

  @ApiProperty({ nullable: true, type: Number })
  total_floors: number | null;

  @ApiProperty({ nullable: true, type: Number })
  area_sqft: number | null;

  @ApiProperty({ type: [String] })
  amenities: string[];

  @ApiProperty({ nullable: true, type: String })
  house_rules: string | null;

  @ApiProperty({ type: Object, nullable: true })
  tenant_preferences: Record<string, unknown> | null;

  @ApiProperty({ type: String, format: 'date' })
  available_from: string;

  @ApiProperty({ nullable: true, type: Number })
  minimum_stay_months: number | null;

  @ApiProperty()
  occupancy_limit: number;

  @ApiProperty()
  utilities_included: boolean;

  @ApiProperty({ nullable: true, type: String })
  utilities_notes: string | null;

  @ApiProperty({ enum: LISTING_STATUSES })
  status: ListingStatus;

  @ApiProperty({ type: [ListingPhotoDto] })
  photos: ListingPhotoDto[];

  @ApiProperty({ type: [RentableUnitDto] })
  units: RentableUnitDto[];

  @ApiProperty({ type: RatingSummaryDto })
  rating_summary: RatingSummaryDto;

  @ApiProperty({ type: LandlordCardDto })
  landlord: LandlordCardDto;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  published_at: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;

  @ApiPropertyOptional({ description: 'Great-circle-ish distance from the search point, when coordinates were supplied' })
  distance_km?: number;
}

export class OwnerListingDto extends PublicListingDto {
  @ApiProperty({ description: 'Exact street address — only ever returned to the owner or an admin' })
  address_line: string;

  @ApiProperty({ description: 'Exact latitude — only ever returned to the owner or an admin' })
  latitude: number;

  @ApiProperty({ description: 'Exact longitude — only ever returned to the owner or an admin' })
  longitude: number;

  @ApiProperty({ nullable: true, type: String })
  rejection_reason: string | null;

  @ApiProperty({ description: 'True when a commercial edit on a paused listing needs re-approval' })
  requires_review: boolean;

  @ApiProperty()
  views_count: number;

  @ApiProperty()
  favorites_count: number;
}

export class UnitAvailabilityDto {
  @ApiProperty({ format: 'uuid' })
  unit_id: string;

  @ApiProperty()
  label: string;

  @ApiProperty({ enum: UNIT_TYPES })
  unit_type: UnitType;

  @ApiProperty()
  is_available: boolean;

  @ApiProperty({ type: String, format: 'date', nullable: true, description: 'First available date when locked' })
  next_available_date: string | null;

  @ApiProperty()
  effective_rent_paise: number;
}

export class AvailabilityDto {
  @ApiProperty({ format: 'uuid' })
  listing_id: string;

  @ApiProperty({ enum: LISTING_STATUSES })
  status: ListingStatus;

  @ApiProperty({ type: String, format: 'date' })
  available_from: string;

  @ApiProperty({ type: [UnitAvailabilityDto] })
  units: UnitAvailabilityDto[];
}
