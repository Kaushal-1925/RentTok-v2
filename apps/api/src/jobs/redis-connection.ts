export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: Record<string, never>;
}

/** Converts a redis:// or rediss:// URL into BullMQ/ioredis connection options. */
export function redisConnectionFromUrl(redisUrl: string): RedisConnectionOptions {
  const parsed = new URL(redisUrl);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(`Unsupported Redis URL protocol "${parsed.protocol}"`);
  }
  const options: RedisConnectionOptions = {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number(parsed.port) : 6379,
  };
  if (parsed.username) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    options.password = decodeURIComponent(parsed.password);
  }
  const dbSegment = parsed.pathname.replace(/^\//, '');
  if (dbSegment.length > 0 && /^\d+$/.test(dbSegment)) {
    options.db = Number(dbSegment);
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }
  return options;
}
