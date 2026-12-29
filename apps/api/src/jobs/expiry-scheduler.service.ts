import { type OnModuleDestroy, type OnModuleInit, Injectable, Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { AppConfigService } from '../common/config/app-config.service';
import { ApplicationsExpiryService } from './applications-expiry.service';
import { redisConnectionFromUrl } from './redis-connection';

export const EXPIRY_QUEUE_NAME = 'expiry';
export const EXPIRE_APPLICATIONS_JOB = 'expire-applications';
export const EXPIRE_APPLICATIONS_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Schedules the repeatable expiry job on BullMQ and processes it in-process.
 * Disabled in tests (the service is exercised directly) and during OpenAPI export (no infrastructure).
 */
@Injectable()
export class ExpirySchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExpirySchedulerService.name);
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly expiry: ApplicationsExpiryService,
  ) {}

  onModuleInit(): void {
    if (this.config.isTest || this.config.isOpenApiExport) {
      return;
    }
    try {
      const connection = redisConnectionFromUrl(this.config.redisUrl);
      this.queue = new Queue(EXPIRY_QUEUE_NAME, { connection });
      this.worker = new Worker(
        EXPIRY_QUEUE_NAME,
        async (job): Promise<{ expired: number }> => {
          if (job.name !== EXPIRE_APPLICATIONS_JOB) {
            return { expired: 0 };
          }
          const expired = await this.expiry.expireOverdueApplications();
          return { expired };
        },
        { connection },
      );
      this.worker.on('failed', (job, error) => {
        this.logger.error(`Expiry job ${job?.id ?? 'unknown'} failed: ${error.message}`);
      });
      this.worker.on('error', (error) => {
        this.logger.warn(`Expiry worker error: ${error.message}`);
      });
      void this.queue
        .upsertJobScheduler(
          'expiry:applications',
          { every: EXPIRE_APPLICATIONS_INTERVAL_MS },
          { name: EXPIRE_APPLICATIONS_JOB },
        )
        .then(() => {
          this.logger.log(`Expiry job scheduled every ${EXPIRE_APPLICATIONS_INTERVAL_MS}ms`);
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `Could not schedule expiry job: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    } catch (error) {
      this.logger.warn(
        `Expiry scheduler disabled: ${error instanceof Error ? error.message : String(error)}`,
      );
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
}
