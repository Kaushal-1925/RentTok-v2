import { Logger, type INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import type { AppConfigService } from '../common/config/app-config.service';

const managedServers = new WeakSet<object>();

/** True when the Socket.IO server was created by `RentokIoAdapter` with the Redis adapter enabled. */
export function isRentokRealtimeServer(server: object): boolean {
  return managedServers.has(server);
}

type RealtimeServerOptions = ServerOptions & {
  namespace?: string;
  server?: Server;
};

/**
 * Socket.IO adapter attached to the Nest HTTP server. Uses the Redis adapter so room joins and
 * broadcasts work across API instances, and mirrors the HTTP CORS allow-list.
 */
export class RentokIoAdapter extends IoAdapter {
  private readonly adapterLogger = new Logger(RentokIoAdapter.name);
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;

  constructor(
    app: INestApplicationContext,
    private readonly config: AppConfigService,
  ) {
    super(app);
  }

  override createIOServer(port: number | undefined, options?: RealtimeServerOptions): Server {
    const cors = {
      origin: this.config.corsOrigins.length > 0 ? this.config.corsOrigins : false,
      credentials: true,
    };
    const server = super.createIOServer(port, { ...options, cors }) as Server;
    if (!this.config.isOpenApiExport && this.pubClient === null && this.subClient === null) {
      const pub = new Redis(this.config.redisUrl, { maxRetriesPerRequest: null });
      const sub = pub.duplicate();
      pub.on('error', (error) => {
        this.adapterLogger.warn(`Socket.IO Redis pub client error: ${error.message}`);
      });
      sub.on('error', (error) => {
        this.adapterLogger.warn(`Socket.IO Redis sub client error: ${error.message}`);
      });
      server.adapter(createAdapter(pub, sub));
      this.pubClient = pub;
      this.subClient = sub;
      managedServers.add(server);
    }
    return server;
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    const pub = this.pubClient;
    const sub = this.subClient;
    this.pubClient = null;
    this.subClient = null;
    if (sub !== null) {
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
    }
    if (pub !== null) {
      try {
        await pub.quit();
      } catch {
        pub.disconnect();
      }
    }
  }
}
