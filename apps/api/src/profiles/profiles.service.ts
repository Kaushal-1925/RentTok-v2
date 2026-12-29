import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppException } from '../common/http/app-exception';
import { PrismaService } from '../prisma/prisma.service';
import type { UpdateProfileDto } from './dto/update-profile.dto';
import type { MyProfileDto, PublicProfileDto } from './dto/profiles-responses.dto';
import { normalizeOptionalBio, publicRoleLabel } from './profile-mappers';

type UserProfilePayload = Prisma.UserGetPayload<{
  include: { profile: true; notificationPreference: true };
}>;

interface ProfileUpdateFields {
  fullName?: string;
  bio?: string | null;
  avatarUrl?: string | null;
}

@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getMe(userId: string): Promise<MyProfileDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true, notificationPreference: true },
    });
    if (!user) {
      throw AppException.notFound('Profile not found');
    }
    return this.toMyProfileDto(user);
  }

  async updateMe(userId: string, dto: UpdateProfileDto, requestId?: string): Promise<MyProfileDto> {
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true, notificationPreference: true },
    });
    if (!current) {
      throw AppException.notFound('Profile not found');
    }

    const targetRole = dto.role;
    const roleChanging = targetRole !== undefined && targetRole !== current.role;
    if (roleChanging && current.role === 'admin') {
      throw AppException.forbidden('Admin accounts cannot change their own role');
    }

    const profileData: ProfileUpdateFields = {};
    if (dto.full_name !== undefined) {
      profileData.fullName = dto.full_name;
    }
    if (dto.bio !== undefined) {
      profileData.bio = normalizeOptionalBio(dto.bio);
    }
    if (dto.avatar_url !== undefined) {
      profileData.avatarUrl = dto.avatar_url === null ? null : dto.avatar_url.trim();
    }
    const profileChanging = Object.keys(profileData).length > 0;
    if (!profileChanging && !roleChanging) {
      return this.toMyProfileDto(current);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (profileChanging) {
        if (current.profile) {
          await tx.profile.update({ where: { userId }, data: profileData });
        } else {
          await tx.profile.create({
            data: {
              userId,
              fullName: profileData.fullName ?? (current.email.split('@')[0] || 'Rentok user'),
              bio: profileData.bio ?? null,
              avatarUrl: profileData.avatarUrl ?? null,
            },
          });
        }
        await this.audit.record(
          {
            actorId: userId,
            action: 'profile.updated',
            resourceType: 'user',
            resourceId: userId,
            metadata: { fields: Object.keys(profileData) },
            requestId,
          },
          tx,
        );
      }
      if (roleChanging && targetRole) {
        await tx.user.update({ where: { id: userId }, data: { role: targetRole } });
        await this.audit.record(
          {
            actorId: userId,
            action: 'profile.role_changed',
            resourceType: 'user',
            resourceId: userId,
            metadata: { from: current.role, to: targetRole },
            requestId,
          },
          tx,
        );
      }
      return tx.user.findUniqueOrThrow({
        where: { id: userId },
        include: { profile: true, notificationPreference: true },
      });
    });

    return this.toMyProfileDto(updated);
  }

  async getPublicProfile(id: string): Promise<PublicProfileDto> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { profile: true },
    });
    if (!user || user.accountStatus !== 'active' || !user.profile) {
      throw AppException.notFound('Profile not found');
    }
    const activeListingsCount = await this.prisma.listing.count({
      where: { landlordId: id, status: 'active' },
    });
    return {
      id: user.id,
      full_name: user.profile.fullName,
      avatar_url: user.profile.avatarUrl,
      bio: user.profile.bio,
      verification_status: user.profile.verificationStatus,
      member_since: user.profile.createdAt.toISOString(),
      role_public: publicRoleLabel(user.role),
      active_listings_count: activeListingsCount,
    };
  }

  private toMyProfileDto(user: UserProfilePayload): MyProfileDto {
    const profile = user.profile;
    const preferences = user.notificationPreference;
    const rawPrefs: Prisma.JsonValue = preferences?.prefs ?? {};
    const prefsObject: Record<string, unknown> =
      rawPrefs !== null && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs) ? rawPrefs : {};
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      role: user.role,
      account_status: user.accountStatus,
      profile: {
        full_name: profile?.fullName ?? (user.email.split('@')[0] || 'Rentok user'),
        avatar_url: profile?.avatarUrl ?? null,
        bio: profile?.bio ?? null,
        phone_verified: profile?.phoneVerified ?? false,
        email_verified: profile?.emailVerified ?? false,
        verification_status: profile?.verificationStatus ?? 'unverified',
        created_at: (profile?.createdAt ?? user.createdAt).toISOString(),
        updated_at: (profile?.updatedAt ?? user.updatedAt).toISOString(),
      },
      notification_preferences: {
        prefs: prefsObject,
        updated_at: preferences ? preferences.updatedAt.toISOString() : null,
      },
    };
  }
}
