import { ApiProperty } from '@nestjs/swagger';
import type { ListingStatus, PropertyType, VerificationStatus } from '@prisma/client';
import { LISTING_STATUSES, PROPERTY_TYPES } from '../../listings/listings.constants';

export class UserCardDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  full_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;

  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verification_status: VerificationStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  member_since: string | null;
}

export class ListingSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: PROPERTY_TYPES })
  property_type: PropertyType;

  @ApiProperty()
  city: string;

  @ApiProperty()
  locality: string;

  @ApiProperty({ description: 'Base monthly rent in paise' })
  monthly_rent_paise: number;

  @ApiProperty({ enum: LISTING_STATUSES })
  status: ListingStatus;

  @ApiProperty({ nullable: true, type: String })
  cover_photo_url: string | null;
}

export class ExactAddressDto {
  @ApiProperty()
  address_line: string;

  @ApiProperty()
  locality: string;

  @ApiProperty()
  city: string;

  @ApiProperty()
  district: string;

  @ApiProperty()
  state: string;

  @ApiProperty()
  postal_code: string;

  @ApiProperty()
  latitude: number;

  @ApiProperty()
  longitude: number;
}
