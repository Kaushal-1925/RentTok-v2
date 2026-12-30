import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateReviewDto {
  @ApiProperty({ format: 'uuid', description: 'Completed tenancy being reviewed' })
  @IsUUID()
  tenancy_id: string;

  @ApiProperty({ minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class ReviewsQueryDto extends PaginationQueryDto {}

export class ReviewerCardDto {
  @ApiProperty({ description: 'Shortened public name (first name + last initial)' })
  display_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;
}

export class ReviewDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  tenancy_id: string;

  @ApiProperty({ format: 'uuid', description: 'Server-derived tenancy counterparty who received the review' })
  reviewee_id: string;

  @ApiProperty({ type: ReviewerCardDto })
  reviewer: ReviewerCardDto;

  @ApiProperty({ minimum: 1, maximum: 5 })
  rating: number;

  @ApiProperty({ nullable: true, type: String })
  comment: string | null;

  @ApiProperty({ description: 'Completed tenancy duration in whole months (minimum 1)' })
  tenancy_duration_months: number;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;
}
