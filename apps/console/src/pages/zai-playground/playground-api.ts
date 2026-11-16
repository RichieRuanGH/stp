import { api } from '../../api/http';

/**
 * The Zai test console's own API calls and types. Kept in this folder, with the page, so the console
 * can be removed by deleting the folder (and the route and menu entry that point at it).
 */
export type Bi = { readonly en: string; readonly zh: string };

export type PlaygroundField = {
  readonly name: string;
  readonly place: 'path' | 'query' | 'body';
  readonly kind: 'text' | 'integer' | 'boolean' | 'select';
  readonly label: Bi;
  readonly required: boolean;
  readonly options?: readonly string[];
  readonly placeholder?: string;
  readonly hint?: Bi;
};

export type PlaygroundOperation = {
  readonly id: string;
  readonly group: string;
  readonly title: Bi;
  readonly summary: Bi;
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly host: 'core' | 'platform' | 'npp-simulator';
  readonly path: string;
  readonly fields: readonly PlaygroundField[];
  readonly changes: boolean;
  readonly note?: Bi;
};

export type PlaygroundOperations = {
  readonly connected: boolean;
  readonly environment: 'PRODUCTION' | 'PRELIVE' | null;
  readonly credentialName: string | null;
  /** True only while a pre-live credential is on. */
  readonly allowed: boolean;
  readonly groups: Readonly<Record<string, Bi>>;
  readonly operations: readonly PlaygroundOperation[];
};

export type PlaygroundResult = {
  readonly operationId: string;
  readonly request: {
    readonly method: string;
    readonly url: string;
    readonly query: Readonly<Record<string, string>> | null;
    readonly body: Readonly<Record<string, unknown>> | null;
  };
  readonly status: number;
  /** False when Zai refused the call: its answer is in `body`. */
  readonly ok: boolean;
  readonly body: unknown;
  readonly durationMs: number;
  readonly sentAt: string;
};

export const listPlaygroundOperations = () =>
  api.get<PlaygroundOperations>('/api/v1/zai-playground/operations');

export const runPlaygroundOperation = (operationId: string, values: Record<string, string>) =>
  api.post<PlaygroundResult>('/api/v1/zai-playground/run', { operationId, values });
