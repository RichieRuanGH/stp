import { describe, expect, it } from 'vitest';
import {
  anySignatureMatches,
  parseSignatureHeader,
  signZai,
  verifyZaiWebhook,
} from './webhook-signature';

const SECRET = 'zai-test-secret-0123456789abcdefghijkl';
const TIMESTAMP = '1790000000';
const BODY = Buffer.from(
  '{"transactions":{"id":"4fe213f0-a4a1-0139-7adf-0a58a9feac03","state":"successful"}}',
);
/** Computed outside this code base with Python's hmac + base64.urlsafe_b64encode, padding removed. */
const KNOWN = '7XexFa2HNAU-64iddxdd4ItWzHcfZoaKKKyuVQlzGFc';

describe('signZai', () => {
  it('matches the independently computed value', () => {
    expect(signZai(SECRET, TIMESTAMP, BODY)).toBe(KNOWN);
  });

  it('has no padding and uses the URL-safe alphabet', () => {
    const sig = signZai(SECRET, TIMESTAMP, BODY);
    expect(sig).not.toContain('=');
    expect(sig).not.toMatch(/[+/]/);
  });

  it('covers the timestamp and the exact bytes', () => {
    expect(signZai(SECRET, '1790000001', BODY)).not.toBe(KNOWN);
    expect(signZai(SECRET, TIMESTAMP, Buffer.from(`${BODY.toString()} `))).not.toBe(KNOWN);
    expect(signZai('another-secret-0123456789abcdefghijklmn', TIMESTAMP, BODY)).not.toBe(KNOWN);
  });

  it('signs the bytes, so a multi-byte character is not re-encoded', () => {
    const body = Buffer.from('{"debtor_name":"Zoë Nguyễn"}', 'utf8');
    expect(signZai(SECRET, TIMESTAMP, body)).toBe(signZai(SECRET, TIMESTAMP, Buffer.from(body)));
    // Re-encoding the text as latin1 truncates 'ễ' to a single byte, so the bytes (and the signature) differ.
    expect(signZai(SECRET, TIMESTAMP, body)).not.toBe(
      signZai(SECRET, TIMESTAMP, Buffer.from(body.toString('utf8'), 'latin1')),
    );
  });
});

describe('parseSignatureHeader', () => {
  it('reads the timestamp and one signature', () => {
    expect(parseSignatureHeader(`t=${TIMESTAMP},v=${KNOWN}`)).toEqual({
      timestamp: 1790000000,
      signatures: [KNOWN],
    });
  });

  it('reads several signatures and ignores spaces and unknown keys', () => {
    expect(parseSignatureHeader(` t=${TIMESTAMP} , v=aaa , v=bbb , x=1 `)).toEqual({
      timestamp: 1790000000,
      signatures: ['aaa', 'bbb'],
    });
  });

  it.each([
    [undefined],
    [''],
    ['garbage'],
    ['v=abc'],
    ['t=1790000000'],
    ['t=abc,v=abc'],
    ['t=-5,v=abc'],
    ['t=1790000000,v='],
    ['t=12345678901234567890,v=abc'],
  ])('refuses %p', (header) => {
    expect(parseSignatureHeader(header)).toBeNull();
  });
});

describe('anySignatureMatches', () => {
  it('accepts when any provided signature equals the expected one', () => {
    expect(anySignatureMatches(KNOWN, ['nope', KNOWN])).toBe(true);
  });

  it('refuses a different signature, a shorter one, an empty list', () => {
    expect(anySignatureMatches(KNOWN, ['x'.repeat(KNOWN.length)])).toBe(false);
    expect(anySignatureMatches(KNOWN, [KNOWN.slice(0, -1)])).toBe(false);
    expect(anySignatureMatches(KNOWN, [])).toBe(false);
  });
});

describe('verifyZaiWebhook', () => {
  const header = `t=${TIMESTAMP},v=${KNOWN}`;
  const at = new Date(Number(TIMESTAMP) * 1000);

  it('accepts a correctly signed, fresh delivery', () => {
    expect(
      verifyZaiWebhook({
        secrets: [SECRET],
        header,
        rawBody: BODY,
        receivedAt: at,
        toleranceSeconds: 300,
      }),
    ).toEqual({ ok: true });
  });

  it('accepts a delivery signed with the old key while keys rotate', () => {
    expect(
      verifyZaiWebhook({
        secrets: ['x'.repeat(40), SECRET],
        header,
        rawBody: BODY,
        receivedAt: at,
        toleranceSeconds: 300,
      }),
    ).toEqual({ ok: true });
  });

  it('names why it refuses', () => {
    const base = { secrets: [SECRET], rawBody: BODY, receivedAt: at, toleranceSeconds: 300 };
    expect(verifyZaiWebhook({ ...base, header: undefined })).toEqual({
      ok: false,
      reason: 'MALFORMED',
    });
    expect(verifyZaiWebhook({ ...base, header: `t=${TIMESTAMP},v=nope` })).toEqual({
      ok: false,
      reason: 'BAD_SIGNATURE',
    });
    expect(
      verifyZaiWebhook({ ...base, header, receivedAt: new Date(at.getTime() + 301_000) }),
    ).toEqual({
      ok: false,
      reason: 'STALE',
    });
  });
});
