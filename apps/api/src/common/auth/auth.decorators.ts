import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { AppException } from '../http/app-exception';
import {
  extractBearerToken,
  type AuthenticatedRequest,
  type AuthenticatedUser,
} from './authenticated-user';

/** Injects the authenticated caller attached to the request by `JwtAuthGuard`. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthenticatedUser => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!request.user) {
    throw AppException.unauthorized();
  }
  return request.user;
});

/** Injects the raw Supabase access token from the Authorization header (for GoTrue user-scoped calls). */
export const AccessToken = createParamDecorator((_data: unknown, context: ExecutionContext): string => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  const token = extractBearerToken(request.headers.authorization);
  if (!token) {
    throw AppException.unauthorized();
  }
  return token;
});
