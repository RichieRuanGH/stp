import { createHash } from 'node:crypto';

/**
 * What a review approves: the instruction, nothing around it.
 *
 * The money gates compare these values column by column; the hash exists so the risk party can
 * echo it back ("I reviewed exactly this") and so a local release can prove, when the second
 * person approves, that it is still the instruction the first one asked for.
 */
export interface ReviewInstruction {
  readonly direction: 'CREDIT' | 'DEBIT';
  readonly subjectType: 'DEPOSIT' | 'WITHDRAWAL';
  readonly subjectId: string;
  readonly externalTransactionId: string;
  readonly currency: string;
  /** A decimal string. Never a JS number. */
  readonly amount: string;
  readonly customerId: string;
  readonly ledgerProvider: string;
  readonly ledgerCptyOrg: string;
  readonly ledgerCptyAccount: string;
}

/** Bumped when the field list below changes, so an old approval cannot read as a new one. */
const HASH_VERSION = 1;

/** `1.30` and `250.500000000000000000` (Postgres `numeric(38,18)`) and `1.3` are the same amount. */
export function canonicalAmount(value: string): string {
  const v = value.trim().replace(/^\+/, '');
  if (!v.includes('.')) return v;
  const trimmed = v.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-' ? '0' : trimmed;
}

/**
 * SHA-256 (lower-case hex) of the instruction as canonical JSON: fixed field list, keys in
 * alphabetical order, no whitespace, the amount as a trimmed decimal string.
 *
 * Deliberately left out: timestamps, notes, the request number, who entered it. Changing any of
 * those does not change what would be executed, so it must not void an approval.
 */
export function instructionHash(i: ReviewInstruction): string {
  const canonical = {
    amount: canonicalAmount(i.amount),
    currency: i.currency,
    customerId: i.customerId,
    direction: i.direction,
    externalTransactionId: i.externalTransactionId,
    ledgerCptyAccount: i.ledgerCptyAccount,
    ledgerCptyOrg: i.ledgerCptyOrg,
    ledgerProvider: i.ledgerProvider,
    subjectId: i.subjectId,
    subjectType: i.subjectType,
    v: HASH_VERSION,
  };
  // Keys above are already in alphabetical order, so JSON.stringify gives the canonical bytes.
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/** What a completion report says happened. Hashed the same way as an instruction, with its own field list. */
export interface CompletionFacts {
  readonly direction: 'CREDIT' | 'DEBIT';
  readonly subjectType: 'DEPOSIT' | 'WITHDRAWAL';
  readonly subjectId: string;
  /** The review's request number: how the risk party pairs the report with what it approved. */
  readonly requestNo: string;
  readonly externalTransactionId: string;
  /** RooRooEx's own id. Null when a withdrawal was closed by hand without one. */
  readonly rooRooTransactionId: string | null;
  readonly currency: string;
  readonly amount: string;
  readonly ledgerProvider: string;
  readonly ledgerCptyOrg: string;
  readonly ledgerCptyAccount: string;
}

/**
 * SHA-256 of a completion report as canonical JSON (same rules as `instructionHash`: fixed fields,
 * alphabetical keys, trimmed decimal amount). The risk party quotes it back when it confirms, which
 * shows it confirmed exactly this report. A missing RooRooEx id is `null`, not an empty string, so
 * "no id" can never be mistaken for an id.
 */
export function completionHash(c: CompletionFacts): string {
  const canonical = {
    amount: canonicalAmount(c.amount),
    currency: c.currency,
    direction: c.direction,
    externalTransactionId: c.externalTransactionId,
    kind: 'COMPLETION',
    ledgerCptyAccount: c.ledgerCptyAccount,
    ledgerCptyOrg: c.ledgerCptyOrg,
    ledgerProvider: c.ledgerProvider,
    requestNo: c.requestNo,
    rooRooTransactionId: c.rooRooTransactionId,
    subjectId: c.subjectId,
    subjectType: c.subjectType,
    v: HASH_VERSION,
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}
