import { type OnModuleDestroy, type OnModuleInit, Injectable, Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { AppConfigService } from '../common/config/app-config.service';
import { TenanciesService } from '../tenancies/tenancies.service';
import { ApplicationsExpiryService } from './applications-expiry.service';
import { redisConnectionFromUrl } from './redis-connection';

export const EXPIRY_QUEUE_NAME = 'expiry';
export const EXPIRE_APPLICATIONS_JOB = 'expire-applications';
export const EXPIRE_APPLICATIONS_INTERVAL_MS = 10 * 60 * 1000;
export const EXPIRE_TENANCIES_JOB = 'expire-tenancies';
export const EXPIRE_TENANCIES_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Schedules the repeatable expiry jobs on BullMQ and processes them in-process.
 * Disabled in tests (the services are exercised directly) and during OpenAPI export (no infrastructure).
 */
@Injectable()
export class ExpirySchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExpirySchedulerService.name);
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly expiry: ApplicationsExpiryService,
    private readonly tenancies: TenanciesService,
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
          if (job.name === EXPIRE_APPLICATIONS_JOB) {
            return { expired: await this.expiry.expireOverdueApplications() };
          }
          if (job.name === EXPIRE_TENANCIES_JOB) {
            return { expired: await this.tenancies.expireUnconfirmedTenancies() };
          }
          return { expired: 0 };
        },
        { connection },
      );
      this.worker.on('failed', (job, error) => {
        this.logger.error(`Expiry job ${job?.id ?? 'unknown'} failed: ${error.message}`);
      });
      this.worker.on('error', (error) => {
        this.logger.warn(`Expiry worker error: ${error.message}`);
      });
      const schedules: { id: string; job: string; every: number }[] = [
        { id: 'expiry:applications', job: EXPIRE_APPLICATIONS_JOB, every: EXPIRE_APPLICATIONS_INTERVAL_MS },
        { id: 'expiry:tenancies', job: EXPIRE_TENANCIES_JOB, every: EXPIRE_TENANCIES_INTERVAL_MS },
      ];
      for (const schedule of schedules) {
        void this.queue
          .upsertJobScheduler(schedule.id, { every: schedule.every }, { name: schedule.job })
          .then(() => {
            this.logger.log(`Expiry job "${schedule.job}" scheduled every ${schedule.every}ms`);
          })
          .catch((error: unknown) => {
            this.logger.warn(
              `Could not schedule expiry job "${schedule.job}": ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
      }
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
