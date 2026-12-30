import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import { IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type {
  AccountStatus,
  AuditLog,
  Profile,
  User,
  UserRole,
  VerificationDocumentType,
  VerificationStatus,
} from '@prisma/client';
import { REGISTRABLE_ROLES, type RegistrableRole } from '../../auth/dto/auth-requests.dto';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';

const trimString = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? value.trim() : value;

export const ADMIN_USER_ROLES = ['tenant', 'landlord', 'both', 'admin'] as const;
export const ADMIN_USER_STATUSES = ['active', 'suspended', 'deleted'] as const;

export class AdminUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_USER_ROLES })
  @IsOptional()
  @IsIn(ADMIN_USER_ROLES)
  role?: UserRole;

  @ApiPropertyOptional({ enum: ADMIN_USER_STATUSES })
  @IsOptional()
  @IsIn(ADMIN_USER_STATUSES)
  status?: AccountStatus;

  @ApiPropertyOptional({ maxLength: 120, description: 'Matches email, phone or profile full name' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class UpdateUserRoleDto {
  @ApiProperty({ enum: REGISTRABLE_ROLES, description: 'Admin role cannot be granted through the API' })
  @IsIn(REGISTRABLE_ROLES)
  role: RegistrableRole;
}

export class AdminAuditLogsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actor_id?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(60)
  resource_type?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  resource_id?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  action?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'Inclusive lower bound on created_at' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'Inclusive upper bound on created_at' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class AdminUserProfileDto {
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

  @ApiProperty({ nullable: true, type: String })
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

export class AdminUserDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid', description: 'GoTrue auth user id (admin support only)' })
  auth_user_id: string;

  @ApiProperty()
  email: string;

  @ApiProperty({ nullable: true, type: String })
  phone: string | null;

  @ApiProperty({ enum: ADMIN_USER_ROLES })
  role: UserRole;

  @ApiProperty({ enum: ADMIN_USER_STATUSES })
  account_status: AccountStatus;

  @ApiProperty({ type: AdminUserProfileDto, nullable: true })
  profile: AdminUserProfileDto | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: string;
}

export class AdminAuditActorDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  full_name: string;

  @ApiProperty({ nullable: true, type: String })
  avatar_url: string | null;
}

export class AdminAuditLogDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  actor_id: string | null;

  @ApiProperty({ type: AdminAuditActorDto, nullable: true })
  actor: AdminAuditActorDto | null;

  @ApiProperty()
  action: string;

  @ApiProperty()
  resource_type: string;

  @ApiProperty({ nullable: true, type: String })
  resource_id: string | null;

  @ApiProperty({ nullable: true, type: Object, additionalProperties: true })
  metadata: Record<string, unknown> | null;

  @ApiProperty({ nullable: true, type: String })
  request_id: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: string;
}

export class AdminUserDetailDto extends AdminUserDto {
  @ApiProperty({ type: AdminAuditLogDto, isArray: true, description: 'Most recent 10 audit entries by or about this user' })
  recent_audit_logs: AdminAuditLogDto[];
}

export class AdminUserCountsDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  active: number;

  @ApiProperty()
  suspended: number;
}

export class AdminListingCountsDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  active: number;

  @ApiProperty()
  pending_review: number;
}

export class AdminApplicationStatusCountsDto {
  @ApiProperty()
  pending: number;

  @ApiProperty()
  under_review: number;

  @ApiProperty()
  accepted: number;

  @ApiProperty()
  rejected: number;

  @ApiProperty()
  withdrawn: number;

  @ApiProperty()
  expired: number;
}

export class AdminApplicationCountsDto {
  @ApiProperty()
  total: number;

  @ApiProperty({ type: AdminApplicationStatusCountsDto })
  by_status: AdminApplicationStatusCountsDto;
}

export class AdminTenancyCountsDto {
  @ApiProperty()
  active: number;

  @ApiProperty()
  completed: number;
}

export class AdminReportCountsDto {
  @ApiProperty()
  open: number;
}

export class AdminStatsDto {
  @ApiProperty({ type: AdminUserCountsDto })
  users: AdminUserCountsDto;

  @ApiProperty({ type: AdminListingCountsDto })
  listings: AdminListingCountsDto;

  @ApiProperty({ type: AdminApplicationCountsDto })
  applications: AdminApplicationCountsDto;

  @ApiProperty({ type: AdminTenancyCountsDto })
  tenancies: AdminTenancyCountsDto;

  @ApiProperty({ type: AdminReportCountsDto })
  reports: AdminReportCountsDto;

  @ApiProperty()
  new_users_7d: number;

  @ApiProperty()
  new_listings_7d: number;
}

export type AdminUserRecord = User & { profile: Profile | null };
export type AdminAuditLogRecord = AuditLog & {
  actor: { id: string; profile: { fullName: string; avatarUrl: string | null } | null } | null;
};
