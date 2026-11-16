import { Injectable, Logger } from '@nestjs/common';
import { ZaiApiError, ZaiAuthError, ZaiNetworkError, type ZaiRequest } from '@stp/zai-client';
import type { AuditActor } from '../../common/audit/audit.service';
import { ApiError } from '../../common/db/pg-errors';
import { ZaiClientSource } from '../zai/zai-client-source';
import {
  GROUP_TITLES,
  NPP_SIMULATOR_URL,
  OPERATIONS,
  findOperation,
  type PlaygroundField,
  type PlaygroundOperation,
} from './playground-catalog';

export interface PlaygroundOperationsResponse {
  readonly connected: boolean;
  readonly environment: 'PRODUCTION' | 'PRELIVE' | null;
  readonly credentialName: string | null;
  /** True only in pre-live: anywhere else nothing can be sent. */
  readonly allowed: boolean;
  readonly groups: typeof GROUP_TITLES;
  readonly operations: readonly PlaygroundOperation[];
}

export interface PlaygroundResult {
  readonly operationId: string;
  /** What was sent. The token is never part of it. */
  readonly request: {
    readonly method: string;
    readonly url: string;
    readonly query: Readonly<Record<string, string>> | null;
    readonly body: Readonly<Record<string, unknown>> | null;
  };
  /** Zai's HTTP status. */
  readonly status: number;
  /** True for a 2xx. A refusal by Zai is a result, not an error: its answer is what is being tested. */
  readonly ok: boolean;
  /** Zai's answer, as sent (for a refusal, its `errors`). */
  readonly body: unknown;
  readonly durationMs: number;
  readonly sentAt: string;
}

/**
 * The Zai test console's one job: send a call from the catalog, with the values typed in, to Zai's
 * pre-live and hand back exactly what Zai said.
 *
 * It stands alone. It writes nothing to the database, and apart from the credential in use
 * (`ZaiClientSource`) it shares nothing with the rest of the Zai pages, so the whole folder can be
 * deleted. Two limits keep it harmless: only calls from the catalog can be built, and nothing is sent
 * unless the credential in use is a pre-live one.
 */
@Injectable()
export class PlaygroundService {
  private readonly log = new Logger('ZaiPlayground');

  constructor(private readonly zai: ZaiClientSource) {}

  async operations(): Promise<PlaygroundOperationsResponse> {
    const current = await this.zai.current();
    const connected = current.client !== null && current.origin.source !== 'NONE';
    const environment = current.origin.source === 'NONE' ? null : current.origin.environment;
    return {
      connected,
      environment,
      credentialName: current.origin.source === 'NONE' ? null : current.origin.name,
      allowed: connected && environment === 'PRELIVE',
      groups: GROUP_TITLES,
      operations: OPERATIONS,
    };
  }

  async run(operationId: string, values: Record<string, unknown>, actor: AuditActor) {
    const op = findOperation(operationId);
    if (!op) throw new ApiError(404, 'PLAYGROUND_OPERATION_NOT_FOUND', 'No such operation.');

    const current = await this.zai.current();
    if (!current.client || current.origin.source === 'NONE') {
      throw new ApiError(
        409,
        'ZAI_NOT_CONNECTED',
        'No valid Zai credential is switched on. Check the Zai configuration page.',
      );
    }
    if (current.origin.environment !== 'PRELIVE') {
      throw new ApiError(
        409,
        'PLAYGROUND_PRELIVE_ONLY',
        'The Zai test console only works with a pre-live credential. Switch one on first.',
        { details: { environment: current.origin.environment } },
      );
    }

    const built = buildRequest(op, values, current.hosts);
    const started = Date.now();
    const sentAt = new Date(started).toISOString();
    let result: PlaygroundResult;
    try {
      const answer = await current.client.raw(built.request);
      result = finish(op, built.shown, answer.status, true, answer.body, started, sentAt);
    } catch (e) {
      if (e instanceof ZaiApiError) {
        result = finish(op, built.shown, e.status, false, e.errors ?? null, started, sentAt);
      } else if (e instanceof ZaiNetworkError) {
        throw new ApiError(
          502,
          'ZAI_UNREACHABLE',
          'Zai could not be reached, or did not answer in time.',
        );
      } else if (e instanceof ZaiAuthError) {
        throw new ApiError(502, 'ZAI_AUTH_FAILED', 'Zai refused the credential in use.');
      } else {
        throw e;
      }
    }
    // Who sent what to which call, and how Zai answered. The values themselves are not logged.
    this.log.log(
      `${actor.userId ?? 'unknown'} ${op.id} ${built.shown.method} ${op.path} -> ${result.status}`,
    );
    return result;
  }
}

function finish(
  op: PlaygroundOperation,
  shown: PlaygroundResult['request'],
  status: number,
  ok: boolean,
  body: unknown,
  started: number,
  sentAt: string,
): PlaygroundResult {
  return {
    operationId: op.id,
    request: shown,
    status,
    ok,
    body,
    durationMs: Date.now() - started,
    sentAt,
  };
}

/**
 * The call for an operation and the values typed in. Anything not a field of the operation is
 * refused, a required field must be filled, and a number must be a whole number: a mistake is
 * answered here, in words, before anything is sent.
 */
export function buildRequest(
  op: PlaygroundOperation,
  values: Record<string, unknown>,
  hosts: { readonly coreApiUrl: string; readonly platformApiUrl: string } | null,
): { request: ZaiRequest; shown: PlaygroundResult['request'] } {
  const known = new Set(op.fields.map((f) => f.name));
  const stray = Object.keys(values).filter((k) => !known.has(k));
  if (stray.length > 0) {
    throw new ApiError(
      422,
      'PLAYGROUND_UNKNOWN_FIELD',
      `Not a field of this operation: ${stray.join(', ')}.`,
    );
  }

  let path = op.path;
  const query: Record<string, string> = {};
  const body: Record<string, unknown> = {};
  for (const field of op.fields) {
    const typed = clean(values[field.name]);
    if (typed === null) {
      if (field.required) {
        throw new ApiError(422, 'PLAYGROUND_FIELD_REQUIRED', `${field.name} is required.`, {
          details: { field: field.name },
        });
      }
      continue;
    }
    const value = coerce(field, typed);
    if (field.place === 'path') {
      path = path.replace(`{${field.name}}`, encodeURIComponent(String(value)));
    } else if (field.place === 'query') {
      query[field.name] = String(value);
    } else {
      body[field.name] = value;
    }
  }

  const hasQuery = Object.keys(query).length > 0;
  const hasBody = Object.keys(body).length > 0;
  const base =
    op.host === 'npp-simulator'
      ? NPP_SIMULATOR_URL
      : op.host === 'core'
        ? (hosts?.coreApiUrl ?? '')
        : (hosts?.platformApiUrl ?? '');
  const request: ZaiRequest = {
    method: op.method,
    host: op.host === 'platform' ? 'platform' : 'core',
    path,
    ...(hasQuery ? { query } : {}),
    ...(hasBody ? { body } : {}),
    ...(op.host === 'npp-simulator' ? { baseUrl: NPP_SIMULATOR_URL } : {}),
  };
  return {
    request,
    shown: {
      method: op.method,
      url: base.replace(/\/+$/, '') + path,
      query: hasQuery ? query : null,
      body: hasBody ? body : null,
    },
  };
}

/** What was typed, trimmed; null when nothing was. */
function clean(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new ApiError(422, 'PLAYGROUND_FIELD_INVALID', 'Values must be text or numbers.');
  }
  const s = String(raw).trim();
  return s === '' ? null : s;
}

function coerce(field: PlaygroundField, typed: string): string | number {
  if (field.kind === 'integer') {
    if (!/^\d{1,15}$/.test(typed)) {
      throw new ApiError(422, 'PLAYGROUND_FIELD_INVALID', `${field.name} must be a whole number.`, {
        details: { field: field.name },
      });
    }
    return Number(typed);
  }
  if (field.kind === 'select' && !field.options?.includes(typed)) {
    throw new ApiError(
      422,
      'PLAYGROUND_FIELD_INVALID',
      `${field.name} must be one of: ${field.options?.join(', ')}.`,
      { details: { field: field.name } },
    );
  }
  return typed;
}
