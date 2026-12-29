import { createHmac, generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppConfigService } from '../config/app-config.service';
import { AppException } from '../http/app-exception';
import { JwtVerifierService } from './jwt-verifier.service';

const SECRET = 'unit-test-jwt-secret-at-least-32-characters-long';
const ISSUER = 'http://127.0.0.1:9999/auth/v1';
const AUDIENCE = 'authenticated';
const SUB = '00000000-0000-4000-8000-000000000099';

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function baseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: SUB,
    aud: AUDIENCE,
    role: 'authenticated',
    iat: now,
    exp: now + 300,
    ...overrides,
  };
}

function hs256Token(
  claims: Record<string, unknown>,
  secret = SECRET,
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(claims));
  const sig = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${sig}`;
}

function hs256Verifier(): JwtVerifierService {
  const config = {
    supabaseJwtSecret: SECRET,
    supabaseJwtIssuer: ISSUER,
    supabaseJwtAudience: AUDIENCE,
    supabaseJwksUrl: undefined,
  } as unknown as AppConfigService;
  return new JwtVerifierService(config);
}

async function expectUnauthorized(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(AppException);
  await expect(promise).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
}

describe('JwtVerifierService — HS256 (local GoTrue)', () => {
  const verifier = hs256Verifier();

  it('accepts a token signed with the shared secret (issuer omitted by local GoTrue)', async () => {
    const claims = await verifier.verify(hs256Token(baseClaims({ email: 'asha@example.com' })));
    expect(claims.sub).toBe(SUB);
    expect(claims.role).toBe('authenticated');
  });

  it('accepts a matching issuer when present and rejects a mismatched issuer', async () => {
    await expect(verifier.verify(hs256Token(baseClaims({ iss: ISSUER })))).resolves.toMatchObject({ sub: SUB });
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ iss: 'https://evil.example/auth/v1' }))));
  });

  it('rejects expired and not-yet-valid tokens', async () => {
    const now = Math.floor(Date.now() / 1000);
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ exp: now - 60 }))));
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ nbf: now + 120 }))));
  });

  it('rejects tokens without exp or sub', async () => {
    const now = Math.floor(Date.now() / 1000);
    const noExp = baseClaims();
    delete noExp.exp;
    await expectUnauthorized(verifier.verify(hs256Token(noExp)));
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ sub: '' }))));
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ exp: now + 300, sub: undefined }))));
  });

  it('rejects a wrong audience (string or array)', async () => {
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ aud: 'anon' }))));
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ aud: ['other', 'service_role'] }))));
    await expect(verifier.verify(hs256Token(baseClaims({ aud: ['authenticated', 'other'] })))).resolves.toMatchObject({
      sub: SUB,
    });
  });

  it('rejects a bad signature, wrong secret and non-HS256 algorithms', async () => {
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims(), 'another-secret-that-is-also-32-chars-long')));
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims(), SECRET, { alg: 'HS512', typ: 'JWT' })));
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims(), SECRET, { alg: 'none', typ: 'JWT' })));
    const valid = hs256Token(baseClaims());
    const tampered = `${valid.slice(0, -2)}xx`;
    await expectUnauthorized(verifier.verify(tampered));
  });

  it('rejects malformed tokens', async () => {
    await expectUnauthorized(verifier.verify('not-a-jwt'));
    await expectUnauthorized(verifier.verify('a.b'));
    await expectUnauthorized(verifier.verify('a.b.c.d'));
    await expectUnauthorized(verifier.verify('!!!.???.###'));
  });
});

describe('JwtVerifierService — JWKS (hosted Supabase, RS256 / ES256)', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rsaJwk: JsonWebKey & { kid: string; alg: string; use: string } = {
    ...(rsa.publicKey.export({ format: 'jwk' })),
    kid: 'rsa-1',
    alg: 'RS256',
    use: 'sig',
  };
  const ecJwk: JsonWebKey & { kid: string; alg: string; use: string } = {
    ...(ec.publicKey.export({ format: 'jwk' })),
    kid: 'ec-1',
    alg: 'ES256',
    use: 'sig',
  };

  let server: Server;
  let jwksUrl: string;
  let verifier: JwtVerifierService;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [rsaJwk, ecJwk] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    jwksUrl = `http://127.0.0.1:${address.port}/auth/v1/.well-known/jwks.json`;
    const config = {
      supabaseJwtSecret: SECRET,
      supabaseJwtIssuer: ISSUER,
      supabaseJwtAudience: AUDIENCE,
      supabaseJwksUrl: jwksUrl,
    } as unknown as AppConfigService;
    verifier = new JwtVerifierService(config);
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  });

  function signedToken(
    alg: 'RS256' | 'ES256',
    privateKey: KeyObject,
    claims: Record<string, unknown>,
    options: { kid?: string; omitKid?: boolean } = {},
  ): string {
    const header: Record<string, unknown> = { alg, typ: 'JWT' };
    if (!options.omitKid) {
      header.kid = options.kid ?? (alg === 'RS256' ? 'rsa-1' : 'ec-1');
    }
    const h = b64url(JSON.stringify(header));
    const p = b64url(JSON.stringify(claims));
    const data = Buffer.from(`${h}.${p}`);
    const signature =
      alg === 'RS256'
        ? cryptoSign('RSA-SHA256', data, privateKey)
        : cryptoSign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return `${h}.${p}.${signature.toString('base64url')}`;
  }

  it('verifies RS256 and ES256 tokens carrying the configured issuer', async () => {
    const rs = await verifier.verify(signedToken('RS256', rsa.privateKey, baseClaims({ iss: ISSUER })));
    expect(rs.sub).toBe(SUB);
    const es = await verifier.verify(signedToken('ES256', ec.privateKey, baseClaims({ iss: ISSUER })));
    expect(es.sub).toBe(SUB);
  });

  it('requires the issuer claim in JWKS mode', async () => {
    await expectUnauthorized(verifier.verify(signedToken('RS256', rsa.privateKey, baseClaims())));
    await expectUnauthorized(
      verifier.verify(signedToken('RS256', rsa.privateKey, baseClaims({ iss: 'https://other.supabase.co/auth/v1' }))),
    );
  });

  it('rejects HS256 tokens when JWKS verification is configured', async () => {
    await expectUnauthorized(verifier.verify(hs256Token(baseClaims({ iss: ISSUER }))));
  });

  it('rejects unknown key ids and tampered signatures', async () => {
    await expectUnauthorized(
      verifier.verify(signedToken('RS256', rsa.privateKey, baseClaims({ iss: ISSUER }), { kid: 'missing-kid' })),
    );
    const valid = signedToken('RS256', rsa.privateKey, baseClaims({ iss: ISSUER }));
    const parts = valid.split('.');
    const tampered = `${parts[0] ?? ''}.${parts[1] ?? ''}.${(parts[2] ?? '').slice(0, -4)}AAAA`;
    await expectUnauthorized(verifier.verify(tampered));
  });

  it('reports AUTH_UNAVAILABLE when the JWKS endpoint is unreachable', async () => {
    const offlineConfig = {
      supabaseJwtSecret: SECRET,
      supabaseJwtIssuer: ISSUER,
      supabaseJwtAudience: AUDIENCE,
      supabaseJwksUrl: 'http://127.0.0.1:1/jwks.json',
    } as unknown as AppConfigService;
    const offlineVerifier = new JwtVerifierService(offlineConfig);
    await expect(
      offlineVerifier.verify(signedToken('RS256', rsa.privateKey, baseClaims({ iss: ISSUER }))),
    ).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', status: 503 });
  });
});
