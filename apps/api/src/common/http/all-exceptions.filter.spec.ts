import { type ArgumentsHost, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { AppException } from './app-exception';

interface Captured {
  host: ArgumentsHost;
  status: () => number;
  body: () => unknown;
}

function capture(): Captured {
  let statusCode = 0;
  let responseBody: unknown;
  const response = {
    status(code: number) {
      statusCode = code;
      return {
        json(payload: unknown) {
          responseBody = payload;
        },
      };
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ id: 'test-request-id' }),
    }),
  } as unknown as ArgumentsHost;
  return { host, status: () => statusCode, body: () => responseBody };
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serializes AppException with code, message, and details', () => {
    const c = capture();
    const error = AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
      { field: 'email', code: 'isEmail', issue: 'email must be an email' },
    ]);
    filter.catch(error, c.host);
    expect(c.status()).toBe(400);
    expect(c.body()).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: [{ field: 'email', code: 'isEmail', issue: 'email must be an email' }],
      },
    });
  });

  it('sanitizes unknown errors to a generic 500', () => {
    const c = capture();
    filter.catch(new Error('connection string postgres://secret@host leaked'), c.host);
    expect(c.status()).toBe(500);
    expect(c.body()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
  });

  it('maps Prisma unique violations to 409 CONFLICT', () => {
    const c = capture();
    const error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { target: ['email'] },
    });
    filter.catch(error, c.host);
    expect(c.status()).toBe(409);
    expect(c.body()).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'A resource with the same unique value already exists',
        details: [{ code: 'ALREADY_EXISTS', issue: 'email' }],
      },
    });
  });

  it('maps Prisma missing-record errors to 404 NOT_FOUND', () => {
    const c = capture();
    const error = new Prisma.PrismaClientKnownRequestError('Record not found', {
      code: 'P2025',
      clientVersion: '6.19.3',
    });
    filter.catch(error, c.host);
    expect(c.status()).toBe(404);
    expect(c.body()).toEqual({ error: { code: 'NOT_FOUND', message: 'Resource not found' } });
  });

  it('maps Multer size-limit errors to 413 PAYLOAD_TOO_LARGE', () => {
    const c = capture();
    const error = Object.assign(new Error('File too large'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' });
    filter.catch(error, c.host);
    expect(c.status()).toBe(413);
    expect(c.body()).toMatchObject({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        details: [{ field: 'file', code: 'file_too_large' }],
      },
    });
  });

  it('maps other Multer errors to 400 VALIDATION_ERROR', () => {
    const c = capture();
    const error = Object.assign(new Error('Unexpected field'), { name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' });
    filter.catch(error, c.host);
    expect(c.status()).toBe(400);
    expect(c.body()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ field: 'file', code: 'LIMIT_UNEXPECTED_FILE' }],
      },
    });
  });
});
