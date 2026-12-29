import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import type { ListingStatus } from '@prisma/client';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { LISTING_STATUSES } from '../../listings/listings.constants';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class AdminListingsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: LISTING_STATUSES,
    default: 'pending_review',
    description: 'Moderation queue filter',
  })
  @IsOptional()
  @IsIn(LISTING_STATUSES)
  status?: ListingStatus;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  city?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Matches title, description or locality' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class AdminReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Recorded in the audit log and shown to the owner' })
  @Transform(trimString)
  @IsString()
  @Length(3, 500)
  reason: string;
}
