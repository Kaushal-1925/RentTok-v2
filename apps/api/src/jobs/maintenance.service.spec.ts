import type { PrismaService } from '../prisma/prisma.service';
import { MaintenanceService, NOTIFICATION_RETENTION_DAYS } from './maintenance.service';

interface DeleteManyArgs {
  where: { readAt: { not: null; lt: Date } };
}

function createService(count = 0): {
  service: MaintenanceService;
  deleteMany: jest.Mock<Promise<{ count: number }>, [DeleteManyArgs]>;
} {
  const deleteMany = jest.fn<Promise<{ count: number }>, [DeleteManyArgs]>().mockResolvedValue({ count });
  const prisma = { notification: { deleteMany } } as unknown as PrismaService;
  return { service: new MaintenanceService(prisma), deleteMany };
}

describe('MaintenanceService', () => {
  it('deletes only read notifications older than the retention cutoff', async () => {
    const { service, deleteMany } = createService(4);
    const now = new Date('2026-12-30T12:00:00.000Z');
    const expectedCutoff = new Date(
      now.getTime() - NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );

    await expect(service.tidyUp(now)).resolves.toBe(4);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { readAt: { not: null, lt: expectedCutoff } },
    });
  });

  it('supports a custom retention window without touching unread rows', async () => {
    const { service, deleteMany } = createService(2);
    const now = new Date('2026-07-01T00:00:00.000Z');

    await expect(service.tidyUp(now, 30)).resolves.toBe(2);
    const call = deleteMany.mock.calls[0]?.[0];
    expect(call?.where.readAt.not).toBeNull();
    expect(call?.where.readAt.lt.toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });
});
