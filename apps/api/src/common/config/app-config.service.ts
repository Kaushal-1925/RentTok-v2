import { Injectable } from '@nestjs/common';
import { parseEnv, type Env } from './env.schema';

@Injectable()
export class AppConfigService {
  private readonly env: Env;

  constructor() {
    this.env = parseEnv(process.env);
  }

  get nodeEnv(): Env['NODE_ENV'] {
    return this.env.NODE_ENV;
  }

  get isProduction(): boolean {
    return this.env.NODE_ENV === 'production';
  }

  get isTest(): boolean {
    return this.env.NODE_ENV === 'test';
  }

  /** Set by `pnpm openapi:export` to compose the app without external infrastructure. */
  get isOpenApiExport(): boolean {
    return process.env.RENTOK_EXPORT === '1';
  }

  get port(): number {
    return this.env.API_PORT;
  }

  get corsOrigins(): string[] {
    return this.env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0);
  }

  get logLevel(): Env['LOG_LEVEL'] {
    return this.env.LOG_LEVEL;
  }

  get logPretty(): boolean {
    return this.env.LOG_PRETTY === 'true';
  }

  get databaseUrl(): string {
    return this.env.DATABASE_URL;
  }

  get redisUrl(): string {
    return this.env.REDIS_URL;
  }

  get supabaseAuthUrl(): string {
    return this.env.SUPABASE_AUTH_URL;
  }

  get supabaseJwtSecret(): string {
    return this.env.SUPABASE_JWT_SECRET;
  }

  get supabaseJwtIssuer(): string {
    return this.env.SUPABASE_JWT_ISSUER;
  }

  get supabaseJwtAudience(): string {
    return this.env.SUPABASE_JWT_AUDIENCE;
  }

  get supabaseJwksUrl(): string | undefined {
    return this.env.SUPABASE_JWKS_URL;
  }

  get supabaseServiceRoleKey(): string | undefined {
    return this.env.SUPABASE_SERVICE_ROLE_KEY;
  }

  get storageDriver(): Env['STORAGE_DRIVER'] {
    return this.env.STORAGE_DRIVER;
  }

  get storageLocalDir(): string {
    return this.env.STORAGE_LOCAL_DIR;
  }

  get storageSigningSecret(): string {
    return this.env.STORAGE_SIGNING_SECRET;
  }

  /** Base URL for public bucket objects; defaults to the API's local file route. */
  get storagePublicBaseUrl(): string {
    const configured = this.env.STORAGE_PUBLIC_BASE_URL?.trim();
    if (configured && configured !== '') {
      return configured.replace(/\/+$/, '');
    }
    return `http://localhost:${this.env.API_PORT}/api/v1/files/public`;
  }

  get supabaseUrl(): string | undefined {
    return this.env.SUPABASE_URL;
  }

  get fcmServiceAccountJson(): string | undefined {
    const raw = this.env.FCM_SERVICE_ACCOUNT_JSON;
    return raw !== undefined && raw.trim() !== '' ? raw : undefined;
  }

  get applicationValidityDays(): number {
    return this.env.APPLICATION_VALIDITY_DAYS;
  }

  get tenancyConfirmationTtlDays(): number {
    return this.env.TENANCY_CONFIRMATION_TTL_DAYS;
  }
}
