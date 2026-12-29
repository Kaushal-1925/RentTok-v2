import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth/authenticated-user';
import type { JwtClaims } from '../common/auth/jwt-claims';
import { PrismaService } from '../prisma/prisma.service';
import { fullNameFromClaims, normalizeEmail, phoneFromClaims } from './user-identity';

export type UserWithProfile = Prisma.UserGetPayload<{ include: { profile: true } }>;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  findByAuthUserId(authUserId: string): Promise<UserWithProfile | null> {
    return this.prisma.user.findUnique({ where: { authUserId }, include: { profile: true } });
  }

  /** Resolves an active caller for optional-auth public routes (never provisions a user). */
  async findActiveByIdentity(authUserId: string): Promise<AuthenticatedUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { authUserId },
      select: { id: true, authUserId: true, role: true, email: true, phone: true, accountStatus: true },
    });
    if (!user || user.accountStatus !== 'active') {
      return null;
    }
    return {
      userId: user.id,
      authUserId: user.authUserId,
      role: user.role,
      email: user.email,
      phone: user.phone,
    };
  }

  findWithProfileById(userId: string): Promise<UserWithProfile | null> {
    return this.prisma.user.findUnique({ where: { id: userId }, include: { profile: true } });
  }

  /**
   * Returns the app `users` row for a verified Supabase identity, provisioning it on first sight
   * (JIT provisioning: default role `tenant`, compensated by DB transaction + audit log).
   */
  async ensureProvisioned(claims: JwtClaims, requestId?: string): Promise<UserWithProfile> {
    const existing = await this.findByAuthUserId(claims.sub);
    if (existing) {
      return existing;
    }

    const email = normalizeEmail(claims.email) || `${claims.sub}@auth.rentok.local`;
    const fullName = fullNameFromClaims(claims, email);
    const phone = phoneFromClaims(claims.phone);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            authUserId: claims.sub,
            email,
            phone,
            role: 'tenant',
            profile: {
              create: {
                fullName,
                emailVerified: typeof claims.email === 'string' && claims.email.trim() !== '',
              },
            },
          },
          include: { profile: true },
        });
        await this.audit.record(
          {
            actorId: created.id,
            action: 'user.jit_provisioned',
            resourceType: 'user',
            resourceId: created.id,
            metadata: { auth_user_id: claims.sub },
            requestId,
          },
          tx,
        );
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.findByAuthUserId(claims.sub);
        if (raced) {
          return raced;
        }
      }
      throw error;
    }
  }
}
