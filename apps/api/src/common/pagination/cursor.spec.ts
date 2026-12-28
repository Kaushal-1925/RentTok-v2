import { z } from 'zod';
import { AppException } from '../http/app-exception';
import { decodeCursor, encodeCursor } from './cursor';

const cursorSchema = z.object({ createdAt: z.string(), id: z.string().uuid() });

describe('cursor utilities', () => {
  it('round-trips a valid payload', () => {
    const payload = { createdAt: '2026-01-01T00:00:00.000Z', id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' };
    const encoded = encodeCursor(payload);
    expect(encoded).not.toContain('{');
    expect(decodeCursor(encoded, cursorSchema)).toEqual(payload);
  });

  it('rejects malformed cursors with a 400 AppException', () => {
    for (const bad of ['not-base64-json', Buffer.from('{"createdAt":1}').toString('base64url')]) {
      try {
        decodeCursor(bad, cursorSchema);
        throw new Error('expected decodeCursor to throw');
      } catch (error) {
        expect(error).toBeInstanceOf(AppException);
        const appError = error as AppException;
        expect(appError.status).toBe(400);
        expect(appError.code).toBe('VALIDATION_ERROR');
        expect(appError.details?.[0]?.field).toBe('cursor');
      }
    }
  });
});
