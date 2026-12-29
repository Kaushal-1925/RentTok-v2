import { redisConnectionFromUrl } from './redis-connection';

describe('redisConnectionFromUrl', () => {
  it('parses host and port', () => {
    expect(redisConnectionFromUrl('redis://localhost:6379')).toEqual({ host: 'localhost', port: 6379 });
  });

  it('applies defaults when port is omitted', () => {
    expect(redisConnectionFromUrl('redis://127.0.0.1')).toEqual({ host: '127.0.0.1', port: 6379 });
  });

  it('extracts credentials, db index and tls', () => {
    expect(redisConnectionFromUrl('redis://default:s3cr%40t@redis.local:6380/2')).toEqual({
      host: 'redis.local',
      port: 6380,
      username: 'default',
      password: 's3cr@t',
      db: 2,
    });
    expect(redisConnectionFromUrl('rediss://user:pass@redis.example.com:6379/0')).toEqual({
      host: 'redis.example.com',
      port: 6379,
      username: 'user',
      password: 'pass',
      db: 0,
      tls: {},
    });
  });

  it('rejects non-redis protocols', () => {
    expect(() => redisConnectionFromUrl('http://localhost:6379')).toThrow('Unsupported Redis URL protocol');
  });
});
