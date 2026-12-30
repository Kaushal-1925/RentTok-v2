import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import { AppModule } from '../src/app.module';
import { configureApp, configureWebSockets } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RealtimeBridgeService } from '../src/realtime/realtime-bridge.service';
import { RealtimeService } from '../src/realtime/realtime.service';
import type {
  JoinConversationAck,
  RealtimeClientToServerEvents,
  RealtimeServerToClientEvents,
} from '../src/realtime/realtime.types';

jest.setTimeout(120000);

const API = '/api/v1';

type TestSocket = ClientSocket<RealtimeServerToClientEvents, RealtimeClientToServerEvents>;

interface Envelope<T> {
  data: T;
}

interface Actor {
  id: string;
  authUserId: string;
  email: string;
  token: string;
}

interface ConversationFixture {
  id: string;
}

interface ConnectFailure {
  message: string;
  data?: { code?: string; status?: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error('Expected an object payload');
  }
  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('Realtime Socket.IO gateways (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let config: AppConfigService;
  let baseUrl: string;
  let landlord: Actor;
  let tenant: Actor;
  let outsider: Actor;
  let suspended: Actor;
  let conversation: ConversationFixture;
  let resyncConversation: ConversationFixture;
  let listingId: string;
  let activeSockets: TestSocket[] = [];

  async function createActor(
    role: 'tenant' | 'landlord',
    status: 'active' | 'suspended' = 'active',
  ): Promise<Actor> {
    const user = await prisma.user.create({
      data: {
        authUserId: randomUUID(),
        email: `rt-${role}-${randomUUID().slice(0, 8)}@rentok.local`,
        role,
        accountStatus: status,
        profile: { create: { fullName: `Realtime ${role}` } },
      },
    });
    const jwt = new JwtService({ secret: config.supabaseJwtSecret });
    const token = jwt.sign(
      { sub: user.authUserId, aud: config.supabaseJwtAudience, role: 'authenticated', email: user.email },
      { expiresIn: '1h' },
    );
    return { id: user.id, authUserId: user.authUserId, email: user.email, token };
  }

  function connect(namespace: string, token: string): Promise<TestSocket> {
    const socket: TestSocket = io(`${baseUrl}${namespace}`, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 5000,
    });
    activeSockets.push(socket);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error(`Timed out connecting to ${namespace}`));
      }, 6000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        socket.close();
        reject(error);
      });
    });
  }

  function connectExpectFailure(namespace: string, token?: string): Promise<ConnectFailure> {
    const socket: TestSocket = io(`${baseUrl}${namespace}`, {
      ...(token !== undefined ? { auth: { token } } : {}),
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 5000,
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error(`Timed out waiting for rejection on ${namespace}`));
      }, 6000);
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        socket.close();
        const raw: unknown = error;
        let data: { code?: string; status?: number } | undefined;
        if (isRecord(raw) && isRecord(raw.data)) {
          data = {
            ...(typeof raw.data.code === 'string' ? { code: raw.data.code } : {}),
            ...(typeof raw.data.status === 'number' ? { status: raw.data.status } : {}),
          };
        }
        resolve({ message: error.message, ...(data !== undefined ? { data } : {}) });
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.close();
        reject(new Error(`Unexpected connection to ${namespace}`));
      });
    });
  }

  function waitForEvent(
    socket: TestSocket,
    event: keyof RealtimeServerToClientEvents,
    timeoutMs = 5000,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const handler = (payload: unknown): void => {
        clearTimeout(timer);
        resolve(payload);
      };
      const timer = setTimeout(() => {
        socket.off(event, handler);
        reject(new Error(`Timed out waiting for ${event}`));
      }, timeoutMs);
      socket.once(event, handler);
    });
  }

  function expectNoEvent(
    socket: TestSocket,
    event: keyof RealtimeServerToClientEvents,
    durationMs = 250,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const handler = (payload: unknown): void => {
        clearTimeout(timer);
        socket.off(event, handler);
        reject(new Error(`Unexpected ${event}: ${JSON.stringify(payload)}`));
      };
      const timer = setTimeout(() => {
        socket.off(event, handler);
        resolve();
      }, durationMs);
      socket.once(event, handler);
    });
  }

  async function emitJoin(socket: TestSocket, conversationId: unknown): Promise<JoinConversationAck> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for conversation:join ack'));
      }, 5000);
      socket.emit('conversation:join', { conversationId }, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
  }

  async function apiGet(path: string, token: string): Promise<request.Response> {
    return request(baseUrl).get(path).set('authorization', `Bearer ${token}`);
  }

  async function apiPost(path: string, token: string, body?: object): Promise<request.Response> {
    const req = request(baseUrl).post(path).set('authorization', `Bearer ${token}`);
    return body === undefined ? req : req.send(body);
  }

  async function clearInteractions(): Promise<void> {
    const userIds = [landlord.id, tenant.id, outsider.id, suspended.id];
    await prisma.message.deleteMany({ where: { conversationId: { in: [conversation.id, resyncConversation.id] } } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notificationPreference.deleteMany({ where: { userId: { in: userIds } } });
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    configureWebSockets(app);
    await app.init();
    await app.listen(0, '127.0.0.1');
    const httpServer = app.getHttpServer() as Server;
    const address = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    prisma = app.get(PrismaService);
    config = app.get(AppConfigService);
    await app.get(RealtimeBridgeService).waitUntilReady();

    landlord = await createActor('landlord');
    tenant = await createActor('tenant');
    outsider = await createActor('tenant');
    suspended = await createActor('tenant', 'suspended');

    const listing = await prisma.listing.create({
      data: {
        landlordId: landlord.id,
        title: 'Realtime test listing',
        description: 'Listing fixture for realtime integration tests.',
        propertyType: 'flat',
        listingCategory: 'private_unit',
        addressLine: 'Flat 1A, Realtime Residency',
        locality: 'Indiranagar',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        postalCode: '560038',
        latitude: 12.9716,
        longitude: 77.6412,
        monthlyRentPaise: 2_500_000n,
        securityDepositPaise: 5_000_000n,
        maintenanceChargePaise: 0n,
        maintenanceFrequency: 'none',
        bedrooms: 2,
        bathrooms: 2,
        furnishingStatus: 'semi_furnished',
        amenities: ['lift'],
        houseRules: 'No smoking indoors.',
        availableFrom: new Date(Date.UTC(2026, 0, 1)),
        minimumStayMonths: 6,
        occupancyLimit: 4,
        utilitiesIncluded: false,
        status: 'active',
        publishedAt: new Date(),
        requiresReview: false,
      },
    });
    listingId = listing.id;
    const primary = await prisma.conversation.create({
      data: { listingId: listing.id, tenantId: tenant.id, landlordId: landlord.id },
    });
    const secondary = await prisma.conversation.create({
      data: { listingId: listing.id, tenantId: outsider.id, landlordId: landlord.id },
    });
    conversation = { id: primary.id };
    resyncConversation = { id: secondary.id };
  });

  afterEach(async () => {
    for (const socket of activeSockets) {
      socket.removeAllListeners();
      socket.close();
    }
    activeSockets = [];
    await sleep(50);
  });

  afterAll(async () => {
    if (!prisma || !landlord || !tenant || !outsider || !suspended) {
      return;
    }
    const userIds = [landlord.id, tenant.id, outsider.id, suspended.id];
    await prisma.message.deleteMany({ where: { senderId: { in: userIds } } });
    await prisma.conversation.deleteMany({ where: { listingId } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notificationPreference.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.deviceToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.listing.deleteMany({ where: { id: listingId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  it('rejects missing, invalid, expired and suspended tokens at handshake', async () => {
    const missing = await connectExpectFailure('/chat');
    expect(missing.message).toContain('Authentication required');
    expect(missing.data?.code).toBe('UNAUTHORIZED');

    const invalid = await connectExpectFailure('/notifications', 'not-a-jwt');
    expect(invalid.message).toContain('Invalid or expired access token');
    expect(invalid.data?.code).toBe('UNAUTHORIZED');

    const jwt = new JwtService({ secret: config.supabaseJwtSecret });
    const expiredToken = jwt.sign(
      { sub: tenant.authUserId, aud: config.supabaseJwtAudience, role: 'authenticated', email: tenant.email },
      { expiresIn: '-10s' },
    );
    const expired = await connectExpectFailure('/applications', expiredToken);
    expect(expired.data?.code).toBe('UNAUTHORIZED');

    const suspendedFailure = await connectExpectFailure('/notifications', suspended.token);
    expect(suspendedFailure.message).toContain('suspended');
    expect(suspendedFailure.data?.code).toBe('ACCOUNT_SUSPENDED');
    expect(suspendedFailure.data?.status).toBe(403);
  });

  it('authorizes conversation joins, relays typing to counterparts only, and broadcasts messages and reads', async () => {
    await clearInteractions();
    const tenantChat = await connect('/chat', tenant.token);
    const landlordChat = await connect('/chat', landlord.token);
    const outsiderChat = await connect('/chat', outsider.token);
    await sleep(100);

    expect(await emitJoin(tenantChat, conversation.id)).toEqual({ ok: true, conversation_id: conversation.id });
    expect(await emitJoin(landlordChat, conversation.id)).toEqual({ ok: true, conversation_id: conversation.id });
    const denied = await emitJoin(outsiderChat, conversation.id);
    expect(denied.ok).toBe(false);
    expect(denied.error?.code).toBe('NOT_FOUND');
    const malformed = await emitJoin(outsiderChat, 'not-a-uuid');
    expect(malformed.ok).toBe(false);
    expect(malformed.error?.code).toBe('VALIDATION_ERROR');

    const typingSeen = waitForEvent(landlordChat, 'typing:start');
    const typingOutsiderNone = expectNoEvent(outsiderChat, 'typing:start', 250);
    tenantChat.emit('typing:start', { conversationId: conversation.id });
    const typingPayload = record(await typingSeen);
    expect(typingPayload).toEqual({ conversation_id: conversation.id, user_id: tenant.id });
    expect(await expectNoEvent(tenantChat, 'typing:start', 200)).toBeUndefined();
    await typingOutsiderNone;

    const stopSeen = waitForEvent(landlordChat, 'typing:stop');
    tenantChat.emit('typing:stop', { conversationId: conversation.id });
    expect(record(await stopSeen)).toEqual({ conversation_id: conversation.id, user_id: tenant.id });

    const landlordMessage = waitForEvent(landlordChat, 'message:new');
    const tenantMessage = waitForEvent(tenantChat, 'message:new');
    const outsiderMessage = expectNoEvent(outsiderChat, 'message:new', 300);
    const sent = await apiPost(`${API}/conversations/${conversation.id}/messages`, tenant.token, {
      body: 'Hello from the tenant',
    });
    expect(sent.status).toBe(201);
    const sentMessage = (sent.body as Envelope<{ id: string; body: string }>).data;
    const received = record(await landlordMessage);
    expect(received.conversation_id).toBe(conversation.id);
    expect(record(received.message)).toMatchObject({
      id: sentMessage.id,
      conversation_id: conversation.id,
      sender_id: tenant.id,
      body: 'Hello from the tenant',
    });
    expect(record(record(await tenantMessage).message).id).toBe(sentMessage.id);
    await outsiderMessage;

    const readTenant = waitForEvent(tenantChat, 'message:read');
    const readLandlord = waitForEvent(landlordChat, 'message:read');
    const read = await apiPost(`${API}/conversations/${conversation.id}/read`, landlord.token, {});
    expect(read.status).toBe(200);
    for (const payload of [record(await readTenant), record(await readLandlord)]) {
      expect(payload).toMatchObject({
        conversation_id: conversation.id,
        reader_id: landlord.id,
        up_to_message_id: null,
      });
      expect(typeof payload.read_at).toBe('string');
    }
  });

  it('delivers notification:new only to the recipient user room', async () => {
    await clearInteractions();
    const landlordNotifications = await connect('/notifications', landlord.token);
    const tenantNotifications = await connect('/notifications', tenant.token);
    const outsiderNotifications = await connect('/notifications', outsider.token);
    await sleep(100);
    const outsiderNone = expectNoEvent(outsiderNotifications, 'notification:new', 400);
    const tenantNone = expectNoEvent(tenantNotifications, 'notification:new', 400);
    const landlordNew = waitForEvent(landlordNotifications, 'notification:new');
    const sent = await apiPost(`${API}/conversations/${conversation.id}/messages`, tenant.token, {
      body: 'Notification check',
    });
    expect(sent.status).toBe(201);
    const payload = record(await landlordNew);
    const notification = record(payload.notification);
    expect(notification).toMatchObject({
      type: 'message_new',
      title: 'New message',
      body: 'Notification check',
      read_at: null,
    });
    expect(record(notification.payload)).toMatchObject({ conversation_id: conversation.id });
    await Promise.all([tenantNone, outsiderNone]);
  });

  it('fans out application, visit and tenancy events to the participant user rooms', async () => {
    await clearInteractions();
    const realtime = app.get(RealtimeService);
    const landlordApps = await connect('/applications', landlord.token);
    const tenantApps = await connect('/applications', tenant.token);
    const outsiderApps = await connect('/applications', outsider.token);
    await sleep(100);

    const createdLandlord = waitForEvent(landlordApps, 'application:created');
    const createdTenantNone = expectNoEvent(tenantApps, 'application:created', 300);
    realtime.applicationCreated({ id: 'app-1', application_status: 'pending' }, landlord.id);
    expect(record(await createdLandlord)).toEqual({
      application: { id: 'app-1', application_status: 'pending' },
    });
    await createdTenantNone;

    const updatedLandlord = waitForEvent(landlordApps, 'application:updated');
    const updatedTenant = waitForEvent(tenantApps, 'application:updated');
    const updatedOutsiderNone = expectNoEvent(outsiderApps, 'application:updated', 300);
    realtime.applicationUpdated(
      { id: 'app-1', application_status: 'accepted' },
      [landlord.id, tenant.id],
      'tenancy-1',
    );
    const updatedPayload = record(await updatedLandlord);
    expect(updatedPayload).toEqual({
      application: { id: 'app-1', application_status: 'accepted' },
      tenancy_id: 'tenancy-1',
    });
    expect(record(await updatedTenant)).toEqual(updatedPayload);
    await updatedOutsiderNone;

    const visitLandlord = waitForEvent(landlordApps, 'visit:updated');
    const visitTenant = waitForEvent(tenantApps, 'visit:updated');
    realtime.visitUpdated({ id: 'visit-1', status: 'confirmed' }, [landlord.id, tenant.id]);
    expect(record(await visitLandlord)).toEqual({ visit: { id: 'visit-1', status: 'confirmed' } });
    expect(record(await visitTenant)).toEqual({ visit: { id: 'visit-1', status: 'confirmed' } });

    const tenancyLandlord = waitForEvent(landlordApps, 'tenancy:updated');
    const tenancyTenant = waitForEvent(tenantApps, 'tenancy:updated');
    realtime.tenancyUpdated({ id: 'tenancy-1', tenancy_status: 'active' }, [landlord.id, tenant.id]);
    expect(record(await tenancyLandlord)).toEqual({
      tenancy: { id: 'tenancy-1', tenancy_status: 'active' },
    });
    expect(record(await tenancyTenant)).toEqual({
      tenancy: { id: 'tenancy-1', tenancy_status: 'active' },
    });
  });

  it('recovers missed notifications through REST after reconnecting', async () => {
    await clearInteractions();
    const landlordSocket = await connect('/notifications', landlord.token);
    const firstNotificationSeen = waitForEvent(landlordSocket, 'notification:new');
    const firstSend = await apiPost(`${API}/conversations/${conversation.id}/messages`, tenant.token, {
      body: 'Before disconnect',
    });
    expect(firstSend.status).toBe(201);
    const firstMessage = (firstSend.body as Envelope<{ id: string }>).data;
    const firstPayload = record(await firstNotificationSeen);
    const firstNotification = record(firstPayload.notification);
    expect(typeof firstNotification.id).toBe('string');
    expect(record(firstNotification.payload)).toMatchObject({ message_id: firstMessage.id });

    landlordSocket.close();
    await sleep(100);

    const secondSend = await apiPost(`${API}/conversations/${conversation.id}/messages`, tenant.token, {
      body: 'Missed while offline',
    });
    expect(secondSend.status).toBe(201);
    const secondMessage = (secondSend.body as Envelope<{ id: string }>).data;
    await sleep(150);

    const reconnected = await connect('/notifications', landlord.token);
    expect(reconnected.connected).toBe(true);
    const anchorId = String(firstNotification.id);
    const resync = await apiGet(
      `${API}/notifications?after=${encodeURIComponent(anchorId)}&limit=10`,
      landlord.token,
    );
    expect(resync.status).toBe(200);
    const items = (resync.body as Envelope<Record<string, unknown>[]>).data;
    expect(items.length).toBeGreaterThanOrEqual(1);
    const recovered = items.find((item) => record(item.payload).message_id === secondMessage.id);
    expect(recovered).toBeDefined();
    expect(record(recovered?.payload)).toMatchObject({ conversation_id: conversation.id });

    const unread = await apiGet(`${API}/notifications/unread-count`, landlord.token);
    expect(unread.status).toBe(200);
    const unreadBody = (unread.body as Envelope<{ count: number }>).data;
    expect(unreadBody.count).toBeGreaterThanOrEqual(2);

    const landlordChatNone = await connect('/chat', landlord.token);
    await sleep(50);
    expect(
      await emitJoin(landlordChatNone, resyncConversation.id).then((ack) => ack.ok),
    ).toBe(true);
  });
});
