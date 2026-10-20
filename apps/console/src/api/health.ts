import { api } from './http';

export type Health = {
  /** Is the API process answering (`GET /healthz`)? */
  readonly api: 'ok' | 'down';
  /** Can it reach its database (`GET /readyz`)? `unknown` when the API itself did not answer. */
  readonly database: 'ok' | 'unreachable' | 'unknown';
  readonly checkedAt: Date;
};

/**
 * What the back end says about itself. The two probes are public and answer on their own, so
 * this works with or without a session. A probe that cannot be reached is a finding ("down"), not
 * an error: the point of asking is to show that.
 */
export async function getHealth(): Promise<Health> {
  const [alive, ready] = await Promise.allSettled([
    api.get<{ status: string }>('/healthz'),
    api.get<{ status: string; database: string }>('/readyz'),
  ]);
  const apiUp = alive.status === 'fulfilled' && alive.value.status === 'ok';
  const database =
    ready.status !== 'fulfilled' ? 'unknown' : ready.value.database === 'ok' ? 'ok' : 'unreachable';
  return { api: apiUp ? 'ok' : 'down', database, checkedAt: new Date() };
}
