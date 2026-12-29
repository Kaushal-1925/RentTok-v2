import { ApiProperty } from '@nestjs/swagger';
import type { AccountStatus, UserRole, VerificationStatus } from '@prisma/client';

export class SessionProfileDto {
  @ApiProperty()
  full_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;

  @ApiProperty({ nullable: true, type: String })
  bio: string | null;

  @ApiProperty()
  phone_verified: boolean;

  @ApiProperty()
  email_verified: boolean;

  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verification_status: VerificationStatus;
}

export class SessionUserDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty({ nullable: true, type: String, description: 'E.164 Indian mobile number' })
  phone: string | null;

  @ApiProperty({ enum: ['tenant', 'landlord', 'both', 'admin'] })
  role: UserRole;

  @ApiProperty({ enum: ['active', 'suspended', 'deleted'] })
  account_status: AccountStatus;

  @ApiProperty({ type: SessionProfileDto })
  profile: SessionProfileDto;
}

export class SessionDto {
  @ApiProperty({ description: 'Supabase Auth access token (JWT, HS256 locally)' })
  access_token: string;

  @ApiProperty({ description: 'Refresh token; rotated on every refresh, so clients must persist the latest value' })
  refresh_token: string;

  @ApiProperty({ example: 'bearer' })
  token_type: string;

  @ApiProperty({ description: 'Access token lifetime in seconds', example: 3600 })
  expires_in: number;

  @ApiProperty({ description: 'Unix timestamp (seconds) when the access token expires' })
  expires_at: number;

  @ApiProperty({ type: SessionUserDto })
  user: SessionUserDto;
}

export class MessageDto {
  @ApiProperty()
  message: string;
}

export class PhoneVerificationRequestedDto {
  @ApiProperty({ example: '+919812345678' })
  phone: string;

  @ApiProperty({ description: 'Confirm the code via POST /auth/verify-phone/confirm' })
  verification_required: boolean;
}

export class PhoneVerifiedDto {
  @ApiProperty({ example: '+919812345678' })
  phone: string;

  @ApiProperty()
  phone_verified: boolean;
}
