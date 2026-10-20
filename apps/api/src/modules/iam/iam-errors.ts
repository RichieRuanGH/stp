import { ApiError, mapDbError } from '../../common/db/pg-errors';

/**
 * Turns a database refusal into the API's answer, for the IAM tables.
 *
 * The generic mapping says only "the database refused this change because it breaks a rule". For
 * the identity tables that is not enough: their triggers raise sentences written for a person
 * ("at least two active Admins must remain", "user … may not decide …"), and the operator needs
 * exactly that to know what to do. So a rule the database raised is passed on in its own words;
 * everything else goes through the common mapping, and anything unmapped is rethrown.
 */
const UNIQUE: Record<string, { code: string; message: string }> = {
  uq_user_username: { code: 'DUPLICATE_USERNAME', message: 'That username is already taken.' },
  ux_user_email: { code: 'DUPLICATE_USERNAME', message: 'A user with that email already exists.' },
  ux_request_pending_user: {
    code: 'REQUEST_ALREADY_PENDING',
    message: 'The same request is already waiting for approval.',
  },
  ux_request_pending_customer: {
    code: 'REQUEST_ALREADY_PENDING',
    message: 'A change to this customer is already waiting for approval.',
  },
  ux_request_pending_entry: {
    code: 'REQUEST_ALREADY_PENDING',
    message: 'A change to this whitelist entry is already waiting for approval.',
  },
  ux_request_pending_txn: {
    code: 'REQUEST_ALREADY_PENDING',
    message: 'This deposit already has a request waiting for approval.',
  },
  uq_role_code: { code: 'DUPLICATE_ROLE', message: 'A role with that code already exists.' },
};

export function iamError(e: unknown): ApiError | null {
  if (e instanceof ApiError) return e;
  const pg = e as { code?: string; constraint?: string; message?: string };
  if (pg && typeof pg.code === 'string') {
    if (pg.code === '23505' && pg.constraint && UNIQUE[pg.constraint]) {
      const known = UNIQUE[pg.constraint] as { code: string; message: string };
      return new ApiError(409, known.code, known.message, { cause: e });
    }
    if ((pg.code === 'P0001' || pg.code === '23514') && pg.message) {
      return new ApiError(422, 'BUSINESS_RULE_REFUSED', pg.message, { cause: e });
    }
  }
  return mapDbError(e);
}

/** Runs `work`, translating database refusals; anything else is rethrown untouched. */
export async function guardIam<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw iamError(e) ?? e;
  }
}
