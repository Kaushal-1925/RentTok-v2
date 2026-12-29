import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Expires stale `pending`/`under_review` rental applications whose `expires_at` has passed.
 * Each transition writes an audit row in the same transaction; reruns are idempotent.
 */
@Injectable()
export class ApplicationsExpiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async expireOverdueApplications(now: Date = new Date()): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const stale = await tx.rentalApplication.findMany({
          where: {
            applicationStatus: { in: ['pending', 'under_review'] },
            expiresAt: { not: null, lte: now },
          },
          select: {
            id: true,
            listingId: true,
            applicationStatus: true,
            expiresAt: true,
          },
          orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        });

        let expiredCount = 0;
        for (const row of stale) {
          const updated = await tx.rentalApplication.updateMany({
            where: { id: row.id, applicationStatus: { in: ['pending', 'under_review'] } },
            data: { applicationStatus: 'expired' },
          });
          if (updated.count !== 1) {
            continue;
          }
          expiredCount += 1;
          await this.audit.record(
            {
              actorId: null,
              action: 'application.expired',
              resourceType: 'rental_application',
              resourceId: row.id,
              metadata: {
                listing_id: row.listingId,
                previous_status: row.applicationStatus,
                status: 'expired',
                expires_at: row.expiresAt ? row.expiresAt.toISOString() : null,
              },
            },
            tx,
          );
        }
        return expiredCount;
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }
}
