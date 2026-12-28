import { parseEnv } from './env.schema';

function validEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://rentok_api:pw@127.0.0.1:54322/rentok_test?schema=public',
    REDIS_URL: 'redis://127.0.0.1:6379',
    SUPABASE_AUTH_URL: 'http://127.0.0.1:9999',
    SUPABASE_JWT_SECRET: 'rentok-local-dev-jwt-secret-change-me-32bytes-min-0001',
    SUPABASE_JWT_ISSUER: 'http://127.0.0.1:9999/auth/v1',
    STORAGE_SIGNING_SECRET: 'rentok-local-dev-storage-secret-change-me-0002',
    ...overrides,
  };
}

describe('envSchema', () => {
  it('parses a minimal environment and applies defaults', () => {
    const env = parseEnv(validEnv());
    expect(env.NODE_ENV).toBe('test');
    expect(env.API_PORT).toBe(3000);
    expect(env.SUPABASE_JWT_AUDIENCE).toBe('authenticated');
    expect(env.STORAGE_DRIVER).toBe('local');
    expect(env.APPLICATION_VALIDITY_DAYS).toBe(14);
    expect(env.TENANCY_CONFIRMATION_TTL_DAYS).toBe(7);
  });

  it('coerces numeric settings from strings', () => {
    const env = parseEnv(validEnv({ API_PORT: '4000', APPLICATION_VALIDITY_DAYS: '30' }));
    expect(env.API_PORT).toBe(4000);
    expect(env.APPLICATION_VALIDITY_DAYS).toBe(30);
  });

  it('treats blank optional values as undefined', () => {
    const env = parseEnv(validEnv({ SUPABASE_JWKS_URL: '', SENTRY_DSN: '   ', SUPABASE_URL: '' }));
    expect(env.SUPABASE_JWKS_URL).toBeUndefined();
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.SUPABASE_URL).toBeUndefined();
  });

  it('fails with an actionable message when required values are missing or weak', () => {
    expect(() => parseEnv(validEnv({ DATABASE_URL: '', SUPABASE_JWT_SECRET: 'too-short' }))).toThrow(
      /DATABASE_URL.*SUPABASE_JWT_SECRET/s,
    );
  });

  it('rejects unknown NODE_ENV values', () => {
    expect(() => parseEnv(validEnv({ NODE_ENV: 'staging' }))).toThrow(/NODE_ENV/);
  });
});
