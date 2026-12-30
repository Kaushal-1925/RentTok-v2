import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { PaymentMethod, RentAcknowledgementStatus } from '@prisma/client';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { RENT_RECORD_DISCLAIMER, RENT_RECORD_STATUSES } from '../rent-record-state';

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

export const PAYMENT_METHODS = ['upi', 'bank_transfer', 'cash', 'cheque', 'other'] as const;

export class CreateRentRecordDto {
  @ApiProperty({ minimum: 1, maximum: MAX_PAISE, description: 'Amount in paise (positive integer)' })
  @Transform(toPaiseNumber)
  @IsInt()
  @Min(1)
  @Max(MAX_PAISE)
  amount_paise: number;

  @ApiProperty({ example: '2026-11-01', description: 'Rental period start (YYYY-MM-DD)' })
  @Matches(DATE_ONLY, { message: 'rental_period_start must be a date in YYYY-MM-DD format' })
  rental_period_start: string;

  @ApiProperty({ example: '2026-11-30', description: 'Rental period end (YYYY-MM-DD, on/after start)' })
  @Matches(DATE_ONLY, { message: 'rental_period_end must be a date in YYYY-MM-DD format' })
  rental_period_end: string;

  @ApiProperty({ example: '2026-11-05', description: 'Date the payment was made (YYYY-MM-DD, not in the future)' })
  @Matches(DATE_ONLY, { message: 'payment_date must be a date in YYYY-MM-DD format' })
  payment_date: string;

  @ApiProperty({ enum: PAYMENT_METHODS })
  @IsIn(PAYMENT_METHODS)
  payment_method: PaymentMethod;

  @ApiPropertyOptional({ maxLength: 120, description: 'UTR / cheque / reference number' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  transaction_reference?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class CorrectRentRecordDto {
  @ApiProperty({ minimum: 1, maximum: MAX_PAISE, description: 'Amount in paise (positive integer)' })
  @Transform(toPaiseNumber)
  @IsInt()
  @Min(1)
  @Max(MAX_PAISE)
  amount_paise: number;

  @ApiProperty({ example: '2026-11-01', description: 'Rental period start (YYYY-MM-DD)' })
  @Matches(DATE_ONLY, { message: 'rental_period_start must be a date in YYYY-MM-DD format' })
  rental_period_start: string;

  @ApiProperty({ example: '2026-11-30', description: 'Rental period end (YYYY-MM-DD, on/after start)' })
  @Matches(DATE_ONLY, { message: 'rental_period_end must be a date in YYYY-MM-DD format' })
  rental_period_end: string;

  @ApiProperty({ example: '2026-11-05', description: 'Date the payment was made (YYYY-MM-DD, not in the future)' })
  @Matches(DATE_ONLY, { message: 'payment_date must be a date in YYYY-MM-DD format' })
  payment_date: string;

  @ApiProperty({ enum: PAYMENT_METHODS })
  @IsIn(PAYMENT_METHODS)
  payment_method: PaymentMethod;

  @ApiPropertyOptional({ maxLength: 120, description: 'UTR / cheque / reference number' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  transaction_reference?: string;

  @ApiProperty({ minLength: 1, maxLength: 2000, description: 'Required explanation for the correction' })
  @Transform(trimString)
  @IsString()
  @Length(1, 2000)
  notes: string;
}

export class DisputeRentRecordDto {
  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Required reason for disputing the record' })
  @Transform(trimString)
  @IsString()
  @Length(1, 1000)
  note: string;
}

export class RentRecordsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RENT_RECORD_STATUSES })
  @IsOptional()
  @IsIn(RENT_RECORD_STATUSES)
  status?: RentAcknowledgementStatus;
}

export class RentRecordDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  tenancy_id: string;

  @ApiProperty({ description: 'Reported amount in paise' })
  amount_paise: number;

  @ApiProperty({ example: 'INR' })
  currency: string;

  @ApiProperty({ example: '2026-11-01' })
  rental_period_start: string;

  @ApiProperty({ example: '2026-11-30' })
  rental_period_end: string;

  @ApiProperty({ example: '2026-11-05' })
  payment_date: string;

  @ApiProperty({ enum: PAYMENT_METHODS })
  payment_method: PaymentMethod;

  @ApiProperty({ nullable: true, type: String })
  transaction_reference: string | null;

  @ApiProperty({ description: 'True when a receipt document is attached (document itself is not verified)' })
  receipt_uploaded: boolean;

  @ApiProperty({ format: 'uuid', description: 'User who self-reported this record' })
  reported_by: string;

  @ApiProperty({ enum: RENT_RECORD_STATUSES })
  acknowledgement_status: RentAcknowledgementStatus;

  @ApiProperty({ nullable: true, type: String })
  notes: string | null;

  @ApiProperty({ nullable: true, type: String })
  dispute_note: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  acknowledged_by: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  acknowledged_at: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  replaces_record_id: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;

  @ApiProperty({
    example: RENT_RECORD_DISCLAIMER,
    description:
      'Mandatory self-reported/unverified disclaimer. Rentok never collects or verifies payments; no verified flag exists.',
  })
  disclaimer: string;
}

export class RentRecordDetailDto extends RentRecordDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Short-lived signed URL (TTL 300 s) to the attached receipt, or null',
  })
  receipt_url: string | null;
}

export class RentRecordCreateBodyDto extends CreateRentRecordDto {
  @ApiPropertyOptional({ type: 'string', format: 'binary', description: 'Optional PDF/JPG/PNG receipt (max 15 MB)' })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  receipt?: string;
}

export class RentRecordCorrectBodyDto extends CorrectRentRecordDto {
  @ApiPropertyOptional({ type: 'string', format: 'binary', description: 'Optional replacement PDF/JPG/PNG receipt' })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  receipt?: string;
}
