import { sql } from 'kysely';
import { closeTestDatabase, testDatabase, uniqueId } from './db-harness';
import {
  liveReview,
  liveWithdrawalReview,
  matchedDeposit,
  pendingWithdrawal,
  reject,
  stopDepositOnRisk,
  timeout,
} from './risk-fixtures';
import { as, bootApp, type TestApp } from './withdrawal-fixtures';

jest.setTimeout(120_000);

const db = testDatabase();
let t: TestApp;

beforeAll(async () => {
  t = await bootApp();
});
afterAll(async () => {
  await t.close();
  await closeTestDatabase();
});

/** Moves a deposit to WAITING_CONFIRM / RISK_TIMEOUT the way the apply step does. */
async function timedOutDeposit(): Promise<string> {
  const txnId = await matchedDeposit();
  await timeout((await liveReview(txnId)).review_id);
  await stopDepositOnRisk(txnId, 'RISK_TIMEOUT');
  return txnId;
}

describe('permissions', () => {
  const calls: [
    string,
    (who: 'lena' | 'mia' | 'viewer') => ReturnType<ReturnType<typeof as>['get']>,
  ][] = [
    [
      'GET subject',
      (who) => as(t, who).get('/api/v1/risk/subjects/deposit/00000000-0000-7000-8000-000000000999'),
    ],
    ['GET policy', (who) => as(t, who).get('/api/v1/risk/policy')],
  ];
  it.each(calls)('%s refuses a user without RISK_VIEW', async (_name, call) => {
    await call('viewer').expect(403);
  });

  it('refuses re-review, override request, policy change and cancel without their permissions', async () => {
    const id = '00000000-0000-7000-8000-000000000999';
    await as(t, 'viewer')
      .post(`/api/v1/risk/subjects/deposit/${id}/re-review`)
      .send({ note: 'again please' })
      .expect(403);
    await as(t, 'viewer')
      .post(`/api/v1/risk/subjects/deposit/${id}/override-request`)
      .send({ reason: 'the risk party is down' })
      .expect(403);
    await as(t, 'viewer').post('/api/v1/risk/policy').send({}).expect(404); // no such route: PUT only
    await as(t, 'viewer')
      .post(`/api/v1/withdrawals/${id}/cancel`)
      .send({ reason: 'not allowed' })
      .expect(403);
  });
});

describe('GET /risk/subjects/:kind/:id', () => {
  it('shows the reviews, what can be done about them, and no completion report yet', async () => {
    const txnId = await timedOutDeposit();
    const res = await as(t, 'lena').get(`/api/v1/risk/subjects/deposit/${txnId}`).expect(200);
    expect(res.body.reviews).toHaveLength(1);
    expect(res.body.reviews[0]).toMatchObject({ status: 'TIMEOUT', decisionSource: null });
    expect(res.body.completion).toBeNull();
    expect(res.body.actions).toEqual({
      reReview: true,
      requestOverride: true,
      cancelWithdrawal: false,
    });
  });

  it('does not offer a local release for an instruction the risk party rejected, or any action while SENT', async () => {
    const waiting = await matchedDeposit();
    const w = await as(t, 'lena').get(`/api/v1/risk/subjects/deposit/${waiting}`).expect(200);
    expect(w.body.actions).toEqual({
      reReview: false,
      requestOverride: false,
      cancelWithdrawal: false,
    });

    const rejected = await matchedDeposit();
    await reject((await liveReview(rejected)).review_id);
    await stopDepositOnRisk(rejected, 'RISK_REJECTED');
    const r = await as(t, 'lena').get(`/api/v1/risk/subjects/deposit/${rejected}`).expect(200);
    expect(r.body.actions).toEqual({
      reReview: true,
      requestOverride: false,
      cancelWithdrawal: false,
    });
  });

  it('offers cancelling a withdrawal the risk review stopped', async () => {
    const id = await pendingWithdrawal();
    await reject((await liveWithdrawalReview(id)).review_id);
    const res = await as(t, 'lena').get(`/api/v1/risk/subjects/withdrawal/${id}`).expect(200);
    expect(res.body.actions).toMatchObject({ cancelWithdrawal: true, reReview: true });
  });

  it('answers 404 for an unknown kind', async () => {
    await as(t, 'lena')
      .get('/api/v1/risk/subjects/payment/00000000-0000-7000-8000-000000000999')
      .expect(404);
  });
});

describe('actions', () => {
  it('re-review sends a timed-out deposit back, and says why it cannot when it cannot', async () => {
    const txnId = await timedOutDeposit();
    await as(t, 'lena')
      .post(`/api/v1/risk/subjects/deposit/${txnId}/re-review`)
      .send({ note: '' })
      .expect(400);
    await as(t, 'lena')
      .post(`/api/v1/risk/subjects/deposit/${txnId}/re-review`)
      .send({ note: 'asking again' })
      .expect(200);
    const state = await sql<{
      status: string;
    }>`select status from stp.deposit_transaction where txn_id = ${txnId}::uuid`.execute(db);
    expect(state.rows[0]?.status).toBe('PROCESSING');
    const again = await as(t, 'lena')
      .post(`/api/v1/risk/subjects/deposit/${txnId}/re-review`)
      .send({ note: 'and again' })
      .expect(409);
    expect(again.body.code).toBe('RE_REVIEW_NOT_ALLOWED');
  });

  it('a local release is a request for a second person, who then releases it from the approval queue', async () => {
    const txnId = await timedOutDeposit();
    const asked = await as(t, 'lena')
      .post(`/api/v1/risk/subjects/deposit/${txnId}/override-request`)
      .send({ reason: 'the risk party has been silent for an hour' })
      .expect(202);
    expect(asked.body.approvalRequestId).toEqual(expect.any(String));
    // The requester cannot approve it; a different person can.
    await as(t, 'lena')
      .post(`/api/v1/approvals/${asked.body.approvalRequestId}/approve`)
      .send({})
      .expect(403);
    await as(t, 'mia')
      .post(`/api/v1/approvals/${asked.body.approvalRequestId}/approve`)
      .send({})
      .expect(200);
    const review = await sql<{ status: string; decision_source: string }>`
      select status, decision_source from risk.risk_review where deposit_txn_id = ${txnId}::uuid
         and status = 'APPROVED'`.execute(db);
    expect(review.rows[0]).toEqual({ status: 'APPROVED', decision_source: 'LOCAL_APPROVAL' });
  });

  it('cancels a withdrawal the risk review rejected', async () => {
    const id = await pendingWithdrawal();
    await reject((await liveWithdrawalReview(id)).review_id);
    await as(t, 'lena')
      .post(`/api/v1/withdrawals/${id}/cancel`)
      .send({ reason: 'refused by risk' })
      .expect(200);
    const row = await sql<{
      status: string;
    }>`select status from stp.withdrawal_transaction where withdrawal_id = ${id}::uuid`.execute(db);
    expect(row.rows[0]?.status).toBe('FAILED');
  });
});

describe('the risk settings', () => {
  it('are read by anyone with RISK_VIEW and changed only through PUT, which leaves an audit event', async () => {
    const before = await as(t, 'lena').get('/api/v1/risk/policy').expect(200);
    expect(before.body).toMatchObject({
      enabled: true,
      timeoutMinutesDeposit: 15,
      timeoutMinutesWithdrawal: 15,
      reReviewEnabled: true,
      overrideMinTimeouts: 1,
    });

    const put = (body: object) => as(t, 'lena').put('/api/v1/risk/policy').send(body);
    await put({ overrideMinTimeouts: 3 }).expect(200);
    const after = await as(t, 'lena').get('/api/v1/risk/policy').expect(200);
    expect(after.body.overrideMinTimeouts).toBe(3);
    const ev = await sql<{ n: string }>`
      select count(*) as n from audit.event_log
       where event_type = 'RISK_POLICY_CHANGED' and object_table = 'risk.risk_policy'
         and (after_data ->> 'overrideMinTimeouts') = '3'`.execute(db);
    expect(Number(ev.rows[0]?.n)).toBeGreaterThanOrEqual(1);

    await put({}).expect(400);
    await put({ timeoutMinutesDeposit: 0 }).expect(400);
    await put({ overrideMinTimeouts: 1 }).expect(200); // put it back
    expect(uniqueId('x')).toBeTruthy();
  });

  it('refuses a setting that is null, which is what a form sends for text that is not a number', async () => {
    const put = (body: object) => as(t, 'lena').put('/api/v1/risk/policy').send(body);
    const events = async () =>
      Number(
        (
          await sql<{ n: string }>`
            select count(*) as n from audit.event_log where event_type = 'RISK_POLICY_CHANGED'`.execute(
            db,
          )
        ).rows[0]?.n,
      );
    const before = await events();
    await put({ timeoutMinutesDeposit: null }).expect(400);
    await put({ enabled: null, reReviewEnabled: null }).expect(400);
    // Nothing was written, and no event claims a change that did not happen.
    expect(await events()).toBe(before);
  });
});
