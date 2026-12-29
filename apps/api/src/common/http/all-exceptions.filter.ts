import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppException, type ErrorDetail } from './app-exception';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: ErrorDetail[];
  };
}

interface HttpResponseLike {
  status(code: number): { json(body: unknown): unknown };
}

interface HttpRequestLike {
  id?: string;
}

const STATUS_CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'BUSINESS_RULE_VIOLATION',
  429: 'RATE_LIMITED',
};

const INTERNAL_MESSAGE = 'An unexpected error occurred';

interface MulterErrorLike {
  code?: string;
  message: string;
}

/** Multer errors are recognised structurally (multer is a transitive dependency of the platform adapter). */
function asMulterError(exception: unknown): MulterErrorLike | null {
  if (exception instanceof Error && exception.name === 'MulterError') {
    const code = (exception as { code?: unknown }).code;
    return { message: exception.message, ...(typeof code === 'string' ? { code } : {}) };
  }
  return null;
}

/** Converts every thrown error into the Rentok error envelope and logs unexpected failures. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<HttpResponseLike>();
    const request = ctx.getRequest<HttpRequestLike>();

    const { status, body, loggable } = this.toResponse(exception);

    if (loggable) {
      if (status >= 500) {
        this.logger.error(
          { err: exception, requestId: request.id },
          'Unhandled error while processing request',
        );
      } else {
        this.logger.warn(
          { requestId: request.id, code: body.error.code, status },
          body.error.message,
        );
      }
    }

    response.status(status).json(body);
  }

  private toResponse(exception: unknown): { status: number; body: ErrorEnvelope; loggable: boolean } {
    if (exception instanceof AppException) {
      return {
        status: exception.status,
        body: {
          error: {
            code: exception.code,
            message: exception.message,
            ...(exception.details ? { details: exception.details } : {}),
          },
        },
        loggable: true,
      };
    }

    const uploadError = asMulterError(exception);
    if (uploadError) {
      if (uploadError.code === 'LIMIT_FILE_SIZE') {
        return {
          status: HttpStatus.PAYLOAD_TOO_LARGE,
          body: {
            error: {
              code: 'PAYLOAD_TOO_LARGE',
              message: 'Uploaded file is too large',
              details: [{ field: 'file', code: 'file_too_large', issue: 'File exceeds the maximum allowed size' }],
            },
          },
          loggable: false,
        };
      }
      return {
        status: HttpStatus.BAD_REQUEST,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid file upload',
            details: [
              { field: 'file', code: uploadError.code ?? 'invalid_upload', issue: uploadError.message },
            ],
          },
        },
        loggable: false,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = STATUS_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR');
      const message = status >= 500 ? INTERNAL_MESSAGE : exception.message;
      return { status, body: { error: { code, message } }, loggable: status >= 500 };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        const target = exception.meta?.target;
        const fields = Array.isArray(target) ? target.filter((item): item is string => typeof item === 'string') : [];
        return {
          status: HttpStatus.CONFLICT,
          body: {
            error: {
              code: 'CONFLICT',
              message: 'A resource with the same unique value already exists',
              details: [{ code: 'ALREADY_EXISTS', ...(fields.length > 0 ? { issue: fields.join(', ') } : {}) }],
            },
          },
          loggable: false,
        };
      }
      if (exception.code === 'P2025') {
        return {
          status: HttpStatus.NOT_FOUND,
          body: { error: { code: 'NOT_FOUND', message: 'Resource not found' } },
          loggable: false,
        };
      }
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { error: { code: 'INTERNAL_ERROR', message: INTERNAL_MESSAGE } },
      loggable: true,
    };
  }
}
