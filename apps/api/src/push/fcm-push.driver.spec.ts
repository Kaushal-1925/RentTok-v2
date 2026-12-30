import { generateKeyPairSync, verify } from 'node:crypto';
import {
  FcmPushDriver,
  parseFcmServiceAccount,
  type FcmFetch,
  type FcmFetchInit,
  type FcmFetchResponse,
} from './fcm-push.driver';
import type { PushMessage } from './push.types';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

interface RecordedCall {
  url: string;
  init: FcmFetchInit;
}

function jsonResponse(status: number, body: unknown): FcmFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

function fakeFetch(responses: FcmFetchResponse[]): { fetchImpl: FcmFetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  let index = 0;
  const fetchImpl: FcmFetch = (url, init) => {
    calls.push({ url, init });
    const response = responses[index] ?? jsonResponse(500, {});
    index += 1;
    return Promise.resolve(response);
  };
  return { fetchImpl, calls };
}

const serviceAccount = {
  projectId: 'rentok-test',
  clientEmail: 'push@rentok-test.iam.gserviceaccount.com',
  privateKey,
  tokenUri: 'https://oauth2.example.test/token',
};

const message: PushMessage = {
  title: 'New message',
  body: 'Hello there',
  data: { type: 'message_new', notification_id: 'n-1' },
};

describe('parseFcmServiceAccount', () => {
  it('parses required fields and normalizes escaped newlines', () => {
    const parsed = parseFcmServiceAccount(
      JSON.stringify({
        project_id: ' rentok-test ',
        client_email: 'push@rentok-test.iam.gserviceaccount.com',
        private_key: 'line1\\nline2',
        token_uri: 'https://oauth2.example.test/token',
      }),
    );
    expect(parsed).toEqual({
      projectId: 'rentok-test',
      clientEmail: 'push@rentok-test.iam.gserviceaccount.com',
      privateKey: 'line1\nline2',
      tokenUri: 'https://oauth2.example.test/token',
    });
  });

  it('defaults tokenUri and rejects invalid documents', () => {
    const parsed = parseFcmServiceAccount(
      JSON.stringify({ project_id: 'p', client_email: 'e@x.test', private_key: 'k' }),
    );
    expect(parsed.tokenUri).toBe('https://oauth2.googleapis.com/token');
    expect(() => parseFcmServiceAccount('not-json')).toThrow('not valid JSON');
    expect(() => parseFcmServiceAccount('[]')).toThrow('JSON object');
    expect(() => parseFcmServiceAccount(JSON.stringify({ client_email: 'e', private_key: 'k' }))).toThrow(
      'project_id',
    );
    expect(() => parseFcmServiceAccount(JSON.stringify({ project_id: 'p', private_key: 'k' }))).toThrow(
      'client_email',
    );
    expect(() => parseFcmServiceAccount(JSON.stringify({ project_id: 'p', client_email: 'e' }))).toThrow(
      'private_key',
    );
  });
});

describe('FcmPushDriver', () => {
  it('exchanges a signed JWT for an access token and classifies invalid tokens', async () => {
    const { fetchImpl, calls } = fakeFetch([
      jsonResponse(200, { access_token: 'access-1', expires_in: 3600 }),
      jsonResponse(200, { name: 'projects/rentok-test/messages/1' }),
      jsonResponse(404, {
        error: {
          status: 'NOT_FOUND',
          details: [{ errorCode: 'UNREGISTERED' }],
        },
      }),
      jsonResponse(500, { error: { status: 'INTERNAL', message: 'boom' } }),
    ]);
    const driver = new FcmPushDriver({ serviceAccount, fetchImpl, now: () => 1_700_000_000_000 });
    const result = await driver.send(['good-token', 'gone-token', 'broken-token'], message);
    expect(result).toEqual({ delivered: 1, failed: 1, invalidTokens: ['gone-token'] });
    expect(calls).toHaveLength(4);

    const tokenCall = calls[0];
    expect(tokenCall?.url).toBe(serviceAccount.tokenUri);
    const form = new URLSearchParams(tokenCall?.init.body ?? '');
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const assertion = form.get('assertion') ?? '';
    const parts = assertion.split('.');
    expect(parts).toHaveLength(3);
    const header = JSON.parse(Buffer.from(parts[0] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    const claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(claims.iss).toBe(serviceAccount.clientEmail);
    expect(claims.aud).toBe(serviceAccount.tokenUri);
    expect(claims.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${parts[0] ?? ''}.${parts[1] ?? ''}`),
        publicKey,
        Buffer.from(parts[2] ?? '', 'base64url'),
      ),
    ).toBe(true);

    const sendCall = calls[1];
    expect(sendCall?.url).toBe('https://fcm.googleapis.com/v1/projects/rentok-test/messages:send');
    expect(sendCall?.init.headers.authorization).toBe('Bearer access-1');
    expect(JSON.parse(sendCall?.init.body ?? '{}')).toEqual({
      message: {
        token: 'good-token',
        notification: { title: 'New message', body: 'Hello there' },
        data: { type: 'message_new', notification_id: 'n-1' },
      },
    });
  });

  it('caches the OAuth access token until near expiry', async () => {
    let nowMs = 1_700_000_000_000;
    const { fetchImpl, calls } = fakeFetch([
      jsonResponse(200, { access_token: 'cached', expires_in: 3600 }),
      jsonResponse(200, {}),
      jsonResponse(200, {}),
    ]);
    const driver = new FcmPushDriver({ serviceAccount, fetchImpl, now: () => nowMs });
    await driver.send(['a'], message);
    nowMs += 1000;
    await driver.send(['b'], message);
    expect(calls).toHaveLength(3);
    expect(calls[0]?.url).toBe(serviceAccount.tokenUri);
    expect(calls[2]?.init.headers.authorization).toBe('Bearer cached');
  });

  it('throws when the OAuth exchange fails', async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(401, { error: 'invalid_grant' })]);
    const driver = new FcmPushDriver({ serviceAccount, fetchImpl });
    await expect(driver.send(['a'], message)).rejects.toThrow('FCM OAuth token request failed with status 401');
  });

  it('short-circuits when there are no tokens', async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const driver = new FcmPushDriver({ serviceAccount, fetchImpl });
    await expect(driver.send([], message)).resolves.toEqual({ delivered: 0, failed: 0, invalidTokens: [] });
    expect(calls).toHaveLength(0);
  });
});
