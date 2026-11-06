import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { AppConfig } from '../../config/app-config';
import {
  CSRF_EXEMPT_METHODS,
  CSRF_HEADER,
  PUBLIC_OPENAPI_EXTENSION,
  WEBHOOK_OPENAPI_EXTENSION,
} from '../../modules/auth/session.guard';

/** Where the reading page is served; the document is beside it as JSON and as YAML. */
export const DOCS_PATH = 'api/docs';
export const DOCS_JSON_PATH = 'api/docs-json';
export const DOCS_YAML_PATH = 'api/docs-yaml';

/** The security scheme name the document uses for the session cookie. */
const SESSION_SCHEME = 'sessionCookie';

const DESCRIPTION = `
The STP middleware's HTTP API. Generated from the controllers and DTOs at start-up; the
field-to-database-column detail is in \`docs/FRONTEND_API_DB_MAPPING.md\`.

**Every call**
- Authenticated by the session cookie set by \`POST /api/v1/auth/login\`; send it with
  \`credentials: 'include'\`.
- Every non-GET request must carry \`X-Requested-With\`, or it is refused with 403
  \`CSRF_HEADER_MISSING\` — including the login itself.
- Errors always have the shape \`{ code, message, requestId }\`. Branch on \`code\`.
- Undeclared query parameters and body fields are refused with 400 \`VALIDATION_FAILED\`.
- Amounts are decimal **strings** (\`numeric(38,18)\` in the database), never numbers.
- Every response carries \`x-request-id\`; the same id is in the logs and the audit trail.
`.trim();

/**
 * Builds the API's OpenAPI document from the running application.
 *
 * Routes, parameters and schemas come from the controllers and DTOs. Who may call what does
 * NOT come from per-route annotations, which a new route could forget: it is derived from the
 * same rules the guards enforce — `@Public()` for the session, `CSRF_EXEMPT_METHODS` for the
 * header — so the document cannot claim a route is open when the guard refuses it, or the
 * reverse.
 */
export function buildOpenApiDocument(app: INestApplication, config: AppConfig): OpenAPIObject {
  const base = new DocumentBuilder()
    .setTitle('STP Middleware API')
    .setVersion('0.1.0')
    .setDescription(DESCRIPTION)
    // Relative: the server serving the document. Right wherever it is deployed, and what the
    // reading page's "Try it out" calls.
    .addServer('/', 'The server serving this document')
    .addCookieAuth(
      config.sessionCookieName,
      {
        type: 'apiKey',
        in: 'cookie',
        name: config.sessionCookieName,
        description: 'Opaque session token, set by `POST /api/v1/auth/login`.',
      },
      SESSION_SCHEME,
    )
    .addSecurityRequirements(SESSION_SCHEME)
    .build();

  return applyAccessRules(SwaggerModule.createDocument(app, base));
}

/** Mounts the reading page and the JSON document, when the configuration allows it. */
export function mountApiDocs(app: INestApplication, config: AppConfig): void {
  if (!config.apiDocsEnabled) return;
  SwaggerModule.setup(DOCS_PATH, app, buildOpenApiDocument(app, config), {
    jsonDocumentUrl: DOCS_JSON_PATH,
    yamlDocumentUrl: DOCS_YAML_PATH,
  });
}

type Operation = Record<string, unknown> & {
  security?: unknown[];
  parameters?: unknown[];
};

function applyAccessRules(doc: OpenAPIObject): OpenAPIObject {
  for (const pathItem of Object.values(doc.paths)) {
    const item = pathItem as Record<string, unknown>;
    for (const [method, value] of Object.entries(item)) {
      if (!isOperation(method, value)) continue;
      // The marker is read and dropped: it is our convention, not something a reader needs.
      const {
        [PUBLIC_OPENAPI_EXTENSION]: isPublic,
        [WEBHOOK_OPENAPI_EXTENSION]: isWebhook,
        ...rest
      } = value as Operation;
      const op: Operation = rest;
      item[method] = op;

      if (isPublic === true) {
        // No requirement at all, overriding the document-wide session requirement.
        op.security = [];
      }

      if (isWebhook !== true && !CSRF_EXEMPT_METHODS.includes(method.toUpperCase())) {
        const params = op.parameters ?? [];
        const already = params.some(
          (p) => (p as { name?: string; in?: string }).name === CSRF_HEADER,
        );
        if (!already) {
          op.parameters = [
            {
              name: CSRF_HEADER,
              in: 'header',
              required: true,
              description: 'Second CSRF lock. Any value; the console sends `XMLHttpRequest`.',
              schema: { type: 'string', example: 'XMLHttpRequest' },
            },
            ...params,
          ];
        }
      }
    }
  }
  return doc;
}

const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

function isOperation(method: string, value: unknown): boolean {
  return METHODS.has(method) && typeof value === 'object' && value !== null;
}
