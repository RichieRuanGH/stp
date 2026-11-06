import { Test } from '@nestjs/testing';
import { MANUAL_CHANNEL } from '@stp/shared';
import { APP_CONFIG } from '../../../config/app-config';
import type { ChannelConnector } from '../channel-connector';
import { WEBHOOK_SECRETS } from '../webhook-secrets';
import { REGISTERED_CHANNELS } from './index';

/**
 * What every channel in `REGISTERED_CHANNELS` must satisfy, checked on all of them with no work
 * from whoever adds a channel: list it and these run against it.
 *
 * They are the parts of the contract (`channel-adaptor.ts`, `channel-connector.ts`) that a
 * channel's own tests tend to forget, because they are about input the provider never sends:
 * garbage must never crash intake, and an unsigned request must never be accepted.
 *
 * A connector that injects something beyond the two tokens stubbed below fails to build here with
 * Nest's "can't resolve dependencies" error; add a stub for it in `build()`.
 */

const KEY = 'contract-test-key-0123456789abcdefghijklmnop';

async function build(): Promise<readonly ChannelConnector[]> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      ...REGISTERED_CHANNELS.flatMap((c) => [c.adaptor, c.connector]),
      // Keys configured, so the answer to an unsigned request is "no" and not "not set up".
      { provide: WEBHOOK_SECRETS, useValue: { secretsFor: () => [KEY] } },
      {
        provide: APP_CONFIG,
        useValue: {
          webhooks: { zaiSecret: KEY, secrets: {}, sharedSecrets: [], toleranceSeconds: 300 },
        },
      },
    ],
  }).compile();
  return REGISTERED_CHANNELS.map((c) => moduleRef.get(c.connector));
}

/** Bodies that are JSON but nothing like a provider's message, and ones nothing could send. */
const GARBAGE: readonly unknown[] = [
  null,
  undefined,
  0,
  -1,
  1e308,
  '',
  'text',
  true,
  [],
  [[], [[]]],
  {},
  { transactions: null },
  { transactions: [] },
  { transactions: { id: {}, state: [], amount: 'x', currency: 5, created_at: {} } },
  { a: { b: { c: { d: { e: {} } } } } },
  JSON.parse('{"__proto__":{"polluted":true}}'),
  Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i])),
];

const CONTEXT = { receivedAt: new Date('2026-11-06T00:00:00.000Z') };

/** Runs `check` for each channel and returns what it reported, each line naming the channel. */
function violations(
  connectors: readonly ChannelConnector[],
  check: (c: ChannelConnector, fail: (why: string) => void) => void,
): string[] {
  const out: string[] = [];
  for (const c of connectors) check(c, (why) => out.push(`${c.channelCode}: ${why}`));
  return out;
}

/** Calls `fn`; a throw is reported instead of propagating, so one channel cannot hide the rest. */
function attempt<T>(fail: (why: string) => void, what: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    fail(`${what} threw ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

describe('registered channels', () => {
  let connectors: readonly ChannelConnector[];
  beforeAll(async () => {
    connectors = await build();
  });

  it('lists at least the channels the system ships with', () => {
    expect(connectors.map((c) => c.channelCode)).toEqual(
      expect.arrayContaining([MANUAL_CHANNEL, 'ZAI']),
    );
  });

  it('names every channel and source in a way the endpoint and the database accept', () => {
    expect(
      violations(connectors, (c, fail) => {
        // Upper case: the webhook endpoint upper-cases the URL segment before looking it up, and
        // the signing-key variable is `WEBHOOK_SECRET_<CODE>`.
        if (!/^[A-Z][A-Z0-9_]*$/.test(c.channelCode)) fail('channelCode must be UPPER_CASE');
        if (c.sourceAddress.trim() !== c.sourceAddress || c.sourceAddress === '') {
          fail('sourceAddress must be non-empty and have no surrounding spaces');
        }
        if (c.rails.length === 0) fail('declares no rail');
        if (c.adaptor.adaptorVersion === '') fail('adaptorVersion is empty');
      }),
    ).toEqual([]);
  });

  it('gives each channel its own source address (stp.channel_source.source_address is unique)', () => {
    const sources = connectors.map((c) => c.sourceAddress);
    expect(new Set(sources).size).toBe(sources.length);
  });

  it('never lets an adaptor throw, whatever it is given (contract rule 1)', () => {
    expect(
      violations(connectors, (c, fail) => {
        for (const payload of GARBAGE) {
          attempt(fail, `convert(${JSON.stringify(payload)?.slice(0, 40)})`, () =>
            c.adaptor.convert(payload, CONTEXT),
          );
        }
      }),
    ).toEqual([]);
  });

  it('answers with a result of a known shape, and a message only on the rails it declares', () => {
    expect(
      violations(connectors, (c, fail) => {
        for (const payload of GARBAGE) {
          const r = attempt(fail, 'convert', () => c.adaptor.convert(payload, CONTEXT));
          if (r === undefined) continue;
          if (r.outcome === 'CONVERTED' && !c.rails.includes(r.message.rail)) {
            fail(`converted a ${r.message.rail} message but declares only ${c.rails.join('/')}`);
          } else if (r.outcome === 'IGNORED' && r.reason === '') {
            fail('IGNORED with no reason');
          } else if (r.outcome === 'PARSE_FAILED' && r.errorMessage === '') {
            fail('PARSE_FAILED with no error message');
          }
        }
      }),
    ).toEqual([]);
  });

  it('is pure: the same payload gives the same answer (contract rule 2)', () => {
    expect(
      violations(connectors, (c, fail) => {
        for (const payload of GARBAGE) {
          const first = attempt(fail, 'convert', () => c.adaptor.convert(payload, CONTEXT));
          const second = attempt(fail, 'convert', () => c.adaptor.convert(payload, CONTEXT));
          if (JSON.stringify(first) !== JSON.stringify(second))
            fail('answers differ for one input');
        }
      }),
    ).toEqual([]);
  });

  it('never accepts a request that carries no credential, and never throws on one', () => {
    expect(
      violations(connectors, (c, fail) => {
        for (const rawBody of [Buffer.alloc(0), Buffer.from('{}'), Buffer.from('not json')]) {
          const request = { rawBody, headers: {}, receivedAt: CONTEXT.receivedAt };
          const verdict = attempt(fail, 'authenticate', () => c.authenticate(request));
          if (verdict?.ok === true) fail('authenticate accepted a request with no credential');
        }
      }),
    ).toEqual([]);
  });

  it('derives an event id that is stable and, for a real channel, never empty', () => {
    expect(
      violations(connectors, (c, fail) => {
        for (const body of ['{}', '{"x":1}']) {
          const raw = Buffer.from(body);
          const payload: unknown = JSON.parse(body);
          const id = attempt(fail, 'eventId', () => c.eventId(payload, raw));
          if (id === undefined) continue;
          if (id !== c.eventId(payload, raw)) fail('eventId differs for one input');
          // MANUAL has no provider event: the raw layer generates one.
          if (c.channelCode !== MANUAL_CHANNEL && id === '') fail('eventId is empty');
        }
      }),
    ).toEqual([]);
  });
});
