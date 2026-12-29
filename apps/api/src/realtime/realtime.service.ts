import { Injectable, Logger } from '@nestjs/common';
import type { Notification } from '@prisma/client';
import { AppConfigService } from '../common/config/app-config.service';
import { RedisService } from '../common/redis/redis.service';

export const REALTIME_EVENTS_CHANNEL = 'rentok:realtime:events';

export type RealtimeNamespace = 'chat' | 'applications' | 'notifications';

export interface RealtimeEventInput {
  namespace: RealtimeNamespace;
  event: string;
  rooms: string[];
  payload: Record<string, unknown>;
}

interface PublishedRealtimeEvent extends RealtimeEventInput {
  emitted_at: string;
}

function asRecord(value: object): Record<string, unknown> {
  return value as Record<string, unknown>;
}

/**
 * Publication hooks for realtime events. Events are published to a Redis channel **after** the
 * database commit; the Phase 6 Socket.IO gateways subscribe to the channel and fan out to rooms.
 * Until then this is a best-effort no-op for clients (publish failures never fail requests).
 */
@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
  ) {}

  publish(event: RealtimeEventInput): void {
    if (this.config.isOpenApiExport) {
      return;
    }
    void this.dispatch(event);
  }

  visitUpdated(visit: object, userIds: string[]): void {
    this.publish({
      namespace: 'applications',
      event: 'visit:updated',
      rooms: userIds.map((id) => `user:${id}`),
      payload: { visit: asRecord(visit) },
    });
  }

  applicationCreated(application: object, landlordId: string): void {
    this.publish({
      namespace: 'applications',
      event: 'application:created',
      rooms: [`user:${landlordId}`],
      payload: { application: asRecord(application) },
    });
  }

  applicationUpdated(application: object, userIds: string[], tenancyId?: string): void {
    this.publish({
      namespace: 'applications',
      event: 'application:updated',
      rooms: userIds.map((id) => `user:${id}`),
      payload: {
        application: asRecord(application),
        ...(tenancyId !== undefined ? { tenancy_id: tenancyId } : {}),
      },
    });
  }

  tenancyUpdated(tenancy: object, userIds: string[]): void {
    this.publish({
      namespace: 'applications',
      event: 'tenancy:updated',
      rooms: userIds.map((id) => `user:${id}`),
      payload: { tenancy: asRecord(tenancy) },
    });
  }

  messageNew(message: object, conversationId: string): void {
    this.publish({
      namespace: 'chat',
      event: 'message:new',
      rooms: [`conversation:${conversationId}`],
      payload: { message: asRecord(message), conversation_id: conversationId },
    });
  }

  messageRead(payload: {
    conversation_id: string;
    reader_id: string;
    up_to_message_id: string | null;
    read_at: string;
  }): void {
    this.publish({
      namespace: 'chat',
      event: 'message:read',
      rooms: [`conversation:${payload.conversation_id}`],
      payload: { ...payload },
    });
  }

  notificationNew(notification: Notification): void {
    this.publish({
      namespace: 'notifications',
      event: 'notification:new',
      rooms: [`user:${notification.userId}`],
      payload: {
        notification: {
          id: notification.id,
          type: notification.type,
          title: notification.title,
          body: notification.body,
          payload: notification.payload ?? null,
          read_at: notification.readAt ? notification.readAt.toISOString() : null,
          created_at: notification.createdAt.toISOString(),
        },
      },
    });
  }

  private async dispatch(event: RealtimeEventInput): Promise<void> {
    try {
      const client = this.redis.client;
      if (client.status === 'wait') {
        await client.connect();
      }
      const message: PublishedRealtimeEvent = { ...event, emitted_at: new Date().toISOString() };
      await client.publish(REALTIME_EVENTS_CHANNEL, JSON.stringify(message));
    } catch {
      this.logger.warn(`Realtime event "${event.event}" could not be published to Redis`);
    }
  }
}
