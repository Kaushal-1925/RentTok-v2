import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { VerificationDocumentType, VerificationStatus } from '@prisma/client';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { VERIFICATION_DECISIONS, VERIFICATION_DOCUMENT_TYPES, type VerificationDecision } from '../verification.constants';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class SubmitVerificationDto {
  @ApiProperty({ enum: VERIFICATION_DOCUMENT_TYPES })
  @IsIn(VERIFICATION_DOCUMENT_TYPES)
  document_type: VerificationDocumentType;

  @ApiPropertyOptional({
    maxLength: 40,
    description: 'Full document number is never stored; only the last 4 alphanumeric characters are retained',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9 -]*$/, { message: 'document_number may contain only letters, digits, spaces and hyphens' })
  document_number?: string;
}

export class ReviewVerificationDto {
  @ApiProperty({ enum: VERIFICATION_DECISIONS })
  @IsIn(VERIFICATION_DECISIONS)
  decision: VerificationDecision;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class AdminVerificationsQueryDto extends PaginationQueryDto {}

export class AdminVerificationDto {
  @ApiProperty({ format: 'uuid' })
  user_id: string;

  @ApiProperty()
  email: string;

  @ApiProperty({ nullable: true, type: String })
  phone: string | null;

  @ApiProperty()
  full_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;

  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verification_status: VerificationStatus;

  @ApiProperty({ enum: VERIFICATION_DOCUMENT_TYPES, nullable: true })
  document_type: VerificationDocumentType | null;

  @ApiProperty({ nullable: true, type: String, description: 'Last 4 characters of the document number only' })
  document_last4: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Signed URL valid for 300 seconds' })
  document_url: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  submitted_at: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  reviewed_at: string | null;

  @ApiProperty({ nullable: true, type: String })
  review_note: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;
}
