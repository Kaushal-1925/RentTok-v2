import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, type ThrottlerModuleOptions } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { LoggerModule } from 'nestjs-pino';
import { AdminModule } from './admin/admin.module';
import { ApplicationsModule } from './applications/applications.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AppThrottlerGuard, JwtAuthGuard } from './common/auth';
import { ConversationsModule } from './conversations/conversations.module';
import { AppConfigModule } from './common/config/app-config.module';
import { AppConfigService } from './common/config/app-config.service';
import { RedisModule } from './common/redis/redis.module';
import { FavoritesModule } from './favorites/favorites.module';
import { HealthModule } from './health/health.module';
import { JobsModule } from './jobs/jobs.module';
import { ListingsModule } from './listings/listings.module';
import { NotificationsModule } from './notifications/notifications.module';
import { RealtimeModule } from './realtime/realtime.module';
import { ReportsModule } from './reports/reports.module';
import { ReviewsModule } from './reviews/reviews.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProfilesModule } from './profiles/profiles.module';
import { RentRecordsModule } from './rent-records/rent-records.module';
import { SearchModule } from './search/search.module';
import { StorageModule } from './storage';
import { TenanciesModule } from './tenancies/tenancies.module';
import { UsersModule } from './users/users.module';
import { VisitsModule } from './visits/visits.module';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

interface PrettyTransport {
  target: string;
  options: Record<string, unknown>;
}

function resolvePrettyTransport(config: AppConfigService): PrettyTransport | undefined {
  if (!config.logPretty) {
    return undefined;
  }
  try {
    createRequire(__filename).resolve('pino-pretty');
    return {
      target: 'pino-pretty',
      options: { singleLine: true, colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' },
    };
  } catch {
    return undefined;
  }
}

function buildThrottlerOptions(config: AppConfigService): ThrottlerModuleOptions {
  // One global bucket (120 req/min/IP); stricter per-route buckets (e.g. /auth 10 req/min)
  // override it with @Throttle() on the controller.
  const base: ThrottlerModuleOptions = {
    throttlers: [{ name: 'default', ttl: 60_000, limit: config.isTest ? 10_000 : 120 }],
    errorMessage: 'Too many requests. Please try again later.',
  };
  if (config.isOpenApiExport) {
    return base;
  }
  return { ...base, storage: new ThrottlerStorageRedisService(config.redisUrl) };
}

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.logLevel,
          genReqId: (req, res) => {
            const header = req.headers['x-request-id'];
            const candidate = Array.isArray(header) ? header[0] : header;
            const id = candidate && REQUEST_ID_PATTERN.test(candidate) ? candidate : randomUUID();
            res.setHeader('x-request-id', id);
            return id;
          },
          redact: {
            paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
            censor: '[REDACTED]',
          },
          autoLogging: {
            ignore: (req) => {
              const url = req.url ?? '';
              return url === '/health/live' || url === '/health/ready';
            },
          },
          transport: resolvePrettyTransport(config),
        },
      }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: buildThrottlerOptions,
    }),
    PrismaModule,
    RedisModule,
    StorageModule,
    AuditModule,
    NotificationsModule,
    RealtimeModule,
    UsersModule,
    AuthModule,
    ProfilesModule,
    SearchModule,
    ListingsModule,
    FavoritesModule,
    VisitsModule,
    ApplicationsModule,
    TenanciesModule,
    RentRecordsModule,
    ReviewsModule,
    ReportsModule,
    ConversationsModule,
    JobsModule,
    AdminModule,
    HealthModule,
  ],
  providers: [
    // JwtAuthGuard runs first so authenticated callers are attached before rate limiting
    // (AppThrottlerGuard tracks authenticated users by id and anonymous traffic by IP).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
  ],
})
export class AppModule {}
