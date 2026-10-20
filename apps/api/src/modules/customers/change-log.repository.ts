import type { Tx } from '../../common/db/db';

/**
 * Writes the `customer.change_log` row that `customer.require_change_log` demands.
 *
 * That trigger is deferred and checks for a row with `changed_at = now()` — the transaction's
 * timestamp — naming the same customer and, for a whitelist change, the same entry. So this
 * must run in the same transaction as the change, and the `changed_at` default is what makes
 * it match; passing a time here would break it.
 *
 * Shared by customers and whitelist because both tables carry the same trigger. It is the only
 * place that writes this table.
 */
export async function writeChangeLog(
  tx: Tx,
  input: {
    readonly customerId: string;
    /** The whitelist entry, or null for a change to the customer itself. */
    readonly entryId?: string | null;
    readonly operation: 'CREATE' | 'UPDATE' | 'DISABLE' | 'ENABLE';
    readonly operatorId: string;
    readonly before?: unknown;
    readonly after: unknown;
    /**
     * The request that was approved in this transaction, and the person who approved it. Set when
     * the action is dual approval: `customer.check_change_log_request` refuses a change without
     * it, and `ck_change_log_approval` wants both and an approver who is not the operator.
     * A DISABLE never cites one: it is immediate whatever the setting.
     */
    readonly approval?: { readonly requestId: string; readonly approvedBy: string } | undefined;
  },
): Promise<void> {
  await tx
    .insertInto('customer.change_log')
    .values({
      customer_id: input.customerId,
      entry_id: input.entryId ?? null,
      operation: input.operation,
      operator_id: input.operatorId,
      approval_request_id:
        input.operation === 'DISABLE' ? null : (input.approval?.requestId ?? null),
      approved_by: input.operation === 'DISABLE' ? null : (input.approval?.approvedBy ?? null),
      /**
       * Not masked, unlike the audit event.
       *
       * This table is the customer book's own history: an operator asking "what did this
       * whitelist entry say last week" needs the account number, and this row is reachable
       * only through `CUSTOMER_VIEW_FULL`. `audit.event_log` is the opposite — it is exported
       * and widely readable, so account numbers are masked there.
       */
      before_data: input.before === undefined ? null : JSON.stringify(input.before),
      after_data: JSON.stringify(input.after),
    })
    .execute();
}
