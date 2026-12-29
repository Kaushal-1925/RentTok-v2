import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth/authenticated-user';
import type { JwtClaims } from '../common/auth/jwt-claims';
import { ACCOUNT_SUSPENDED_MESSAGE } from '../common/auth/jwt-auth.guard';
import { AppException, type ErrorDetail } from '../common/http/app-exception';
import { fromGotruePhone, normalizeIndiaPhone, toGotruePhone } from '../common/phone';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail } from '../users/user-identity';
import { UsersService, type UserWithProfile } from '../users/users.service';
import type {
  ConfirmPhoneDto,
  ForgotPasswordDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyPhoneDto,
} from './dto/auth-requests.dto';
import type {
  MessageDto,
  PhoneVerifiedDto,
  PhoneVerificationRequestedDto,
  SessionDto,
} from './dto/auth-responses.dto';
import { GotrueClient } from './gotrue.client';
import { GotrueError, type GotrueSession, type GotrueUser } from './gotrue.types';

function conflictAlreadyExists(message: string, field: string): AppException {
  const details: ErrorDetail[] = [{ code: 'ALREADY_EXISTS', field, issue: message }];
  return AppException.conflict(message, 'CONFLICT', details);
}

function isUniqueViolation(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly gotrue: GotrueClient,
    private readonly audit: AuditService,
  ) {}

  async register(dto: RegisterDto, requestId?: string): Promise<SessionDto> {
    const email = normalizeEmail(dto.email);
    const phone = dto.phone ? (normalizeIndiaPhone(dto.phone) ?? dto.phone) : undefined;

    const existingEmail = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existingEmail) {
      throw conflictAlreadyExists('An account with this email already exists', 'email');
    }
    if (phone) {
      const existingPhone = await this.prisma.user.findFirst({ where: { phone }, select: { id: true } });
      if (existingPhone) {
        throw conflictAlreadyExists('This phone number is already linked to another account', 'phone');
      }
    }

    let session: GotrueSession;
    try {
      session = await this.gotrue.signUpEmail({ email, password: dto.password, fullName: dto.full_name });
    } catch (error) {
      throw this.mapSignUpError(error);
    }

    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            authUserId: session.user.id,
            email,
            phone: phone ?? null,
            role: dto.role,
            profile: {
              create: {
                fullName: dto.full_name,
                emailVerified: Boolean(session.user.email_confirmed_at),
              },
            },
          },
          include: { profile: true },
        });
        await this.audit.record(
          {
            actorId: created.id,
            action: 'auth.registered',
            resourceType: 'user',
            resourceId: created.id,
            metadata: { role: dto.role, phone_provided: Boolean(phone) },
            requestId,
          },
          tx,
        );
        return created;
      });
      return this.toSessionDto(session, user);
    } catch (error) {
      await this.compensateGotrueUser(session.user.id);
      if (isUniqueViolation(error)) {
        const field = this.uniqueViolationField(error);
        if (field === 'phone') {
          throw conflictAlreadyExists('This phone number is already linked to another account', 'phone');
        }
        throw conflictAlreadyExists('An account with this email already exists', 'email');
      }
      throw error;
    }
  }

  async login(dto: LoginDto, requestId?: string): Promise<SessionDto> {
    const email = normalizeEmail(dto.email);
    let session: GotrueSession;
    try {
      session = await this.gotrue.signInWithPassword(email, dto.password);
    } catch (error) {
      if (error instanceof GotrueError) {
        if (error.status === 429) {
          throw AppException.tooManyRequests();
        }
        if (error.status === 400 || error.status === 401 || error.status === 403) {
          throw AppException.unauthorized('Invalid email or password');
        }
      }
      throw error;
    }
    const user = await this.resolveActiveUser(session, requestId);
    return this.toSessionDto(session, user);
  }

  async logout(accessToken: string): Promise<void> {
    try {
      await this.gotrue.logout(accessToken);
    } catch (error) {
      if (error instanceof GotrueError && [400, 401, 403, 404].includes(error.status)) {
        return;
      }
      throw error;
    }
  }

  async refresh(dto: RefreshDto, requestId?: string): Promise<SessionDto> {
    let session: GotrueSession;
    try {
      session = await this.gotrue.refreshSession(dto.refresh_token);
    } catch (error) {
      if (error instanceof GotrueError) {
        if (error.status === 429) {
          throw AppException.tooManyRequests();
        }
        if (error.status === 400 || error.status === 401 || error.status === 403) {
          throw AppException.unauthorized('Invalid or expired refresh token');
        }
      }
      throw error;
    }
    const user = await this.resolveActiveUser(session, requestId);
    return this.toSessionDto(session, user);
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<MessageDto> {
    const email = normalizeEmail(dto.email);
    try {
      await this.gotrue.recover(email);
    } catch (error) {
      if (!(error instanceof GotrueError)) {
        throw error;
      }
      // Never let delivery/configuration problems reveal whether the account exists.
      this.logger.warn({ err: error, email }, 'GoTrue recover request failed; responding 202 anyway');
    }
    return { message: 'If an account exists for that email, a password reset link has been sent.' };
  }

  async resetPassword(dto: ResetPasswordDto, requestId?: string): Promise<MessageDto> {
    let authUser: GotrueUser;
    try {
      authUser = await this.gotrue.getUser(dto.access_token);
    } catch (error) {
      throw this.mapRecoveryTokenError(error);
    }

    try {
      await this.gotrue.updatePassword(dto.access_token, dto.new_password);
    } catch (error) {
      if (error instanceof GotrueError) {
        if (error.status === 429) {
          throw AppException.tooManyRequests();
        }
        if (error.status === 401) {
          throw AppException.unauthorized('Invalid or expired recovery token');
        }
        if (error.status === 400 || error.status === 422) {
          throw AppException.badRequest(error.message || 'Password could not be updated', 'VALIDATION_ERROR', [
            { field: 'new_password', issue: error.message },
          ]);
        }
      }
      throw error;
    }

    const user = await this.users.findByAuthUserId(authUser.id);
    if (user) {
      await this.audit.record({
        actorId: user.id,
        action: 'auth.password_reset',
        resourceType: 'user',
        resourceId: user.id,
        metadata: { auth_user_id: authUser.id },
        requestId,
      });
    }
    return { message: 'Password has been updated.' };
  }

  async requestPhoneVerification(
    caller: AuthenticatedUser,
    accessToken: string,
    dto: VerifyPhoneDto,
  ): Promise<PhoneVerificationRequestedDto> {
    const phone = normalizeIndiaPhone(dto.phone) ?? dto.phone;
    await this.assertPhoneAvailable(phone, caller.userId);

    try {
      await this.gotrue.updatePhone(accessToken, toGotruePhone(phone));
    } catch (error) {
      throw this.mapPhoneUpdateError(error);
    }
    return { phone, verification_required: true };
  }

  async confirmPhoneVerification(
    caller: AuthenticatedUser,
    accessToken: string,
    dto: ConfirmPhoneDto,
    requestId?: string,
  ): Promise<PhoneVerifiedDto> {
    const phone = normalizeIndiaPhone(dto.phone) ?? dto.phone;
    const digits = toGotruePhone(phone);

    let authUser: GotrueUser;
    try {
      authUser = await this.gotrue.getUser(accessToken);
    } catch (error) {
      if (error instanceof GotrueError && error.status === 401) {
        throw AppException.unauthorized();
      }
      if (error instanceof GotrueError && error.status === 429) {
        throw AppException.tooManyRequests();
      }
      throw error;
    }

    const alreadyConfirmed = Boolean(authUser.phone_confirmed_at) && fromGotruePhone(authUser.phone) === phone;
    if (!alreadyConfirmed) {
      try {
        await this.gotrue.verifyPhoneOtp(digits, dto.token);
      } catch (error) {
        if (error instanceof GotrueError) {
          if (error.status === 429) {
            throw AppException.tooManyRequests();
          }
          throw AppException.badRequest('Invalid or expired verification code', 'VALIDATION_ERROR', [
            { field: 'token', issue: error.message },
          ]);
        }
        throw error;
      }
    }

    await this.assertPhoneAvailable(phone, caller.userId);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: caller.userId }, data: { phone } });
        await tx.profile.update({ where: { userId: caller.userId }, data: { phoneVerified: true } });
        await this.audit.record(
          {
            actorId: caller.userId,
            action: 'auth.phone_verified',
            resourceType: 'user',
            resourceId: caller.userId,
            metadata: { phone },
            requestId,
          },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflictAlreadyExists('This phone number is already linked to another account', 'phone');
      }
      throw error;
    }
    return { phone, phone_verified: true };
  }

  private async assertPhoneAvailable(phone: string, userId: string): Promise<void> {
    const taken = await this.prisma.user.findFirst({
      where: { phone, id: { not: userId } },
      select: { id: true },
    });
    if (taken) {
      throw conflictAlreadyExists('This phone number is already linked to another account', 'phone');
    }
  }

  private async resolveActiveUser(session: GotrueSession, requestId?: string): Promise<UserWithProfile> {
    const user = await this.users.ensureProvisioned(this.claimsFromGotrueUser(session.user), requestId);
    if (user.accountStatus !== 'active') {
      // Revoke the freshly issued GoTrue session so the suspended account cannot use it.
      try {
        await this.gotrue.logout(session.access_token);
      } catch (error) {
        this.logger.warn({ err: error, userId: user.id }, 'Failed to revoke session for non-active account');
      }
      throw new AppException('ACCOUNT_SUSPENDED', ACCOUNT_SUSPENDED_MESSAGE, 403);
    }
    return user;
  }

  private claimsFromGotrueUser(user: GotrueUser): JwtClaims {
    return {
      sub: user.id,
      ...(user.email ? { email: user.email } : {}),
      ...(user.phone ? { phone: user.phone } : {}),
      ...(user.user_metadata ? { user_metadata: user.user_metadata } : {}),
    };
  }

  private mapSignUpError(error: unknown): Error {
    if (!(error instanceof GotrueError)) {
      return error instanceof Error ? error : new Error('Unexpected authentication error');
    }
    if (error.status === 429) {
      return AppException.tooManyRequests();
    }
    if (error.errorCode === 'user_already_exists' || error.errorCode === 'email_exists') {
      return conflictAlreadyExists('An account with this email already exists', 'email');
    }
    if (error.errorCode === 'weak_password') {
      return AppException.badRequest('Password does not meet requirements', 'VALIDATION_ERROR', [
        { field: 'password', issue: error.message },
      ]);
    }
    if (error.status === 400 || error.status === 422) {
      return AppException.badRequest(error.message || 'Invalid registration details', 'VALIDATION_ERROR', [
        { code: error.errorCode ?? 'INVALID', issue: error.message },
      ]);
    }
    return error;
  }

  private mapRecoveryTokenError(error: unknown): Error {
    if (!(error instanceof GotrueError)) {
      return error instanceof Error ? error : new Error('Unexpected authentication error');
    }
    if (error.status === 429) {
      return AppException.tooManyRequests();
    }
    if (error.status === 400 || error.status === 401 || error.status === 403) {
      return AppException.unauthorized('Invalid or expired recovery token');
    }
    return error;
  }

  private mapPhoneUpdateError(error: unknown): Error {
    if (!(error instanceof GotrueError)) {
      return error instanceof Error ? error : new Error('Unexpected authentication error');
    }
    if (error.status === 429) {
      return AppException.tooManyRequests();
    }
    if (error.status === 401) {
      return AppException.unauthorized();
    }
    if (error.errorCode === 'phone_exists' || (error.status === 422 && /phone/i.test(error.message))) {
      return conflictAlreadyExists('This phone number is already linked to another account', 'phone');
    }
    if (error.status === 400 || error.status === 422) {
      return AppException.badRequest(error.message || 'Phone number could not be updated', 'VALIDATION_ERROR', [
        { field: 'phone', issue: error.message },
      ]);
    }
    return error;
  }

  private uniqueViolationField(error: Prisma.PrismaClientKnownRequestError): string | undefined {
    const target: unknown = error.meta?.target;
    if (Array.isArray(target)) {
      return target.find((entry): entry is string => typeof entry === 'string');
    }
    return typeof target === 'string' ? target : undefined;
  }

  private async compensateGotrueUser(authUserId: string): Promise<void> {
    try {
      await this.gotrue.deleteUser(authUserId);
      this.logger.warn({ authUserId }, 'Registration provisioning failed; deleted GoTrue user');
    } catch (error) {
      this.logger.error({ err: error, authUserId }, 'Failed to delete GoTrue user during compensation');
    }
  }

  private toSessionDto(session: GotrueSession, user: UserWithProfile): SessionDto {
    const profile = user.profile;
    return {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      token_type: session.token_type,
      expires_in: session.expires_in,
      expires_at: session.expires_at ?? Math.floor(Date.now() / 1000) + session.expires_in,
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        role: user.role,
        account_status: user.accountStatus,
        profile: {
          full_name: profile?.fullName ?? (user.email.split('@')[0] || 'Rentok user'),
          avatar_url: profile?.avatarUrl ?? null,
          bio: profile?.bio ?? null,
          phone_verified: profile?.phoneVerified ?? false,
          email_verified: profile?.emailVerified ?? false,
          verification_status: profile?.verificationStatus ?? 'unverified',
        },
      },
    };
  }
}
