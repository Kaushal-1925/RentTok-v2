import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export const NOTIFICATION_RETENTION_DAYS = 90;

@Injectable()
export class MaintenanceService {
  constructor(private readonly prisma: PrismaService) {}

  /** Deletes read notifications older than the retention cutoff; unread notifications are never removed. */
  async tidyUp(now: Date = new Date(), retentionDays: number = NOTIFICATION_RETENTION_DAYS): Promise<number> {
    const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
    const result = await this.prisma.notification.deleteMany({
      where: {
        readAt: { not: null, lt: cutoff },
      },
    });
    return result.count;
  }
}
