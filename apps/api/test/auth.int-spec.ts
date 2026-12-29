import { randomInt, randomUUID } from 'node:crypto';
import { type Server } from 'node:http';
import { type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { AppConfigService } from '../src/common/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';

jest.setTimeout(60000);

interface SessionBody {
  data: {
    access_token: string;
    refresh_token: string;
    token_type: string;
    expires_in: number;
    expires_at: number;
    user: {
      id: string;
      email: string;
      phone: string | null;
      role: string;
      account_status: string;
      profile: {
        full_name: string;
        avatar_url: string | null;
        bio: string | null;
        phone_verified: boolean;
        email_verified: boolean;
        verification_status: string;
      };
    };
  };
}

interface ErrorBody {
  error: { code: string; message: string; details?: { code?: string; field?: string; issue?: string }[] };
}

interface MeBody {
  data: {
    id: string;
    email: string;
    phone: string | null;
    role: string;
    account_status: string;
    profile: {
      full_name: string;
      avatar_url: string | null;
      bio: string | null;
      phone_verified: boolean;
      email_verified: boolean;
      verification_status: string;
      created_at: string;
      updated_at: string;
    };
    notification_preferences: { prefs: Record<string, unknown>; updated_at: string | null };
  };
}

interface PublicProfileBody {
  data: Record<string, unknown> & { id: string; full_name: string; role_public: string };
}

interface PhoneRequestBody {
  data: { phone: string; verification_required: boolean };
}

interface PhoneConfirmBody {
  data: { phone: string; phone_verified: boolean };
}

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

function randomPhone(): string {
  return `+9198${randomInt(10_000_000, 99_999_999)}`;
}

function decodeJwtPayload(token: string): { sub: string; email?: string; role?: string } {
  const segment = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as {
    sub: string;
    email?: string;
    role?: string;
  };
}

describe('Authentication & profiles (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let config: AppConfigService;
  let authUrl: string;
  let adminToken: string;

  const suffix = randomUUID().slice(0, 8);
  const tenantEmail = `tenant-${suffix}@rentok.local`;
  const landlordEmail = `landlord-${suffix}@rentok.local`;
  const password = 'InitialPass!123';
  const tenantPhone = randomPhone();
  const landlordPhone = randomPhone();
  const secondPhone = randomPhone();

  let tenantSession: SessionBody['data'];
  let landlordSession: SessionBody['data'];
  let tenantUserId = '';
  let landlordUserId = '';
  const createdAuthIds: string[] = [];
  const createdAppIds: string[] = [];

  async function gotrueAdmin(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${authUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${adminToken}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  async function getRecoveryAccessToken(email: string): Promise<string> {
    const linkRes = await gotrueAdmin('POST', '/admin/generate_link', { type: 'recovery', email });
    expect(linkRes.status).toBe(200);
    const link = (await linkRes.json()) as { action_link?: string };
    expect(link.action_link).toBeTruthy();
    const token = new URL(link.action_link ?? '').searchParams.get('token') ?? '';

    const verifyRes = await fetch(`${authUrl}/verify?token=${token}&type=recovery`, { redirect: 'manual' });
    const location = verifyRes.headers.get('location') ?? '';
    const fragment = location.includes('#') ? location.slice(location.indexOf('#') + 1) : '';
    const accessToken = new URLSearchParams(fragment).get('access_token') ?? '';
    expect(accessToken).not.toBe('');
    return accessToken;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    config = app.get(AppConfigService);
    authUrl = config.supabaseAuthUrl.replace(/\/+$/, '');
    adminToken = new JwtService({ secret: config.supabaseJwtSecret }).sign(
      { aud: config.supabaseJwtAudience, iss: 'supabase', role: 'service_role', sub: 'rentok-auth-e2e' },
      { expiresIn: '10m' },
    );
  });

  afterAll(async () => {
    if (prisma) {
      const appIds = createdAppIds.filter((id) => id !== '');
      if (appIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { OR: [{ actorId: { in: appIds } }, { resourceId: { in: appIds } }] },
        });
        await prisma.user.deleteMany({ where: { id: { in: appIds } } });
      }
    }
    if (adminToken) {
      for (const authId of createdAuthIds) {
        await gotrueAdmin('DELETE', `/admin/users/${authId}`);
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('registers a tenant: GoTrue identity + users + profile + audit row + session', async () => {
    const res = await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: tenantEmail.toUpperCase(), password, full_name: '  Test Tenant  ', phone: tenantPhone, role: 'tenant' })
      .expect(201);
    const body = res.body as SessionBody;
    tenantSession = body.data;
    tenantUserId = body.data.user.id;
    createdAppIds.push(tenantUserId);

    expect(body.data.token_type).toBe('bearer');
    expect(body.data.expires_in).toBe(3600);
    expect(typeof body.data.expires_at).toBe('number');
    expect(body.data.user.email).toBe(tenantEmail);
    expect(body.data.user.phone).toBe(tenantPhone);
    expect(body.data.user.role).toBe('tenant');
    expect(body.data.user.account_status).toBe('active');
    expect(body.data.user.profile).toMatchObject({
      full_name: 'Test Tenant',
      phone_verified: false,
      email_verified: true,
      verification_status: 'unverified',
    });

    const claims = decodeJwtPayload(body.data.access_token);
    expect(claims.role).toBe('authenticated');
    createdAuthIds.push(claims.sub);

    const row = await prisma.user.findUnique({ where: { id: tenantUserId }, include: { profile: true } });
    expect(row?.authUserId).toBe(claims.sub);
    expect(row?.profile?.fullName).toBe('Test Tenant');
    const audit = await prisma.auditLog.findFirst({
      where: { actorId: tenantUserId, action: 'auth.registered' },
    });
    expect(audit).not.toBeNull();
  });

  it('registers a landlord account', async () => {
    const res = await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: landlordEmail, password, full_name: 'Test Landlord', phone: landlordPhone, role: 'landlord' })
      .expect(201);
    const body = res.body as SessionBody;
    landlordSession = body.data;
    landlordUserId = body.data.user.id;
    createdAppIds.push(landlordUserId);
    createdAuthIds.push(decodeJwtPayload(body.data.access_token).sub);
    expect(body.data.user.role).toBe('landlord');
  });

  it('rejects duplicate email and duplicate phone with 409', async () => {
    const dupEmail = await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: tenantEmail, password, full_name: 'Another Tenant', role: 'tenant' })
      .expect(409);
    expect((dupEmail.body as ErrorBody).error).toMatchObject({ code: 'CONFLICT' });
    expect((dupEmail.body as ErrorBody).error.details?.[0]).toMatchObject({ code: 'ALREADY_EXISTS', field: 'email' });

    const dupPhone = await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({
        email: `third-${suffix}@rentok.local`,
        password,
        full_name: 'Third Tenant',
        phone: tenantPhone,
        role: 'tenant',
      })
      .expect(409);
    expect((dupPhone.body as ErrorBody).error.details?.[0]).toMatchObject({ field: 'phone' });
  });

  it('validates registration input', async () => {
    const badRole = await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: `x-${suffix}@rentok.local`, password, full_name: 'X User', role: 'admin' })
      .expect(400);
    expect((badRole.body as ErrorBody).error.code).toBe('VALIDATION_ERROR');

    await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: `x-${suffix}@rentok.local`, password: 'short', full_name: 'X User', role: 'tenant' })
      .expect(400);

    await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: `x-${suffix}@rentok.local`, password, full_name: 'X User', phone: '12345', role: 'tenant' })
      .expect(400);

    await request(httpServer(app))
      .post('/api/v1/auth/register')
      .send({ email: `x-${suffix}@rentok.local`, password, full_name: 'X User', role: 'tenant', is_admin: true })
      .expect(400);
  });

  it('logs in with email/password and rejects wrong credentials with 401', async () => {
    const res = await request(httpServer(app))
      .post('/api/v1/auth/login')
      .send({ email: tenantEmail.toUpperCase(), password })
      .expect(200);
    const body = res.body as SessionBody;
    expect(body.data.user.id).toBe(tenantUserId);
    tenantSession = body.data;

    const wrong = await request(httpServer(app))
      .post('/api/v1/auth/login')
      .send({ email: tenantEmail, password: 'DefinitelyWrong!1' })
      .expect(401);
    expect((wrong.body as ErrorBody).error).toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid email or password',
    });
  });

  it('GET /profiles/me requires a valid user access token and returns the owner profile', async () => {
    await request(httpServer(app)).get('/api/v1/profiles/me').expect(401);
    await request(httpServer(app)).get('/api/v1/profiles/me').set('authorization', 'Bearer not-a-jwt').expect(401);
    await request(httpServer(app)).get('/api/v1/profiles/me').set('authorization', `Bearer ${adminToken}`).expect(401);

    const res = await request(httpServer(app))
      .get('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .expect(200);
    const body = res.body as MeBody;
    expect(body.data).toMatchObject({
      id: tenantUserId,
      email: tenantEmail,
      phone: tenantPhone,
      role: 'tenant',
      account_status: 'active',
    });
    expect(body.data.profile.full_name).toBe('Test Tenant');
    expect(body.data.notification_preferences).toEqual({ prefs: {}, updated_at: null });
    expect(typeof body.data.profile.created_at).toBe('string');
  });

  it('PATCH /profiles/me updates profile fields and self-service role transitions with audit logs', async () => {
    const res = await request(httpServer(app))
      .patch('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .set('x-request-id', 'auth-e2e-patch-1')
      .send({
        full_name: 'Updated Tenant',
        bio: '  Looking for a long-term 2BHK  ',
        avatar_url: 'https://cdn.example.com/avatars/tenant.png',
        role: 'both',
      })
      .expect(200);
    const body = res.body as MeBody;
    expect(body.data.role).toBe('both');
    expect(body.data.profile).toMatchObject({
      full_name: 'Updated Tenant',
      bio: 'Looking for a long-term 2BHK',
      avatar_url: 'https://cdn.example.com/avatars/tenant.png',
    });

    const updatedAudit = await prisma.auditLog.findFirst({
      where: { actorId: tenantUserId, action: 'profile.updated' },
    });
    expect(updatedAudit?.requestId).toBe('auth-e2e-patch-1');
    const roleAudit = await prisma.auditLog.findFirst({
      where: { actorId: tenantUserId, action: 'profile.role_changed' },
    });
    expect(roleAudit?.metadata).toEqual({ from: 'tenant', to: 'both' });

    const cleared = await request(httpServer(app))
      .patch('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ bio: null, avatar_url: null })
      .expect(200);
    expect((cleared.body as MeBody).data.profile.bio).toBeNull();
    expect((cleared.body as MeBody).data.profile.avatar_url).toBeNull();

    await request(httpServer(app))
      .patch('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ role: 'admin' })
      .expect(400);
    await request(httpServer(app))
      .patch('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ full_name: 'A' })
      .expect(400);
    await request(httpServer(app))
      .patch('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ avatar_url: 'javascript:alert(1)' })
      .expect(400);
  });

  it('GET /profiles/:id returns a public card without email or phone', async () => {
    const res = await request(httpServer(app))
      .get(`/api/v1/profiles/${landlordUserId}`)
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .expect(200);
    const body = res.body as PublicProfileBody;
    expect(body.data).toMatchObject({
      id: landlordUserId,
      full_name: 'Test Landlord',
      role_public: 'landlord',
      verification_status: 'unverified',
      active_listings_count: 0,
    });
    expect(body.data.email).toBeUndefined();
    expect(body.data.phone).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(landlordEmail);
    expect(JSON.stringify(body)).not.toContain(landlordPhone);

    await request(httpServer(app))
      .get(`/api/v1/profiles/${randomUUID()}`)
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .expect(404);
    await request(httpServer(app))
      .get('/api/v1/profiles/not-a-uuid')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .expect(400);
  });

  it('verify-phone + confirm links the E.164 phone and marks it verified', async () => {
    const requestRes = await request(httpServer(app))
      .post('/api/v1/auth/verify-phone')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: secondPhone })
      .expect(202);
    expect((requestRes.body as PhoneRequestBody).data).toEqual({
      phone: secondPhone,
      verification_required: true,
    });

    const confirmRes = await request(httpServer(app))
      .post('/api/v1/auth/verify-phone/confirm')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: secondPhone, token: '123456' })
      .expect(200);
    expect((confirmRes.body as PhoneConfirmBody).data).toEqual({ phone: secondPhone, phone_verified: true });

    const me = await request(httpServer(app))
      .get('/api/v1/profiles/me')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .expect(200);
    expect((me.body as MeBody).data.phone).toBe(secondPhone);
    expect((me.body as MeBody).data.profile.phone_verified).toBe(true);

    const audit = await prisma.auditLog.findFirst({ where: { actorId: tenantUserId, action: 'auth.phone_verified' } });
    expect(audit).not.toBeNull();

    // Phone already linked to another account -> 409.
    await request(httpServer(app))
      .post('/api/v1/auth/verify-phone')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: landlordPhone })
      .expect(409);

    // Invalid DTO inputs -> 400.
    await request(httpServer(app))
      .post('/api/v1/auth/verify-phone')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: '12345' })
      .expect(400);
    await request(httpServer(app))
      .post('/api/v1/auth/verify-phone/confirm')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: secondPhone, token: 'abc' })
      .expect(400);

    // Unconfirmed phone with a wrong OTP -> 400 from GoTrue verification.
    const unconfirmedPhone = randomPhone();
    await request(httpServer(app))
      .post('/api/v1/auth/verify-phone')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: unconfirmedPhone })
      .expect(202);
    // GoTrue's local SMS autoconfirm confirms immediately, so simulate the production path by
    // confirming a phone that was never set on the GoTrue identity.
    const wrongPhone = randomPhone();
    await request(httpServer(app))
      .post('/api/v1/auth/verify-phone/confirm')
      .set('authorization', `Bearer ${tenantSession.access_token}`)
      .send({ phone: wrongPhone, token: '000000' })
      .expect(400);
  });

  it('refresh rotates tokens and logout revokes the session', async () => {
    const refreshed = await request(httpServer(app))
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: landlordSession.refresh_token })
      .expect(200);
    const rotated = (refreshed.body as SessionBody).data;
    expect(rotated.access_token).not.toBe(landlordSession.access_token);
    expect(rotated.refresh_token).not.toBe(landlordSession.refresh_token);
    expect(rotated.user.id).toBe(landlordUserId);

    await request(httpServer(app))
      .get('/api/v1/profiles/me')
      .set('authorization', `Bearer ${rotated.access_token}`)
      .expect(200);
    await request(httpServer(app)).post('/api/v1/auth/refresh').send({ refresh_token: 'garbage' }).expect(401);

    const logoutRes = await request(httpServer(app))
      .post('/api/v1/auth/logout')
      .set('authorization', `Bearer ${rotated.access_token}`)
      .expect(204);
    expect(logoutRes.text).toBe('');

    await request(httpServer(app))
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: rotated.refresh_token })
      .expect(401);
    await request(httpServer(app)).post('/api/v1/auth/logout').expect(401);
  });

  it('forgot-password always returns 202 and reset-password updates the password via a recovery token', async () => {
    for (const email of [tenantEmail, `missing-${suffix}@rentok.local`]) {
      const res = await request(httpServer(app)).post('/api/v1/auth/forgot-password').send({ email }).expect(202);
      expect(typeof (res.body as { data: { message: string } }).data.message).toBe('string');
    }

    const recoveryAccessToken = await getRecoveryAccessToken(tenantEmail);
    const newPassword = 'ResetPass!456';
    const resetRes = await request(httpServer(app))
      .post('/api/v1/auth/reset-password')
      .send({ access_token: recoveryAccessToken, new_password: newPassword })
      .expect(200);
    expect((resetRes.body as { data: { message: string } }).data.message).toBe('Password has been updated.');

    await request(httpServer(app)).post('/api/v1/auth/login').send({ email: tenantEmail, password }).expect(401);
    const loginRes = await request(httpServer(app))
      .post('/api/v1/auth/login')
      .send({ email: tenantEmail, password: newPassword })
      .expect(200);
    tenantSession = (loginRes.body as SessionBody).data;

    await request(httpServer(app))
      .post('/api/v1/auth/reset-password')
      .send({ access_token: 'garbage-token-value', new_password: 'AnotherPass!789' })
      .expect(401);
    await request(httpServer(app))
      .post('/api/v1/auth/reset-password')
      .send({ access_token: recoveryAccessToken, new_password: 'short' })
      .expect(400);

    const audit = await prisma.auditLog.findFirst({ where: { actorId: tenantUserId, action: 'auth.password_reset' } });
    expect(audit).not.toBeNull();
  });

  it('JIT-provisions app rows for GoTrue identities created outside the API', async () => {
    const jitEmail = `jit-${suffix}@rentok.local`;
    const createRes = await gotrueAdmin('POST', '/admin/users', {
      email: jitEmail,
      password: 'JitPass!123',
      email_confirm: true,
      user_metadata: { full_name: 'Jit User' },
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };
    createdAuthIds.push(created.id);

    const loginRes = await request(httpServer(app))
      .post('/api/v1/auth/login')
      .send({ email: jitEmail, password: 'JitPass!123' })
      .expect(200);
    const jitSession = (loginRes.body as SessionBody).data;
    createdAppIds.push(jitSession.user.id);
    expect(jitSession.user).toMatchObject({ email: jitEmail, role: 'tenant', account_status: 'active' });
    expect(jitSession.user.profile.full_name).toBe('Jit User');
    const jitRow = await prisma.user.findUnique({ where: { id: jitSession.user.id } });
    expect(jitRow?.authUserId).toBe(created.id);
    expect(
      await prisma.auditLog.findFirst({ where: { actorId: jitSession.user.id, action: 'user.jit_provisioned' } }),
    ).not.toBeNull();

    // Guard-side JIT: GoTrue session obtained directly, first API call provisions the app row.
    const jit2Email = `jit2-${suffix}@rentok.local`;
    const create2 = await gotrueAdmin('POST', '/admin/users', {
      email: jit2Email,
      password: 'JitPass!123',
      email_confirm: true,
      user_metadata: { full_name: 'Jit Two' },
    });
    const created2 = (await create2.json()) as { id: string };
    createdAuthIds.push(created2.id);
    const directLogin = await fetch(`${authUrl}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: jit2Email, password: 'JitPass!123' }),
    });
    const directSession = (await directLogin.json()) as { access_token: string };

    const me = await request(httpServer(app))
      .get('/api/v1/profiles/me')
      .set('authorization', `Bearer ${directSession.access_token}`)
      .expect(200);
    const jit2Me = (me.body as MeBody).data;
    createdAppIds.push(jit2Me.id);
    expect(jit2Me.role).toBe('tenant');
    expect(jit2Me.profile.full_name).toBe('Jit Two');
    expect(
      await prisma.auditLog.findFirst({ where: { actorId: jit2Me.id, action: 'user.jit_provisioned' } }),
    ).not.toBeNull();
  });

  it('blocks suspended accounts on login, refresh and authenticated requests with 403 ACCOUNT_SUSPENDED', async () => {
    const relogin = await request(httpServer(app))
      .post('/api/v1/auth/login')
      .send({ email: landlordEmail, password })
      .expect(200);
    const activeLandlord = (relogin.body as SessionBody).data;

    await prisma.user.update({ where: { id: landlordUserId }, data: { accountStatus: 'suspended' } });
    try {
      const blockedRefresh = await request(httpServer(app))
        .post('/api/v1/auth/refresh')
        .send({ refresh_token: activeLandlord.refresh_token })
        .expect(403);
      expect((blockedRefresh.body as ErrorBody).error.code).toBe('ACCOUNT_SUSPENDED');

      const blockedLogin = await request(httpServer(app))
        .post('/api/v1/auth/login')
        .send({ email: landlordEmail, password })
        .expect(403);
      expect((blockedLogin.body as ErrorBody).error.code).toBe('ACCOUNT_SUSPENDED');

      const blockedMe = await request(httpServer(app))
        .get('/api/v1/profiles/me')
        .set('authorization', `Bearer ${activeLandlord.access_token}`)
        .expect(403);
      expect((blockedMe.body as ErrorBody).error.code).toBe('ACCOUNT_SUSPENDED');

      const hidden = await request(httpServer(app))
        .get(`/api/v1/profiles/${landlordUserId}`)
        .set('authorization', `Bearer ${tenantSession.access_token}`)
        .expect(404);
      expect((hidden.body as ErrorBody).error.code).toBe('NOT_FOUND');
    } finally {
      await prisma.user.update({ where: { id: landlordUserId }, data: { accountStatus: 'active' } });
    }
  });
});
