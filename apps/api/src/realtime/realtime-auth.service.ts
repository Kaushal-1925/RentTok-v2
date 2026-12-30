import { Injectable } from '@nestjs/common';
import { ACCOUNT_SUSPENDED_MESSAGE, extractBearerToken } from '../common/auth';
import type { AuthenticatedUser } from '../common/auth';
import { JwtVerifierService } from '../common/auth/jwt-verifier.service';
import { AppException } from '../common/http';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import type {
  RealtimeAuthError,
  RealtimeNamespace,
  RealtimeSocket,
} from './realtime.types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  return match?.[1] ?? trimmed;
}

function toSocketError(error: unknown): RealtimeAuthError {
  if (error instanceof AppException) {
    const socketError: RealtimeAuthError = new Error(error.message);
    socketError.data = { code: error.code, status: error.status };
    return socketError;
  }
  const socketError: RealtimeAuthError = new Error('Authentication failed');
  socketError.data = { code: 'UNAUTHORIZED', status: 401 };
  return socketError;
}

/** Verifies Socket.IO handshake tokens using the same rules as the HTTP JWT guard. */
@Injectable()
export class RealtimeAuthService {
  constructor(
    private readonly verifier: JwtVerifierService,
    private readonly users: UsersService,
    private readonly prisma: PrismaService,
  ) {}

  applyNamespaceMiddleware(namespace: RealtimeNamespace): void {
    namespace.use((socket, next) => {
      void this.authorizeSocket(socket)
        .then((user) => {
          socket.data.user = user;
          next();
        })
        .catch((error: unknown) => {
          next(toSocketError(error));
        });
    });
  }

  async authorizeSocket(socket: RealtimeSocket): Promise<AuthenticatedUser> {
    const auth: unknown = socket.handshake.auth;
    const authToken = isRecord(auth) ? auth.token : undefined;
    const token =
      normalizeToken(authToken) ??
      extractBearerToken(socket.handshake.headers.authorization) ??
      undefined;
    if (token === undefined) {
      throw AppException.unauthorized('Authentication required');
    }
    const claims = await this.verifier.verify(token);
    if (claims.role !== 'authenticated') {
      throw AppException.unauthorized('Invalid access token');
    }
    const user = await this.users.ensureProvisioned(claims);
    if (user.accountStatus !== 'active') {
      throw new AppException('ACCOUNT_SUSPENDED', ACCOUNT_SUSPENDED_MESSAGE, 403);
    }
    return {
      userId: user.id,
      authUserId: user.authUserId,
      role: user.role,
      email: user.email,
      phone: user.phone,
    };
  }

  async isConversationParticipant(conversationId: string, userId: string): Promise<boolean> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { tenantId: true, landlordId: true },
    });
    return (
      conversation !== null &&
      (conversation.tenantId === userId || conversation.landlordId === userId)
    );
  }
}
