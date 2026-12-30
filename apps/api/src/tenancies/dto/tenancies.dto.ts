import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import type {
  AgreementStatus,
  MaintenanceFrequency,
  TenancyStatus,
  UnitType,
} from '@prisma/client';
import { ExactAddressDto, ListingSummaryDto, UserCardDto } from '../../common/interactions';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { MAINTENANCE_FREQUENCIES, UNIT_TYPES } from '../../listings/listings.constants';
import { TENANCY_STATUSES } from '../tenancy-state';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const toPaiseNumber = ({ value }: TransformFnParams): unknown => {
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAISE = 1_000_000_000_000;
export const AGREEMENT_STATUSES = ['not_uploaded', 'uploaded', 'signed'] as const;

export class TenanciesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['tenant', 'landlord'], description: 'Filter by caller role in the tenancy' })
  @IsOptional()
  @IsIn(['tenant', 'landlord'])
  role?: 'tenant' | 'landlord';

  @ApiPropertyOptional({ enum: TENANCY_STATUSES })
  @IsOptional()
  @IsIn(TENANCY_STATUSES)
  status?: TenancyStatus;
}

export class AdminTenanciesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: TENANCY_STATUSES })
  @IsOptional()
  @IsIn(TENANCY_STATUSES)
  status?: TenancyStatus;
}

export class AdminResolveTenancyDto {
  @ApiProperty({
    enum: ['active', 'completed', 'terminated'],
    description: 'Status to restore/close the disputed tenancy with',
  })
  @IsIn(['active', 'completed', 'terminated'])
  status: 'active' | 'completed' | 'terminated';

  @ApiPropertyOptional({ maxLength: 1000, description: 'Optional admin resolution note recorded in the audit log' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class UpdateTenancyDto {
  @ApiPropertyOptional({
    example: '2026-08-01',
    description: 'pending_agreement only (YYYY-MM-DD). Clears both confirmations when changed.',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @Matches(DATE_ONLY, { message: 'start_date must be a date in YYYY-MM-DD format' })
  start_date?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '2027-07-31',
    description:
      'pending_agreement: any date after start_date, or null for open-ended. active: extension only (must be later than the current end_date).',
  })
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'end_date must be a date in YYYY-MM-DD format' })
  end_date?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE, description: 'Monthly rent in paise (pending_agreement only)' })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @Transform(toPaiseNumber)
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  monthly_rent_paise?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE, description: 'pending_agreement only' })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @Transform(toPaiseNumber)
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  security_deposit_paise?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PAISE, description: 'pending_agreement only' })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @Transform(toPaiseNumber)
  @IsInt()
  @Min(0)
  @Max(MAX_PAISE)
  maintenance_charge_paise?: number;

  @ApiPropertyOptional({ enum: MAINTENANCE_FREQUENCIES, description: 'pending_agreement only' })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsIn(MAINTENANCE_FREQUENCIES)
  maintenance_frequency?: MaintenanceFrequency;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description:
      'pending_agreement only. Replaces the stored terms object (e.g. house_rules, utilities_included, notice_period_days). Max 10 KB.',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsObject()
  terms?: Record<string, unknown>;
}

export class TerminateTenancyDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Recorded on the tenancy and in the audit log' })
  @Transform(trimString)
  @IsString()
  @Length(3, 500)
  reason: string;
}

export class TenancyDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  listing_id: string;

  @ApiProperty({ type: ListingSummaryDto })
  listing: ListingSummaryDto;

  @ApiProperty({ format: 'uuid' })
  unit_id: string;

  @ApiProperty()
  unit_label: string;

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

  @ApiProperty({ description: 'Agreed monthly rent in paise' })
  monthly_rent_paise: number;

  @ApiProperty()
  security_deposit_paise: number;

  @ApiProperty()
  maintenance_charge_paise: number;

  @ApiProperty({ enum: MAINTENANCE_FREQUENCIES })
  maintenance_frequency: MaintenanceFrequency;

  @ApiProperty({ nullable: true, type: Object, description: 'Agreed tenancy terms (house rules, utilities, notice period)' })
  terms: Record<string, unknown> | null;

  @ApiProperty({ enum: AGREEMENT_STATUSES })
  agreement_status: AgreementStatus;

  @ApiProperty({ enum: TENANCY_STATUSES })
  tenancy_status: TenancyStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  tenant_confirmed_at: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  landlord_confirmed_at: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  activated_at: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  terminated_at: string | null;

  @ApiProperty({ nullable: true, type: String })
  termination_reason: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'Set when an admin opens a dispute' })
  disputed_at: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Reason recorded when an admin opened the dispute' })
  dispute_reason: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class TenancyUnitDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  label: string;

  @ApiProperty({ enum: UNIT_TYPES })
  unit_type: UnitType;
}

export class ContactDto {
  @ApiProperty({ nullable: true, type: String, description: 'E.164 mobile number, revealed to tenancy parties' })
  phone: string | null;

  @ApiProperty({ description: 'Revealed to tenancy parties (and admins) only' })
  email: string;
}

export class RentRecordStatusCountsDto {
  @ApiProperty()
  reported: number;

  @ApiProperty()
  acknowledged: number;

  @ApiProperty()
  disputed: number;

  @ApiProperty()
  cancelled: number;
}

export class RentRecordSummaryDto {
  @ApiProperty()
  total_count: number;

  @ApiProperty({ description: 'Sum of all reported amounts in paise (including cancelled records)' })
  total_amount_paise: number;

  @ApiProperty({ type: RentRecordStatusCountsDto })
  by_status: RentRecordStatusCountsDto;
}

export class TenancyDetailDto extends TenancyDto {
  @ApiProperty({ type: ExactAddressDto, description: 'Exact address (tenancy participants and admins only)' })
  exact_address: ExactAddressDto;

  @ApiProperty({ type: TenancyUnitDto })
  unit: TenancyUnitDto;

  @ApiProperty({ type: UserCardDto })
  tenant: UserCardDto;

  @ApiProperty({ type: UserCardDto })
  landlord: UserCardDto;

  @ApiProperty({
    type: UserCardDto,
    nullable: true,
    description: 'The other participant relative to the caller (null for an admin who is not a party)',
  })
  counterpart: UserCardDto | null;

  @ApiProperty({ type: ContactDto })
  tenant_contact: ContactDto;

  @ApiProperty({ type: ContactDto })
  landlord_contact: ContactDto;

  @ApiProperty({
    type: ContactDto,
    nullable: true,
    description: 'Counterpart contact relative to the caller (null for an admin who is not a party)',
  })
  counterpart_contact: ContactDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Short-lived signed URL for the uploaded agreement PDF (participants/admins only)',
  })
  agreement_document_url: string | null;

  @ApiProperty({ type: RentRecordSummaryDto })
  rent_record_summary: RentRecordSummaryDto;
}
