import { Injectable } from '@nestjs/common';
import { Prisma, type Notification } from '@prisma/client';
import { z } from 'zod';
import type { AuthenticatedUser } from '../common/auth';
import { AppException, Paginated } from '../common/http';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { PushQueueService } from '../push/push-queue.service';
import { asPayloadRecord } from '../push/push.types';
import { RealtimeService } from '../realtime/realtime.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  DeviceTokenDto,
  NotificationDto,
  NotificationsQueryDto,
  NotificationDeliveryPreferencesDto,
  ReadAllResponseDto,
  RegisterDeviceTokenDto,
  UnreadCountDto,
  UpdateNotificationPreferencesDto,
} from './dto/notifications.dto';
import {
  applyNotificationPreferencePatch,
  isInAppEnabled,
  isNotificationType,
  resolveNotificationPreferences,
  type NotificationType,
  type NotificationTypePreference,
  type NotificationTypePreferencePatch,
} from './notification-prefs';

export interface CreateNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  payload?: Record<string, unknown>;
}

const notificationCursorSchema = z.union([
  z.object({ t: z.string(), i: z.string().uuid() }),
  z.object({ a: z.string().uuid() }),
]);
type NotificationCursor = z.infer<typeof notificationCursorSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDateCursor(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw invalidCursorException();
  }
  return date;
}

export function toNotificationDto(row: Notification): NotificationDto {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    payload: asPayloadRecord(row.payload),
    read_at: row.readAt !== null ? row.readAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

function toDeviceTokenDto(row: {
  id: string;
  token: string;
  platform: string;
  createdAt: Date;
  updatedAt: Date;
}): DeviceTokenDto {
  return {
    id: row.id,
    token: row.token,
    platform: row.platform,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * In-app notification persistence, REST read/preferences endpoints, realtime fan-out and push enqueue.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly push: PushQueueService,
  ) {}

  /**
   * Creates a notification row within the caller's transaction unless the recipient disabled
   * in-app delivery for this type. Returns null when suppressed.
   */
  async create(input: CreateNotificationInput, tx: Prisma.TransactionClient): Promise<Notification | null> {
    const preference = await tx.notificationPreference.findUnique({
      where: { userId: input.userId },
      select: { prefs: true },
    });
    if (!isInAppEnabled(preference?.prefs, input.type)) {
      return null;
    }
    return tx.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        ...(input.payload !== undefined ? { payload: input.payload as Prisma.InputJsonValue } : {}),
      },
    });
  }

  /** Publishes a committed notification to the recipient's realtime room and enqueues push dispatch. */
  deliver(notification: Notification): void {
    this.realtime.notificationNew(notification);
    this.push.enqueue(notification);
  }

  async list(user: AuthenticatedUser, query: NotificationsQueryDto): Promise<Paginated<NotificationDto>> {
    const limit = query.limit ?? 20;
    if (query.after !== undefined && query.cursor !== undefined) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'after', code: 'conflict', issue: 'Provide either after or cursor, not both' },
      ]);
    }
    const cursor: NotificationCursor | null =
      query.cursor !== undefined ? decodeCursor(query.cursor, notificationCursorSchema) : null;
    const afterId = query.after ?? (cursor !== null && 'a' in cursor ? cursor.a : undefined);

    const baseFilters: Prisma.NotificationWhereInput[] = [{ userId: user.userId }];
    if (query.unread === true) {
      baseFilters.push({ readAt: null });
    }

    if (afterId !== undefined) {
      const anchor = await this.prisma.notification.findFirst({
        where: { id: afterId, userId: user.userId },
        select: { id: true, createdAt: true },
      });
      if (!anchor) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          {
            field: query.after !== undefined ? 'after' : 'cursor',
            code: 'invalid_after',
            issue: 'The reference notification does not belong to this user',
          },
        ]);
      }
      const rows = await this.prisma.notification.findMany({
        where: {
          AND: [
            ...baseFilters,
            {
              OR: [
                { createdAt: { gt: anchor.createdAt } },
                { AND: [{ createdAt: anchor.createdAt }, { id: { gt: anchor.id } }] },
              ],
            },
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor = rows.length > limit && last ? encodeCursor({ a: last.id }) : null;
      return new Paginated(
        page.map(toNotificationDto),
        nextCursor,
        { limit, direction: 'asc' },
      );
    }

    const filters: Prisma.NotificationWhereInput[] = [...baseFilters];
    if (cursor !== null && 't' in cursor) {
      const anchorDate = parseDateCursor(cursor.t);
      filters.push({
        OR: [
          { createdAt: { lt: anchorDate } },
          { AND: [{ createdAt: anchorDate }, { id: { lt: cursor.i } }] },
        ],
      });
    }
    const rows = await this.prisma.notification.findMany({
      where: { AND: filters },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last ? encodeCursor({ t: last.createdAt.toISOString(), i: last.id }) : null;
    return new Paginated(
      page.map(toNotificationDto),
      nextCursor,
      { limit, direction: 'desc' },
    );
  }

  async unreadCount(user: AuthenticatedUser): Promise<UnreadCountDto> {
    const count = await this.prisma.notification.count({
      where: { userId: user.userId, readAt: null },
    });
    return { count };
  }

  async markRead(user: AuthenticatedUser, id: string): Promise<NotificationDto> {
    const existing = await this.prisma.notification.findFirst({
      where: { id, userId: user.userId },
    });
    if (!existing) {
      throw AppException.notFound('Notification not found');
    }
    if (existing.readAt !== null) {
      return toNotificationDto(existing);
    }
    const updated = await this.prisma.notification.update({
      where: { id: existing.id },
      data: { readAt: new Date() },
    });
    return toNotificationDto(updated);
  }

  async markAllRead(user: AuthenticatedUser): Promise<ReadAllResponseDto> {
    const result = await this.prisma.notification.updateMany({
      where: { userId: user.userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  async getPreferences(user: AuthenticatedUser): Promise<NotificationDeliveryPreferencesDto> {
    const row = await this.prisma.notificationPreference.findUnique({
      where: { userId: user.userId },
      select: { prefs: true },
    });
    return resolveNotificationPreferences(row?.prefs);
  }

  async updatePreferences(
    user: AuthenticatedUser,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationDeliveryPreferencesDto> {
    const patch: Partial<Record<NotificationType, NotificationTypePreferencePatch>> = {};
    for (const [type, raw] of Object.entries(dto.types)) {
      if (!isNotificationType(type)) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          { field: `types.${type}`, code: 'unknown_type', issue: 'Unknown notification type' },
        ]);
      }
      if (!isRecord(raw)) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          { field: `types.${type}`, code: 'invalid_type', issue: 'Preference must be an object' },
        ]);
      }
      for (const key of Object.keys(raw)) {
        if (key !== 'in_app' && key !== 'push') {
          throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
            {
              field: `types.${type}.${key}`,
              code: 'unknown_field',
              issue: 'Allowed fields are in_app and push',
            },
          ]);
        }
      }
      const change: NotificationTypePreferencePatch = {};
      let hasFlag = false;
      for (const flag of ['in_app', 'push'] as const) {
        const value = raw[flag];
        if (value === undefined) {
          continue;
        }
        if (typeof value !== 'boolean') {
          throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
            { field: `types.${type}.${flag}`, code: 'invalid_type', issue: 'Must be a boolean' },
          ]);
        }
        change[flag] = value;
        hasFlag = true;
      }
      if (!hasFlag) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          {
            field: `types.${type}`,
            code: 'empty',
            issue: 'Provide at least one of in_app or push',
          },
        ]);
      }
      patch[type] = change;
    }

    const existing = await this.prisma.notificationPreference.findUnique({
      where: { userId: user.userId },
      select: { prefs: true },
    });
    if (Object.keys(patch).length === 0) {
      return resolveNotificationPreferences(existing?.prefs);
    }
    const merged: Record<string, NotificationTypePreference> = applyNotificationPreferencePatch(
      existing?.prefs,
      patch,
    );
    const stored = merged as unknown as Prisma.InputJsonValue;
    await this.prisma.notificationPreference.upsert({
      where: { userId: user.userId },
      create: { userId: user.userId, prefs: stored },
      update: { prefs: stored },
    });
    return resolveNotificationPreferences(merged);
  }

  async registerDeviceToken(
    user: AuthenticatedUser,
    dto: RegisterDeviceTokenDto,
  ): Promise<{ created: boolean; token: DeviceTokenDto }> {
    const existing = await this.prisma.deviceToken.findUnique({
      where: { token: dto.token },
      select: { id: true },
    });
    const row = await this.prisma.deviceToken.upsert({
      where: { token: dto.token },
      create: { userId: user.userId, token: dto.token, platform: dto.platform },
      update: { userId: user.userId, platform: dto.platform },
    });
    return { created: existing === null, token: toDeviceTokenDto(row) };
  }

  async unregisterDeviceToken(user: AuthenticatedUser, token: string): Promise<void> {
    const trimmed = token.trim();
    if (trimmed === '') {
      return;
    }
    await this.prisma.deviceToken.deleteMany({ where: { userId: user.userId, token: trimmed } });
  }
}
