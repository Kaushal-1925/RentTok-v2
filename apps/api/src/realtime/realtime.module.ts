import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ApplicationsGateway } from './applications.gateway';
import { ChatGateway } from './chat.gateway';
import { NotificationsGateway } from './notifications.gateway';
import { RealtimeAuthService } from './realtime-auth.service';
import { RealtimeBridgeService } from './realtime-bridge.service';
import { RealtimeService } from './realtime.service';

@Global()
@Module({
  imports: [AuthModule],
  providers: [
    RealtimeService,
    RealtimeAuthService,
    RealtimeBridgeService,
    ChatGateway,
    ApplicationsGateway,
    NotificationsGateway,
  ],
  exports: [RealtimeService, RealtimeBridgeService],
})
export class RealtimeModule {}
