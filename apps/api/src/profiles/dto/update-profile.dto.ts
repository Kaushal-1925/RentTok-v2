import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUrl, Length, MaxLength, ValidateIf } from 'class-validator';
import { REGISTRABLE_ROLES, type RegistrableRole } from '../../auth/dto/auth-requests.dto';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const isProvided = (_object: object, value: unknown): boolean => value !== undefined;

export class UpdateProfileDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 120 })
  @ValidateIf(isProvided)
  @Transform(trimString)
  @IsString()
  @Length(2, 120)
  full_name?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 1000, description: 'Short bio; send null to clear' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  bio?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 2048,
    description: 'Absolute http(s) avatar URL; send null to clear (upload pipeline arrives in a later phase)',
  })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  avatar_url?: string | null;

  @ApiPropertyOptional({ enum: REGISTRABLE_ROLES, description: 'Self-service transition among tenant / landlord / both' })
  @ValidateIf(isProvided)
  @IsIn(REGISTRABLE_ROLES)
  role?: RegistrableRole;
}
