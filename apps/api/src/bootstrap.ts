import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppConfigService } from './common/config/app-config.service';
import {
  AllExceptionsFilter,
  AppException,
  EnvelopeInterceptor,
  flattenValidationErrors,
} from './common/http';
import { RentokIoAdapter } from './realtime/rentok-io.adapter';

export const GLOBAL_PREFIX = 'api/v1';
export const PREFIX_EXCLUDED_ROUTES = ['health/live', 'health/ready'];
export const APP_VERSION = '0.1.0';

interface ExpressAppLike {
  disable(setting: string): void;
  set(setting: string, value: unknown): void;
}

/** Applies the shared HTTP pipeline (security, validation, envelope, error mapping, docs). */
export function configureApp(app: INestApplication): void {
  const config = app.get(AppConfigService);

  const expressApp = app.getHttpAdapter().getInstance() as ExpressAppLike;
  expressApp.disable('x-powered-by');
  expressApp.set('trust proxy', 1);

  app.use(helmet());
  app.enableCors({
    origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
    credentials: true,
  });

  app.setGlobalPrefix(GLOBAL_PREFIX, { exclude: PREFIX_EXCLUDED_ROUTES });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', flattenValidationErrors(errors)),
    }),
  );
  app.useGlobalInterceptors(new EnvelopeInterceptor());
  app.useGlobalFilters(new AllExceptionsFilter());

  if (!config.isProduction) {
    const document = createOpenApiDocument(app);
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/openapi.json' });
  }
}

/** Installs the Socket.IO adapter; call before `app.init()`/`app.listen()`. */
export function configureWebSockets(app: INestApplication): void {
  const config = app.get(AppConfigService);
  app.useWebSocketAdapter(new RentokIoAdapter(app, config));
}

export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const builder = new DocumentBuilder()
    .setTitle('Rentok API')
    .setDescription(
      'Rentok — long-term rental marketplace for India. Successful responses are wrapped in `{ data, meta? }`; ' +
        'errors use `{ error: { code, message, details? } }`.',
    )
    .setVersion(APP_VERSION)
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Supabase Auth access token (Authorization: Bearer <token>)',
      },
      'supabase-jwt',
    );
  return SwaggerModule.createDocument(app, builder.build());
}
