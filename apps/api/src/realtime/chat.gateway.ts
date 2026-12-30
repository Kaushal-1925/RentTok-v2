import { Logger } from '@nestjs/common';
import { WebSocketGateway } from '@nestjs/websockets';
import { z } from 'zod';
import { isRentokRealtimeServer } from './rentok-io.adapter';
import { RealtimeAuthService } from './realtime-auth.service';
import { RealtimeBridgeService } from './realtime-bridge.service';
import type {
  JoinConversationAck,
  RealtimeNamespace,
  RealtimeSocket,
} from './realtime.types';

const conversationPayloadSchema = z.object({ conversationId: z.string().uuid() });
type TypingEvent = 'typing:start' | 'typing:stop';

@WebSocketGateway({ namespace: '/chat' })
export class ChatGateway {
  private readonly logger = new Logger(ChatGateway.name);

  constructor(
    private readonly auth: RealtimeAuthService,
    private readonly bridge: RealtimeBridgeService,
  ) {}

  afterInit(server: RealtimeNamespace): void {
    this.auth.applyNamespaceMiddleware(server);
    this.bridge.registerNamespace('chat', server, isRentokRealtimeServer(server.server));
  }

  handleConnection(socket: RealtimeSocket): void {
    const user = socket.data.user;
    if (!user) {
      socket.disconnect(true);
      return;
    }
    void socket.join(`user:${user.userId}`);
    socket.on('conversation:join', (payload, ack) => {
      this.onJoin(socket, payload, ack);
    });
    socket.on('typing:start', (payload) => {
      this.onTyping(socket, payload, 'typing:start');
    });
    socket.on('typing:stop', (payload) => {
      this.onTyping(socket, payload, 'typing:stop');
    });
  }

  private onJoin(
    socket: RealtimeSocket,
    payload: unknown,
    ack?: (response: JoinConversationAck) => void,
  ): void {
    const parsed = conversationPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: 'conversationId must be a valid UUID' },
      });
      return;
    }
    const user = socket.data.user;
    if (!user) {
      ack?.({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
      return;
    }
    void this.joinConversation(socket, user.userId, parsed.data.conversationId, ack);
  }

  private async joinConversation(
    socket: RealtimeSocket,
    userId: string,
    conversationId: string,
    ack?: (response: JoinConversationAck) => void,
  ): Promise<void> {
    try {
      const allowed = await this.auth.isConversationParticipant(conversationId, userId);
      if (!allowed) {
        ack?.({
          ok: false,
          error: { code: 'NOT_FOUND', message: 'Conversation not found' },
        });
        return;
      }
      await Promise.resolve(socket.join(`conversation:${conversationId}`));
      ack?.({ ok: true, conversation_id: conversationId });
    } catch (error) {
      this.logger.warn(
        `Could not join conversation room: ${error instanceof Error ? error.message : String(error)}`,
      );
      ack?.({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Unable to join conversation' },
      });
    }
  }

  private onTyping(socket: RealtimeSocket, payload: unknown, event: TypingEvent): void {
    const parsed = conversationPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      return;
    }
    const user = socket.data.user;
    if (!user) {
      return;
    }
    void this.relayTyping(socket, user.userId, parsed.data.conversationId, event);
  }

  private async relayTyping(
    socket: RealtimeSocket,
    userId: string,
    conversationId: string,
    event: TypingEvent,
  ): Promise<void> {
    try {
      const allowed = await this.auth.isConversationParticipant(conversationId, userId);
      if (!allowed) {
        return;
      }
      const payload = { conversation_id: conversationId, user_id: userId };
      const room = `conversation:${conversationId}`;
      if (event === 'typing:start') {
        socket.to(room).emit('typing:start', payload);
      } else {
        socket.to(room).emit('typing:stop', payload);
      }
    } catch (error) {
      this.logger.warn(
        `Could not relay typing event: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
