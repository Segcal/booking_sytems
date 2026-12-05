import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;
    const value =
      exception instanceof HttpException ? exception.getResponse() : {};
    const body =
      typeof value === 'object' && value
        ? (value as Record<string, unknown>)
        : { message: value };
    const defaults: Record<number, string> = {
      400: 'VALIDATION_ERROR',
      401: 'UNAUTHENTICATED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      429: 'RATE_LIMITED',
      503: 'SERVICE_UNAVAILABLE',
    };
    if (status >= 500)
      this.logger.error({
        message: 'Request failed',
        requestId: response.getHeader('X-Request-Id'),
        method: request.method,
        path: request.path,
        error: exception instanceof Error ? exception.name : 'UnknownError',
      });
    response.status(status).json({
      success: false,
      code: body.code ?? defaults[status] ?? 'INTERNAL_ERROR',
      message:
        status >= 500
          ? 'The service is temporarily unavailable'
          : (body.message ?? 'Request failed'),
      ...(status < 500
        ? Object.fromEntries(
            Object.entries(body).filter(
              ([key]) =>
                !['code', 'message', 'statusCode', 'error'].includes(key),
            ),
          )
        : {}),
      requestId: response.getHeader('X-Request-Id'),
    });
  }
}
