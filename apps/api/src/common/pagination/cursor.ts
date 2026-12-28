import { type z } from 'zod';
import { AppException } from '../http/app-exception';

export interface CursorPayload {
  [key: string]: string | number | boolean | null;
}

/** Encodes a cursor payload as opaque base64url JSON (never exposed as a raw DB value). */
export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** Decodes and validates a client-supplied cursor; invalid cursors are a 400. */
export function decodeCursor<T>(cursor: string, schema: z.ZodType<T>): T {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const parsed = schema.safeParse(decoded);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // fall through to the shared error
  }
  throw AppException.badRequest('Invalid pagination cursor', 'VALIDATION_ERROR', [
    { field: 'cursor', code: 'invalid_cursor', issue: 'The cursor is malformed or has expired' },
  ]);
}
