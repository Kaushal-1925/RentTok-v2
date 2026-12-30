import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { ReportReason, ReportStatus } from '@prisma/client';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';
import { ListingSummaryDto, UserCardDto } from '../../common/interactions';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import {
  ADMIN_REPORT_STATUSES,
  REPORT_REASONS,
  REPORT_STATUSES,
  type AdminReportStatus,
  type ReportReasonValue,
} from '../report-state';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateReportDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Listing being reported (at least one target required)' })
  @IsOptional()
  @IsUUID()
  listing_id?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'User being reported (at least one target required)' })
  @IsOptional()
  @IsUUID()
  reported_user_id?: string;

  @ApiProperty({ enum: REPORT_REASONS })
  @IsIn(REPORT_REASONS)
  reason: ReportReason;

  @ApiProperty({ minLength: 10, maxLength: 2000 })
  @Transform(trimString)
  @IsString()
  @Length(10, 2000)
  description: string;
}

export class MyReportsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatus;
}

export class AdminReportsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatus;

  @ApiPropertyOptional({ enum: REPORT_REASONS })
  @IsOptional()
  @IsIn(REPORT_REASONS)
  reason?: ReportReasonValue;
}

export class UpdateReportDto {
  @ApiProperty({ enum: ADMIN_REPORT_STATUSES })
  @IsIn(ADMIN_REPORT_STATUSES)
  status: AdminReportStatus;

  @ApiPropertyOptional({ maxLength: 2000, description: 'Admin action / resolution note' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(2000)
  resolution_note?: string;
}

export class ReportDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  reporter_id: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  listing_id: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  reported_user_id: string | null;

  @ApiProperty({ enum: REPORT_REASONS })
  reason: ReportReason;

  @ApiProperty()
  description: string;

  @ApiProperty({ enum: REPORT_STATUSES })
  status: ReportStatus;

  @ApiProperty({ nullable: true, type: String })
  resolution_note: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  resolved_by: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class AdminReportDto extends ReportDto {
  @ApiProperty({ type: UserCardDto })
  reporter: UserCardDto;

  @ApiProperty({ type: ListingSummaryDto, nullable: true })
  listing: ListingSummaryDto | null;

  @ApiProperty({ type: UserCardDto, nullable: true })
  reported_user: UserCardDto | null;
}
