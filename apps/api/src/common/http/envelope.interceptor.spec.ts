import { type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { EnvelopeInterceptor } from './envelope.interceptor';
import { Paginated } from './paginated';
import { RAW_RESPONSE_KEY } from './raw-response.decorator';

function wrappedHandler(): { ok: boolean } {
  return { ok: true };
}

function rawHandler(): { ok: boolean } {
  return { ok: true };
}
Reflect.defineMetadata(RAW_RESPONSE_KEY, true, rawHandler);

function contextFor(handler: () => unknown): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

async function run(interceptor: NestInterceptor, handler: () => unknown, payload: unknown): Promise<unknown> {
  const next: CallHandler = { handle: () => of(payload) };
  const result = await interceptor.intercept(contextFor(handler), next);
  return firstValueFrom(result);
}

describe('EnvelopeInterceptor', () => {
  const interceptor = new EnvelopeInterceptor();

  it('wraps plain payloads in a data envelope', async () => {
    await expect(run(interceptor, wrappedHandler, { id: 1 })).resolves.toEqual({ data: { id: 1 } });
  });

  it('maps an undefined payload to data: null', async () => {
    await expect(run(interceptor, wrappedHandler, undefined)).resolves.toEqual({ data: null });
  });

  it('unwraps Paginated results into data + meta', async () => {
    const page = new Paginated([{ id: 'a' }, { id: 'b' }], 'next-token', { total_estimate: 10 });
    await expect(run(interceptor, wrappedHandler, page)).resolves.toEqual({
      data: [{ id: 'a' }, { id: 'b' }],
      meta: { next_cursor: 'next-token', has_more: true, total_estimate: 10 },
    });
  });

  it('reports has_more false for terminal pages', async () => {
    const page = new Paginated([{ id: 'a' }], null);
    await expect(run(interceptor, wrappedHandler, page)).resolves.toEqual({
      data: [{ id: 'a' }],
      meta: { next_cursor: null, has_more: false },
    });
  });

  it('passes @RawResponse handlers through untouched', async () => {
    await expect(run(interceptor, rawHandler, { ok: true })).resolves.toEqual({ ok: true });
  });
});
