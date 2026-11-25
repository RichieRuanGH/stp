import type { RequestOpened } from './iam';
import { api, qs } from './http';
import { PAGE_SIZE } from '../lib/use-paging';
import type { Page } from './empty';
import type { Deposit, DepositQuery, ManualDepositInput } from './types';

/** What `GET /api/v1/deposits` returns. */
type DepositList = { readonly rows: readonly Deposit[]; readonly total: number };

/** The stage counts behind the pipeline header on the deposits page. */
export type StageCounts = {
  readonly NEW: number;
  readonly PROCESSING: number;
  readonly WAITING_CONFIRM: number;
  readonly DONE: number;
  readonly FAILED: number;
  readonly byReason: Readonly<Record<string, number>>;
};

export async function listDeposits(q: DepositQuery): Promise<Page<Deposit>> {
  const page = await api.get<DepositList>(
    `/api/v1/deposits${qs({
      // 'all' is the console's word for "no filter"; the API takes the parameter being absent.
      status: q.status === 'all' ? undefined : q.status,
      reason: q.reason ?? undefined,
      search: q.search,
      channel: q.channel,
      kind: q.kind,
      riskState: q.riskState,
      limit: PAGE_SIZE,
      offset: q.offset,
    })}`,
  );
  return { ...page, wired: true };
}

export type WaitingQuery = {
  readonly reason?: string | undefined;
  readonly search?: string | undefined;
  readonly channel?: string | undefined;
  readonly offset?: number | undefined;
};

export async function listWaitingConfirm(q: WaitingQuery = {}): Promise<Page<Deposit>> {
  const page = await api.get<DepositList>(
    `/api/v1/deposits/waiting${qs({
      reason: q.reason,
      search: q.search,
      channel: q.channel,
      limit: PAGE_SIZE,
      offset: q.offset,
    })}`,
  );
  return { ...page, wired: true };
}

/**
 * A new unique transaction ID from RooRooEx (Integral), for the "generate ID" button on manual
 * entry. Needs the RooRooEx connection to be set up; in the API's mock mode it is a stand-in.
 */
export async function newRooRooTransactionId(): Promise<string> {
  const answer = await api.post<{ id: string }>('/api/v1/rooroo-ex/external-transaction-id');
  return answer.id;
}

/** A channel deposits come from, as the channel filter lists it. */
export type DepositChannel = {
  readonly channelCode: string;
  readonly channelName: string;
  readonly status: string;
};

/** Every channel in the database, so a new one shows up in the filters without a console change. */
export async function listDepositChannels(): Promise<readonly DepositChannel[]> {
  return api.get<readonly DepositChannel[]>('/api/v1/deposits/channels');
}

export async function depositCounts(): Promise<StageCounts> {
  return api.get<StageCounts>('/api/v1/deposits/counts');
}

/**
 * Enters a deposit by hand.
 *
 * The console and the API name these fields differently — `kind`/`rail`, `asset`/`currency`,
 * `senderInstitutionCode`/`senderAccountNumber` — and this is where the two meet. `api/` is the single
 * data boundary, so the translation lives here rather than in the form, which should go on
 * speaking the console's own language.
 *
 * `channel` is not sent: the API fixes it to MANUAL. A body that could name its own channel
 * could make a typed deposit look like one a provider pushed.
 *
 * The `Idempotency-Key` identifies the REQUEST, and the caller owns it: a retry after a lost
 * answer must carry the same key as the attempt it repeats, which only the form can know. A key
 * minted in here, per call, never repeats — so the API's replay was never reached and a retry
 * was refused as a duplicate of the deposit it had already stored.
 */
export async function createManualDeposit(
  input: ManualDepositInput,
  idempotencyKey: string,
  /** Why — for the person who approves, when manual entries need a second person. */
  reason?: string,
): Promise<Deposit | RequestOpened> {
  const fiat = input.kind === 'FIAT';
  return api.post<Deposit | RequestOpened>(
    '/api/v1/deposits/manual',
    {
      rail: input.kind,
      ...(reason ? { reason } : {}),
      transactionId: input.transactionId,
      currency: input.asset,
      amount: input.grossAmount,
      occurredAt: input.occurredAt,
      ...(input.fee ? { feeAmount: input.fee } : {}),
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(input.whitelistEntryId ? { whitelistEntryId: input.whitelistEntryId } : {}),
      ...(fiat && input.senderAccountName ? { senderAccountName: input.senderAccountName } : {}),
      ...(input.receivingAccount
        ? fiat
          ? { receivingAccount: input.receivingAccount }
          : { receivingAddress: input.receivingAccount }
        : {}),
      ...(fiat && input.senderInstitutionCode && input.senderAccountNumber
        ? {
            senderInstitutionCode: input.senderInstitutionCode,
            senderAccountNumber: input.senderAccountNumber,
          }
        : {}),
      ...(!fiat && input.network ? { network: input.network } : {}),
      ...(!fiat && input.txHash ? { txHash: input.txHash } : {}),
      ...(!fiat && input.senderAddress ? { senderAddress: input.senderAddress } : {}),
      ...(!fiat && input.tag ? { memoTag: input.tag } : {}),
    },
    { idempotencyKey },
  );
}

/** A fresh key for a new request. It identifies the REQUEST, not the deposit. */
export function newIdempotencyKey(): string {
  return `console-${crypto.randomUUID()}`;
}
