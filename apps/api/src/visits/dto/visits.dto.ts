import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import type { VisitStatus } from '@prisma/client';
import { ListingSummaryDto, UserCardDto } from '../../common/interactions';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { VISIT_ACTIONS, VISIT_STATUSES, VISIT_TIME_SLOTS, type VisitAction, type VisitTimeSlot } from '../visit-state';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export class CreateVisitDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  listing_id: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Required only when the listing has multiple active units' })
  @IsOptional()
  @IsUUID()
  unit_id?: string;

  @ApiProperty({ example: '2026-07-04', description: 'YYYY-MM-DD, today or later' })
  @Matches(DATE_ONLY, { message: 'requested_date must be a date in YYYY-MM-DD format' })
  requested_date: string;

  @ApiProperty({ enum: VISIT_TIME_SLOTS })
  @IsIn(VISIT_TIME_SLOTS)
  requested_time_slot: VisitTimeSlot;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class VisitsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['tenant', 'landlord'], description: 'Filter by caller role in the visit' })
  @IsOptional()
  @IsIn(['tenant', 'landlord'])
  role?: 'tenant' | 'landlord';

  @ApiPropertyOptional({ enum: VISIT_STATUSES })
  @IsOptional()
  @IsIn(VISIT_STATUSES)
  status?: VisitStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  listing_id?: string;
}

export class UpdateVisitDto {
  @ApiProperty({ enum: VISIT_ACTIONS })
  @IsIn(VISIT_ACTIONS)
  action: VisitAction;

  @ApiPropertyOptional({ description: 'Landlord rejection reason (action=reject)', maxLength: 500 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ example: '2026-07-06', description: 'Proposed new date (action=reschedule)' })
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'proposed_date must be a date in YYYY-MM-DD format' })
  proposed_date?: string;

  @ApiPropertyOptional({ enum: VISIT_TIME_SLOTS, description: 'Proposed new slot (action=reschedule)' })
  @IsOptional()
  @IsIn(VISIT_TIME_SLOTS)
  proposed_time_slot?: VisitTimeSlot;

  @ApiPropertyOptional({ maxLength: 500, description: 'Optional note attached to a reschedule' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CancelVisitDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class VisitDto {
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

  @ApiProperty({ example: '2026-07-04' })
  requested_date: string;

  @ApiProperty({ enum: VISIT_TIME_SLOTS })
  requested_time_slot: VisitTimeSlot;

  @ApiProperty({ example: '2026-07-06', nullable: true, type: String })
  proposed_date: string | null;

  @ApiProperty({ enum: VISIT_TIME_SLOTS, nullable: true })
  proposed_time_slot: VisitTimeSlot | null;

  @ApiProperty({ enum: VISIT_STATUSES })
  status: VisitStatus;

  @ApiProperty({ nullable: true, type: String })
  notes: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Landlord rejection reason or reschedule note' })
  response_note: string | null;

  @ApiProperty({ nullable: true, type: String })
  cancellation_reason: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class VisitDetailDto extends VisitDto {
  @ApiProperty({ type: UserCardDto })
  tenant: UserCardDto;

  @ApiProperty({ type: UserCardDto })
  landlord: UserCardDto;

  @ApiProperty({ type: UserCardDto, description: 'The other participant relative to the caller' })
  counterpart: UserCardDto;
}
