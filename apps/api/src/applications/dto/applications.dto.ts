import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { type ApplicationStatus, type MaintenanceFrequency, type TenancyStatus } from '@prisma/client';
import { ExactAddressDto, ListingSummaryDto, UserCardDto } from '../../common/interactions';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { MAINTENANCE_FREQUENCIES } from '../../listings/listings.constants';
import { APPLICATION_STATUSES } from '../application-state';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAISE = 1_000_000_000_000;
const TENANCY_STATUSES = ['pending_agreement', 'active', 'completed', 'terminated', 'disputed'] as const;

export class CreateApplicationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  listing_id: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Required only when the listing has multiple active units' })
  @IsOptional()
  @IsUUID()
  unit_id?: string;

  @ApiProperty({ example: '2026-08-01', description: 'YYYY-MM-DD, on/after today and the listing availability date' })
  @Matches(DATE_ONLY, { message: 'proposed_move_in_date must be a date in YYYY-MM-DD format' })
  proposed_move_in_date: string;

  @ApiProperty({ minimum: 1, maximum: 60 })
  @IsInt()
  @Min(1)
  @Max(60)
  proposed_duration_months: number;

  @ApiProperty({ minimum: 0, maximum: MAX_PAISE, description: 'Proposed monthly rent in paise' })
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  proposed_rent_paise: number;

  @ApiPropertyOptional({ maxLength: 1500 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1500)
  tenant_message?: string;
}

export class ApplicationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['tenant', 'landlord'] })
  @IsOptional()
  @IsIn(['tenant', 'landlord'])
  role?: 'tenant' | 'landlord';

  @ApiPropertyOptional({ enum: APPLICATION_STATUSES })
  @IsOptional()
  @IsIn(APPLICATION_STATUSES)
  status?: ApplicationStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  listing_id?: string;
}

export class UpdateApplicationDto {
  @ApiPropertyOptional({ enum: ['start_review'], description: 'Landlord-only action: pending -> under_review' })
  @IsOptional()
  @IsIn(['start_review'])
  action?: 'start_review';

  @ApiPropertyOptional({ maxLength: 1500, description: 'Tenant-editable while pending; empty clears the message' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1500)
  tenant_message?: string;

  @ApiPropertyOptional({ example: '2026-08-01' })
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'proposed_move_in_date must be a date in YYYY-MM-DD format' })
  proposed_move_in_date?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  proposed_duration_months?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  proposed_rent_paise?: number;
}

export class RejectApplicationDto {
  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ApplicationDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  listing_id: string;

  @ApiProperty({ type: ListingSummaryDto })
  listing: ListingSummaryDto;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  unit_id: string | null;

  @ApiProperty({ nullable: true, type: String })
  unit_label: string | null;

  @ApiProperty({ format: 'uuid' })
  tenant_id: string;

  @ApiProperty({ format: 'uuid' })
  landlord_id: string;

  @ApiProperty({ example: '2026-08-01' })
  proposed_move_in_date: string;

  @ApiProperty()
  proposed_duration_months: number;

  @ApiProperty({ description: 'Proposed monthly rent in paise' })
  proposed_rent_paise: number;

  @ApiProperty({ nullable: true, type: String })
  tenant_message: string | null;

  @ApiProperty({ enum: APPLICATION_STATUSES })
  application_status: ApplicationStatus;

  @ApiProperty({ nullable: true, type: String })
  decision_note: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  decided_at: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  expires_at: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class ApplicationDetailDto extends ApplicationDto {
  @ApiProperty({ type: UserCardDto })
  tenant: UserCardDto;

  @ApiProperty({ type: UserCardDto })
  landlord: UserCardDto;

  @ApiProperty({ type: UserCardDto, description: 'The other participant relative to the caller' })
  counterpart: UserCardDto;

  @ApiProperty({
    type: ExactAddressDto,
    nullable: true,
    description: 'Exact address, only included once the application is accepted (null otherwise)',
  })
  exact_address: ExactAddressDto | null;
}

export class TenancySummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  listing_id: string;

  @ApiProperty({ format: 'uuid' })
  unit_id: string;

  @ApiProperty({ format: 'uuid' })
  tenant_id: string;

  @ApiProperty({ format: 'uuid' })
  landlord_id: string;

  @ApiProperty({ format: 'uuid' })
  application_id: string;

  @ApiProperty({ example: '2026-08-01' })
  start_date: string;

  @ApiProperty({ example: '2027-07-31', nullable: true, type: String })
  end_date: string | null;

  @ApiProperty()
  monthly_rent_paise: number;

  @ApiProperty()
  security_deposit_paise: number;

  @ApiProperty()
  maintenance_charge_paise: number;

  @ApiProperty({ enum: MAINTENANCE_FREQUENCIES })
  maintenance_frequency: MaintenanceFrequency;

  @ApiProperty({ nullable: true, type: Object, description: 'Snapshot of listing terms/house rules' })
  terms: Record<string, unknown> | null;

  @ApiProperty({ enum: TENANCY_STATUSES })
  tenancy_status: TenancyStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class AcceptApplicationResponseDto {
  @ApiProperty({ type: ApplicationDetailDto })
  application: ApplicationDetailDto;

  @ApiProperty({ type: TenancySummaryDto })
  tenancy: TenancySummaryDto;
}
