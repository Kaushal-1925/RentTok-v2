import { Injectable } from '@nestjs/common';
import { Prisma, type Notification, type ReportStatus } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { assertActiveAdmin } from '../common/auth/admin.guard';
import { AppException, Paginated } from '../common/http';
import { normalizeOptionalText } from '../common/input';
import {
  LISTING_SUMMARY_SELECT,
  USER_CARD_SELECT,
  toListingSummary,
  toUserCard,
} from '../common/interactions';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage';
import type {
  AdminReportDto,
  AdminReportsQueryDto,
  CreateReportDto,
  MyReportsQueryDto,
  ReportDto,
  UpdateReportDto,
} from './dto/reports.dto';
import { assertReportTransition } from './report-state';

const reportCursorSchema = z.object({ i: z.string().uuid() });

const REPORT_ADMIN_INCLUDE = {
  reporter: { select: USER_CARD_SELECT },
  reportedUser: { select: USER_CARD_SELECT },
  listing: { select: LISTING_SUMMARY_SELECT },
} satisfies Prisma.ReportInclude;

type ReportAdminRecord = Prisma.ReportGetPayload<{ include: typeof REPORT_ADMIN_INCLUDE }>;

function toReportDto(report: Prisma.ReportGetPayload<object>): ReportDto {
  return {
    id: report.id,
    reporter_id: report.reporterId,
    listing_id: report.listingId,
    reported_user_id: report.reportedUserId,
    reason: report.reason,
    description: report.description,
    status: report.status,
    resolution_note: report.resolutionNote,
    resolved_by: report.resolvedById,
    created_at: report.createdAt.toISOString(),
    updated_at: report.updatedAt.toISOString(),
  };
}

function toAdminReportDto(storage: StorageService, report: ReportAdminRecord): AdminReportDto {
  return {
    ...toReportDto(report),
    reporter: toUserCard(report.reporter),
    listing: report.listing ? toListingSummary(storage, report.listing) : null,
    reported_user: report.reportedUser ? toUserCard(report.reportedUser) : null,
  };
}

function reportNotificationBody(status: ReportStatus): string {
  switch (status) {
    case 'under_review':
      return 'Your report is now under review by our moderation team.';
    case 'resolved':
      return 'Your report has been resolved. Thank you for helping keep Rentok safe.';
    case 'dismissed':
      return 'Your report has been reviewed and dismissed.';
    default:
      return 'Your report has been updated.';
  }
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(user: AuthenticatedUser, dto: CreateReportDto, requestId?: string): Promise<ReportDto> {
    if (dto.listing_id === undefined && dto.reported_user_id === undefined) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        {
          field: 'target',
          code: 'required',
          issue: 'Provide listing_id and/or reported_user_id',
        },
      ]);
    }
    const description = dto.description.trim();
    if (description.length < 10 || description.length > 2000) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'description', code: 'invalid_length', issue: 'description must be 10-2000 characters' },
      ]);
    }

    if (dto.reported_user_id !== undefined) {
      if (dto.reported_user_id === user.userId) {
        throw selfReportException('reported_user_id');
      }
      const targetUser = await this.prisma.user.findUnique({
        where: { id: dto.reported_user_id },
        select: { id: true },
      });
      if (!targetUser) {
        throw AppException.notFound('Reported user not found');
      }
    }

    if (dto.listing_id !== undefined) {
      const listing = await this.prisma.listing.findUnique({
        where: { id: dto.listing_id },
        select: { id: true, landlordId: true },
      });
      if (!listing) {
        throw AppException.notFound('Listing not found');
      }
      if (listing.landlordId === user.userId) {
        throw selfReportException('listing_id');
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const report = await tx.report.create({
        data: {
          reporterId: user.userId,
          listingId: dto.listing_id ?? null,
          reportedUserId: dto.reported_user_id ?? null,
          reason: dto.reason,
          description,
        },
      });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'report.created',
          resourceType: 'report',
          resourceId: report.id,
          metadata: {
            listing_id: report.listingId,
            reported_user_id: report.reportedUserId,
            reason: report.reason,
          },
          requestId,
        },
        tx,
      );
      return report;
    });
    return toReportDto(created);
  }

  async listMine(
    user: AuthenticatedUser,
    query: MyReportsQueryDto,
  ): Promise<Paginated<ReportDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, reportCursorSchema) : null;
    const filters: Prisma.ReportWhereInput[] = [{ reporterId: user.userId }];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (cursor !== null) {
      const owned = await this.prisma.report.findFirst({
        where: { id: cursor.i, reporterId: user.userId },
        select: { id: true },
      });
      if (!owned) {
        throw invalidCursorException();
      }
    }
    const rows = await this.prisma.report.findMany({
      where: { AND: filters },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map(toReportDto),
      nextCursor,
      { limit },
    );
  }

  async adminList(
    user: AuthenticatedUser,
    query: AdminReportsQueryDto,
  ): Promise<Paginated<AdminReportDto>> {
    await assertActiveAdmin(this.prisma, user.userId);
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, reportCursorSchema) : null;
    const filters: Prisma.ReportWhereInput[] = [];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.reason !== undefined) {
      filters.push({ reason: query.reason });
    }
    if (cursor !== null) {
      const exists = await this.prisma.report.findUnique({
        where: { id: cursor.i },
        select: { id: true },
      });
      if (!exists) {
        throw invalidCursorException();
      }
    }
    const rows = await this.prisma.report.findMany({
      where: { AND: filters },
      include: REPORT_ADMIN_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(
      page.map((row) => toAdminReportDto(this.storage, row)),
      nextCursor,
      { limit },
    );
  }

  async adminUpdate(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateReportDto,
    requestId?: string,
  ): Promise<AdminReportDto> {
    await assertActiveAdmin(this.prisma, user.userId);
    const outcome = await this.prisma.$transaction(async (tx) => {
      const current = await tx.report.findUnique({
        where: { id },
        include: REPORT_ADMIN_INCLUDE,
      });
      if (!current) {
        throw AppException.notFound('Report not found');
      }
      assertReportTransition(current.status, dto.status);
      const resolutionNote =
        dto.resolution_note !== undefined
          ? normalizeOptionalText(dto.resolution_note)
          : current.resolutionNote;
      const final = dto.status === 'resolved' || dto.status === 'dismissed';
      const updated = await tx.report.update({
        where: { id },
        data: {
          status: dto.status,
          resolutionNote,
          resolvedById: final ? user.userId : current.resolvedById,
        },
        include: REPORT_ADMIN_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'report.updated',
          resourceType: 'report',
          resourceId: updated.id,
          metadata: {
            from_status: current.status,
            to_status: updated.status,
            ...(resolutionNote !== null ? { resolution_note: resolutionNote } : {}),
            reason: current.reason,
          },
          requestId,
        },
        tx,
      );
      const notifications: Notification[] = [];
      const notification = await this.notifications.create(
        {
          userId: current.reporterId,
          type: 'report_updated',
          title: 'Report updated',
          body: reportNotificationBody(dto.status),
          payload: {
            report_id: updated.id,
            status: updated.status,
            resolution_note: updated.resolutionNote,
          },
        },
        tx,
      );
      if (notification !== null) {
        notifications.push(notification);
      }
      return { report: updated, notifications };
    });
    for (const notification of outcome.notifications) {
      this.notifications.deliver(notification);
    }
    return toAdminReportDto(this.storage, outcome.report);
  }
}

function selfReportException(field: string): AppException {
  return AppException.unprocessable('You cannot report yourself or your own listing', 'SELF_REPORT', [
    { field, code: 'self_report', issue: 'Choose another user or listing' },
  ]);
}

