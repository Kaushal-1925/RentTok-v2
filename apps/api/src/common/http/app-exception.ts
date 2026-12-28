export interface ErrorDetail {
  field?: string;
  code?: string;
  issue?: string;
}

/** Application error carrying a stable machine-readable code and safe details. */
export class AppException extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: ErrorDetail[],
  ) {
    super(message);
    this.name = 'AppException';
  }

  static badRequest(message = 'Invalid request', code = 'VALIDATION_ERROR', details?: ErrorDetail[]): AppException {
    return new AppException(code, message, 400, details);
  }

  static unauthorized(message = 'Authentication required'): AppException {
    return new AppException('UNAUTHORIZED', message, 401);
  }

  static forbidden(message = 'You do not have permission to perform this action'): AppException {
    return new AppException('FORBIDDEN', message, 403);
  }

  static notFound(message = 'Resource not found'): AppException {
    return new AppException('NOT_FOUND', message, 404);
  }

  static conflict(message = 'Resource conflict', code = 'CONFLICT', details?: ErrorDetail[]): AppException {
    return new AppException(code, message, 409, details);
  }

  static unprocessable(message: string, code = 'BUSINESS_RULE_VIOLATION', details?: ErrorDetail[]): AppException {
    return new AppException(code, message, 422, details);
  }

  static tooManyRequests(message = 'Too many requests. Please try again later.'): AppException {
    return new AppException('RATE_LIMITED', message, 429);
  }
}
