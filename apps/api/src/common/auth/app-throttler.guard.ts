import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Global rate-limit guard. Tracks authenticated callers by user id (when `JwtAuthGuard` ran
 * first and attached `request.user`) and falls back to the client IP for anonymous traffic.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: Record<string, unknown>): Promise<string> {
    const user = req['user'];
    if (typeof user === 'object' && user !== null && 'userId' in user) {
      const userId = (user as { userId?: unknown }).userId;
      if (typeof userId === 'string') {
        return Promise.resolve(`user:${userId}`);
      }
    }
    const ip = req['ip'];
    return Promise.resolve(`ip:${typeof ip === 'string' ? ip : 'unknown'}`);
  }
}
