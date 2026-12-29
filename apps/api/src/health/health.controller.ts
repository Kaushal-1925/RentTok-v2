import { access, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/auth';
import { AppConfigService } from '../common/config/app-config.service';
import { RawResponse } from '../common/http/raw-response.decorator';
import { RedisService } from '../common/redis/redis.service';
import { PrismaService } from '../prisma/prisma.service';

interface ReadyResponseLike {
  status(code: number): { json(body: unknown): unknown };
}

interface CheckResult {
  status: 'ok' | 'unavailable';
  detail?: string;
}

@Public()
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
  ) {}

  @Get('live')
  @RawResponse()
  @ApiOperation({ summary: 'Liveness probe' })
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe (database, cache, storage)' })
  async ready(@Res() res: ReadyResponseLike): Promise<void> {
    const [database, cache, storage] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
      this.checkStorage(),
    ]);
    const checks: Record<string, CheckResult> = { database, redis: cache, storage };
    const healthy = Object.values(checks).every((check) => check.status === 'ok');
    res.status(healthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({
      status: healthy ? 'ok' : 'unavailable',
      checks,
      timestamp: new Date().toISOString(),
    });
  }

  private async checkDatabase(): Promise<CheckResult> {
    return (await this.prisma.ping()) ? { status: 'ok' } : { status: 'unavailable' };
  }

  private async checkRedis(): Promise<CheckResult> {
    return (await this.redis.ping()) ? { status: 'ok' } : { status: 'unavailable' };
  }

  private async checkStorage(): Promise<CheckResult> {
    if (this.config.storageDriver === 'local') {
      try {
        const dir = resolve(process.cwd(), this.config.storageLocalDir);
        await mkdir(dir, { recursive: true });
        await access(dir);
        return { status: 'ok', detail: 'local' };
      } catch {
        return { status: 'unavailable', detail: 'local' };
      }
    }
    return { status: 'ok', detail: 'supabase' };
  }
}
