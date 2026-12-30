import 'reflect-metadata';
import { Logger as NestLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp, configureWebSockets } from './bootstrap';
import { AppConfigService } from './common/config/app-config.service';
import { loadEnvFiles } from './common/config/load-env';

async function bootstrap(): Promise<void> {
  loadEnvFiles();
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(PinoLogger));
  configureApp(app);
  configureWebSockets(app);
  app.enableShutdownHooks();

  const config = app.get(AppConfigService);
  await app.listen(config.port, '0.0.0.0');
  app.get(PinoLogger).log(`Rentok API listening on http://localhost:${config.port} — docs at /docs`);
}

bootstrap().catch((error: unknown) => {
  const logger = new NestLogger('Bootstrap');
  logger.error('Failed to start the Rentok API', error instanceof Error ? error.stack : String(error));
  process.exit(1);
});
