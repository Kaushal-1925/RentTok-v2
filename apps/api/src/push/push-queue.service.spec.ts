import type { AppConfigService } from '../common/config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushDriverService } from './push-driver.service';
import { PushQueueService } from './push-queue.service';
import type { PushDriver, PushJobData, PushMessage, PushSendResult } from './push.types';

class FakePrisma {
  prefs: unknown = undefined;
  tokens: string[] = [];
  deletedTokens: string[] = [];

  notificationPreference = {
    findUnique: (_args: unknown): Promise<{ prefs: unknown } | null> =>
      Promise.resolve(this.prefs === undefined ? null : { prefs: this.prefs }),
  };

  deviceToken = {
    findMany: (_args: unknown): Promise<{ token: string }[]> =>
      Promise.resolve(this.tokens.map((token) => ({ token }))),
    deleteMany: (args: { where: { token: { in: string[] } } }): Promise<{ count: number }> => {
      const removed = args.where.token.in;
      this.deletedTokens.push(...removed);
      this.tokens = this.tokens.filter((token) => !removed.includes(token));
      return Promise.resolve({ count: removed.length });
    },
  };
}

class FakeDriver implements PushDriver {
  calls: { tokens: string[]; message: PushMessage }[] = [];
  result: PushSendResult = { delivered: 0, failed: 0, invalidTokens: [] };

  send(tokens: string[], message: PushMessage): Promise<PushSendResult> {
    this.calls.push({ tokens, message });
    return Promise.resolve(this.result);
  }
}

const job: PushJobData = {
  notification_id: 'n-1',
  user_id: 'u-1',
  type: 'message_new',
  title: 'New message',
  body: 'Hello',
  payload: { conversation_id: 'c-1' },
};

describe('PushQueueService.process', () => {
  function create(): { service: PushQueueService; prisma: FakePrisma; driver: FakeDriver } {
    const prisma = new FakePrisma();
    const driver = new FakeDriver();
    const service = new PushQueueService(
      {} as unknown as AppConfigService,
      prisma as unknown as PrismaService,
      driver as unknown as PushDriverService,
    );
    return { service, prisma, driver };
  }

  it('skips push when the recipient disabled push for the type', async () => {
    const { service, prisma, driver } = create();
    prisma.prefs = { message_new: { in_app: true, push: false } };
    prisma.tokens = ['token-1'];
    await expect(service.process(job)).resolves.toEqual({
      delivered: 0,
      failed: 0,
      invalidTokens: [],
      skipped: 'preference',
    });
    expect(driver.calls).toHaveLength(0);
  });

  it('skips when the user has no device tokens', async () => {
    const { service, driver } = create();
    await expect(service.process(job)).resolves.toEqual({
      delivered: 0,
      failed: 0,
      invalidTokens: [],
      skipped: 'no_tokens',
    });
    expect(driver.calls).toHaveLength(0);
  });

  it('sends to all registered devices and removes invalid tokens', async () => {
    const { service, prisma, driver } = create();
    prisma.tokens = ['token-1', 'token-2'];
    driver.result = { delivered: 1, failed: 0, invalidTokens: ['token-2'] };
    await expect(service.process(job)).resolves.toEqual({
      delivered: 1,
      failed: 0,
      invalidTokens: ['token-2'],
    });
    expect(driver.calls[0]?.tokens).toEqual(['token-1', 'token-2']);
    expect(driver.calls[0]?.message.data).toEqual({
      conversation_id: 'c-1',
      type: 'message_new',
      notification_id: 'n-1',
    });
    expect(prisma.deletedTokens).toEqual(['token-2']);
    expect(prisma.tokens).toEqual(['token-1']);
  });

  it('treats unknown notification types as push-enabled by default', async () => {
    const { service, prisma, driver } = create();
    prisma.prefs = { message_new: { push: false } };
    prisma.tokens = ['token-1'];
    driver.result = { delivered: 1, failed: 0, invalidTokens: [] };
    await expect(service.process({ ...job, type: 'legacy_type' })).resolves.toEqual({
      delivered: 1,
      failed: 0,
      invalidTokens: [],
    });
  });
});
