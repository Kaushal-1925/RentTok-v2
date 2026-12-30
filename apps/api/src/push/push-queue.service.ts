import { type OnModuleDestroy, type OnModuleInit, Injectable, Logger } from '@nestjs/common';
import type { Notification } from '@prisma/client';
import { Queue, Worker } from 'bullmq';
import { AppConfigService } from '../common/config/app-config.service';
import { redisConnectionFromUrl } from '../jobs/redis-connection';
import { isNotificationType, isPushEnabled } from '../notifications/notification-prefs';
import { PrismaService } from '../prisma/prisma.service';
import { PushDriverService } from './push-driver.service';
import {
  PUSH_QUEUE_NAME,
  PUSH_SEND_JOB,
  asPayloadRecord,
  buildPushData,
  type PushJobData,
  type PushProcessResult,
} from './push.types';

/**
 * BullMQ producer/worker for FCM push dispatch. Disabled in tests and during OpenAPI export;
 * the worker re-checks preferences at delivery time so preference changes take effect immediately.
 */
@Injectable()
export class PushQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PushQueueService.name);
  private queue: Queue<PushJobData> | null = null;
  private worker: Worker<PushJobData, PushProcessResult> | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly driver: PushDriverService,
  ) {}

  onModuleInit(): void {
    if (this.config.isTest || this.config.isOpenApiExport) {
      return;
    }
    try {
      const connection = redisConnectionFromUrl(this.config.redisUrl);
      this.queue = new Queue<PushJobData>(PUSH_QUEUE_NAME, { connection });
      this.worker = new Worker<PushJobData, PushProcessResult>(
        PUSH_QUEUE_NAME,
        async (job): Promise<PushProcessResult> => {
          if (job.name === PUSH_SEND_JOB) {
            return this.process(job.data);
          }
          return { delivered: 0, failed: 0, invalidTokens: [], skipped: 'no_tokens' };
        },
        { connection, concurrency: 5 },
      );
      this.worker.on('failed', (job, error) => {
        this.logger.error(`Push job ${job?.id ?? 'unknown'} failed: ${error.message}`);
      });
      this.worker.on('error', (error) => {
        this.logger.warn(`Push worker error: ${error.message}`);
      });
      this.logger.log(`Push queue "${PUSH_QUEUE_NAME}" worker started`);
    } catch (error) {
      this.logger.warn(`Push queue disabled: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.worker?.close();
    } catch {
      // best-effort shutdown
    }
    try {
      await this.queue?.close();
    } catch {
      // best-effort shutdown
    }
  }

  enqueue(notification: Notification): void {
    if (this.config.isTest || this.config.isOpenApiExport) {
      return;
    }
    const queue = this.queue;
    if (queue === null) {
      this.logger.warn(`Push queue unavailable; skipping notification ${notification.id}`);
      return;
    }
    const job: PushJobData = {
      notification_id: notification.id,
      user_id: notification.userId,
      type: notification.type,
      title: notification.title,
      body: notification.body,
      payload: asPayloadRecord(notification.payload),
    };
    void queue
      .add(PUSH_SEND_JOB, job, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Could not enqueue push job for notification ${notification.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  async process(job: PushJobData): Promise<PushProcessResult> {
    const preference = await this.prisma.notificationPreference.findUnique({
      where: { userId: job.user_id },
      select: { prefs: true },
    });
    if (isNotificationType(job.type) && !isPushEnabled(preference?.prefs, job.type)) {
      return { delivered: 0, failed: 0, invalidTokens: [], skipped: 'preference' };
    }
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId: job.user_id },
      select: { token: true },
    });
    if (tokens.length === 0) {
      return { delivered: 0, failed: 0, invalidTokens: [], skipped: 'no_tokens' };
    }
    const result = await this.driver.send(
      tokens.map((row) => row.token),
      { title: job.title, body: job.body, data: buildPushData(job) },
    );
    if (result.invalidTokens.length > 0) {
      try {
        await this.prisma.deviceToken.deleteMany({
          where: { userId: job.user_id, token: { in: result.invalidTokens } },
        });
      } catch (error) {
        this.logger.warn(
          `Could not delete invalid device tokens: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return result;
  }
}
