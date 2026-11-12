import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

/**
 * Filtro global de excepciones HTTP.
 * Formato de error normalizado:
 * { success: false, statusCode, message, error, path, timestamp }
 *
 * Los stack traces NUNCA se exponen al cliente.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    // Errores 4xx de middlewares de Express (p. ej. cuerpo demasiado grande → 413)
    // traen su propio status: se respeta en vez de convertirlos en 500.
    const middlewareStatus = (exception as { status?: unknown })?.status;
    const isClientError =
      typeof middlewareStatus === 'number' &&
      middlewareStatus >= 400 &&
      middlewareStatus < 500;

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : isClientError
          ? (middlewareStatus as number)
          : HttpStatus.INTERNAL_SERVER_ERROR;

    let message: string | string[] = 'Error interno del servidor';
    let error = 'Internal Server Error';
    let code: string | undefined;

    if (exception instanceof HttpException) {
      const res = exception.getResponse();

      if (typeof res === 'string') {
        message = res;
        error = res;
      } else if (typeof res === 'object' && res !== null) {
        const body = res as Record<string, unknown>;
        message = (body.message as string | string[]) ?? exception.message;
        error = (body.error as string) ?? exception.message;
        // Código de error legible por el frontend (TOKEN_EXPIRED, TOKEN_USED...)
        if (typeof body.code === 'string') code = body.code;
      }
    } else if (isClientError) {
      message = status === 413 ? 'La solicitud es demasiado grande' : 'Solicitud inválida';
      error = message;
    } else if (exception instanceof Error) {
      // Error no-HTTP: loguear pero no exponer detalles internos
      this.logger.error(
        `Unhandled error: ${exception.message}`,
        exception.stack,
      );
    } else {
      this.logger.error('Unknown exception', String(exception));
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      message,
      error,
      ...(code && { code }),
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}
