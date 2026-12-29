import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

interface RequestLike {
  id?: string;
}

/** Injects the request correlation id assigned by pino-http (`x-request-id`). */
export const RequestId = createParamDecorator((_data: unknown, context: ExecutionContext): string | undefined => {
  const request = context.switchToHttp().getRequest<RequestLike>();
  return typeof request.id === 'string' ? request.id : undefined;
});
