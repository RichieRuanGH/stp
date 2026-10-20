/** `GET /healthz`: the process is alive. */
export class HealthResponse {
  readonly status!: 'ok';
}

/** `GET /readyz`: the process can do its work. Always 200; a failing database is in the body. */
export class ReadinessResponse {
  readonly status!: 'ok' | 'not-ready';
  readonly database!: 'ok' | 'unreachable';
}
