import 'reflect-metadata';
import * as fs from 'fs';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import * as compression from 'compression';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseTransformInterceptor } from './common/interceptors/response-transform.interceptor';

function getHttpsOptions(): { key: Buffer; cert: Buffer } | undefined {
  try {
    return {
      key:  fs.readFileSync('./localhost-key.pem'),
      cert: fs.readFileSync('./localhost.pem'),
    };
  } catch {
    return undefined;
  }
}

/** En producción no se arranca con secretos débiles o de ejemplo. */
function assertProductionSecrets(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const secret = process.env.JWT_SECRET ?? '';
  if (secret.length < 32) {
    throw new Error(
      'JWT_SECRET debe tener al menos 32 caracteres aleatorios en producción (openssl rand -hex 32).',
    );
  }
  if (!process.env.FRONTEND_URL) {
    throw new Error('FRONTEND_URL es obligatoria en producción (origen permitido por CORS).');
  }
}

async function bootstrap() {
  assertProductionSecrets();

  // Certificados locales solo en desarrollo: en el PaaS el TLS lo termina el proxy.
  const httpsOptions =
    process.env.NODE_ENV === 'production' ? undefined : getHttpsOptions();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...(httpsOptions ? { httpsOptions } : {}),
  });

  // Confiar en el proxy reverso para req.ip correcto (Fix #5).
  // TRUST_PROXY_HOPS = nº de proxies delante de la app (Render: Cloudflare + LB + proxy interno = 3). Si es menor
  // que el real, todos los clientes aparecen con la IP del proxy.
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));

  // Compresión gzip de respuestas (JSON grandes: plantillas, listados)
  app.use(compression());

  // Los formularios envían fotos y firmas como data URL dentro del JSON:
  // el límite por defecto (100 kb) rechazaba cualquier envío con foto.
  app.useBodyParser('json', { limit: '12mb' });

  // Cierra conexiones (BD, Redis) al recibir SIGTERM en cada redeploy.
  app.enableShutdownHooks();

  app.setGlobalPrefix('api');

  // Seguridad HTTP headers (Fix #10)
  app.use(helmet());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseTransformInterceptor());

  // Sin barra final: el navegador envía el Origin sin ella
  const allowedOrigins = process.env.FRONTEND_URL
    ? [process.env.FRONTEND_URL.replace(/\/+$/, '')]
    : [];

  const isProduction = process.env.NODE_ENV === 'production';

  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      // Permitir localhost solo en entornos no productivos (Fix #21)
      if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      if (allowedOrigins.includes(origin)) return callback(null, true);
      // Origen no permitido: sin cabeceras CORS (el navegador bloquea), sin error 500
      callback(null, false);
    },
    credentials: true,
  });

  const port = process.env.PORT ?? 3000;
  const protocol = httpsOptions ? 'https' : 'http';

  await app.listen(port);
  const logger = new Logger('Bootstrap');
  logger.log(`SEÑAL API running on ${protocol}://localhost:${port}`);
}

bootstrap();
