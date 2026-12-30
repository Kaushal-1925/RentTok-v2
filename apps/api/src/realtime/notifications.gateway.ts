import { WebSocketGateway } from '@nestjs/websockets';
import { isRentokRealtimeServer } from './rentok-io.adapter';
import { RealtimeAuthService } from './realtime-auth.service';
import { RealtimeBridgeService } from './realtime-bridge.service';
import type { RealtimeNamespace, RealtimeSocket } from './realtime.types';

@WebSocketGateway({ namespace: '/notifications' })
export class NotificationsGateway {
  constructor(
    private readonly auth: RealtimeAuthService,
    private readonly bridge: RealtimeBridgeService,
  ) {}

  afterInit(server: RealtimeNamespace): void {
    this.auth.applyNamespaceMiddleware(server);
    this.bridge.registerNamespace('notifications', server, isRentokRealtimeServer(server.server));
  }

  handleConnection(socket: RealtimeSocket): void {
    const user = socket.data.user;
    if (!user) {
      socket.disconnect(true);
      return;
    }
    void socket.join(`user:${user.userId}`);
  }
}
