import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AccessToken, CurrentUser, Public, type AuthenticatedUser } from '../common/auth';
import { RawResponse, RequestId } from '../common/http';
import { AuthService } from './auth.service';
import {
  ConfirmPhoneDto,
  ForgotPasswordDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyPhoneDto,
} from './dto/auth-requests.dto';
import {
  MessageDto,
  PhoneVerifiedDto,
  PhoneVerificationRequestedDto,
  SessionDto,
} from './dto/auth-responses.dto';

// Auth endpoints share a stricter bucket than the global 120 req/min limit (10 req/min/IP).
const AUTH_RATE_LIMIT = process.env.NODE_ENV === 'test' ? 10_000 : 10;

@ApiTags('auth')
@Throttle({ default: { limit: AUTH_RATE_LIMIT, ttl: 60_000 } })
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @HttpCode(201)
  @ApiOperation({ summary: 'Register a new account (tenant, landlord or both)' })
  @ApiCreatedResponse({ type: SessionDto })
  @ApiUnauthorizedResponse({ description: 'UNAUTHORIZED — invalid credentials (login)' })
  register(@Body() dto: RegisterDto, @RequestId() requestId?: string): Promise<SessionDto> {
    return this.auth.register(dto, requestId);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password' })
  @ApiOkResponse({ type: SessionDto })
  @ApiUnauthorizedResponse({ description: 'UNAUTHORIZED — invalid credentials; 403 ACCOUNT_SUSPENDED when suspended' })
  login(@Body() dto: LoginDto, @RequestId() requestId?: string): Promise<SessionDto> {
    return this.auth.login(dto, requestId);
  }

  @Post('logout')
  @HttpCode(204)
  @RawResponse()
  @ApiBearerAuth('supabase-jwt')
  @ApiOperation({ summary: 'Revoke the current session (refresh token)' })
  @ApiNoContentResponse({ description: 'Session revoked' })
  logout(@AccessToken() accessToken: string): Promise<void> {
    return this.auth.logout(accessToken);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate session tokens with a refresh token' })
  @ApiOkResponse({ type: SessionDto })
  @ApiUnauthorizedResponse({ description: 'UNAUTHORIZED — invalid or expired refresh token' })
  refresh(@Body() dto: RefreshDto, @RequestId() requestId?: string): Promise<SessionDto> {
    return this.auth.refresh(dto, requestId);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  @ApiOperation({ summary: 'Request a password recovery email (always 202, no account enumeration)' })
  @ApiAcceptedResponse({ type: MessageDto })
  forgotPassword(@Body() dto: ForgotPasswordDto): Promise<MessageDto> {
    return this.auth.forgotPassword(dto);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set a new password using the access token from the recovery link' })
  @ApiOkResponse({ type: MessageDto })
  @ApiUnauthorizedResponse({ description: 'UNAUTHORIZED — invalid or expired recovery token' })
  resetPassword(@Body() dto: ResetPasswordDto, @RequestId() requestId?: string): Promise<MessageDto> {
    return this.auth.resetPassword(dto, requestId);
  }

  @Post('verify-phone')
  @HttpCode(202)
  @ApiBearerAuth('supabase-jwt')
  @ApiOperation({ summary: 'Start phone verification (sends an SMS OTP via GoTrue)' })
  @ApiAcceptedResponse({ type: PhoneVerificationRequestedDto })
  requestPhoneVerification(
    @CurrentUser() user: AuthenticatedUser,
    @AccessToken() accessToken: string,
    @Body() dto: VerifyPhoneDto,
  ): Promise<PhoneVerificationRequestedDto> {
    return this.auth.requestPhoneVerification(user, accessToken, dto);
  }

  @Post('verify-phone/confirm')
  @HttpCode(200)
  @ApiBearerAuth('supabase-jwt')
  @ApiOperation({ summary: 'Confirm the phone verification code and mark the phone verified' })
  @ApiOkResponse({ type: PhoneVerifiedDto })
  confirmPhoneVerification(
    @CurrentUser() user: AuthenticatedUser,
    @AccessToken() accessToken: string,
    @Body() dto: ConfirmPhoneDto,
    @RequestId() requestId?: string,
  ): Promise<PhoneVerifiedDto> {
    return this.auth.confirmPhoneVerification(user, accessToken, dto, requestId);
  }
}
