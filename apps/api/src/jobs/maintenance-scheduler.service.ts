import { type OnModuleDestroy, type OnModuleInit, Injectable, Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { AppConfigService } from '../common/config/app-config.service';
import { redisConnectionFromUrl } from './redis-connection';
import { MaintenanceService } from './maintenance.service';

export const MAINTENANCE_QUEUE_NAME = 'maintenance';
export const MAINTENANCE_TIDY_JOB = 'tidy-up';
export const MAINTENANCE_TIDY_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Schedules the repeatable notification-retention job on BullMQ and processes it in-process.
 * Disabled in tests (the service is exercised directly) and during OpenAPI export.
 */
@Injectable()
export class MaintenanceSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceSchedulerService.name);
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    if (this.config.isTest || this.config.isOpenApiExport) {
      return;
    }
    try {
      const connection = redisConnectionFromUrl(this.config.redisUrl);
      this.queue = new Queue(MAINTENANCE_QUEUE_NAME, { connection });
      this.worker = new Worker(
        MAINTENANCE_QUEUE_NAME,
        async (job): Promise<{ deleted: number }> => {
          if (job.name === MAINTENANCE_TIDY_JOB) {
            return { deleted: await this.maintenance.tidyUp() };
          }
          return { deleted: 0 };
        },
        { connection },
      );
      this.worker.on('failed', (job, error) => {
        this.logger.error(`Maintenance job ${job?.id ?? 'unknown'} failed: ${error.message}`);
      });
      this.worker.on('error', (error) => {
        this.logger.warn(`Maintenance worker error: ${error.message}`);
      });
      void this.queue
        .upsertJobScheduler(
          'maintenance:tidy',
          { every: MAINTENANCE_TIDY_INTERVAL_MS },
          { name: MAINTENANCE_TIDY_JOB },
        )
        .then(() => {
          this.logger.log(`Maintenance job "${MAINTENANCE_TIDY_JOB}" scheduled every ${MAINTENANCE_TIDY_INTERVAL_MS}ms`);
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `Could not schedule maintenance job "${MAINTENANCE_TIDY_JOB}": ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
    } catch (error) {
      this.logger.warn(
        `Maintenance scheduler disabled: ${error instanceof Error ? error.message : String(error)}`,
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
