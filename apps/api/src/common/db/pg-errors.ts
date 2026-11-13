/**
 * Turns PostgreSQL errors into the API's single error shape.
 *
 * The guide, section 5.6: map database errors "in one place". This is that place. The reason
 * it matters here more than in most services is that a large part of this system's business
 * rules live in constraints and triggers, so a refused write is usually the schema answering
 * correctly, not a fault. Reported as 500 it would send an operator to support over their own
 * duplicate transaction ID.
 *
 * Section 9 governs what comes out: a stable UPPER_SNAKE `code`, a message safe to show, and
 * the original kept on `cause` for the log. Database messages are never shown — they carry
 * row ids, constraint names and sometimes the column value that clashed.
 */

/** The one error shape the API returns. `requestId` is added by the exception filter. */
export class ApiError extends Error {
  /**
   * Facts a client needs to act on the refusal, such as who holds a lock or the figures behind a
   * balance refusal. Returned as `details`; like the message, nothing here may be sensitive.
   */
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    options?: { cause?: unknown; details?: Readonly<Record<string, unknown>> },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiError';
    this.details = options?.details;
  }
}

/**
 * Unique constraints with a message of their own.
 *
 * Only the ones a client can actually hit are listed. An unmapped unique violation still
 * becomes a 409 — see `mapDbError` — so a new constraint degrades to a correct but generic
 * answer rather than a 500.
 */
const UNIQUE_CONFLICTS: Record<string, { code: string; message: string }> = {
  // The adaptor dedupe key: (source_address, event_id). A provider replaying a webhook is
  // expected, and the spec calls the outcome "Discarded".
  uq_raw_message_source_event: {
    code: 'DUPLICATE_RAW_MESSAGE',
    message: 'This message has already been received.',
  },
  // Both of these mean "this transaction ID is already entered". The second catches a repeat
  // typed in different letter case on the MANUAL channel.
  uq_txn_channel_provider_txn: {
    code: 'DUPLICATE_TRANSACTION_ID',
    message: 'This transaction ID was already entered.',
  },
  ux_txn_manual_txn_id_ci: {
    code: 'DUPLICATE_TRANSACTION_ID',
    message: 'This transaction ID was already entered.',
  },
  // A withdrawal's external transaction id, compared without regard to case.
  ux_withdrawal_external_id: {
    code: 'DUPLICATE_TRANSACTION_ID',
    message: 'This transaction ID was already entered.',
  },
  // One open error per raw message (ux_adaptor_error_open).
  ux_adaptor_error_open: {
    code: 'ADAPTOR_ERROR_ALREADY_OPEN',
    message: 'This message already has an unresolved error.',
  },
  /**
   * One ACTIVE whitelist entry per customer, account and asset (`ux_whitelist_fiat_active`, and
   * `ux_whitelist_crypto_active` for an address). The same account for another asset is a
   * different entry; another customer using it is allowed, with a confirmation and a reason.
   */
  ux_whitelist_fiat_active: {
    code: 'DUPLICATE_WHITELIST_ENTRY',
    message: 'This customer already has an active entry for this account and asset.',
  },
  ux_whitelist_crypto_active: {
    code: 'DUPLICATE_WHITELIST_ENTRY',
    message: 'This customer already has an active entry for this account and asset.',
  },
  // Two Zai credentials with the same name, compared without regard to case.
  ux_zai_credential_name: {
    code: 'DUPLICATE_ZAI_CREDENTIAL_NAME',
    message: 'A Zai credential with this name already exists. Use another name.',
  },
  // One customer per RooRooEx account (provider, customer organisation, legal entity): two would
  // both be credited to it.
  ux_customer_ledger: {
    code: 'DUPLICATE_LEDGER',
    message:
      'Another customer already uses this RooRooEx account (provider, organisation and legal entity).',
  },
};

/** Raised by `trg_customer_ledger_frozen`: a customer's account changing after deposits matched it. */
const LEDGER_IN_USE = new Set(['customer_ledger_in_use']);

interface PgLike {
  readonly code: string;
  readonly constraint?: string;
  readonly message: string;
}

/** `pg` error codes are five characters of digits and upper-case letters. */
function asPgError(e: unknown): PgLike | null {
  if (!(e instanceof Error)) return null;
  const code = (e as { code?: unknown }).code;
  if (typeof code !== 'string' || !/^[0-9A-Z]{5}$/.test(code)) return null;
  const constraint = (e as { constraint?: unknown }).constraint;
  return { code, message: e.message, ...(typeof constraint === 'string' ? { constraint } : {}) };
}

/**
 * Maps a database error, or returns null when it is not one.
 *
 * Null means "rethrow": a TypeError from our own code must not be dressed up as a business
 * rule the operator can fix.
 */
export function mapDbError(e: unknown): ApiError | null {
  const pg = asPgError(e);
  if (!pg) return null;
  const cause = { cause: e };

  switch (pg.code) {
    case '23505': {
      // unique_violation
      const known = pg.constraint ? UNIQUE_CONFLICTS[pg.constraint] : undefined;
      if (known) return new ApiError(409, known.code, known.message, cause);
      /**
       * `stp.check_manual_crypto_hash` raises with ERRCODE unique_violation but no constraint
       * name, because it is a trigger and not an index — so the only thing distinguishing it
       * is its message. Matching on text is fragile, which is why there is an integration test
       * covering exactly this: if the trigger's wording changes, that test goes red instead of
       * the mapping silently degrading to a generic conflict.
       */
      if (/hash .* already exists/i.test(pg.message)) {
        return new ApiError(
          409,
          'DUPLICATE_TX_HASH',
          'A deposit for this transaction hash was already entered.',
          cause,
        );
      }
      return new ApiError(409, 'CONFLICT', 'This record already exists.', cause);
    }
    case '23514': // check_violation — includes triggers that raise with this code, such as
    case '23502': // not_null_violation      raw.raw_message_frozen
      return new ApiError(
        422,
        'BUSINESS_RULE_REFUSED',
        'The database refused this change because it breaks a rule.',
        cause,
      );
    case '23503': // foreign_key_violation
      /**
       * Changing a customer's RooRooEx account after a deposit was matched to it
       * (`trg_customer_ledger_frozen`): money matched to one account must not silently follow a
       * correction to another.
       */
      if (pg.constraint && LEDGER_IN_USE.has(pg.constraint)) {
        return new ApiError(
          409,
          'LEDGER_IN_USE',
          "Deposits are already matched to this customer's ledger, so it cannot change.",
          cause,
        );
      }
      return new ApiError(
        422,
        'REFERENCE_NOT_FOUND',
        'This change refers to a record that does not exist.',
        cause,
      );
    case '42501': // insufficient_privilege — raw.check_manual_entry raises with this code
      return new ApiError(
        403,
        'PERMISSION_DENIED',
        'You do not have permission to do this.',
        cause,
      );
    case '40001': // serialization_failure
    case '40P01': // deadlock_detected
      return new ApiError(
        409,
        'CONCURRENT_CHANGE',
        'Another change happened at the same time. Please try again.',
        cause,
      );
    case 'P0001': // raise_exception: most of this schema's triggers
      return new ApiError(
        422,
        'BUSINESS_RULE_REFUSED',
        'The database refused this change because it breaks a rule.',
        cause,
      );
    default:
      // A database error with no mapping is a fault, not a business answer. Returning null
      // sends it to the filter's 500 path with its stack, which is where an unexpected
      // database error belongs.
      return null;
  }
}
