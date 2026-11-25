import { sql, type RawBuilder } from 'kysely';

/** What a list can be filtered by about the risk review. */
export const RISK_STATES = ['WAITING', 'REJECTED', 'TIMEOUT', 'ACK_DISCREPANCY'] as const;
export type RiskState = (typeof RISK_STATES)[number];

/**
 * A condition for a deposit or withdrawal list: the item's risk review is waiting for the risk party
 * (`WAITING`), was rejected or timed out (what the newest review that is not superseded says), or
 * the risk party answered its completion report with a discrepancy.
 *
 * `id` is the column holding the item's id in the caller's query, as `sql.ref('d.txn_id')`.
 */
export function riskStateCondition(
  kind: 'DEPOSIT' | 'WITHDRAWAL',
  id: RawBuilder<unknown>,
  state: RiskState,
): RawBuilder<boolean> {
  const subject = (alias: string) =>
    kind === 'DEPOSIT' ? sql.raw(`${alias}.deposit_txn_id`) : sql.raw(`${alias}.withdrawal_id`);
  if (state === 'ACK_DISCREPANCY') {
    return sql<boolean>`exists (select 1 from risk.completion_report c
                                 where ${subject('c')} = ${id} and c.ack_state = 'DISCREPANCY')`;
  }
  const wanted = state === 'WAITING' ? 'SENT' : state;
  return sql<boolean>`(select r.status from risk.risk_review r
                        where ${subject('r')} = ${id} and r.status <> 'SUPERSEDED'
                        order by r.created_at desc, r.review_id desc limit 1) = ${wanted}`;
}
