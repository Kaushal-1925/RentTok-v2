import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { assertActiveAdmin } from '../common/auth/admin.guard';
import { AppException, Paginated } from '../common/http';
import { normalizeOptionalText } from '../common/input';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import {
  MAX_DOCUMENT_BYTES,
  detectPdfJpgPng,
  type DetectedDocument,
} from '../common/upload/document-validation';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage';
import type {
  AdminVerificationDto,
  AdminVerificationsQueryDto,
  ReviewVerificationDto,
  SubmitVerificationDto,
} from './dto/verification.dto';
import type { UpdateProfileDto } from './dto/update-profile.dto';
import type { MyProfileDto, PublicProfileDto } from './dto/profiles-responses.dto';
import { normalizeOptionalBio, publicRoleLabel } from './profile-mappers';
import {
  VERIFICATION_DOCUMENT_BUCKET,
  VERIFICATION_SIGNED_URL_TTL_SECONDS,
} from './verification.constants';

type UserProfilePayload = Prisma.UserGetPayload<{
  include: { profile: true; notificationPreference: true };
}>;

const ADMIN_VERIFICATION_INCLUDE = {
  user: { select: { id: true, email: true, phone: true } },
} satisfies Prisma.ProfileInclude;

type AdminVerificationRecord = Prisma.ProfileGetPayload<{
  include: typeof ADMIN_VERIFICATION_INCLUDE;
}>;

const verificationCursorSchema = z.object({ t: z.string(), i: z.string().uuid() });

interface ProfileUpdateFields {
  fullName?: string;
  bio?: string | null;
  avatarUrl?: string | null;
}

interface UploadFileLike {
  buffer?: Buffer;
}

interface ParsedVerificationFile {
  buffer: Buffer;
  detected: DetectedDocument;
}

function invalidVerificationState(status: string, action: string): AppException {
  return new AppException(
    'INVALID_STATE_TRANSITION',
    `Verification in status "${status}" cannot apply action "${action}"`,
    400,
    [
      {
        field: 'verification_status',
        code: 'invalid_transition',
        issue: `Action "${action}" is not allowed from "${status}"`,
      },
    ],
  );
}

@Injectable()
export class ProfilesService {
  private readonly logger = new Logger(ProfilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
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

  async submitVerification(
    userId: string,
    dto: SubmitVerificationDto,
    file: UploadFileLike | undefined,
    requestId?: string,
  ): Promise<MyProfileDto> {
    const parsed = this.parseVerificationFile(file);
    const last4 = this.normalizeDocumentLast4(dto.document_number);
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true, notificationPreference: true },
    });
    if (!current) {
      throw AppException.notFound('Profile not found');
    }
    if (current.profile?.verificationStatus === 'verified') {
      throw invalidVerificationState('verified', 'submit');
    }

    const path = `${userId}/${randomUUID()}.${parsed.detected.extension}`;
    await this.storage.putObject({
      bucket: VERIFICATION_DOCUMENT_BUCKET,
      path,
      body: parsed.buffer,
      contentType: parsed.detected.contentType,
      cacheControl: 'private, max-age=0, no-store',
    });
    const previousPath = current.profile?.verificationDocumentPath ?? null;
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`,
        );
        if (locked.length === 0) {
          throw AppException.notFound('Profile not found');
        }
        const fresh = await tx.user.findUnique({
          where: { id: userId },
          include: { profile: true, notificationPreference: true },
        });
        if (!fresh) {
          throw AppException.notFound('Profile not found');
        }
        if (fresh.profile?.verificationStatus === 'verified') {
          throw invalidVerificationState('verified', 'submit');
        }
        const now = new Date();
        const data = {
          verificationStatus: 'pending' as const,
          verificationDocumentType: dto.document_type,
          verificationDocumentPath: path,
          verificationDocumentLast4: last4,
          verificationSubmittedAt: now,
          verificationReviewedAt: null,
          verificationReviewNote: null,
        };
        if (fresh.profile) {
          await tx.profile.update({ where: { userId }, data });
        } else {
          await tx.profile.create({
            data: {
              userId,
              fullName: fresh.email.split('@')[0] || 'Rentok user',
              ...data,
            },
          });
        }
        await this.audit.record(
          {
            actorId: userId,
            action: 'verification.submitted',
            resourceType: 'user',
            resourceId: userId,
            metadata: {
              document_type: dto.document_type,
              has_document_number: last4 !== null,
            },
            requestId,
          },
          tx,
        );
        return tx.user.findUniqueOrThrow({
          where: { id: userId },
          include: { profile: true, notificationPreference: true },
        });
      });
      if (previousPath !== null && previousPath !== path) {
        await this.storage
          .deleteObject(VERIFICATION_DOCUMENT_BUCKET, previousPath)
          .catch((error: unknown) => {
            this.logger.warn(
              `Could not delete replaced verification document: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      }
      return this.toMyProfileDto(updated);
    } catch (error) {
      await this.storage.deleteObject(VERIFICATION_DOCUMENT_BUCKET, path).catch((cleanupError: unknown) => {
        this.logger.warn(
          `Could not clean up verification document after failure: ${
            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
          }`,
        );
      });
      throw error;
    }
  }

  async adminListVerifications(
    actor: AuthenticatedUser,
    query: AdminVerificationsQueryDto,
  ): Promise<Paginated<AdminVerificationDto>> {
    await assertActiveAdmin(this.prisma, actor.userId);
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, verificationCursorSchema) : null;
    const filters: Prisma.ProfileWhereInput[] = [{ verificationStatus: 'pending' }];
    if (cursor !== null) {
      const anchor = await this.prisma.profile.findFirst({
        where: { userId: cursor.i, verificationStatus: 'pending' },
        select: { verificationSubmittedAt: true },
      });
      if (!anchor || anchor.verificationSubmittedAt === null) {
        throw invalidCursorException();
      }
      const anchorDate = new Date(cursor.t);
      if (Number.isNaN(anchorDate.getTime())) {
        throw invalidCursorException();
      }
      filters.push({
        OR: [
          { verificationSubmittedAt: { gt: anchorDate } },
          {
            AND: [
              { verificationSubmittedAt: anchorDate },
              { userId: { gt: cursor.i } },
            ],
          },
        ],
      });
    }
    const rows = await this.prisma.profile.findMany({
      where: { AND: filters },
      include: ADMIN_VERIFICATION_INCLUDE,
      orderBy: [{ verificationSubmittedAt: 'asc' }, { userId: 'asc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last && last.verificationSubmittedAt
        ? encodeCursor({ t: last.verificationSubmittedAt.toISOString(), i: last.userId })
        : null;
    const items = await Promise.all(page.map((profile) => this.toAdminVerificationDto(profile)));
    return new Paginated(items, nextCursor, { limit, direction: 'asc' });
  }

  async reviewVerification(
    actor: AuthenticatedUser,
    targetUserId: string,
    dto: ReviewVerificationDto,
    requestId?: string,
  ): Promise<AdminVerificationDto> {
    await assertActiveAdmin(this.prisma, actor.userId);
    const note = normalizeOptionalText(dto.note);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const current = await tx.profile.findUnique({
        where: { userId: targetUserId },
        include: ADMIN_VERIFICATION_INCLUDE,
      });
      if (!current) {
        throw AppException.notFound('Verification request not found');
      }
      if (current.verificationStatus !== 'pending') {
        throw invalidVerificationState(current.verificationStatus, 'review');
      }
      const updated = await tx.profile.update({
        where: { userId: targetUserId },
        data: {
          verificationStatus: dto.decision,
          verificationReviewedAt: new Date(),
          verificationReviewNote: note,
        },
        include: ADMIN_VERIFICATION_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'verification.reviewed',
          resourceType: 'user',
          resourceId: targetUserId,
          metadata: {
            previous_status: 'pending',
            status: dto.decision,
            document_type: current.verificationDocumentType,
            ...(note !== null ? { note } : {}),
          },
          requestId,
        },
        tx,
      );
      const approved = dto.decision === 'verified';
      const notification = await this.notifications.create(
        {
          userId: targetUserId,
          type: 'account_action',
          title: approved ? 'Verification approved' : 'Verification rejected',
          body: approved
            ? 'Your Rentok identity verification has been approved.'
            : `Your Rentok identity verification was rejected.${note !== null ? ` Note: ${note}` : ''}`,
          payload: {
            action: approved ? 'verification_verified' : 'verification_rejected',
            verification_status: dto.decision,
            ...(note !== null ? { note } : {}),
          },
        },
        tx,
      );
      return { profile: updated, notification };
    });
    if (outcome.notification !== null) {
      this.notifications.deliver(outcome.notification);
    }
    return this.toAdminVerificationDto(outcome.profile);
  }

  private async toAdminVerificationDto(profile: AdminVerificationRecord): Promise<AdminVerificationDto> {
    let documentUrl: string | null = null;
    if (profile.verificationDocumentPath !== null) {
      try {
        documentUrl = await this.storage.signedUrl(
          VERIFICATION_DOCUMENT_BUCKET,
          profile.verificationDocumentPath,
          VERIFICATION_SIGNED_URL_TTL_SECONDS,
        );
      } catch (error) {
        this.logger.warn(
          `Could not sign verification document for ${profile.userId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return {
      user_id: profile.userId,
      email: profile.user.email,
      phone: profile.user.phone,
      full_name: profile.fullName,
      avatar_url: profile.avatarUrl,
      verification_status: profile.verificationStatus,
      document_type: profile.verificationDocumentType,
      document_last4: profile.verificationDocumentLast4,
      document_url: documentUrl,
      submitted_at: profile.verificationSubmittedAt ? profile.verificationSubmittedAt.toISOString() : null,
      reviewed_at: profile.verificationReviewedAt ? profile.verificationReviewedAt.toISOString() : null,
      review_note: profile.verificationReviewNote,
      created_at: profile.createdAt.toISOString(),
    };
  }

  private parseVerificationFile(file: UploadFileLike | undefined): ParsedVerificationFile {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw AppException.badRequest('A verification document is required', 'VALIDATION_ERROR', [
        { field: 'document', code: 'required', issue: 'Attach a PDF/JPG/PNG file in the "document" field' },
      ]);
    }
    if (file.buffer.length > MAX_DOCUMENT_BYTES) {
      throw new AppException('PAYLOAD_TOO_LARGE', 'Uploaded file is too large', 413, [
        { field: 'document', code: 'file_too_large', issue: 'Document must be at most 15 MB' },
      ]);
    }
    const detected = detectPdfJpgPng(file.buffer);
    if (detected === null) {
      throw new AppException(
        'UNSUPPORTED_MEDIA_TYPE',
        'Only PDF, JPG or PNG verification documents are supported',
        415,
      );
    }
    return { buffer: file.buffer, detected };
  }

  private normalizeDocumentLast4(value: string | undefined): string | null {
    if (value === undefined) {
      return null;
    }
    const normalized = value.replace(/[\s-]+/g, '').toUpperCase();
    if (normalized.length === 0) {
      return null;
    }
    if (normalized.length < 4) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        {
          field: 'document_number',
          code: 'invalid_length',
          issue: 'document_number must contain at least 4 letters or digits',
        },
      ]);
    }
    return normalized.slice(-4);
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
        verification_document_type: profile?.verificationDocumentType ?? null,
        verification_document_last4: profile?.verificationDocumentLast4 ?? null,
        verification_submitted_at: profile?.verificationSubmittedAt
          ? profile.verificationSubmittedAt.toISOString()
          : null,
        verification_reviewed_at: profile?.verificationReviewedAt
          ? profile.verificationReviewedAt.toISOString()
          : null,
        verification_review_note: profile?.verificationReviewNote ?? null,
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
