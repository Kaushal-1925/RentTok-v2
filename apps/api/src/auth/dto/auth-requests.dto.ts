import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { INDIA_E164_PATTERN, normalizeIndiaPhone } from '../../common/phone';

export const REGISTRABLE_ROLES = ['tenant', 'landlord', 'both'] as const;
export type RegistrableRole = (typeof REGISTRABLE_ROLES)[number];

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

const normalizePhoneInput = ({ value }: TransformFnParams): unknown => {
  if (typeof value !== 'string') {
    return value;
  }
  return normalizeIndiaPhone(value) ?? value.trim();
};

const PHONE_MESSAGE = 'phone must be a valid Indian mobile number in E.164 format (+91XXXXXXXXXX)';

export class RegisterDto {
  @ApiProperty({ example: 'asha.tenant@example.com', maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email: string;

  @ApiProperty({ example: 'StrongPass!123', minLength: 8, maxLength: 72 })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password: string;

  @ApiProperty({ example: 'Asha Sharma', minLength: 2, maxLength: 120 })
  @Transform(trimString)
  @IsString()
  @Length(2, 120)
  full_name: string;

  @ApiPropertyOptional({ example: '+919812345678', description: 'Indian mobile number (stored unverified until OTP confirmation)' })
  @IsOptional()
  @Transform(normalizePhoneInput)
  @Matches(INDIA_E164_PATTERN, { message: PHONE_MESSAGE })
  phone?: string;

  @ApiProperty({ enum: REGISTRABLE_ROLES, example: 'tenant' })
  @IsIn(REGISTRABLE_ROLES)
  role: RegistrableRole;
}

export class LoginDto {
  @ApiProperty({ example: 'asha.tenant@example.com' })
  @IsEmail()
  @MaxLength(254)
  email: string;

  @ApiProperty({ example: 'StrongPass!123' })
  @IsString()
  @MinLength(1)
  @MaxLength(72)
  password: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  refresh_token: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'asha.tenant@example.com' })
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'Access token issued by the password-recovery link' })
  @IsString()
  @MinLength(10)
  @MaxLength(4096)
  access_token: string;

  @ApiProperty({ example: 'NewStrongPass!456', minLength: 8, maxLength: 72 })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  new_password: string;
}

export class VerifyPhoneDto {
  @ApiProperty({ example: '+919812345678' })
  @Transform(normalizePhoneInput)
  @Matches(INDIA_E164_PATTERN, { message: PHONE_MESSAGE })
  phone: string;
}

export class ConfirmPhoneDto {
  @ApiProperty({ example: '+919812345678' })
  @Transform(normalizePhoneInput)
  @Matches(INDIA_E164_PATTERN, { message: PHONE_MESSAGE })
  phone: string;

  @ApiProperty({ example: '123456', description: '6-digit SMS verification code' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'token must be the 6-digit verification code' })
  token: string;
}
