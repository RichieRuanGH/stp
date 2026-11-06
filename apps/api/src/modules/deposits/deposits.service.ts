import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import { withTx } from '../../common/db/with-tx';
import { ApiError } from '../../common/db/pg-errors';
import { WhitelistService } from '../customers/whitelist.service';
import type { CreateWhitelistEntryDto } from '../customers/whitelist.dto';
import { toDepositResponse, type DepositResponse } from './deposit-response';
import {
  listChannels,
  listDeposits,
  listHistory,
  listWaitingConfirm,
  stageCounts,
  type ChannelRow,
  type DepositFilter,
  type HistoryRow,
  type StageCounts,
} from './deposits.repository';

export interface DepositPage {
  readonly rows: readonly DepositResponse[];
  readonly total: number;
}

/** Reading deposits. Writing one is the raw module's `IntakeService`; moving one is `StatusService`. */
@Injectable()
export class DepositsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly whitelist: WhitelistService,
    private readonly audit: AuditService,
  ) {}

  async list(filter: DepositFilter): Promise<DepositPage> {
    const { rows, total } = await listDeposits(this.db, filter);
    const now = new Date();
    return { rows: rows.map((r) => toDepositResponse(r, now)), total };
  }

  async waitingConfirm(filter: Omit<DepositFilter, 'status'>): Promise<DepositPage> {
    const { rows, total } = await listWaitingConfirm(this.db, filter);
    const now = new Date();
    return { rows: rows.map((r) => toDepositResponse(r, now)), total };
  }

  async channels(): Promise<readonly ChannelRow[]> {
    return listChannels(this.db);
  }

  async counts(): Promise<StageCounts> {
    return stageCounts(this.db);
  }

  /** Everything that happened to one deposit, oldest first. */
  async history(txnId: string): Promise<readonly HistoryRow[]> {
    const exists = await this.db
      .selectFrom('stp.deposit_transaction')
      .select('txn_id')
      .where('txn_id', '=', txnId)
      .executeTakeFirst();
    if (!exists) throw new ApiError(404, 'DEPOSIT_NOT_FOUND', `No deposit with id ${txnId}.`);
    return listHistory(this.db, txnId);
  }

  /**
   * The sender of a deposit that matched nobody, in full, so an operator can check it and put it
   * on a whitelist. Full account details are sensitive, so it needs the same permission as the
   * unmasked whitelist and writes the same `SENSITIVE_VIEWED` audit event.
   */
  async senderDetails(txnId: string, actor: AuditActor): Promise<SenderDetails> {
    const d = await this.unmatchedDeposit(txnId);
    await withTx(this.db, (tx) =>
      this.audit.record(tx, {
        actor,
        eventType: 'SENSITIVE_VIEWED',
        objectTable: 'stp.deposit_transaction',
        objectId: txnId,
        detail: { what: 'sender account details of an unmatched deposit' },
      }),
    );
    return {
      kind: d.rail === 'FIAT' ? 'FIAT' : 'CRYPTO',
      currency: d.currency,
      accountName: d.sender_account_name,
      institutionCode: d.sender_institution_code,
      accountNumber: d.sender_account_number,
      address: d.sender_address,
      network: d.network,
      memoTag: d.memo_tag,
    };
  }

  /**
   * Puts an account on a customer's whitelist from a deposit that matched nobody.
   *
   * The values are what the operator confirmed, not what the server read: they were shown the
   * sender's details, could correct them, and chose to add them. All the server insists on is
   * that the deposit is waiting for exactly this and that the entry is of the deposit's kind.
   */
  async whitelistSender(
    txnId: string,
    entry: CreateWhitelistEntryDto,
    actor: AuditActor,
  ): Promise<{ readonly entryId: string } | { readonly requestId: string }> {
    const d = await this.unmatchedDeposit(txnId);
    const kind = d.rail === 'FIAT' ? 'FIAT_ACCOUNT' : 'CRYPTO_ADDRESS';
    if (entry.entryType !== kind) {
      throw new ApiError(
        422,
        'WRONG_ENTRY_KIND',
        `This is a ${d.rail === 'FIAT' ? 'bank' : 'crypto'} deposit; its whitelist entry must be too.`,
      );
    }
    const made = await this.whitelist.create(entry, actor);
    // Either the entry exists now, or it was asked for and a second person has to approve it.
    const first = made.applied ? made.values[0] : undefined;
    const requestId = made.applied ? undefined : made.requestIds[0];
    if (first) return { entryId: first.entryId };
    if (requestId) return { requestId };
    throw new ApiError(500, 'NOTHING_CREATED', 'The whitelist entry could not be made.');
  }

  private async unmatchedDeposit(txnId: string) {
    const d = await this.db
      .selectFrom('stp.deposit_transaction')
      .select([
        'status',
        'wc_reason',
        'rail',
        'currency',
        'sender_account_name',
        'sender_institution_code',
        'sender_account_number',
        'sender_address',
        'network',
        'memo_tag',
      ])
      .where('txn_id', '=', txnId)
      .executeTakeFirst();
    if (!d) throw new ApiError(404, 'DEPOSIT_NOT_FOUND', `No deposit with id ${txnId}.`);
    if (d.status !== 'WAITING_CONFIRM' || d.wc_reason !== 'NO_CUSTOMER_MATCH') {
      throw new ApiError(
        422,
        'NOT_AN_UNMATCHED_DEPOSIT',
        'Only a deposit waiting on "customer not matched" can have its sender added to a whitelist.',
      );
    }
    return d;
  }
}

/** A sender's account, in full. */
export interface SenderDetails {
  readonly kind: 'FIAT' | 'CRYPTO';
  readonly currency: string;
  readonly accountName: string | null;
  readonly institutionCode: string | null;
  readonly accountNumber: string | null;
  readonly address: string | null;
  readonly network: string | null;
  readonly memoTag: string | null;
}
