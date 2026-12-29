import { Module } from '@nestjs/common';
import { JwtVerifierService } from '../common/auth';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GotrueClient } from './gotrue.client';

@Module({
  controllers: [AuthController],
  providers: [AuthService, GotrueClient, JwtVerifierService],
  exports: [GotrueClient, JwtVerifierService],
})
export class AuthModule {}
