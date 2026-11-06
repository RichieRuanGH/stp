import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { load } from 'js-yaml';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { APP_CONFIG } from '../src/config/app-config';
import { configureApp } from '../src/main';
import { testConfig } from './db-harness';

jest.setTimeout(120_000);

/**
 * The OpenAPI document the API serves about itself.
 *
 * What is checked here is what can be wrong while every route still works: the document's
 * claims about who may call what. A route documented as public that is not (or the reverse)
 * sends a client author the wrong way, and the security part of the document is derived from
 * the same `@Public()` and CSRF rules the guards enforce — so these tests are also what keeps
 * that derivation honest.
 *
 * Field-level schemas are NOT checked here: they come from the Swagger compiler plugin, which
 * runs under `nest build` but not under ts-jest (transpile-only). `pnpm --filter @stp/api
 * openapi` builds the real artefact and writes `docs/openapi.json` from it.
 */

type Operation = {
  readonly operationId?: string;
  readonly summary?: string;
  readonly security?: readonly unknown[];
  readonly parameters?: readonly { name: string; in: string; required?: boolean }[];
};
type Document = {
  readonly openapi: string;
  readonly security?: readonly unknown[];
  readonly components?: { securitySchemes?: Record<string, unknown> };
  readonly paths: Record<string, Record<string, Operation>>;
};

async function appWith(apiDocsEnabled: boolean): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ ...testConfig(), apiDocsEnabled })
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}

describe('the OpenAPI document', () => {
  let app: INestApplication;
  let doc: Document;

  beforeAll(async () => {
    app = await appWith(true);
    doc = (await request(app.getHttpServer()).get('/api/docs-json').expect(200)).body as Document;
  });
  afterAll(async () => {
    await app.close();
  });

  const operations = () =>
    Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.entries(ops).map(([method, op]) => ({ route: `${method.toUpperCase()} ${path}`, op })),
    );

  it('is served as JSON, with the reading page beside it', async () => {
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.paths['/api/v1/deposits/manual']?.['post']).toBeDefined();

    const page = await request(app.getHttpServer()).get('/api/docs').expect(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
  });

  it('serves the same document as YAML', async () => {
    const res = await request(app.getHttpServer()).get('/api/docs-yaml').expect(200);
    expect(res.headers['content-type']).toMatch(/yaml/);
    expect(load(res.text)).toEqual(doc);
  });

  it('gives every operation a summary and an operationId of its own', () => {
    // An endpoint added without its description fails here rather than shipping undocumented.
    // Listing the offenders makes the failure name the route that needs attention.
    const ops = operations();
    expect(ops.filter(({ op }) => !op.summary).map(({ route }) => route)).toEqual([]);
    expect(ops.filter(({ op }) => !op.operationId).map(({ route }) => route)).toEqual([]);
    const ids = ops.map(({ op }) => op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('marks exactly the routes that need no session as public', () => {
    // Hand-written on purpose: these are the three `@Public()` routes and the `@Webhook()` route. A fifth appearing here
    // is either a route that really became public — which deserves a second look — or the
    // derivation from `@Public()` breaking.
    const open = operations()
      .filter(({ op }) => Array.isArray(op.security) && op.security.length === 0)
      .map(({ route }) => route)
      .sort();
    expect(open).toEqual([
      'GET /healthz',
      'GET /readyz',
      'POST /api/v1/auth/login',
      'POST /api/v1/webhooks/{channel}',
    ]);
  });

  it('requires the session cookie everywhere else, under its configured name', () => {
    expect(doc.security).toEqual([{ sessionCookie: [] }]);
    expect(doc.components?.securitySchemes?.['sessionCookie']).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
      name: testConfig().sessionCookieName,
    });
  });

  it('says every write needs the X-Requested-With header, as SessionGuard does', () => {
    const writes = operations().filter(
      ({ route }) => !route.startsWith('GET ') && !route.includes('/api/v1/webhooks/'),
    );
    expect(writes.length).toBeGreaterThan(0);
    for (const { op } of writes) {
      expect(op.parameters).toContainEqual(
        expect.objectContaining({ name: 'X-Requested-With', in: 'header', required: true }),
      );
    }
  });

  it('does not ask a webhook to send X-Requested-With: a provider cannot', () => {
    const hooks = operations().filter(({ route }) => route.includes('/api/v1/webhooks/'));
    expect(hooks.length).toBeGreaterThan(0);
    for (const { op } of hooks) {
      expect(op.parameters ?? []).not.toContainEqual(
        expect.objectContaining({ name: 'X-Requested-With' }),
      );
    }
  });
});

describe('the OpenAPI document, switched off', () => {
  it('is not served at all', async () => {
    const app = await appWith(false);
    try {
      await request(app.getHttpServer()).get('/api/docs-json').expect(404);
      await request(app.getHttpServer()).get('/api/docs').expect(404);
    } finally {
      await app.close();
    }
  });
});
