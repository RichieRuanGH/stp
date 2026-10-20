import { Inject, Injectable } from '@nestjs/common';
import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import type { AuditActor } from '../../common/audit/audit.service';
import type { Database, Tx } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { CustomerCleanupService } from '../customers/customer-cleanup.service';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import type { ApprovalRequestRow } from '../iam/approvals/approval-types';
import { findWhitelistEntry } from '../customers/whitelist.repository';
import { IntakeService, operatorMessageOf, RawMessageService, type IntakeResult } from '../raw';
import { DepositProcessor } from '../stp/deposit-processor';
import { uuidv7 } from 'uuidv7';
import { toDepositResponse, type DepositResponse } from './deposit-response';
import { findDepositById } from './deposits.repository';
import type { ManualDepositDto } from './manual-deposit.dto';

/** The entry was stored, or — when manual entries need a second person — only asked for. */
export type ManualEntryOutcome =
  | ({ readonly applied: true } & ManualEntryResult)
  | { readonly applied: false; readonly requestId: string };

export interface ManualEntryResult {
  readonly deposit: DepositResponse;
  readonly rawMessageId: string;
  /** False when this request repeated one already handled under the same idempotency key. */
  readonly created: boolean;
}

/**
 * An operator entering a deposit by hand.
 *
 * Thin on purpose: the raw module's `IntakeService` already does the work — store the original,
 * convert it, write the deposit, its sender keys, its first history row and two audit events,
 * all in one transaction. What is added here is the three things that belong to this entry
 * point rather than to intake: the channel is fixed, the operator comes from the session, and
 * the outcome becomes an HTTP answer.
 */
@Injectable()
export class ManualEntryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly intake: IntakeService,
    private readonly rawMessages: RawMessageService,
    private readonly processor: DepositProcessor,
    private readonly approvals: ApprovalsService,
    private readonly cleanup: CustomerCleanupService,
  ) {}

  async enter(
    body: ManualDepositDto,
    actor: AuditActor,
    idempotencyKey?: string,
  ): Promise<ManualEntryOutcome> {
    if (!actor.userId) {
      throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    }

    // Before anything is read or stored: a whitelist entry of a customer who is gone is switched
    // off, so it cannot be picked as the sender of this deposit.
    await this.cleanup.sweepEntries(actor.requestId);

    // The reason is for the approver and is not part of the entry: it never reaches the stored
    // original or the comparison of a repeated request.
    const { reason, ...entry } = body;

    // The sender's account, filled from the whitelist entry that was chosen (if one was).
    const input = await this.withSenderFromWhitelist(entry as ManualDepositDto);

    /**
     * When manual entries need a second person the entry is only ASKED for here. It is checked
     * first, as storing would check it, so the approver is not handed something that can only
     * fail; and nothing is stored until they approve (`approveEntry`).
     */
    if (await this.approvals.isRequired('MANUAL_ENTRY')) {
      const text = reason?.trim();
      if (!text) {
        throw new ApiError(
          400,
          'REASON_REQUIRED',
          'This entry needs a second person to approve it, and a reason for them to read.',
        );
      }
      const checked = this.intake.check(MANUAL_CHANNEL, input, new Date());
      if (!checked.ok) throw notUnderstood(checked.message);
      const requestId = await this.approvals.submitNow(
        { ...actor, userId: actor.userId },
        {
          type: 'MANUAL_ENTRY',
          reason: text,
          proposed: {
            // Told apart from a withdrawal entered by hand, when there is one.
            kind: 'DEPOSIT',
            // The key the entry will be stored under: a repeat of this request is the same entry.
            event_id: idempotencyKey ?? uuidv7(),
            // What the approver reads: the entry as it will be stored.
            payload: { ...input },
          },
        },
      );
      return { applied: false, requestId };
    }

    const result = await withTx(this.db, (tx) =>
      this.store(tx, input, actor.userId as string, actor, idempotencyKey),
    );

    if (result.outcome === 'DUPLICATE') {
      return { applied: true, ...(await this.replay(input, result.rawMessageId)) };
    }
    const stored = this.storedOf(result);
    // Matched and credited now, not at the next five-minute tick: the operator is looking at it.
    // After the commit, and not waited for — see `DepositProcessor`.
    this.processor.kick(stored.txnId);

    return {
      applied: true,
      deposit: await this.depositOf(stored.txnId),
      rawMessageId: stored.rawMessageId,
      created: true,
    };
  }

  /**
   * What approving a manual entry does: stores it, in the approver's transaction, as the maker's
   * entry. The maker is the person recorded as having entered it (`entered_by`, the first history
   * row, the audit event); the approver is on the approval's own audit event.
   */
  async approveEntry(
    tx: Tx,
    request: ApprovalRequestRow,
  ): Promise<{ readonly txnId: string; readonly rawMessageId: string }> {
    const proposed = request.proposed_data as {
      readonly kind?: string;
      readonly event_id?: string;
      readonly payload?: ManualDepositDto;
    };
    if (proposed.kind !== 'DEPOSIT' || !proposed.event_id || !proposed.payload) {
      throw new ApiError(
        422,
        'REQUEST_NOT_SUPPORTED',
        'This manual entry request is not a deposit this version can store.',
      );
    }
    const maker = { userId: request.requested_by, requestId: `approval-${request.request_id}` };
    const result = await this.store(
      tx,
      proposed.payload,
      request.requested_by,
      maker,
      proposed.event_id,
    );
    return this.storedOf(result);
  }

  /** Work for after the approval has committed: process the deposit it created. */
  kick(txnId: string): void {
    this.processor.kick(txnId);
  }

  private store(
    tx: Tx,
    input: ManualDepositDto,
    enteredBy: string,
    actor: AuditActor,
    idempotencyKey: string | undefined,
  ) {
    return this.intake.receive(
      tx,
      {
        // Fixed, never taken from the body: a request that could name its own channel could
        // make a typed deposit look like one a provider pushed.
        channelCode: MANUAL_CHANNEL,
        sourceAddress: CONSOLE_SOURCE,
        /**
         * The idempotency key becomes the raw message's event id, which is half of
         * `uq_raw_message_source_event`. That is the whole implementation of the guide's
         * "a double-click returns the first response instead of a 409" — the dedupe the raw
         * layer already has, pointed at the request instead of at a provider's event.
         *
         * Absent, the raw layer generates a UUIDv7 and every request is its own event.
         */
        ...(idempotencyKey ? { eventId: idempotencyKey } : {}),
        // The moment the request landed, not when the transaction opened.
        receivedAt: new Date(),
        // Byte for byte what was submitted, which is the evidence in a dispute.
        payloadText: JSON.stringify(input, null, 2),
        payload: input,
        // The operator who made the entry. Never a value from the body: `ck_raw_entered_by_human`
        // and `raw.check_manual_entry` both hang off this being the real person.
        enteredBy,
      },
      actor,
    );
  }

  /** The stored deposit of a result, or the error the operator is told. */
  private storedOf(result: IntakeResult): { txnId: string; rawMessageId: string } {
    /**
     * The message is stored and the reason recorded; what is left is to tell the operator.
     * 422 rather than 400: the request was well formed and the system understood it well enough
     * to keep it — what failed is the content, which is theirs to correct.
     */
    if (result.outcome === 'PARSE_FAILED') throw notUnderstood(result.errorMessage);

    // The manual adaptor never returns this — an operator only ever enters a completed deposit.
    // Handled rather than assumed away, so a future adaptor change cannot make this path
    // silently return a deposit that does not exist.
    if (result.outcome !== 'CONVERTED') throw notADeposit();
    return { txnId: result.txnId, rawMessageId: result.rawMessageId };
  }

  /**
   * Turns `whitelistEntryId` into the sender's account fields.
   *
   * The console only ever sees a whitelist entry's account masked, so the full account number is
   * filled in here, from the database. What is stored is the request as it was acted on — the
   * entry id AND the account it stood for — which is the evidence in a dispute, and what a repeat
   * of the same request is compared against.
   */
  private async withSenderFromWhitelist(input: ManualDepositDto): Promise<ManualDepositDto> {
    if (!input.whitelistEntryId) return input;

    const typed = [
      input.senderInstitutionCode,
      input.senderAccountNumber,
      input.senderAddress,
      input.memoTag,
    ].filter((v) => v !== undefined && v !== null);
    if (typed.length > 0) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        'Give either whitelistEntryId or the sender account fields, not both.',
      );
    }

    const entry = await findWhitelistEntry(this.db, input.whitelistEntryId);
    if (!entry) {
      throw new ApiError(
        422,
        'WHITELIST_ENTRY_NOT_FOUND',
        `No whitelist entry with id ${input.whitelistEntryId}.`,
      );
    }
    if (entry.status !== 'ACTIVE') {
      throw new ApiError(
        422,
        'WHITELIST_ENTRY_NOT_USABLE',
        'That whitelist entry is disabled, so it identifies no customer. Choose an active one.',
      );
    }
    const wanted = input.rail === 'FIAT' ? 'FIAT_ACCOUNT' : 'CRYPTO_ADDRESS';
    if (entry.entry_type !== wanted) {
      throw new ApiError(
        422,
        'WHITELIST_ENTRY_WRONG_KIND',
        `A ${input.rail === 'FIAT' ? 'fiat' : 'crypto'} deposit needs a ${
          input.rail === 'FIAT' ? 'bank account' : 'crypto address'
        } entry.`,
      );
    }

    return input.rail === 'FIAT'
      ? {
          ...input,
          ...(entry.institution_code ? { senderInstitutionCode: entry.institution_code } : {}),
          ...(entry.account_number ? { senderAccountNumber: entry.account_number } : {}),
          ...(input.senderAccountName || !entry.account_name
            ? {}
            : { senderAccountName: entry.account_name }),
        }
      : {
          ...input,
          ...(entry.network ? { network: entry.network } : {}),
          ...(entry.address ? { senderAddress: entry.address } : {}),
          ...(entry.memo_tag ? { memoTag: entry.memo_tag } : {}),
        };
  }

  /**
   * Answers a request repeated under its idempotency key the way the first one was answered.
   *
   * The key identifies a REQUEST, so a repeat is only a repeat if it says the same thing. Taken
   * on trust, a key reused for corrected contents would be answered with the old deposit — and
   * the operator told their correction was saved.
   *
   * The first attempt may also have been refused. A replay must refuse it again, with the same
   * reason: the person retrying never saw the first answer, which is why they are retrying.
   */
  private async replay(input: ManualDepositDto, rawMessageId: string): Promise<ManualEntryResult> {
    if (!(await this.rawMessages.payloadMatches(this.db, rawMessageId, input))) {
      throw new ApiError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This idempotency key was already used for an entry with different contents. ' +
          'Send the new entry under a new key.',
      );
    }

    const trace = await this.rawMessages.trace(this.db, rawMessageId);
    if (trace?.adaptorResult === 'PARSE_FAILED') {
      // `openError` is null once someone has resolved the error; the entry is still refused.
      throw notUnderstood(trace.openError ?? 'This entry was not recorded as a deposit.');
    }
    if (!trace?.txnId) throw notADeposit();

    return { deposit: await this.depositOf(trace.txnId), rawMessageId, created: false };
  }

  private async depositOf(txnId: string): Promise<DepositResponse> {
    const deposit = await findDepositById(this.db, txnId);
    if (!deposit) {
      // A stored, converted message always has exactly one deposit —
      // `trg_raw_converted_has_deposit` makes the alternative impossible to write. Reaching
      // here means that rule is gone, which is worth saying rather than returning nothing.
      throw new ApiError(
        500,
        'DEPOSIT_MISSING_AFTER_WRITE',
        'The deposit was stored but could not be read back.',
      );
    }
    return toDepositResponse(deposit);
  }
}

/**
 * The recorded reason, in a form a person may see.
 *
 * The adaptor's wording and our own database functions' wording pass through: they name the
 * field and what is wrong with it, which is what the operator needs. A constraint's wording
 * does not — see `rejection-message.ts`.
 */
function notUnderstood(recorded: string): ApiError {
  return new ApiError(422, 'DEPOSIT_NOT_UNDERSTOOD', operatorMessageOf(recorded));
}

function notADeposit(): ApiError {
  return new ApiError(422, 'DEPOSIT_NOT_A_DEPOSIT', 'This entry was not recorded as a deposit.');
}
