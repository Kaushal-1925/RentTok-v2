import type { PrismaService } from '../prisma/prisma.service';
import type { RatingSummary } from './listing-mappers';

export function toRatingSummary(avg: number | null, count: number): RatingSummary {
  if (count === 0 || avg === null) {
    return { avg: 0, count };
  }
  return { avg: Math.round(avg * 100) / 100, count };
}

/** Batched landlord rating summaries (one aggregate query regardless of page size). */
export async function loadRatingSummaries(
  prisma: PrismaService,
  userIds: string[],
): Promise<Map<string, RatingSummary>> {
  const unique = [...new Set(userIds)];
  const summaries = new Map<string, RatingSummary>();
  if (unique.length === 0) {
    return summaries;
  }
  const rows = await prisma.review.groupBy({
    by: ['revieweeId'],
    where: { revieweeId: { in: unique } },
    _avg: { rating: true },
    _count: { _all: true },
  });
  for (const row of rows) {
    summaries.set(row.revieweeId, toRatingSummary(row._avg.rating, row._count._all));
  }
  return summaries;
}
