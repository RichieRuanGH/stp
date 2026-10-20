#!/usr/bin/env node
// Reads a Google Authenticator export (`otpauth-migration://offline?data=…`, or just the data
// value) from standard input and prints each account's base32 secret, which is what the console's
// RooRooEx page asks for as the "authenticator seed".
//
// Everything happens here, offline. The input IS the login secret, so do not paste it anywhere
// else, and prefer piping it in so it is not echoed or kept in shell history:
//
//   pbpaste | node scripts/decode-otp-migration.mjs        (macOS)
//
// No dependencies: a minimal reader for the one protobuf message the export uses.
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALGORITHM = ['unspecified', 'SHA1', 'SHA256', 'SHA512', 'MD5'];
const DIGITS = ['unspecified', '6', '8'];
const TYPE = ['unspecified', 'HOTP', 'TOTP'];

function base32(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Reads the fields of one protobuf message: [{ field, wire, value }]. */
function fields(buf) {
  const out = [];
  let i = 0;
  const varint = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = buf[i++];
      if (b === undefined) throw new Error('the data is cut short');
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return result;
      shift += 7;
    }
  };
  while (i < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) out.push({ field, wire, value: varint() });
    else if (wire === 2) {
      const length = varint();
      out.push({ field, wire, value: buf.subarray(i, i + length) });
      i += length;
    } else throw new Error(`unexpected protobuf wire type ${wire}`);
  }
  return out;
}

const input = readFileSync(0, 'utf8').trim();
if (!input) {
  console.error(
    'error: nothing on standard input. Pipe the export in, e.g. `pbpaste | node scripts/decode-otp-migration.mjs`.',
  );
  process.exit(1);
}
const match = /[?&]data=([^&\s]+)/.exec(input);
const raw = decodeURIComponent(match ? match[1] : input).replace(/ /g, '+');
let payload;
try {
  payload = Buffer.from(raw, 'base64');
} catch {
  payload = Buffer.alloc(0);
}

let accounts = [];
try {
  accounts = fields(payload)
    .filter((f) => f.field === 1 && f.wire === 2)
    .map((f) => {
      const o = Object.fromEntries(fields(f.value).map((x) => [x.field, x.value]));
      return {
        name: o[2] ? Buffer.from(o[2]).toString('utf8') : '',
        issuer: o[3] ? Buffer.from(o[3]).toString('utf8') : '',
        secret: o[1] ? base32(o[1]) : '',
        algorithm: ALGORITHM[o[4] ?? 0] ?? '?',
        digits: DIGITS[o[5] ?? 0] ?? '?',
        type: TYPE[o[6] ?? 0] ?? '?',
      };
    });
} catch (e) {
  console.error(`error: this is not a Google Authenticator export (${e.message}).`);
  process.exit(1);
}
if (accounts.length === 0) {
  console.error('error: no accounts found in the data.');
  process.exit(1);
}

console.error(`${accounts.length} account(s) found. The secret lines below are login secrets.\n`);
for (const [n, a] of accounts.entries()) {
  console.log(`#${n + 1}  ${a.issuer ? `${a.issuer} · ` : ''}${a.name}`);
  console.log(`    type ${a.type}, ${a.algorithm}, ${a.digits} digits`);
  console.log(`    secret (base32): ${a.secret}\n`);
}
console.error(
  'The console expects TOTP, SHA1, 6 digits. Anything else needs a change on our side.',
);
