import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';
import { Paginated } from './paginated';
import { RAW_RESPONSE_KEY } from './raw-response.decorator';

export interface ResponseEnvelope<T> {
  data: T;
  meta?: Record<string, unknown>;
}

/**
 * Wraps every successful response in `{ data, meta? }`.
 * Handlers decorated with `@RawResponse()` bypass the envelope.
 */
@Injectable()
export class EnvelopeInterceptor<T> implements NestInterceptor<T, ResponseEnvelope<T> | T> {
  constructor(private readonly reflector: Reflector = new Reflector()) {}

  intercept(context: ExecutionContext, next: CallHandler<T>): Observable<ResponseEnvelope<T> | T> {
    const isRaw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isRaw) {
      return next.handle();
    }
    return next.handle().pipe(map((payload) => this.wrap(payload)));
  }

  private wrap(payload: T): ResponseEnvelope<T> {
    if (payload instanceof Paginated) {
      const meta: Record<string, unknown> = {
        next_cursor: payload.nextCursor,
        has_more: payload.hasMore,
        ...payload.extraMeta,
      };
      return { data: payload.items as unknown as T, meta };
    }
    return { data: payload ?? (null as T) };
  }
}
