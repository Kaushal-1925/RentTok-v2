import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppConfigService } from '../common/config/app-config.service';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfigService) {
    super({
      datasources: { db: { url: config.databaseUrl } },
      // Integration tests subscribe to query events to assert bounded query counts.
      log: config.isTest ? [{ emit: 'event', level: 'query' }] : [],
    });
  }

  /** Lightweight connectivity probe used by readiness checks. */
  async ping(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
