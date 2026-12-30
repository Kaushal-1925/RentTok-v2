import { ApiProperty } from '@nestjs/swagger';
import type { AccountStatus, UserRole, VerificationDocumentType, VerificationStatus } from '@prisma/client';

export class NotificationPreferencesDto {
  @ApiProperty({ type: Object, description: 'Per-category notification preferences (defaults applied client-side)' })
  prefs: Record<string, unknown>;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  updated_at: string | null;
}

export class MyProfileDetailsDto {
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

  @ApiProperty({ enum: ['aadhaar', 'pan', 'passport', 'driving_license'], nullable: true })
  verification_document_type: VerificationDocumentType | null;

  @ApiProperty({ nullable: true, type: String, description: 'Only the last 4 document characters are stored' })
  verification_document_last4: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  verification_submitted_at: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  verification_reviewed_at: string | null;

  @ApiProperty({ nullable: true, type: String })
  verification_review_note: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class MyProfileDto {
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

  @ApiProperty({ type: MyProfileDetailsDto })
  profile: MyProfileDetailsDto;

  @ApiProperty({ type: NotificationPreferencesDto })
  notification_preferences: NotificationPreferencesDto;
}

export class PublicProfileDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  full_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;

  @ApiProperty({ nullable: true, type: String })
  bio: string | null;

  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verification_status: VerificationStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  member_since: string;

  @ApiProperty({ enum: ['landlord', 'tenant', ''], description: 'Public role label (admin accounts expose "")' })
  role_public: 'landlord' | 'tenant' | '';

  @ApiProperty({ description: 'Number of currently active listings owned by this user' })
  active_listings_count: number;
}
