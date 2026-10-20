import { NestFactory } from '@nestjs/core';
import { dump } from 'js-yaml';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../app.module';
import { buildOpenApiDocument } from '../common/http/openapi';
import { APP_CONFIG, type AppConfig } from '../config/app-config';

/**
 * Writes the API's OpenAPI document to a file, from the built application.
 *
 * The same document `/api/docs-json` serves, but as a file: for the repository, for generating
 * the console's types, and for checking in CI that it is current. It has to run from the BUILT
 * app — the field schemas come from the Swagger compiler plugin, which only `nest build` runs.
 *
 * The app is created and never started: nothing listens, no cron runs, and no query is made, so
 * the database URL only has to be well formed.
 */
export async function writeOpenApi(outFiles: readonly string[]): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  try {
    // Built once and written in each format asked for, so the JSON and the YAML are always the
    // same document.
    const document = buildOpenApiDocument(app, app.get<AppConfig>(APP_CONFIG));
    for (const outFile of outFiles) {
      const target = resolve(outFile);
      writeFileSync(target, serialise(document, target));
      console.log(`OpenAPI document written to ${target}`);
    }
  } finally {
    await app.close();
  }
}

/** JSON, or YAML for a `.yaml` / `.yml` file. */
function serialise(document: unknown, file: string): string {
  if (/\.ya?ml$/i.test(file)) return dump(document, { lineWidth: 100, noRefs: true });
  return `${JSON.stringify(document, null, 2)}\n`;
}
