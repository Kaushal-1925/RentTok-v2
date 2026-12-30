import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AppConfigService } from '../common/config/app-config.service';
import { AppException } from '../common/http/app-exception';
import { gotrueSessionSchema, gotrueUserSchema, GotrueError } from './gotrue.types';
import type { GotrueSession, GotrueUser } from './gotrue.types';

const UPSTREAM_TIMEOUT_MS = 8000;
const ADMIN_TOKEN_TTL_SECONDS = 300;

interface SendOptions {
  body?: unknown;
  accessToken?: string;
  admin?: boolean;
}

interface ErrorBody {
  error_code?: unknown;
  msg?: unknown;
  message?: unknown;
}

function parseOrThrow<T>(schema: { parse(input: unknown): T }, raw: unknown, label: string): T {
  try {
    return schema.parse(raw);
  } catch {
    throw new Error(`Unexpected GoTrue ${label} response shape`);
  }
}

/**
 * Thin typed client over the Supabase Auth (GoTrue) REST API.
 * Uses the shared HS256 secret to mint short-lived service_role admin tokens (local dev) or
 * GoTrue with an explicit service role key in hosted environments (same JWT shape).
 */
@Injectable()
export class GotrueClient {
  private readonly baseUrl: string;
  private readonly jwt: JwtService;
  private cachedAdminToken: { token: string; expiresAt: number } | undefined;

  constructor(private readonly config: AppConfigService) {
    this.baseUrl = config.supabaseAuthUrl.replace(/\/+$/, '');
    this.jwt = new JwtService({ secret: config.supabaseJwtSecret });
  }

  private adminToken(): string {
    const now = Math.floor(Date.now() / 1000);
    if (this.cachedAdminToken && this.cachedAdminToken.expiresAt - now > 30) {
      return this.cachedAdminToken.token;
    }
    const token = this.jwt.sign(
      {
        aud: this.config.supabaseJwtAudience,
        iss: 'supabase',
        role: 'service_role',
        sub: 'rentok-api',
      },
      { expiresIn: ADMIN_TOKEN_TTL_SECONDS },
    );
    this.cachedAdminToken = { token, expiresAt: now + ADMIN_TOKEN_TTL_SECONDS };
    return token;
  }

  private async send(method: string, path: string, options: SendOptions = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (options.admin) {
      headers.authorization = `Bearer ${this.adminToken()}`;
    } else if (options.accessToken) {
      headers.authorization = `Bearer ${options.accessToken}`;
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      throw new AppException('AUTH_UNAVAILABLE', 'Authentication service is temporarily unavailable', 503);
    }

    if (!res.ok) {
      throw await this.toError(res);
    }
    return res;
  }

  private async toError(res: Response): Promise<GotrueError> {
    let errorCode: string | undefined;
    let message = `GoTrue request failed with status ${res.status}`;
    try {
      const body = (await res.json()) as ErrorBody;
      if (typeof body.error_code === 'string') {
        errorCode = body.error_code;
      }
      if (typeof body.msg === 'string') {
        message = body.msg;
      } else if (typeof body.message === 'string') {
        message = body.message;
      }
    } catch {
      // Non-JSON error body: keep the generic message.
    }
    return new GotrueError(res.status, errorCode, message);
  }

  private async parseSession(res: Response): Promise<GotrueSession> {
    return parseOrThrow(gotrueSessionSchema, await res.json(), 'session');
  }

  private async parseUser(res: Response): Promise<GotrueUser> {
    return parseOrThrow(gotrueUserSchema, await res.json(), 'user');
  }

  /** Creates a confirmed email/password identity (GoTrue autoconfirm) and returns its session. */
  async signUpEmail(input: { email: string; password: string; fullName: string }): Promise<GotrueSession> {
    const res = await this.send('POST', '/signup', {
      body: { email: input.email, password: input.password, data: { full_name: input.fullName } },
    });
    const raw: unknown = await res.json();
    const session = gotrueSessionSchema.safeParse(raw);
    if (session.success) {
      return session.data;
    }
    const user = gotrueUserSchema.safeParse(raw);
    if (user.success) {
      // Email confirmation is required by this GoTrue configuration: try to sign in directly and
      // surface a dedicated code when confirmation is still pending.
      try {
        return await this.signInWithPassword(input.email, input.password);
      } catch {
        throw new AppException(
          'EMAIL_VERIFICATION_REQUIRED',
          'Please confirm your email address, then sign in.',
          403,
        );
      }
    }
    throw new Error('Unexpected GoTrue signup response shape');
  }

  async signInWithPassword(email: string, password: string): Promise<GotrueSession> {
    const res = await this.send('POST', '/token?grant_type=password', { body: { email, password } });
    return this.parseSession(res);
  }

  async refreshSession(refreshToken: string): Promise<GotrueSession> {
    const res = await this.send('POST', '/token?grant_type=refresh_token', {
      body: { refresh_token: refreshToken },
    });
    return this.parseSession(res);
  }

  async logout(accessToken: string): Promise<void> {
    await this.send('POST', '/logout', { accessToken });
  }

  async getUser(accessToken: string): Promise<GotrueUser> {
    const res = await this.send('GET', '/user', { accessToken });
    return this.parseUser(res);
  }

  async updatePhone(accessToken: string, phoneDigits: string): Promise<GotrueUser> {
    const res = await this.send('PUT', '/user', { accessToken, body: { phone: phoneDigits } });
    return this.parseUser(res);
  }

  async updatePassword(accessToken: string, password: string): Promise<GotrueUser> {
    const res = await this.send('PUT', '/user', { accessToken, body: { password } });
    return this.parseUser(res);
  }

  async verifyPhoneOtp(phoneDigits: string, token: string): Promise<GotrueSession> {
    const res = await this.send('POST', '/verify', { body: { type: 'sms', phone: phoneDigits, token } });
    return this.parseSession(res);
  }

  async recover(email: string): Promise<void> {
    await this.send('POST', '/recover', { body: { email } });
  }

  async deleteUser(authUserId: string): Promise<void> {
    await this.send('DELETE', `/admin/users/${encodeURIComponent(authUserId)}`, { admin: true });
  }

  /** Revokes all sessions for the GoTrue user; a missing GoTrue identity is treated as already logged out. */
  async adminLogoutUser(authUserId: string): Promise<void> {
    try {
      await this.send('POST', `/admin/users/${encodeURIComponent(authUserId)}/logout`, { admin: true });
    } catch (error) {
      if (error instanceof GotrueError && error.status === 404) {
        return;
      }
      throw error;
    }
  }
}
