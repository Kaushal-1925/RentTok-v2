import { createSign } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PushDriver, PushMessage, PushSendResult } from './push.types';

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DEFAULT_API_BASE_URL = 'https://fcm.googleapis.com';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const SEND_TIMEOUT_MS = 10_000;

export interface FcmServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}

export interface FcmFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface FcmFetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type FcmFetch = (url: string, init: FcmFetchInit) => Promise<FcmFetchResponse>;

export interface FcmPushDriverOptions {
  serviceAccount: FcmServiceAccount;
  fetchImpl?: FcmFetch;
  apiBaseUrl?: string;
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseFcmServiceAccount(raw: string): FcmServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('FCM_SERVICE_ACCOUNT_JSON is not valid JSON');
  }
  if (!isRecord(parsed)) {
    throw new Error('FCM_SERVICE_ACCOUNT_JSON must be a JSON object');
  }
  const projectId = parsed.project_id;
  const clientEmail = parsed.client_email;
  const privateKey = parsed.private_key;
  const tokenUri = parsed.token_uri;
  if (typeof projectId !== 'string' || projectId.trim() === '') {
    throw new Error('FCM service account is missing project_id');
  }
  if (typeof clientEmail !== 'string' || clientEmail.trim() === '') {
    throw new Error('FCM service account is missing client_email');
  }
  if (typeof privateKey !== 'string' || privateKey.trim() === '') {
    throw new Error('FCM service account is missing private_key');
  }
  return {
    projectId: projectId.trim(),
    clientEmail: clientEmail.trim(),
    privateKey: privateKey.includes('\\n') ? privateKey.replace(/\\n/g, '\n') : privateKey,
    tokenUri: typeof tokenUri === 'string' && tokenUri.trim() !== '' ? tokenUri.trim() : DEFAULT_TOKEN_URI,
  };
}

interface FcmErrorInfo {
  code?: string;
  message?: string;
}

function extractFcmError(body: Record<string, unknown> | null): FcmErrorInfo {
  if (body === null || !isRecord(body.error)) {
    return {};
  }
  const error = body.error;
  const info: FcmErrorInfo = {};
  if (typeof error.message === 'string') {
    info.message = error.message;
  }
  if (Array.isArray(error.details)) {
    for (const detail of error.details) {
      if (isRecord(detail) && typeof detail.errorCode === 'string') {
        info.code = detail.errorCode;
        break;
      }
    }
  }
  if (info.code === undefined && typeof error.status === 'string') {
    info.code = error.status;
  }
  return info;
}

/** Firebase Cloud Messaging HTTP v1 driver using a service-account JSON credential. */
@Injectable()
export class FcmPushDriver implements PushDriver {
  private readonly account: FcmServiceAccount;
  private readonly fetchImpl: FcmFetch;
  private readonly apiBaseUrl: string;
  private readonly now: () => number;
  private accessToken: { value: string; expiresAtMs: number } | null = null;

  constructor(options: FcmPushDriverOptions) {
    this.account = options.serviceAccount;
    this.fetchImpl =
      options.fetchImpl ??
      ((url, init) =>
        fetch(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          ...(init.signal !== undefined ? { signal: init.signal } : {}),
        }));
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    this.now = options.now ?? Date.now;
  }

  async send(tokens: string[], message: PushMessage): Promise<PushSendResult> {
    const result: PushSendResult = { delivered: 0, failed: 0, invalidTokens: [] };
    if (tokens.length === 0) {
      return result;
    }
    const accessToken = await this.getAccessToken();
    const endpoint = `${this.apiBaseUrl}/v1/projects/${encodeURIComponent(this.account.projectId)}/messages:send`;
    for (const token of tokens) {
      let response: FcmFetchResponse;
      try {
        response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${accessToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: { title: message.title, body: message.body },
              data: message.data,
            },
          }),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
      } catch {
        result.failed += 1;
        continue;
      }
      if (response.ok) {
        result.delivered += 1;
        continue;
      }
      const error = extractFcmError(await this.readJson(response));
      const invalid =
        response.status === 404 ||
        error.code === 'UNREGISTERED' ||
        error.code === 'INVALID_ARGUMENT' ||
        /registration token|not a valid FCM/i.test(error.message ?? '');
      if (invalid) {
        result.invalidTokens.push(token);
      } else {
        result.failed += 1;
      }
    }
    return result;
  }

  private async getAccessToken(): Promise<string> {
    const nowMs = this.now();
    if (this.accessToken !== null && nowMs + TOKEN_REFRESH_MARGIN_MS < this.accessToken.expiresAtMs) {
      return this.accessToken.value;
    }
    const issuedAt = Math.floor(nowMs / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({
        iss: this.account.clientEmail,
        scope: FCM_SCOPE,
        aud: this.account.tokenUri,
        iat: issuedAt,
        exp: issuedAt + 3600,
      }),
      'utf8',
    ).toString('base64url');
    const signingInput = `${header}.${claims}`;
    const signature = createSign('RSA-SHA256').update(signingInput).sign(this.account.privateKey).toString('base64url');
    const assertion = `${signingInput}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString();
    const response = await this.fetchImpl(this.account.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`FCM OAuth token request failed with status ${response.status}`);
    }
    const payload = await this.readJson(response);
    const accessToken = payload !== null && typeof payload.access_token === 'string' ? payload.access_token : '';
    const expiresIn = payload !== null && typeof payload.expires_in === 'number' ? payload.expires_in : 3600;
    if (accessToken === '') {
      throw new Error('FCM OAuth response did not include an access_token');
    }
    this.accessToken = { value: accessToken, expiresAtMs: nowMs + expiresIn * 1000 };
    return accessToken;
  }

  private async readJson(response: FcmFetchResponse): Promise<Record<string, unknown> | null> {
    try {
      const parsed: unknown = await response.json();
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}
