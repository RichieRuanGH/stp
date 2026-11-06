import { sql } from 'kysely';
import type { Queryable } from '../../common/db/db';
import { sumDecimals } from './withdrawal-amounts';

/**
 * What a customer's withdrawals have already claimed, by currency.
 *
 * Two sources, both of which will take money unless something stops them:
 *   - orders that are `PENDING`, `PROCESSING` or `NEEDS_REVIEW` (the last one stays until a person
 *     resolves it, because it may already have been debited);
 *   - withdrawal requests still waiting for a second person, which are not orders yet.
 * `DONE` is already in RooRooEx's balance and `FAILED` took nothing, so neither counts.
 *
 * Totals come back as plain decimal strings, trailing zeros trimmed.
 */
export async function reservedByCurrency(
  q: Queryable,
  customerId: string,
): Promise<Map<string, string>> {
  const r = await sql<{ currency: string; total: string }>`
    select currency, sum(amount)::text as total
      from (
        select currency, amount
          from stp.withdrawal_transaction
         where customer_id = ${customerId}::uuid
           and status in ('PENDING', 'PROCESSING', 'NEEDS_REVIEW')
        union all
        select proposed_data -> 'payload' ->> 'currency',
               (proposed_data -> 'payload' ->> 'amount')::numeric
          from iam.approval_request
         where request_type = 'WITHDRAWAL_ENTRY' and status = 'PENDING'
           and proposed_data -> 'payload' ->> 'customerId' = ${customerId}
           and proposed_data -> 'payload' ->> 'amount' ~ '^[0-9]+(\\.[0-9]+)?$'
      ) claimed
     group by currency`.execute(q);
  return new Map(r.rows.map((row) => [row.currency, sumDecimals([row.total])]));
}
