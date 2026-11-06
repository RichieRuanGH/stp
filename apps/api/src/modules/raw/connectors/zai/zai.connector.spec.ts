import { createHash } from 'node:crypto';
import type { WebhookSecretProvider } from '../../webhook-secrets';
import { ZaiAdaptor } from './zai.adaptor';
import { ZaiConnector } from './zai.connector';
import { signZai } from '@stp/zai-client';

const SECRET = 'zai-test-secret-0123456789abcdefghijkl';
const OLD_SECRET = 'zai-previous-secret-0123456789abcdefgh';
const NOW = new Date('2026-10-22T00:00:00.000Z');
const T = String(Math.floor(NOW.getTime() / 1000));

const secrets = (...values: string[]): WebhookSecretProvider => ({ secretsFor: () => values });
const connector = (provider: WebhookSecretProvider = secrets(SECRET)) =>
  new ZaiConnector(new ZaiAdaptor(), provider, {
    webhooks: { zaiSecret: null, secrets: {}, sharedSecrets: [], toleranceSeconds: 300 },
  });

const body = Buffer.from(
  '{"transactions":{"id":"abc","state":"successful","debtor":"Zoë Nguyễn"}}',
  'utf8',
);
const request = (header: string | undefined, rawBody = body, receivedAt = NOW) => ({
  rawBody,
  headers: header === undefined ? {} : { 'webhooks-signature': header },
  receivedAt,
});

describe('ZaiConnector identity', () => {
  it('is the ZAI channel from the ZAI_WEBHOOK source, with the Zai adaptor', () => {
    const c = connector();
    expect(c.channelCode).toBe('ZAI');
    expect(c.sourceAddress).toBe('ZAI_WEBHOOK');
    expect(c.adaptor.adaptorVersion).toBe('zai-1');
  });
});

describe('ZaiConnector.authenticate', () => {
  it('accepts a correct signature, including over a multi-byte body', () => {
    const header = `t=${T},v=${signZai(SECRET, T, body)}`;
    expect(connector().authenticate(request(header))).toEqual({ ok: true });
  });

  it('accepts when any of several v values matches', () => {
    const header = `t=${T},v=bogus,v=${signZai(SECRET, T, body)}`;
    expect(connector().authenticate(request(header))).toEqual({ ok: true });
  });

  it('accepts a signature made with the previous key while both are configured', () => {
    const header = `t=${T},v=${signZai(OLD_SECRET, T, body)}`;
    expect(connector(secrets(SECRET, OLD_SECRET)).authenticate(request(header))).toEqual({
      ok: true,
    });
  });

  it('refuses a body that was changed after signing', () => {
    const header = `t=${T},v=${signZai(SECRET, T, body)}`;
    const tampered = Buffer.from(body.toString('utf8').replace('abc', 'abd'), 'utf8');
    expect(connector().authenticate(request(header, tampered))).toEqual({
      ok: false,
      reason: 'BAD_SIGNATURE',
    });
  });

  it('refuses a signature made with another key', () => {
    const header = `t=${T},v=${signZai(OLD_SECRET, T, body)}`;
    expect(connector().authenticate(request(header))).toEqual({
      ok: false,
      reason: 'BAD_SIGNATURE',
    });
  });

  it('refuses a missing or malformed header', () => {
    expect(connector().authenticate(request(undefined))).toEqual({
      ok: false,
      reason: 'MALFORMED',
    });
    expect(connector().authenticate(request('nonsense'))).toEqual({
      ok: false,
      reason: 'MALFORMED',
    });
  });

  it('refuses a correct signature on a timestamp outside the tolerance', () => {
    const old = String(Number(T) - 301);
    const early = String(Number(T) + 301);
    expect(connector().authenticate(request(`t=${old},v=${signZai(SECRET, old, body)}`))).toEqual({
      ok: false,
      reason: 'STALE',
    });
    expect(
      connector().authenticate(request(`t=${early},v=${signZai(SECRET, early, body)}`)),
    ).toEqual({ ok: false, reason: 'STALE' });
  });

  it('accepts a timestamp exactly at the tolerance edge', () => {
    const edge = String(Number(T) - 300);
    expect(connector().authenticate(request(`t=${edge},v=${signZai(SECRET, edge, body)}`))).toEqual(
      { ok: true },
    );
  });

  it('answers NOT_CONFIGURED when there is no key, whatever the header says', () => {
    const header = `t=${T},v=${signZai(SECRET, T, body)}`;
    expect(connector(secrets()).authenticate(request(header))).toEqual({
      ok: false,
      reason: 'NOT_CONFIGURED',
    });
  });
});

describe('ZaiConnector.eventId', () => {
  const c = connector();

  it('is the transaction id and state', () => {
    expect(c.eventId({ transactions: { id: 'abc', state: 'successful' } }, body)).toBe(
      'abc:successful',
    );
  });

  it('is the same for a delivery repeated with a later updated_at', () => {
    const first = { transactions: { id: 'abc', state: 'successful', updated_at: '1' } };
    const again = { transactions: { id: 'abc', state: 'successful', updated_at: '2' } };
    expect(c.eventId(first, body)).toBe(c.eventId(again, body));
  });

  it('differs when the state differs', () => {
    expect(c.eventId({ transactions: { id: 'abc', state: 'pending' } }, body)).not.toBe(
      c.eventId({ transactions: { id: 'abc', state: 'successful' } }, body),
    );
  });

  it('falls back to a hash of the bytes when there is no transaction', () => {
    const raw = Buffer.from('{"message":"Zai callback test"}');
    const expected = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
    expect(c.eventId({ message: 'Zai callback test' }, raw)).toBe(expected);
    expect(expected).toBe(
      'sha256:2afff7c49fa0b01513ee8ab7f8ebc7cf56491d93cb37aa606d82e3e71de8ec56',
    );
  });

  it('falls back to the hash when the id or state is missing or not text', () => {
    const raw = Buffer.from('x');
    expect(c.eventId({ transactions: { id: 'abc' } }, raw)).toMatch(/^sha256:/);
    expect(c.eventId({ transactions: { id: 5, state: 'successful' } }, raw)).toMatch(/^sha256:/);
    expect(c.eventId(null, raw)).toMatch(/^sha256:/);
  });
});
