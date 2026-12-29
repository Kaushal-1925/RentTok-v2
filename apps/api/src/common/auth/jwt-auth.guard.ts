import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UsersService } from '../../users/users.service';
import { AppException } from '../http/app-exception';
import { extractBearerToken, type AuthenticatedRequest } from './authenticated-user';
import { IS_PUBLIC_KEY } from './public.decorator';
import { JwtVerifierService } from './jwt-verifier.service';

export const ACCOUNT_SUSPENDED_MESSAGE = 'Your account has been suspended. Contact support for help.';

/**
 * Global authentication guard.
 *
 * Verifies the Supabase access token, resolves (or JIT-provisions) the matching `users` row,
 * blocks suspended/deleted accounts, and attaches the caller to `request.user`.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: JwtVerifierService,
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      throw AppException.unauthorized();
    }

    const claims = await this.verifier.verify(token);
    if (claims.role !== 'authenticated') {
      throw AppException.unauthorized('Invalid access token');
    }

    const user = await this.users.ensureProvisioned(claims, request.id);
    if (user.accountStatus !== 'active') {
      throw new AppException('ACCOUNT_SUSPENDED', ACCOUNT_SUSPENDED_MESSAGE, 403);
    }

    request.user = {
      userId: user.id,
      authUserId: user.authUserId,
      role: user.role,
      email: user.email,
      phone: user.phone,
    };
    return true;
  }
}
