import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import { DATABASE, type Database } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { readPolicy, type ReviewSubject } from '../risk-core/risk-review.repository';
import { RiskActionsService } from './risk-actions.service';
import type {
  RiskCompletionResponse,
  RiskPolicyResponse,
  RiskReviewResponse,
  RiskSubjectResponse,
  UpdateRiskPolicyDto,
} from './risk-review.dto';

/** What the console reads: an item's risk reviews, and the risk settings. */
@Injectable()
export class RiskQueryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly actions: RiskActionsService,
  ) {}

  async subject(subject: ReviewSubject): Promise<RiskSubjectResponse> {
    const exists =
      subject.kind === 'DEPOSIT'
        ? await sql<{
            n: string;
          }>`select count(*) as n from stp.deposit_transaction where txn_id = ${subject.txnId}::uuid`.execute(
            this.db,
          )
        : await sql<{
            n: string;
          }>`select count(*) as n from stp.withdrawal_transaction where withdrawal_id = ${subject.withdrawalId}::uuid`.execute(
            this.db,
          );
    if (Number(exists.rows[0]?.n) === 0) {
      throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'No such deposit or withdrawal.');
    }
    const match =
      subject.kind === 'DEPOSIT'
        ? sql`deposit_txn_id = ${subject.txnId}::uuid`
        : sql`withdrawal_id = ${subject.withdrawalId}::uuid`;
    const reviews = await sql<{
      review_id: string;
      request_no: string;
      status: RiskReviewResponse['status'];
      decision_source: RiskReviewResponse['decisionSource'];
      decided_at: Date | null;
      vendor_ref: string | null;
      decision_reason: string | null;
      previous_review_id: string | null;
      approval_request_id: string | null;
      created_at: Date;
      expires_at: Date;
    }>`select review_id, request_no, status, decision_source, decided_at, vendor_ref, decision_reason,
              previous_review_id, approval_request_id, created_at, expires_at
         from risk.risk_review where ${match} order by created_at desc, review_id desc`.execute(
      this.db,
    );
    const policy = await readPolicy(this.db);
    const report = await sql<{
      report_id: string;
      confirm_source: string;
      rooroo_transaction_id: string | null;
      completed_at: Date;
      ack_state: RiskCompletionResponse['ackState'];
      acked_at: Date | null;
      ack_note: string | null;
      overdue: boolean;
    }>`select report_id, confirm_source, rooroo_transaction_id, completed_at, ack_state, acked_at, ack_note,
              (ack_state = 'PENDING'
               and created_at + make_interval(mins => ${policy.completionAckOverdueMinutes}) < now()) as overdue
         from risk.completion_report where ${match}`.execute(this.db);
    const r = report.rows[0];
    return {
      reviews: reviews.rows.map((v) => ({
        reviewId: v.review_id,
        requestNo: v.request_no,
        status: v.status,
        decisionSource: v.decision_source,
        decidedAt: v.decided_at?.toISOString() ?? null,
        vendorRef: v.vendor_ref,
        reason: v.decision_reason,
        previousReviewId: v.previous_review_id,
        approvalRequestId: v.approval_request_id,
        createdAt: v.created_at.toISOString(),
        expiresAt: v.expires_at.toISOString(),
      })),
      completion: r
        ? {
            reportId: r.report_id,
            confirmSource: r.confirm_source,
            rooRooTransactionId: r.rooroo_transaction_id,
            completedAt: r.completed_at.toISOString(),
            ackState: r.ack_state,
            ackedAt: r.acked_at?.toISOString() ?? null,
            ackNote: r.ack_note,
            overdue: r.overdue,
          }
        : null,
      actions: await this.actions.availableActions(subject),
    };
  }

  async policy(): Promise<RiskPolicyResponse> {
    const p = await readPolicy(this.db);
    const { rows } = await sql<{
      updated_at: Date;
    }>`select updated_at from risk.risk_policy where policy_id = 1`.execute(this.db);
    const row = rows[0];
    if (!row) throw new Error('risk.risk_policy has no row; the migration seeds it');
    return {
      enabled: p.enabled,
      timeoutMinutesDeposit: p.timeoutMinutesDeposit,
      timeoutMinutesWithdrawal: p.timeoutMinutesWithdrawal,
      reReviewEnabled: p.reReviewEnabled,
      overrideMinTimeouts: p.overrideMinTimeouts,
      completionAckOverdueMinutes: p.completionAckOverdueMinutes,
      updatedAt: row.updated_at.toISOString(),
    };
  }

  /** Changes the settings and records what they were and are, in the same transaction. */
  async updatePolicy(patch: UpdateRiskPolicyDto, actor: AuditActor): Promise<RiskPolicyResponse> {
    const userId = actor.userId;
    if (!userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    const keys = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (keys.length === 0)
      throw new ApiError(400, 'NOTHING_TO_CHANGE', 'Send at least one setting to change.');
    await withTx(this.db, async (tx) => {
      const before = await readPolicy(tx);
      await sql`
        update risk.risk_policy set
          enabled = coalesce(${patch.enabled ?? null}::boolean, enabled),
          timeout_minutes_deposit = coalesce(${patch.timeoutMinutesDeposit ?? null}::smallint, timeout_minutes_deposit),
          timeout_minutes_withdrawal = coalesce(${patch.timeoutMinutesWithdrawal ?? null}::smallint, timeout_minutes_withdrawal),
          re_review_enabled = coalesce(${patch.reReviewEnabled ?? null}::boolean, re_review_enabled),
          override_min_timeouts = coalesce(${patch.overrideMinTimeouts ?? null}::smallint, override_min_timeouts),
          completion_ack_overdue_minutes = coalesce(${patch.completionAckOverdueMinutes ?? null}::integer, completion_ack_overdue_minutes),
          updated_at = now(), updated_by = ${userId}::uuid
        where policy_id = 1`.execute(tx);
      const after = await readPolicy(tx);
      await this.audit.record(tx, {
        actor,
        eventType: 'RISK_POLICY_CHANGED',
        objectTable: 'risk.risk_policy',
        objectId: '1',
        before,
        after,
      });
    });
    return this.policy();
  }
}
