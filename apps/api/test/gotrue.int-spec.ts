import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { AppConfigService } from '../src/common/config/app-config.service';

interface AuthUserResponse {
  id: string;
  email?: string;
}

interface SessionResponse {
  access_token: string;
  token_type: string;
}

describe('Local GoTrue (Supabase Auth) integration', () => {
  const config = new AppConfigService();
  const baseUrl = config.supabaseAuthUrl.replace(/\/+$/, '');
  const adminToken = new JwtService({ secret: config.supabaseJwtSecret }).sign(
    { aud: config.supabaseJwtAudience, iss: 'supabase', role: 'service_role', sub: 'rentok-integration-test' },
    { expiresIn: '5m' },
  );
  let createdUserId: string | undefined;
  let gotrueAvailable = false;

  beforeAll(async () => {
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
      gotrueAvailable = res.ok;
    } catch {
      gotrueAvailable = false;
    }
    if (!gotrueAvailable) {
      // Local runs always have GoTrue up (`pnpm infra:up`). CI environments without a GoTrue
      // container skip these checks; Phase 2 wires GoTrue into the CI workflow with auth e2e.
      console.warn(`GoTrue is not reachable at ${baseUrl} — skipping GoTrue integration checks.`);
    }
  });

  afterAll(async () => {
    if (createdUserId) {
      await fetch(`${baseUrl}/admin/users/${createdUserId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${adminToken}` },
      });
    }
  });

  it('reports healthy', async () => {
    if (!gotrueAvailable) {
      return;
    }
    const res = await fetch(`${baseUrl}/health`);
    expect(res.ok).toBe(true);
  });

  it('accepts an HS256 service_role token minted from SUPABASE_JWT_SECRET', async () => {
    if (!gotrueAvailable) {
      return;
    }
    const email = `gotrue-int-${randomUUID()}@rentok.local`;
    const password = 'Integration!Pass123';

    const createRes = await fetch(`${baseUrl}/admin/users`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as AuthUserResponse;
    createdUserId = created.id;
    expect(created.email).toBe(email);

    const tokenRes = await fetch(`${baseUrl}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(tokenRes.status).toBe(200);
    const session = (await tokenRes.json()) as SessionResponse;
    expect(session.token_type).toBe('bearer');
    expect(session.access_token.split('.')).toHaveLength(3);
  });
});
