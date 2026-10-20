import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  uniqueBankAccount,
  uniqueEvmAddress,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { withTx } from '../../common/db/with-tx';
import { insertRawMessage, setAdaptorResult } from './raw-message.repository';
import { writeDeposit } from './deposit-writer.repository';
import type { UnifiedDepositMessage } from './unified-deposit-message';

const db = testDatabase();
const audit = new AuditService();

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

const fiatMessage = (txnId: string): UnifiedDepositMessage => ({
  rail: 'FIAT',
  providerTxnId: txnId,
  currency: 'AUD',
  amount: '250.50',
  feeAmount: null,
  providerStatus: 'COMPLETED',
  occurredAt: new Date('2026-10-07T01:02:03.000Z'),
  senderAccountName: 'Harbour Lane Capital',
  senderInstitutionCode: '062-000',
  senderAccountNumber: '1048 2231',
  reference: 'INV-88',
  receivingAccount: 'OUR-AUD-1',
  senderAddress: null,
  network: null,
  txHash: null,
  memoTag: null,
  receivingAddress: null,
  note: null,
});

const cryptoMessage = (txnId: string): UnifiedDepositMessage => ({
  ...fiatMessage(txnId),
  rail: 'CRYPTO',
  currency: 'USDT_ERC20',
  senderAccountName: null,
  senderInstitutionCode: null,
  senderAccountNumber: null,
  receivingAccount: null,
  senderAddress: uniqueEvmAddress(),
  network: 'ETHEREUM',
  txHash: `0x${txnId.replaceAll('-', '')}`,
  memoTag: null,
  receivingAddress: null,
});

/** Stores a raw message so the deposit has something to point at, and returns its id. */
async function rawMessageFor(tx: Parameters<typeof insertRawMessage>[0], label: string) {
  const eventId = uniqueId(label);
  const message = await insertRawMessage(tx, {
    channelCode: MANUAL_CHANNEL,
    sourceAddress: CONSOLE_SOURCE,
    eventId,
    payloadText: '{}',
    payload: {},
    enteredBy: DEV_OPERATOR_ID,
  });
  if (!message) throw new Error('raw message was not stored');
  await audit.record(tx, {
    actor: { userId: DEV_OPERATOR_ID, requestId: eventId },
    eventType: 'DEPOSIT_MANUAL_ENTERED',
    objectTable: 'raw.raw_message',
    objectId: message.rawMessageId,
  });
  return message.rawMessageId;
}

/**
 * Stores a message, writes the deposit, and marks the message CONVERTED — in that order and in
 * one transaction, because `trg_raw_converted_has_deposit` and `trg_txn_raw_message_converted`
 * check at COMMIT that a deposit exists if and only if its message says so. A test that wrote
 * only the deposit would be building the inconsistent state those triggers exist to prevent.
 */
async function storeAndWrite(label: string, message: UnifiedDepositMessage): Promise<string> {
  return withTx(db, async (tx) => {
    const rawMessageId = await rawMessageFor(tx, label);
    const txnId = await writeDeposit(tx, {
      rawMessageId,
      channelCode: MANUAL_CHANNEL,
      adaptorVersion: 'manual-1',
      actorUserId: DEV_OPERATOR_ID,
      message,
    });
    await setAdaptorResult(tx, rawMessageId, 'CONVERTED');
    return txnId;
  });
}

const senderOf = (txnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select([
      'sender_institution_code',
      'sender_account_number',
      'sender_address',
      'network',
      'memo_tag',
    ])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();

describe('writeDeposit', () => {
  it('writes the deposit as NEW with its history row', async () => {
    const providerTxnId = uniqueId('dw-new');
    const txnId = await storeAndWrite('dw-new', fiatMessage(providerTxnId));

    const deposit = await db
      .selectFrom('stp.deposit_transaction')
      .selectAll()
      .where('txn_id', '=', txnId)
      .executeTakeFirstOrThrow();

    expect(deposit.status).toBe('NEW');
    // ck_txn_claimed and ck_txn_wc_reason: a NEW row must have neither of these set.
    expect(deposit.claimed_at).toBeNull();
    expect(deposit.wc_reason).toBeNull();
    // No customer until the match engine finds one.
    expect(deposit.customer_id).toBeNull();
    // The amount survives as a string: numeric(38,18) through a float would round it.
    expect(deposit.amount).toBe('250.500000000000000000');
    expect(deposit.currency).toBe('AUD');
    expect(deposit.adaptor_version).toBe('manual-1');

    const history = await db
      .selectFrom('stp.status_history')
      .select(['from_status', 'to_status', 'changed_by', 'note'])
      .where('txn_id', '=', txnId)
      .execute();
    // The guide, section 7: the first history row is NULL → NEW.
    expect(history).toHaveLength(1);
    expect(history[0]?.from_status).toBeNull();
    expect(history[0]?.to_status).toBe('NEW');
    expect(history[0]?.changed_by).toBe(DEV_OPERATOR_ID);
  });

  it('puts the operator note on the history row, which is the only place for it', async () => {
    // stp.deposit_transaction has no note column.
    const providerTxnId = uniqueId('dw-note');
    const txnId = await storeAndWrite('dw-note', {
      ...fiatMessage(providerTxnId),
      note: 'phoned in by the client',
    });

    const history = await db
      .selectFrom('stp.status_history')
      .select('note')
      .where('txn_id', '=', txnId)
      .executeTakeFirstOrThrow();
    expect(history.note).toBe('phoned in by the client');
  });

  /**
   * The rule `CLAUDE.md` states, in its current form: the database normalises an account, and
   * code never does. The input is deliberately written the way a human types it — '062-000' and
   * '1048 2231' — and must come back normalised, because `stp.deposit_normalise_sender` applied
   * `customer.normalise_account_part` as the row landed. Code that normalised it itself would
   * be a second copy of the rule, and the first divergence would silently stop matching a real
   * customer.
   */
  it('stores the fiat sender account normalised by the database', async () => {
    const txnId = await storeAndWrite('dw-fiat-sender', fiatMessage(uniqueId('dw-fiat-sender')));

    // Typed as '062-000' and '1048 2231', the way a statement shows them. The original text is
    // kept in raw.raw_message; the deposit holds the form that matching compares.
    expect(await senderOf(txnId)).toMatchObject({
      sender_institution_code: '062000',
      sender_account_number: '10482231',
    });
  });

  it('stores the crypto sender normalised: network upper case, EVM address lower case', async () => {
    const address = uniqueEvmAddress();
    const txnId = await storeAndWrite('dw-crypto-sender', {
      ...cryptoMessage(uniqueId('dw-crypto-sender')),
      senderAddress: address,
      network: ' ethereum ',
      memoTag: '   ',
    });

    // A blank tag is "no tag", not an empty tag: the two must not be able to differ.
    expect(await senderOf(txnId)).toMatchObject({
      sender_address: address.toLowerCase(),
      network: 'ETHEREUM',
      memo_tag: null,
    });
  });

  /**
   * The two sides of a match must hold the same spelling of one account, or matching silently
   * fails and every such deposit lands in Waiting Confirm with "customer not matched" — the most
   * expensive way to be wrong, because nothing looks broken. These compare the stored values of
   * a whitelist entry and a deposit rather than asserting literals, so they stay true whatever
   * the normalisation rule becomes.
   */
  it('holds the same fiat account as a whitelist entry typed another way', async () => {
    // A fresh account each run: the database keeps every row, and an account has one active entry.
    const account = uniqueBankAccount();
    const { customerId } = await createTestCustomer();
    const { stored } = await createTestWhitelistEntry({
      customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      // Typed with spaces and dashes, as an operator reads them off a statement.
      institutionCode: `${account.institutionCode.slice(0, 3)} - ${account.institutionCode.slice(3)}`,
      accountNumber: `${account.accountNumber.slice(0, 4)}-${account.accountNumber.slice(4)}`,
    });

    // The deposit carries the same account, plain: it must end up identical to the entry's.
    const txnId = await storeAndWrite('dw-same-fiat', {
      ...fiatMessage(uniqueId('dw-same-fiat')),
      senderInstitutionCode: account.institutionCode,
      senderAccountNumber: account.accountNumber,
    });

    const deposit = await senderOf(txnId);
    expect(deposit.sender_institution_code).toBe(stored['institution_code']);
    expect(deposit.sender_account_number).toBe(stored['account_number']);
  });

  it('holds the same crypto address as a whitelist entry typed in another case', async () => {
    const mixedCase = uniqueEvmAddress();
    const { customerId } = await createTestCustomer();
    const { stored } = await createTestWhitelistEntry({
      customerId,
      entryType: 'CRYPTO_ADDRESS',
      currency: 'USDT_ERC20',
      address: mixedCase, // as block explorers show it
      network: 'ETHEREUM',
    });

    const txnId = await storeAndWrite('dw-same-evm', {
      ...cryptoMessage(uniqueId('dw-same-evm')),
      senderAddress: mixedCase.toLowerCase(), // the same address, cased differently
      network: 'ethereum',
    });

    const deposit = await senderOf(txnId);
    expect(deposit.sender_address).toBe(stored['address']);
    expect(deposit.network).toBe(stored['network']);
  });

  it('stores a deposit with no sender details, to go to Waiting Confirm', async () => {
    // Adaptor spec: no sender account means no customer match. The deposit is kept.
    const txnId = await storeAndWrite('dw-no-sender', {
      ...fiatMessage(uniqueId('dw-no-sender')),
      senderInstitutionCode: null,
      senderAccountNumber: null,
    });

    expect(await senderOf(txnId)).toMatchObject({
      sender_institution_code: null,
      sender_account_number: null,
    });
    const deposit = await db
      .selectFrom('stp.deposit_transaction')
      .select('status')
      .where('txn_id', '=', txnId)
      .executeTakeFirstOrThrow();
    expect(deposit.status).toBe('NEW');
  });

  // The database explains itself in words an operator can act on; the writer does not swallow it.
  it.each([
    [
      'an institution code without an account number',
      { senderAccountNumber: null },
      /Account number is required/,
    ],
    [
      'an account number without an institution code',
      { senderInstitutionCode: null },
      /Institution code is required/,
    ],
    [
      'an institution code that is too short',
      { senderInstitutionCode: '12' },
      /Institution code is not valid/,
    ],
    [
      'an account number that is too short',
      { senderAccountNumber: '123' },
      /Account number is not valid/,
    ],
    [
      'an account number that is too long',
      { senderAccountNumber: '1'.repeat(35) },
      /Account number is not valid/,
    ],
  ])('refuses %s', async (_why, over, message) => {
    await expect(
      storeAndWrite('dw-bad-account', { ...fiatMessage(uniqueId('dw-bad-account')), ...over }),
    ).rejects.toThrow(message);
  });

  it('refuses a fiat deposit that carries crypto fields', async () => {
    // The schema used to guard only the other direction.
    await expect(
      storeAndWrite('dw-fiat-with-crypto', {
        ...fiatMessage(uniqueId('dw-fiat-with-crypto')),
        senderAddress: uniqueEvmAddress(),
      }),
    ).rejects.toThrow(/ck_txn_crypto_fields/);
  });

  it('refuses a crypto deposit that carries a bank account', async () => {
    await expect(
      storeAndWrite('dw-crypto-with-bank', {
        ...cryptoMessage(uniqueId('dw-crypto-with-bank')),
        senderInstitutionCode: '062000',
        senderAccountNumber: '10482231',
      }),
    ).rejects.toThrow(/ck_txn_fiat_fields/);
  });

  it('refuses a second deposit with the same transaction id on the same channel', async () => {
    // uq_txn_channel_provider_txn. CLAUDE.md: a repeated transaction ID stores nothing.
    const providerTxnId = uniqueId('dw-dup');
    const write = () => storeAndWrite('dw-dup', fiatMessage(providerTxnId));

    await write();
    await expect(write()).rejects.toMatchObject({ code: '23505' });
  });

  it('refuses a second manual deposit whose transaction id differs only in case', async () => {
    // ux_txn_manual_txn_id_ci. decisions.md §1: the duplicate check ignores letter case, so
    // 'tx-500' and 'TX-500' are the same deposit typed twice.
    const providerTxnId = uniqueId('dw-case').toLowerCase();
    const write = (id: string) => storeAndWrite('dw-case', fiatMessage(id));

    await write(providerTxnId);
    await expect(write(providerTxnId.toUpperCase())).rejects.toMatchObject({ code: '23505' });
  });

  it('refuses a second manual crypto deposit for the same transaction hash', async () => {
    // trg_txn_manual_crypto_hash: one on-chain transfer is one deposit, whatever the operator
    // types as its transaction id.
    const hash = `0x${uniqueId('h').replaceAll('-', '')}`;
    const write = (id: string) => storeAndWrite('dw-hash', { ...cryptoMessage(id), txHash: hash });

    await write(uniqueId('dw-hash-1'));
    await expect(write(uniqueId('dw-hash-2'))).rejects.toThrow(/hash .* already exists/i);
  });

  it('generates a UUIDv7 transaction id, so ids sort by creation time', async () => {
    // The guide, section 4: UUIDv7 generated by the app. Version 7 puts a millisecond
    // timestamp in the high bits, which is what makes `order by txn_id` useful on a table
    // this size.
    const ids: string[] = [];
    for (const label of ['dw-v7-a', 'dw-v7-b']) {
      ids.push(await storeAndWrite(label, fiatMessage(uniqueId(label))));
    }

    for (const id of ids) {
      expect(id[14]).toBe('7');
    }
    expect([...ids].sort()).toEqual(ids);
  });
});
