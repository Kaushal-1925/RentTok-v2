import { createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { AppException } from '../http/app-exception';
import type { JwtClaims } from './jwt-claims';

const CLOCK_SKEW_SECONDS = 5;
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 5 * 1000;
const JWKS_TIMEOUT_MS = 5000;

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
}

interface JwkLike extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface JwksDocument {
  keys?: unknown;
}

const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/;

function invalidToken(): AppException {
  return AppException.unauthorized('Invalid or expired access token');
}

function upstreamUnavailable(): AppException {
  return new AppException('AUTH_UNAVAILABLE', 'Authentication service is temporarily unavailable', 503);
}

function decodeSegment<T extends object>(segment: string): T {
  if (!BASE64URL_SEGMENT.test(segment)) {
    throw invalidToken();
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw invalidToken();
    }
    return parsed as T;
  } catch {
    throw invalidToken();
  }
}

/**
 * Verifies Supabase Auth (GoTrue) access tokens.
 *
 * Local GoTrue signs with the shared HS256 secret (`SUPABASE_JWT_SECRET`).
 * Hosted Supabase can publish asymmetric signing keys; when `SUPABASE_JWKS_URL` is configured
 * tokens are verified against that JWKS document (RS256 / ES256) instead.
 */
@Injectable()
export class JwtVerifierService {
  private readonly keyCache = new Map<string, KeyObject>();
  private jwksFetchedAt = 0;
  private jwksAttemptAt = 0;
  private jwksInFlight: Promise<boolean> | undefined;

  constructor(private readonly config: AppConfigService) {}

  async verify(token: string): Promise<JwtClaims> {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw invalidToken();
    }
    const encodedHeader = parts[0] ?? '';
    const encodedPayload = parts[1] ?? '';
    const encodedSignature = parts[2] ?? '';
    const header = decodeSegment<JwtHeader>(encodedHeader);
    const claims = decodeSegment<JwtClaims>(encodedPayload);
    const alg = typeof header.alg === 'string' ? header.alg : '';
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = Buffer.from(encodedSignature, 'base64url');

    const jwksUrl = this.config.supabaseJwksUrl;
    if (jwksUrl) {
      await this.verifyWithJwks(jwksUrl, alg, header.kid, signingInput, signature);
    } else {
      if (alg !== 'HS256') {
        throw invalidToken();
      }
      this.verifyHmac(signingInput, signature);
    }

    this.validateClaims(claims, Boolean(jwksUrl));
    return claims;
  }

  private verifyHmac(signingInput: string, signature: Buffer): void {
    const expected = createHmac('sha256', this.config.supabaseJwtSecret).update(signingInput).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw invalidToken();
    }
  }

  private async verifyWithJwks(
    jwksUrl: string,
    alg: string,
    rawKid: unknown,
    signingInput: string,
    signature: Buffer,
  ): Promise<void> {
    if (alg !== 'RS256' && alg !== 'ES256') {
      throw invalidToken();
    }
    const kid = typeof rawKid === 'string' ? rawKid : undefined;
    const key = await this.resolveKey(jwksUrl, kid, alg);
    const data = Buffer.from(signingInput);
    const valid =
      alg === 'RS256'
        ? cryptoVerify('RSA-SHA256', data, key, signature)
        : cryptoVerify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    if (!valid) {
      throw invalidToken();
    }
  }

  private async resolveKey(jwksUrl: string, kid: string | undefined, alg: string): Promise<KeyObject> {
    const now = Date.now();
    if (now - this.jwksFetchedAt > JWKS_CACHE_TTL_MS) {
      const refreshed = await this.refreshJwks(jwksUrl);
      const key = this.pickKey(kid, alg);
      if (key) {
        return key;
      }
      if (!refreshed) {
        throw upstreamUnavailable();
      }
    }

    let key = this.pickKey(kid, alg);
    if (key) {
      return key;
    }
    if (now - this.jwksAttemptAt > JWKS_MIN_REFETCH_MS) {
      await this.refreshJwks(jwksUrl);
      key = this.pickKey(kid, alg);
    }
    if (!key) {
      throw invalidToken();
    }
    return key;
  }

  private pickKey(kid: string | undefined, alg: string): KeyObject | undefined {
    const candidates = kid ? [this.keyCache.get(kid)] : this.keyCache.size === 1 ? [...this.keyCache.values()] : [];
    const expectedType = alg === 'RS256' ? 'rsa' : 'ec';
    return candidates.find((key) => key?.asymmetricKeyType === expectedType);
  }

  private async refreshJwks(jwksUrl: string): Promise<boolean> {
    this.jwksAttemptAt = Date.now();
    if (!this.jwksInFlight) {
      this.jwksInFlight = this.fetchJwks(jwksUrl).finally(() => {
        this.jwksInFlight = undefined;
      });
    }
    return this.jwksInFlight;
  }

  private async fetchJwks(jwksUrl: string): Promise<boolean> {
    try {
      const res = await fetch(jwksUrl, { signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
      if (!res.ok) {
        return false;
      }
      const doc = (await res.json()) as JwksDocument;
      if (!Array.isArray(doc.keys)) {
        return false;
      }
      const next = new Map<string, KeyObject>();
      for (const entry of doc.keys) {
        if (entry === null || typeof entry !== 'object') {
          continue;
        }
        const jwk = entry as JwkLike;
        if (typeof jwk.kid !== 'string' || jwk.use === 'enc') {
          continue;
        }
        if (jwk.alg !== undefined && jwk.alg !== 'RS256' && jwk.alg !== 'ES256') {
          continue;
        }
        try {
          next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
        } catch {
          // Ignore malformed keys; other keys in the set may still verify the token.
        }
      }
      if (next.size === 0) {
        return false;
      }
      this.keyCache.clear();
      for (const [kid, key] of next) {
        this.keyCache.set(kid, key);
      }
      this.jwksFetchedAt = Date.now();
      return true;
    } catch {
      return false;
    }
  }

  private validateClaims(claims: JwtClaims, requireIssuer: boolean): void {
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.sub !== 'string' || claims.sub.length === 0) {
      throw invalidToken();
    }
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now) {
      throw invalidToken();
    }
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf - CLOCK_SKEW_SECONDS > now)) {
      throw invalidToken();
    }
    const expectedAudience = this.config.supabaseJwtAudience;
    const audience = claims.aud;
    const audienceOk =
      audience === expectedAudience || (Array.isArray(audience) && audience.includes(expectedAudience));
    if (!audienceOk) {
      throw invalidToken();
    }
    if (claims.iss !== undefined) {
      if (claims.iss !== this.config.supabaseJwtIssuer) {
        throw invalidToken();
      }
    } else if (requireIssuer) {
      // Local GoTrue (HS256) omits `iss`; hosted asymmetric tokens must carry the configured issuer.
      throw invalidToken();
    }
  }
}
