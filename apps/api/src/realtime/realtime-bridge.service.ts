import { type OnModuleDestroy, Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfigService } from '../common/config/app-config.service';
import { REALTIME_EVENTS_CHANNEL, type RealtimeNamespace as RealtimeNamespaceName } from './realtime.service';
import type { RealtimeNamespace, RealtimeServerEventName } from './realtime.types';

interface BridgeEvent {
  namespace: RealtimeNamespaceName;
  event: string;
  rooms: string[];
  payload: Record<string, unknown>;
}

const NAMESPACES: readonly RealtimeNamespaceName[] = ['chat', 'applications', 'notifications'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBridgeEvent(raw: string): BridgeEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const namespace = parsed.namespace;
  const event = parsed.event;
  const rooms = parsed.rooms;
  const payload = parsed.payload;
  if (
    typeof namespace !== 'string' ||
    !(NAMESPACES as readonly string[]).includes(namespace) ||
    typeof event !== 'string' ||
    !Array.isArray(rooms) ||
    !rooms.every((room) => typeof room === 'string') ||
    !isRecord(payload)
  ) {
    return null;
  }
  return { namespace: namespace as RealtimeNamespaceName, event, rooms, payload };
}

/**
 * Subscribes to the shared `rentok:realtime:events` Redis channel and fans events out to
 * connected sockets in the matching namespace rooms on this instance only (`.local`).
 */
@Injectable()
export class RealtimeBridgeService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeBridgeService.name);
  private readonly namespaces = new Map<RealtimeNamespaceName, RealtimeNamespace>();
  private subscriber: Redis | null = null;
  private subscribed = false;
  private starting = false;
  private readyWaiters: (() => void)[] = [];

  constructor(private readonly config: AppConfigService) {}

  registerNamespace(name: RealtimeNamespaceName, namespace: RealtimeNamespace, managed: boolean): void {
    this.namespaces.set(name, namespace);
    if (managed && !this.config.isOpenApiExport) {
      this.ensureSubscriber();
    }
  }

  /** Resolves once the Redis subscription is active; intended for bootstrapping and tests. */
  waitUntilReady(timeoutMs = 5000): Promise<void> {
    if (this.subscribed) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Realtime bridge did not subscribe to Redis in time'));
      }, timeoutMs);
      timer.unref();
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.readyWaiters = [];
    const subscriber = this.subscriber;
    this.subscriber = null;
    this.subscribed = false;
    this.starting = false;
    if (subscriber === null) {
      return;
    }
    try {
      await subscriber.quit();
    } catch {
      subscriber.disconnect();
    }
  }

  private ensureSubscriber(): void {
    if (this.subscriber !== null || this.starting) {
      return;
    }
    this.starting = true;
    const subscriber = new Redis(this.config.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 200, 2000),
    });
    subscriber.on('error', (error) => {
      this.logger.warn(`Realtime bridge Redis error: ${error.message}`);
    });
    subscriber.on('message', (channel, message) => {
      if (channel === REALTIME_EVENTS_CHANNEL) {
        this.dispatch(message);
      }
    });
    this.subscriber = subscriber;
    void this.connectSubscriber(subscriber);
  }

  private async connectSubscriber(subscriber: Redis): Promise<void> {
    try {
      await subscriber.connect();
      await subscriber.subscribe(REALTIME_EVENTS_CHANNEL);
      if (this.subscriber !== subscriber) {
        return;
      }
      this.subscribed = true;
      const waiters = this.readyWaiters;
      this.readyWaiters = [];
      for (const waiter of waiters) {
        waiter();
      }
      this.logger.log(`Realtime bridge subscribed to ${REALTIME_EVENTS_CHANNEL}`);
    } catch (error) {
      this.logger.warn(
        `Realtime bridge could not subscribe to Redis: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.starting = false;
    }
  }

  private dispatch(raw: string): void {
    const event = parseBridgeEvent(raw);
    if (event === null) {
      this.logger.warn('Ignoring malformed realtime event from Redis');
      return;
    }
    const namespace = this.namespaces.get(event.namespace);
    if (!namespace) {
      return;
    }
    for (const room of event.rooms) {
      namespace.local.to(room).emit(event.event as RealtimeServerEventName, event.payload);
    }
  }
}
