import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { FurnishingStatus, ListingCategory, MaintenanceFrequency, PropertyType, UnitType } from '@prisma/client';
import {
  AMENITIES,
  FURNISHING_STATUSES,
  LISTING_CATEGORIES,
  MAINTENANCE_FREQUENCIES,
  PROPERTY_TYPES,
  TENANT_TYPES,
  UNIT_TYPES,
  type TenantType,
} from '../listings.constants';
import { LISTING_STATUS_ACTIONS, type ListingStatusAction } from '../listing-state';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const MAX_PAISE = 1_000_000_000_000;

export class TenantPreferencesDto {
  @ApiPropertyOptional({ enum: TENANT_TYPES, isArray: true, description: 'Matches tenant_type search requests' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(TENANT_TYPES, { each: true })
  preferred_tenant_types?: TenantType[];

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class RentableUnitInputDto {
  @ApiProperty({ minLength: 1, maxLength: 80 })
  @Transform(trimString)
  @IsString()
  @Length(1, 80)
  label: string;

  @ApiProperty({ enum: UNIT_TYPES })
  @IsIn(UNIT_TYPES)
  unit_type: UnitType;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  monthly_rent_override_paise?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  occupancy_limit?: number;
}

export class CreateListingDto {
  @ApiProperty({ minLength: 5, maxLength: 160 })
  @Transform(trimString)
  @IsString()
  @Length(5, 160)
  title: string;

  @ApiProperty({ minLength: 20, maxLength: 5000 })
  @Transform(trimString)
  @IsString()
  @Length(20, 5000)
  description: string;

  @ApiProperty({ enum: PROPERTY_TYPES })
  @IsIn(PROPERTY_TYPES)
  property_type: PropertyType;

  @ApiProperty({ enum: LISTING_CATEGORIES })
  @IsIn(LISTING_CATEGORIES)
  listing_category: ListingCategory;

  @ApiProperty({ minLength: 5, maxLength: 240 })
  @Transform(trimString)
  @IsString()
  @Length(5, 240)
  address_line: string;

  @ApiProperty({ minLength: 2, maxLength: 120 })
  @Transform(trimString)
  @IsString()
  @Length(2, 120)
  locality: string;

  @ApiPropertyOptional({ minLength: 2, maxLength: 160 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(2, 160)
  landmark?: string;

  @ApiProperty({ minLength: 2, maxLength: 120 })
  @Transform(trimString)
  @IsString()
  @Length(2, 120)
  city: string;

  @ApiProperty({ minLength: 2, maxLength: 120 })
  @Transform(trimString)
  @IsString()
  @Length(2, 120)
  district: string;

  @ApiProperty({ minLength: 2, maxLength: 120 })
  @Transform(trimString)
  @IsString()
  @Length(2, 120)
  state: string;

  @ApiProperty({ pattern: '^[1-9][0-9]{5}$', example: '560001' })
  @Matches(/^[1-9][0-9]{5}$/, { message: 'postal_code must be a 6-digit Indian PIN code' })
  postal_code: string;

  @ApiProperty({ minimum: -90, maximum: 90 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude: number;

  @ApiProperty({ minimum: -180, maximum: 180 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude: number;

  @ApiProperty({ minimum: 0, maximum: MAX_PAISE, description: 'Monthly rent in paise' })
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  monthly_rent_paise: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  security_deposit_paise?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  maintenance_charge_paise?: number;

  @ApiPropertyOptional({ enum: MAINTENANCE_FREQUENCIES, default: 'none' })
  @IsOptional()
  @IsIn(MAINTENANCE_FREQUENCIES)
  maintenance_frequency?: MaintenanceFrequency;

  @ApiPropertyOptional({ minimum: 0, maximum: 30 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  bedrooms?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 30 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  bathrooms?: number;

  @ApiProperty({ enum: FURNISHING_STATUSES })
  @IsIn(FURNISHING_STATUSES)
  furnishing_status: FurnishingStatus;

  @ApiPropertyOptional({ minimum: -5, maximum: 200 })
  @IsOptional()
  @IsInt()
  @Min(-5)
  @Max(200)
  floor_number?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 200 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(200)
  total_floors?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 1_000_000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  area_sqft?: number;

  @ApiPropertyOptional({ enum: AMENITIES, isArray: true, maxItems: 30 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsIn(AMENITIES, { each: true })
  amenities?: string[];

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(2000)
  house_rules?: string;

  @ApiPropertyOptional({ type: TenantPreferencesDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => TenantPreferencesDto)
  tenant_preferences?: TenantPreferencesDto | null;

  @ApiProperty({ type: String, format: 'date', example: '2026-03-01', description: 'First date the property can be occupied' })
  @Transform(trimString)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'available_from must be a date in YYYY-MM-DD format' })
  available_from: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 60 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  minimum_stay_months?: number;

  @ApiProperty({ minimum: 1, maximum: 20 })
  @IsInt()
  @Min(1)
  @Max(20)
  occupancy_limit: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  utilities_included?: boolean;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  utilities_notes?: string;

  @ApiPropertyOptional({
    type: [RentableUnitInputDto],
    description: 'Omit to auto-create a single "Default" unit (room for shared_space, entire_place otherwise)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RentableUnitInputDto)
  units?: RentableUnitInputDto[];
}

export class UpdateListingDto extends PartialType(OmitType(CreateListingDto, ['units'] as const)) {}

export class StatusActionDto {
  @ApiProperty({ enum: LISTING_STATUS_ACTIONS })
  @IsIn(LISTING_STATUS_ACTIONS)
  action: ListingStatusAction;

  @ApiPropertyOptional({ maxLength: 500, description: 'Required for reject; recorded in the audit log' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UploadPhotoDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 14, description: 'Explicit display position; appended when omitted' })
  @IsOptional()
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  )
  @IsInt()
  @Min(0)
  @Max(14)
  display_order?: number;
}
