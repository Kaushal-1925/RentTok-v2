import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination/pagination-query.dto';
import {
  AMENITIES,
  FURNISHING_STATUSES,
  PROPERTY_TYPES,
  TENANT_TYPES,
  type TenantType,
} from '../listings/listings.constants';
import { SEARCH_SORTS, type SearchSort } from './search-query';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

function csvArray(value: unknown): unknown {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items
      .flatMap((item) => (typeof item === 'string' ? item.split(',') : [item]))
      .map((item) => (typeof item === 'string' ? item.trim() : item))
      .filter((item) => item !== '');
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }
  return value;
}

const toCsvArray = ({ value }: TransformFnParams): unknown => csvArray(value);

const toNumberArray = ({ value }: TransformFnParams): unknown => {
  const items = csvArray(value);
  if (!Array.isArray(items)) {
    return items;
  }
  const values: unknown[] = items;
  return values.map((item) => (typeof item === 'string' && item.trim() !== '' ? Number(item) : item));
};

const toLowerString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const toOptionalNumber = ({ value }: TransformFnParams): unknown => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return typeof value === 'string' ? Number(value) : value;
};

export class SearchListingsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ maxLength: 120, description: 'Full-text query (websearch syntax, simple config)' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Exact city match (case-insensitive)' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  city?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Locality substring / trigram match' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  locality?: string;

  @ApiPropertyOptional({ pattern: '^[1-9][0-9]{5}$' })
  @IsOptional()
  @Transform(trimString)
  @Matches(/^[1-9][0-9]{5}$/, { message: 'postal_code must be a 6-digit Indian PIN code' })
  postal_code?: string;

  @ApiPropertyOptional({ minimum: -90, maximum: 90, description: 'Requires longitude and radius_km' })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({ minimum: -180, maximum: 180, description: 'Requires latitude and radius_km' })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, description: 'Requires latitude and longitude' })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(1)
  @Max(50)
  radius_km?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1_000_000_000_000 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000_000)
  min_rent_paise?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1_000_000_000_000 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000_000)
  max_rent_paise?: number;

  @ApiPropertyOptional({ enum: PROPERTY_TYPES, isArray: true, description: 'CSV or repeated param' })
  @IsOptional()
  @Transform(toCsvArray)
  @IsArray()
  @ArrayMaxSize(7)
  @IsIn(PROPERTY_TYPES, { each: true })
  property_type?: string[];

  @ApiPropertyOptional({ type: [Number], description: 'CSV or repeated param; 0 matches studio listings' })
  @IsOptional()
  @Transform(toNumberArray)
  @IsArray()
  @ArrayMaxSize(30)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(20, { each: true })
  bedrooms?: number[];

  @ApiPropertyOptional({ enum: FURNISHING_STATUSES, isArray: true })
  @IsOptional()
  @Transform(toCsvArray)
  @IsArray()
  @ArrayMaxSize(3)
  @IsIn(FURNISHING_STATUSES, { each: true })
  furnishing?: string[];

  @ApiPropertyOptional({ enum: AMENITIES, isArray: true, description: 'Listing must contain all listed amenities' })
  @IsOptional()
  @Transform(toCsvArray)
  @IsArray()
  @ArrayMaxSize(30)
  @IsIn(AMENITIES, { each: true })
  amenities?: string[];

  @ApiPropertyOptional({ type: String, format: 'date', description: 'Listings available on or before this date' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'available_from must be a date in YYYY-MM-DD format' })
  available_from?: string;

  @ApiPropertyOptional({ enum: TENANT_TYPES, description: 'Matches preferred_tenant_types or "any"' })
  @IsOptional()
  @Transform(toLowerString)
  @IsIn(TENANT_TYPES)
  tenant_type?: TenantType;

  @ApiPropertyOptional({
    enum: SEARCH_SORTS,
    description: 'Defaults to relevance when q is provided, otherwise newest',
  })
  @IsOptional()
  @Transform(toLowerString)
  @IsIn(SEARCH_SORTS)
  sort?: SearchSort;
}
