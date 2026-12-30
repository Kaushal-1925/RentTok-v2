import type { Namespace, Server, Socket } from 'socket.io';
import type { AuthenticatedUser } from '../common/auth';

export interface RealtimeAckError {
  code: string;
  message: string;
}

export interface JoinConversationAck {
  ok: boolean;
  conversation_id?: string;
  error?: RealtimeAckError;
}

export interface RealtimeClientToServerEvents {
  'conversation:join': (payload: unknown, ack?: (response: JoinConversationAck) => void) => void;
  'typing:start': (payload: unknown) => void;
  'typing:stop': (payload: unknown) => void;
}

export interface RealtimeServerToClientEvents {
  'message:new': (payload: unknown) => void;
  'message:read': (payload: unknown) => void;
  'typing:start': (payload: unknown) => void;
  'typing:stop': (payload: unknown) => void;
  'application:created': (payload: unknown) => void;
  'application:updated': (payload: unknown) => void;
  'visit:updated': (payload: unknown) => void;
  'tenancy:updated': (payload: unknown) => void;
  'notification:new': (payload: unknown) => void;
}

export type RealtimeServerEventName = keyof RealtimeServerToClientEvents;

export interface RealtimeInterServerEvents {
  ping: () => void;
}

export interface RealtimeSocketData {
  user?: AuthenticatedUser;
}

export type RealtimeSocket = Socket<
  RealtimeClientToServerEvents,
  RealtimeServerToClientEvents,
  RealtimeInterServerEvents,
  RealtimeSocketData
>;

export type RealtimeNamespace = Namespace<
  RealtimeClientToServerEvents,
  RealtimeServerToClientEvents,
  RealtimeInterServerEvents,
  RealtimeSocketData
>;

export type RealtimeServer = Server<
  RealtimeClientToServerEvents,
  RealtimeServerToClientEvents,
  RealtimeInterServerEvents,
  RealtimeSocketData
>;

export interface RealtimeAuthError extends Error {
  data?: { code: string; status: number };
}
