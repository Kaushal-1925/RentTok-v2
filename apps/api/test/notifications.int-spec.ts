import { randomUUID } from 'node:crypto';
import { type Server } from 'node:http';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { NOTIFICATION_TYPES } from '../src/notifications/notification-prefs';
import { PrismaService } from '../src/prisma/prisma.service';

jest.setTimeout(120000);

const API = '/api/v1';

interface Envelope<T> {
  data: T;
  meta?: { next_cursor: string | null; has_more: boolean; limit?: number; direction?: string };
}

interface ApiError {
  error: { code: string; message: string; details?: { field?: string; code?: string; issue?: string }[] };
}

interface NotificationBody {
  id: string;
  type: string;
  title: string;
  body: string;
  payload: Record<string, unknown> | null;
  read_at: string | null;
  created_at: string;
}

interface PreferencesBody {
  defaults: { in_app: boolean; push: boolean };
  types: Record<string, { in_app: boolean; push: boolean }>;
}

interface DeviceTokenBody {
  id: string;
  token: string;
  platform: string;
  created_at: string;
  updated_at: string;
}

interface Actor {
  id: string;
  authUserId: string;
  token: string;
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function dataOf<T>(response: request.Response): T {
  return (response.body as Envelope<T>).data;
}

function metaOf(response: request.Response): NonNullable<Envelope<unknown>['meta']> {
  const meta = (response.body as Envelope<unknown>).meta;
  if (!meta) {
    throw new Error('Expected response meta');
  }
  return meta;
}

function errorOf(response: request.Response): ApiError['error'] {
  return (response.body as ApiError).error;
}

describe('Notifications REST API (integration)', () => {
  let app: INestApplication;
  let server: Server;
  let prisma: PrismaService;
  let config: AppConfigService;
  let owner: Actor;
  let other: Actor;

  async function get(path: string, tokenValue?: string): Promise<request.Response> {
    const req = request(server).get(path);
    if (tokenValue !== undefined) {
      req.set('authorization', `Bearer ${tokenValue}`);
    }
    return req;
  }

  async function post(path: string, tokenValue: string | undefined, payload?: unknown): Promise<request.Response> {
    const req = request(server).post(path);
    if (tokenValue !== undefined) {
      req.set('authorization', `Bearer ${tokenValue}`);
    }
    return payload === undefined ? req : req.send(payload as object);
  }

  async function patch(path: string, tokenValue: string, payload: unknown): Promise<request.Response> {
    return request(server).patch(path).set('authorization', `Bearer ${tokenValue}`).send(payload as object);
  }

  async function del(path: string, tokenValue: string): Promise<request.Response> {
    return request(server).delete(path).set('authorization', `Bearer ${tokenValue}`);
  }

  async function createActor(emailPrefix: string): Promise<Actor> {
    const user = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `${emailPrefix}-${randomUUID().slice(0, 8)}@rentok.local`,
        role: 'tenant',
        profile: { create: { fullName: 'Notification User' } },
      },
    });
    const jwt = new JwtService({ secret: config.supabaseJwtSecret });
    const signed = jwt.sign(
      { sub: user.authUserId, aud: config.supabaseJwtAudience, role: 'authenticated', email: user.email },
      { expiresIn: '1h' },
    );
    return { id: user.id, authUserId: user.authUserId, token: signed };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    server = httpServer(app);
    prisma = app.get(PrismaService);
    config = app.get(AppConfigService);
    owner = await createActor('notif-owner');
    other = await createActor('notif-other');
  });

  afterAll(async () => {
    if (!prisma || !owner || !other) {
      return;
    }
    const userIds = [owner.id, other.id];
    await prisma.deviceToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notificationPreference.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  it('requires authentication', async () => {
    const res = await get(`${API}/notifications`);
    expect(res.status).toBe(401);
    expect(errorOf(res).code).toBe('UNAUTHORIZED');
  });

  describe('listing, unread count and read state', () => {
    let seededIds: string[] = [];
    let foreignId: string;

    beforeAll(async () => {
      await prisma.notification.deleteMany({ where: { userId: { in: [owner.id, other.id] } } });
      const base = Date.now() - 60_000;
      seededIds = [];
      for (let index = 0; index < 5; index += 1) {
        const row = await prisma.notification.create({
          data: {
            userId: owner.id,
            type: 'message_new',
            title: `Title ${index}`,
            body: `Body ${index}`,
            ...(index === 0 ? { payload: { conversation_id: 'conv-1', seq: index } } : {}),
            readAt: index < 2 ? new Date(base + 500) : null,
            createdAt: new Date(base + index * 1000),
          },
        });
        seededIds.push(row.id);
      }
      const foreign = await prisma.notification.create({
        data: {
          userId: other.id,
          type: 'visit_updated',
          title: 'Foreign',
          body: 'Not yours',
          createdAt: new Date(base + 10_000),
        },
      });
      foreignId = foreign.id;
    });

    it('paginates newest first with an opaque cursor and shaped DTOs', async () => {
      const first = await get(`${API}/notifications?limit=2`, owner.token);
      expect(first.status).toBe(200);
      const firstItems = dataOf<NotificationBody[]>(first);
      expect(firstItems).toHaveLength(2);
      expect(firstItems.map((item) => item.title)).toEqual(['Title 4', 'Title 3']);
      expect(metaOf(first)).toMatchObject({ limit: 2, direction: 'desc', has_more: true });
      const firstCursor = metaOf(first).next_cursor;
      expect(typeof firstCursor).toBe('string');
      expect(firstItems[0]).toMatchObject({
        type: 'message_new',
        body: 'Body 4',
        payload: null,
        read_at: null,
      });
      expect(new Date(firstItems[0]?.created_at ?? '').toISOString()).toBe(firstItems[0]?.created_at);

      const second = await get(
        `${API}/notifications?limit=2&cursor=${encodeURIComponent(firstCursor ?? '')}`,
        owner.token,
      );
      expect(second.status).toBe(200);
      expect(dataOf<NotificationBody[]>(second).map((item) => item.title)).toEqual(['Title 2', 'Title 1']);

      const third = await get(
        `${API}/notifications?limit=2&cursor=${encodeURIComponent(metaOf(second).next_cursor ?? '')}`,
        owner.token,
      );
      expect(third.status).toBe(200);
      const thirdItems = dataOf<NotificationBody[]>(third);
      expect(thirdItems.map((item) => item.title)).toEqual(['Title 0']);
      expect(thirdItems[0]?.payload).toEqual({ conversation_id: 'conv-1', seq: 0 });
      expect(thirdItems[0]?.read_at).not.toBeNull();
      expect(metaOf(third).next_cursor).toBeNull();
      expect(metaOf(third).has_more).toBe(false);
    });

    it('filters unread notifications', async () => {
      const res = await get(`${API}/notifications?unread=true&limit=10`, owner.token);
      expect(res.status).toBe(200);
      const items = dataOf<NotificationBody[]>(res);
      expect(items.map((item) => item.title)).toEqual(['Title 4', 'Title 3', 'Title 2']);
      expect(items.every((item) => item.read_at === null)).toBe(true);

      const falseRes = await get(`${API}/notifications?unread=false&limit=10`, owner.token);
      expect(falseRes.status).toBe(200);
      expect(dataOf<NotificationBody[]>(falseRes)).toHaveLength(5);

      const invalidRes = await get(`${API}/notifications?unread=maybe`, owner.token);
      expect(invalidRes.status).toBe(400);
      expect(errorOf(invalidRes).code).toBe('VALIDATION_ERROR');
    });

    it('resyncs ascending after a notification id and validates anchors', async () => {
      const anchor = seededIds[1] ?? '';
      const page = await get(`${API}/notifications?after=${anchor}&limit=2`, owner.token);
      expect(page.status).toBe(200);
      expect(dataOf<NotificationBody[]>(page).map((item) => item.title)).toEqual(['Title 2', 'Title 3']);
      expect(metaOf(page)).toMatchObject({ direction: 'asc', has_more: true });
      const next = await get(
        `${API}/notifications?limit=2&cursor=${encodeURIComponent(metaOf(page).next_cursor ?? '')}`,
        owner.token,
      );
      expect(next.status).toBe(200);
      expect(dataOf<NotificationBody[]>(next).map((item) => item.title)).toEqual(['Title 4']);
      expect(metaOf(next).next_cursor).toBeNull();

      const unreadAfter = await get(`${API}/notifications?after=${anchor}&unread=true`, owner.token);
      expect(unreadAfter.status).toBe(200);
      expect(dataOf<NotificationBody[]>(unreadAfter).map((item) => item.title)).toEqual([
        'Title 2',
        'Title 3',
        'Title 4',
      ]);

      const conflict = await get(`${API}/notifications?after=${anchor}&cursor=abc`, owner.token);
      expect(conflict.status).toBe(400);
      expect(errorOf(conflict).details?.[0]).toMatchObject({ field: 'after', code: 'conflict' });

      const foreignAnchor = await get(`${API}/notifications?after=${foreignId}`, owner.token);
      expect(foreignAnchor.status).toBe(400);
      expect(errorOf(foreignAnchor).details?.[0]).toMatchObject({ field: 'after', code: 'invalid_after' });

      const unknownAnchor = await get(`${API}/notifications?after=${randomUUID()}`, owner.token);
      expect(unknownAnchor.status).toBe(400);
      expect(errorOf(unknownAnchor).details?.[0]).toMatchObject({ field: 'after', code: 'invalid_after' });

      const badCursor = await get(`${API}/notifications?cursor=not-a-cursor`, owner.token);
      expect(badCursor.status).toBe(400);
      expect(errorOf(badCursor).details?.[0]).toMatchObject({ field: 'cursor', code: 'invalid_cursor' });
    });

    it('counts unread notifications and marks them read idempotently', async () => {
      const count = await get(`${API}/notifications/unread-count`, owner.token);
      expect(count.status).toBe(200);
      expect(dataOf<{ count: number }>(count)).toEqual({ count: 3 });

      const target = seededIds[4] ?? '';
      const read = await post(`${API}/notifications/${target}/read`, owner.token);
      expect(read.status).toBe(200);
      const readBody = dataOf<NotificationBody>(read);
      expect(readBody.id).toBe(target);
      expect(readBody.read_at).not.toBeNull();
      const again = await post(`${API}/notifications/${target}/read`, owner.token);
      expect(again.status).toBe(200);
      expect(dataOf<NotificationBody>(again).read_at).toBe(readBody.read_at);

      const afterOne = await get(`${API}/notifications/unread-count`, owner.token);
      expect(dataOf<{ count: number }>(afterOne)).toEqual({ count: 2 });

      const foreign = await post(`${API}/notifications/${foreignId}/read`, owner.token);
      expect(foreign.status).toBe(404);
      expect(errorOf(foreign).code).toBe('NOT_FOUND');

      const unknown = await post(`${API}/notifications/${randomUUID()}/read`, owner.token);
      expect(unknown.status).toBe(404);

      const invalidId = await post(`${API}/notifications/not-a-uuid/read`, owner.token);
      expect(invalidId.status).toBe(400);
    });

    it('marks all notifications read and reports how many changed', async () => {
      const first = await post(`${API}/notifications/read-all`, owner.token);
      expect(first.status).toBe(200);
      expect(dataOf<{ updated: number }>(first)).toEqual({ updated: 2 });

      const second = await post(`${API}/notifications/read-all`, owner.token);
      expect(second.status).toBe(200);
      expect(dataOf<{ updated: number }>(second)).toEqual({ updated: 0 });

      const count = await get(`${API}/notifications/unread-count`, owner.token);
      expect(dataOf<{ count: number }>(count)).toEqual({ count: 0 });

      const otherCount = await get(`${API}/notifications/unread-count`, other.token);
      expect(dataOf<{ count: number }>(otherCount)).toEqual({ count: 1 });
    });
  });

  describe('preferences', () => {
    beforeAll(async () => {
      await prisma.notificationPreference.deleteMany({ where: { userId: { in: [owner.id, other.id] } } });
    });

    it('returns defaults for every known type', async () => {
      const res = await get(`${API}/notifications/preferences`, owner.token);
      expect(res.status).toBe(200);
      const prefs = dataOf<PreferencesBody>(res);
      expect(prefs.defaults).toEqual({ in_app: true, push: true });
      expect(Object.keys(prefs.types)).toHaveLength(NOTIFICATION_TYPES.length);
      for (const type of NOTIFICATION_TYPES) {
        expect(prefs.types[type]).toEqual({ in_app: true, push: true });
      }
    });

    it('partially upserts preferences, merging flags per type', async () => {
      const first = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { message_new: { push: false }, visit_created: { in_app: false } },
      });
      expect(first.status).toBe(200);
      const firstPrefs = dataOf<PreferencesBody>(first);
      expect(firstPrefs.types.message_new).toEqual({ in_app: true, push: false });
      expect(firstPrefs.types.visit_created).toEqual({ in_app: false, push: true });
      expect(firstPrefs.types.application_created).toEqual({ in_app: true, push: true });

      const second = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { message_new: { in_app: false } },
      });
      expect(second.status).toBe(200);
      expect(dataOf<PreferencesBody>(second).types.message_new).toEqual({ in_app: false, push: false });

      const emptyPatch = await patch(`${API}/notifications/preferences`, owner.token, { types: {} });
      expect(emptyPatch.status).toBe(200);
      expect(dataOf<PreferencesBody>(emptyPatch).types.message_new).toEqual({ in_app: false, push: false });

      const fetched = await get(`${API}/notifications/preferences`, owner.token);
      expect(fetched.status).toBe(200);
      expect(dataOf<PreferencesBody>(fetched).types.message_new).toEqual({ in_app: false, push: false });
      expect(dataOf<PreferencesBody>(fetched).types.visit_created).toEqual({ in_app: false, push: true });

      const stored = await prisma.notificationPreference.findUnique({ where: { userId: owner.id } });
      expect(stored?.prefs).toMatchObject({
        message_new: { in_app: false, push: false },
        visit_created: { in_app: false, push: true },
      });

      const otherPrefs = await get(`${API}/notifications/preferences`, other.token);
      expect(dataOf<PreferencesBody>(otherPrefs).types.message_new).toEqual({ in_app: true, push: true });
    });

    it('rejects malformed preference patches with field details', async () => {
      const missing = await patch(`${API}/notifications/preferences`, owner.token, {});
      expect(missing.status).toBe(400);
      expect(errorOf(missing).code).toBe('VALIDATION_ERROR');

      const unknownType = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { made_up: { push: false } },
      });
      expect(unknownType.status).toBe(400);
      expect(errorOf(unknownType).details?.[0]).toMatchObject({
        field: 'types.made_up',
        code: 'unknown_type',
      });

      const unknownField = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { message_new: { email: false } },
      });
      expect(unknownField.status).toBe(400);
      expect(errorOf(unknownField).details?.[0]).toMatchObject({
        field: 'types.message_new.email',
        code: 'unknown_field',
      });

      const badFlag = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { message_new: { push: 'no' } },
      });
      expect(badFlag.status).toBe(400);
      expect(errorOf(badFlag).details?.[0]).toMatchObject({
        field: 'types.message_new.push',
        code: 'invalid_type',
      });

      const emptyType = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { message_new: {} },
      });
      expect(emptyType.status).toBe(400);
      expect(errorOf(emptyType).details?.[0]).toMatchObject({ field: 'types.message_new', code: 'empty' });

      const notObject = await patch(`${API}/notifications/preferences`, owner.token, {
        types: { message_new: true },
      });
      expect(notObject.status).toBe(400);
      expect(errorOf(notObject).details?.[0]).toMatchObject({
        field: 'types.message_new',
        code: 'invalid_type',
      });
    });
  });

  describe('device tokens', () => {
    beforeAll(async () => {
      await prisma.deviceToken.deleteMany({ where: { userId: { in: [owner.id, other.id] } } });
    });

    it('registers idempotently, moves ownership, and deletes only the caller token', async () => {
      const token = `fcm-token-${randomUUID()}`;
      const created = await post(`${API}/notifications/device-tokens`, owner.token, {
        token: `  ${token}  `,
        platform: 'android',
      });
      expect(created.status).toBe(201);
      const createdBody = dataOf<DeviceTokenBody>(created);
      expect(createdBody).toMatchObject({ token, platform: 'android' });
      expect(createdBody.created_at).toBe(createdBody.updated_at);

      const refreshed = await post(`${API}/notifications/device-tokens`, owner.token, {
        token,
        platform: 'ios',
      });
      expect(refreshed.status).toBe(200);
      expect(dataOf<DeviceTokenBody>(refreshed)).toMatchObject({
        id: createdBody.id,
        token,
        platform: 'ios',
      });

      const moved = await post(`${API}/notifications/device-tokens`, other.token, {
        token,
        platform: 'web',
      });
      expect(moved.status).toBe(200);
      expect(dataOf<DeviceTokenBody>(moved).id).toBe(createdBody.id);
      const movedRow = await prisma.deviceToken.findUnique({ where: { token } });
      expect(movedRow?.userId).toBe(other.id);
      expect(movedRow?.platform).toBe('web');

      const ownerDelete = await del(`${API}/notifications/device-tokens/${encodeURIComponent(token)}`, owner.token);
      expect(ownerDelete.status).toBe(204);
      expect(await prisma.deviceToken.findUnique({ where: { token } })).not.toBeNull();

      const otherDelete = await del(`${API}/notifications/device-tokens/${encodeURIComponent(token)}`, other.token);
      expect(otherDelete.status).toBe(204);
      expect(await prisma.deviceToken.findUnique({ where: { token } })).toBeNull();

      const repeatDelete = await del(`${API}/notifications/device-tokens/${encodeURIComponent(token)}`, other.token);
      expect(repeatDelete.status).toBe(204);
    });

    it('validates token payloads', async () => {
      const missing = await post(`${API}/notifications/device-tokens`, owner.token, { platform: 'android' });
      expect(missing.status).toBe(400);
      expect(errorOf(missing).code).toBe('VALIDATION_ERROR');

      const badPlatform = await post(`${API}/notifications/device-tokens`, owner.token, {
        token: 'some-token',
        platform: 'symbian',
      });
      expect(badPlatform.status).toBe(400);

      const emptyToken = await post(`${API}/notifications/device-tokens`, owner.token, {
        token: '   ',
        platform: 'web',
      });
      expect(emptyToken.status).toBe(400);
    });
  });
});
