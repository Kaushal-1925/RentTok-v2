import { type Server } from 'node:http';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';

function httpServer(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}

describe('Health endpoints & HTTP pipeline (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('serves /health/live outside the /api/v1 prefix and without the envelope', async () => {
    const res = await request(httpServer(app)).get('/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('echoes a valid client-supplied x-request-id', async () => {
    const res = await request(httpServer(app)).get('/health/live').set('x-request-id', 'client-req-123').expect(200);
    expect(res.headers['x-request-id']).toBe('client-req-123');
  });

  it('reports database, redis and storage readiness', async () => {
    const res = await request(httpServer(app)).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      checks: {
        database: { status: 'ok' },
        redis: { status: 'ok' },
        storage: { status: 'ok', detail: 'local' },
      },
    });
    expect(typeof (res.body as { timestamp?: unknown }).timestamp).toBe('string');
  });

  it('returns the error envelope for unknown API routes', async () => {
    const res = await request(httpServer(app)).get('/api/v1/definitely-not-a-route').expect(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: expect.stringContaining('/api/v1/definitely-not-a-route') as string },
    });
  });

  it('applies security headers', async () => {
    const res = await request(httpServer(app)).get('/health/live').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
  });
});
