import { Injectable } from '@nestjs/common';
import type { ApprovalRequestRow } from '../iam/approvals/approval-types';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import { CustomersService } from './customers.service';
import { WhitelistService } from './whitelist.service';

/** The proposal of a request, as the columns it names. */
const columns = (request: ApprovalRequestRow): Record<string, string | null | undefined> =>
  request.proposed_data as Record<string, string | null | undefined>;

const text = (v: string | null | undefined): string | undefined => v ?? undefined;

/**
 * What approving a customer or whitelist request does: the same change the console would have made
 * at once under LOG_ONLY, made by the approver's transaction and written in the maker's name.
 *
 * `request.requested_by` is the actor of the row (`created_by` / `updated_by`, and the change-log
 * operator) because the schema requires it: `customer.require_change_approval` refuses an
 * approved change whose `updated_by` is not the maker of the request. The approver is the actor of
 * the audit event, which cites the request.
 */
@Injectable()
export class BusinessApprovalHandlers {
  constructor(
    approvals: ApprovalsService,
    private readonly customers: CustomersService,
    private readonly whitelist: WhitelistService,
  ) {
    approvals.register({
      type: 'CUSTOMER_CREATE',
      apply: async (tx, request, actor) => {
        const p = columns(request);
        const created = await customers.applyCreate(
          tx,
          {
            customerId: p['customer_id'] as string,
            name: p['customer_name'] as string,
            ledger: {
              provider: p['ledger_provider'] as string,
              cptyOrg: p['ledger_cpty_org'] as string,
              cptyAccount: p['ledger_cpty_account'] as string,
            },
            note: p['note'] ?? null,
          },
          request.requested_by,
          actor,
          request.request_id,
        );
        return { customerId: created.customer_id };
      },
    });

    approvals.register({
      type: 'CUSTOMER_UPDATE',
      apply: async (tx, request, actor) => {
        const p = columns(request);
        const after = await customers.applyUpdate(
          tx,
          request.customer_id as string,
          {
            ...(p['customer_name'] !== undefined
              ? { name: text(p['customer_name']) as string }
              : {}),
            ...(p['note'] !== undefined ? { note: text(p['note']) as string } : {}),
            ...(p['status'] !== undefined
              ? { status: p['status'] as 'ACTIVE' | 'SUSPENDED' | 'CLOSED' }
              : {}),
            ...(p['ledger_provider'] !== undefined
              ? {
                  ledgerProvider: p['ledger_provider'] as string,
                  ledgerCptyOrg: p['ledger_cpty_org'] as string,
                  ledgerCptyAccount: p['ledger_cpty_account'] as string,
                }
              : {}),
          },
          request.requested_by,
          actor,
          request.request_id,
        );
        return { customerId: after.customer_id };
      },
    });

    approvals.register({
      type: 'WHITELIST_CREATE',
      apply: async (tx, request, actor) => {
        const p = columns(request);
        const fiat = p['entry_type'] === 'FIAT_ACCOUNT';
        const created = await whitelist.applyCreate(
          tx,
          p['entry_id'] as string,
          {
            customerId: p['customer_id'] as string,
            entryType: p['entry_type'] as 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS',
            label: p['label'] as string,
            currency: p['currency'] as string,
            ...(p['shared_account_reason']
              ? { sharedAccountReason: p['shared_account_reason'] }
              : {}),
            ...(p['note'] ? { note: p['note'] } : {}),
            ...(fiat
              ? {
                  ...(p['account_name'] ? { accountName: p['account_name'] } : {}),
                  institutionCode: p['institution_code'] as string,
                  accountNumber: p['account_number'] as string,
                }
              : {
                  address: p['address'] as string,
                  network: p['network'] as string,
                  ...(p['memo_tag'] ? { memoTag: p['memo_tag'] } : {}),
                }),
          },
          request.requested_by,
          actor,
          request.request_id,
        );
        return { entryId: created.entry_id };
      },
    });

    approvals.register({
      type: 'WHITELIST_UPDATE',
      apply: async (tx, request, actor) => {
        const p = columns(request);
        const after = await whitelist.applyUpdate(
          tx,
          request.entry_id as string,
          {
            ...(p['label'] !== undefined ? { label: text(p['label']) as string } : {}),
            ...(p['note'] !== undefined ? { note: text(p['note']) as string } : {}),
            ...(p['status'] !== undefined ? { status: p['status'] as 'ACTIVE' | 'DISABLED' } : {}),
            ...(p['shared_account_reason']
              ? { sharedAccountReason: p['shared_account_reason'] as string }
              : {}),
          },
          request.requested_by,
          actor,
          request.request_id,
        );
        return { entryId: after.entry_id };
      },
    });
  }
}
