import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Jest runs each test file in a sandboxed `process` whose `env` is a copy, so Node's
// `process.loadEnvFile` (which mutates the real process.env) is not visible to tests.
// Parse the root `.env` directly into the sandbox's process.env instead.
const rootEnv = resolve(__dirname, '../../../.env');

if (existsSync(rootEnv)) {
  for (const rawLine of readFileSync(rootEnv, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const separator = line.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
process.env.NODE_ENV = 'test';
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIR = process.env.TEST_STORAGE_LOCAL_DIR ?? '/tmp/rentok-test-storage';
process.env.LOG_LEVEL = 'silent';
process.env.RENTOK_ENV_FILE = rootEnv;
