import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { configureApp, createOpenApiDocument } from '../bootstrap';
import { loadEnvFiles } from '../common/config/load-env';

async function main(): Promise<void> {
  process.env.RENTOK_EXPORT = '1';
  loadEnvFiles();

  const { AppModule } = await import('../app.module');
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app);
  const document = createOpenApiDocument(app);
  await app.close();

  const outputPath = resolve(__dirname, '../../../../packages/api-contracts/openapi.json');
  await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  process.stdout.write(`OpenAPI spec written to ${outputPath}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`Failed to export OpenAPI spec: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
