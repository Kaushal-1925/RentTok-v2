import { Injectable } from '@nestjs/common';
import { type Prisma, type UserRole } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { GotrueClient } from '../auth/gotrue.client';
import type { AuthenticatedUser } from '../common/auth';
import { assertActiveAdmin } from '../common/auth/admin.guard';
import { AppException, Paginated } from '../common/http';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AdminAuditLogDto,
  AdminAuditLogRecord,
  AdminAuditLogsQueryDto,
  AdminStatsDto,
  AdminUserDetailDto,
  AdminUserDto,
  AdminUserRecord,
  AdminUsersQueryDto,
  UpdateUserRoleDto,
} from './dto/admin-users.dto';

const cursorSchema = z.object({ i: z.string().uuid() });
const RECENT_AUDIT_LIMIT = 10;

const AUDIT_INCLUDE = {
  actor: { select: { id: true, profile: { select: { fullName: true, avatarUrl: true } } } },
} satisfies Prisma.AuditLogInclude;

const USER_PROFILE_INCLUDE = { profile: true } satisfies Prisma.UserInclude;

function metadataRecord(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function toAdminUserDto(user: AdminUserRecord): AdminUserDto {
  const profile = user.profile;
  return {
    id: user.id,
    auth_user_id: user.authUserId,
    email: user.email,
    phone: user.phone,
    role: user.role,
    account_status: user.accountStatus,
    profile: profile
      ? {
          full_name: profile.fullName,
          avatar_url: profile.avatarUrl,
          bio: profile.bio,
          phone_verified: profile.phoneVerified,
          email_verified: profile.emailVerified,
          verification_status: profile.verificationStatus,
          verification_document_type: profile.verificationDocumentType,
          verification_document_last4: profile.verificationDocumentLast4,
          verification_submitted_at: profile.verificationSubmittedAt
            ? profile.verificationSubmittedAt.toISOString()
            : null,
          verification_reviewed_at: profile.verificationReviewedAt
            ? profile.verificationReviewedAt.toISOString()
            : null,
          verification_review_note: profile.verificationReviewNote,
          created_at: profile.createdAt.toISOString(),
          updated_at: profile.updatedAt.toISOString(),
        }
      : null,
    created_at: user.createdAt.toISOString(),
    updated_at: user.updatedAt.toISOString(),
  };
}

function toAdminAuditLogDto(log: AdminAuditLogRecord): AdminAuditLogDto {
  return {
    id: log.id,
    actor_id: log.actorId,
    actor: log.actor
      ? {
          id: log.actor.id,
          full_name: log.actor.profile?.fullName ?? 'Rentok user',
          avatar_url: log.actor.profile?.avatarUrl ?? null,
        }
      : null,
    action: log.action,
    resource_type: log.resourceType,
    resource_id: log.resourceId,
    metadata: metadataRecord(log.metadata),
    request_id: log.requestId,
    created_at: log.createdAt.toISOString(),
  };
}

function invalidAccountState(status: string, action: string): AppException {
  return new AppException(
    'INVALID_STATE_TRANSITION',
    `Account in status "${status}" cannot apply action "${action}"`,
    400,
    [
      {
        field: 'account_status',
        code: 'invalid_transition',
        issue: `Action "${action}" is not allowed from "${status}"`,
      },
    ],
  );
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gotrue: GotrueClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async listUsers(
    actor: AuthenticatedUser,
    query: AdminUsersQueryDto,
  ): Promise<Paginated<AdminUserDto>> {
    await assertActiveAdmin(this.prisma, actor.userId);
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, cursorSchema) : null;
    const filters: Prisma.UserWhereInput[] = [];
    if (query.role !== undefined) {
      filters.push({ role: query.role });
    }
    if (query.status !== undefined) {
      filters.push({ accountStatus: query.status });
    }
    if (query.q !== undefined && query.q.length > 0) {
      filters.push({
        OR: [
          { email: { contains: query.q, mode: 'insensitive' } },
          { phone: { contains: query.q } },
          { profile: { is: { fullName: { contains: query.q, mode: 'insensitive' } } } },
        ],
      });
    }
    if (cursor !== null) {
      const exists = await this.prisma.user.findUnique({
        where: { id: cursor.i },
        select: { id: true },
      });
      if (!exists) {
        throw invalidCursorException();
      }
    }
    const rows = await this.prisma.user.findMany({
      where: { AND: filters },
      include: USER_PROFILE_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map(toAdminUserDto),
      nextCursor,
      { limit },
    );
  }

  async getUser(actor: AuthenticatedUser, id: string): Promise<AdminUserDetailDto> {
    await assertActiveAdmin(this.prisma, actor.userId);
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: USER_PROFILE_INCLUDE,
    });
    if (!user) {
      throw AppException.notFound('User not found');
    }
    const logs = await this.prisma.auditLog.findMany({
      where: {
        OR: [
          { actorId: id },
          { resourceType: 'user', resourceId: id },
        ],
      },
      include: AUDIT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: RECENT_AUDIT_LIMIT,
    });
    return {
      ...toAdminUserDto(user),
      recent_audit_logs: logs.map(toAdminAuditLogDto),
    };
  }

  async suspendUser(
    actor: AuthenticatedUser,
    id: string,
    reasonInput: string,
    requestId?: string,
  ): Promise<AdminUserDto> {
    await assertActiveAdmin(this.prisma, actor.userId);
    if (id === actor.userId) {
      throw AppException.forbidden('You cannot suspend your own account');
    }
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, authUserId: true, role: true, accountStatus: true },
    });
    if (!target) {
      throw AppException.notFound('User not found');
    }
    if (target.role === 'admin') {
      throw AppException.forbidden('Administrator accounts cannot be suspended through the API');
    }
    if (target.accountStatus !== 'active') {
      throw invalidAccountState(target.accountStatus, 'suspend');
    }
    const reason = reasonInput.trim();
    await this.gotrue.adminLogoutUser(target.authUserId);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { accountStatus: 'suspended' },
        include: USER_PROFILE_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'user.suspended',
          resourceType: 'user',
          resourceId: id,
          metadata: { previous_status: 'active', status: 'suspended', reason },
          requestId,
        },
        tx,
      );
      const notification = await this.notifications.create(
        {
          userId: id,
          type: 'account_action',
          title: 'Account suspended',
          body: `Your Rentok account has been suspended. Reason: ${reason}`,
          payload: { action: 'suspended', account_status: 'suspended', reason },
        },
        tx,
      );
      return { user: updated, notification };
    });
    if (outcome.notification !== null) {
      this.notifications.deliver(outcome.notification);
    }
    return toAdminUserDto(outcome.user);
  }

  async reactivateUser(
    actor: AuthenticatedUser,
    id: string,
    requestId?: string,
  ): Promise<AdminUserDto> {
    await assertActiveAdmin(this.prisma, actor.userId);
    if (id === actor.userId) {
      throw AppException.forbidden('You cannot reactivate your own account');
    }
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, accountStatus: true },
    });
    if (!target) {
      throw AppException.notFound('User not found');
    }
    if (target.role === 'admin') {
      throw AppException.forbidden('Administrator accounts cannot be changed through the API');
    }
    if (target.accountStatus !== 'suspended') {
      throw invalidAccountState(target.accountStatus, 'reactivate');
    }
    const outcome = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { accountStatus: 'active' },
        include: USER_PROFILE_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'user.reactivated',
          resourceType: 'user',
          resourceId: id,
          metadata: { previous_status: 'suspended', status: 'active' },
          requestId,
        },
        tx,
      );
      const notification = await this.notifications.create(
        {
          userId: id,
          type: 'account_action',
          title: 'Account reactivated',
          body: 'Your Rentok account has been reactivated.',
          payload: { action: 'reactivated', account_status: 'active' },
        },
        tx,
      );
      return { user: updated, notification };
    });
    if (outcome.notification !== null) {
      this.notifications.deliver(outcome.notification);
    }
    return toAdminUserDto(outcome.user);
  }

  async updateUserRole(
    actor: AuthenticatedUser,
    id: string,
    dto: UpdateUserRoleDto,
    requestId?: string,
  ): Promise<AdminUserDto> {
    await assertActiveAdmin(this.prisma, actor.userId);
    if (id === actor.userId) {
      throw AppException.forbidden('You cannot change your own role');
    }
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, accountStatus: true },
    });
    if (!target) {
      throw AppException.notFound('User not found');
    }
    if (target.role === 'admin') {
      throw AppException.forbidden('Administrator roles cannot be changed through the API');
    }
    if (target.role === dto.role) {
      const current = await this.prisma.user.findUniqueOrThrow({
        where: { id },
        include: USER_PROFILE_INCLUDE,
      });
      return toAdminUserDto(current);
    }
    const previousRole: UserRole = target.role;
    const outcome = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { role: dto.role },
        include: USER_PROFILE_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'user.role_changed',
          resourceType: 'user',
          resourceId: id,
          metadata: { from: previousRole, to: dto.role },
          requestId,
        },
        tx,
      );
      const notification = await this.notifications.create(
        {
          userId: id,
          type: 'account_action',
          title: 'Account role updated',
          body: `Your Rentok account role was changed from ${previousRole} to ${dto.role}.`,
          payload: { action: 'role_changed', from: previousRole, to: dto.role },
        },
        tx,
      );
      return { user: updated, notification };
    });
    if (outcome.notification !== null) {
      this.notifications.deliver(outcome.notification);
    }
    return toAdminUserDto(outcome.user);
  }

  async getStats(actor: AuthenticatedUser): Promise<AdminStatsDto> {
    await assertActiveAdmin(this.prisma, actor.userId);
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [userGroups, listingGroups, applicationGroups, tenancyGroups, openReports, newUsers, newListings] =
      await Promise.all([
        this.prisma.user.groupBy({
          by: ['accountStatus'],
          _count: { _all: true },
        }),
        this.prisma.listing.groupBy({
          by: ['status'],
          _count: { _all: true },
        }),
        this.prisma.rentalApplication.groupBy({
          by: ['applicationStatus'],
          _count: { _all: true },
        }),
        this.prisma.tenancy.groupBy({
          by: ['tenancyStatus'],
          _count: { _all: true },
        }),
        this.prisma.report.count({ where: { status: 'open' } }),
        this.prisma.user.count({ where: { createdAt: { gte: cutoff } } }),
        this.prisma.listing.count({ where: { createdAt: { gte: cutoff } } }),
      ]);

    const users = { total: 0, active: 0, suspended: 0 };
    for (const group of userGroups) {
      const count = group._count._all;
      users.total += count;
      if (group.accountStatus === 'active') {
        users.active = count;
      }
      if (group.accountStatus === 'suspended') {
        users.suspended = count;
      }
    }
    const listings = { total: 0, active: 0, pending_review: 0 };
    for (const group of listingGroups) {
      const count = group._count._all;
      listings.total += count;
      if (group.status === 'active') {
        listings.active = count;
      }
      if (group.status === 'pending_review') {
        listings.pending_review = count;
      }
    }
    const byStatus = {
      pending: 0,
      under_review: 0,
      accepted: 0,
      rejected: 0,
      withdrawn: 0,
      expired: 0,
    };
    let totalApplications = 0;
    for (const group of applicationGroups) {
      const count = group._count._all;
      totalApplications += count;
      byStatus[group.applicationStatus] = count;
    }
    const tenancies = { active: 0, completed: 0 };
    for (const group of tenancyGroups) {
      if (group.tenancyStatus === 'active') {
        tenancies.active = group._count._all;
      }
      if (group.tenancyStatus === 'completed') {
        tenancies.completed = group._count._all;
      }
    }
    return {
      users,
      listings,
      applications: { total: totalApplications, by_status: byStatus },
      tenancies,
      reports: { open: openReports },
      new_users_7d: newUsers,
      new_listings_7d: newListings,
    };
  }

  async listAuditLogs(
    actor: AuthenticatedUser,
    query: AdminAuditLogsQueryDto,
  ): Promise<Paginated<AdminAuditLogDto>> {
    await assertActiveAdmin(this.prisma, actor.userId);
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, cursorSchema) : null;
    const filters: Prisma.AuditLogWhereInput[] = [];
    if (query.actor_id !== undefined) {
      filters.push({ actorId: query.actor_id });
    }
    if (query.resource_type !== undefined) {
      filters.push({ resourceType: query.resource_type });
    }
    if (query.resource_id !== undefined) {
      filters.push({ resourceId: query.resource_id });
    }
    if (query.action !== undefined) {
      filters.push({ action: query.action });
    }
    const from = query.from !== undefined ? new Date(query.from) : null;
    const to = query.to !== undefined ? new Date(query.to) : null;
    if (from !== null && to !== null && from.getTime() > to.getTime()) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'from', code: 'invalid_range', issue: 'from must be before or equal to to' },
      ]);
    }
    if (from !== null || to !== null) {
      filters.push({
        createdAt: {
          ...(from !== null ? { gte: from } : {}),
          ...(to !== null ? { lte: to } : {}),
        },
      });
    }
    if (cursor !== null) {
      const exists = await this.prisma.auditLog.findUnique({
        where: { id: cursor.i },
        select: { id: true },
      });
      if (!exists) {
        throw invalidCursorException();
      }
    }
    const rows = await this.prisma.auditLog.findMany({
      where: { AND: filters },
      include: AUDIT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map(toAdminAuditLogDto),
      nextCursor,
      { limit },
    );
  }
}
