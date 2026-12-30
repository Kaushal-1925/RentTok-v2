import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AppException } from '../http/app-exception';
import type { AuthenticatedRequest } from './authenticated-user';

export async function isActiveAdmin(prisma: PrismaService, userId: string): Promise<boolean> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, accountStatus: true },
  });
  return row !== null && row.role === 'admin' && row.accountStatus === 'active';
}

export async function assertActiveAdmin(prisma: PrismaService, userId: string): Promise<void> {
  if (!(await isActiveAdmin(prisma, userId))) {
    throw AppException.forbidden('Administrator access is required');
  }
}

/** Defensive controller guard for `/admin`: re-checks the DB role after global JWT auth. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userId = request.user?.userId;
    if (!userId) {
      throw AppException.unauthorized();
    }
    await assertActiveAdmin(this.prisma, userId);
    return true;
  }
}
