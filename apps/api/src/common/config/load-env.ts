import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads the first `.env` file found walking up from `startDir` (or `RENTOK_ENV_FILE` if set).
 * Uses Node's built-in loader, so variables already present in `process.env` take precedence.
 * Returns the loaded path, or `undefined` when no env file was found.
 */
export function loadEnvFiles(startDir: string = process.cwd()): string | undefined {
  const candidates = [
    process.env.RENTOK_ENV_FILE,
    resolve(startDir, '.env'),
    resolve(startDir, '..', '.env'),
    resolve(startDir, '..', '..', '.env'),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return candidate;
    }
  }
  return undefined;
}
