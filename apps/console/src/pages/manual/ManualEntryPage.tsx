import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { isRequested } from '../../api/iam';
import { createManualDeposit, newIdempotencyKey, newRooRooTransactionId } from '../../api/deposits';
import { isApiError } from '../../api/errors';
import type { DepositKind } from '../../api/types';
import { useT } from '../../app/lang-state';
import { useApprovalRequired } from '../../app/use-approval-required';
import { ApprovalField } from '../../components/ApprovalField';
import { RequestSentNotice } from '../../components/RequestSentNotice';
import { FormField } from '../../components/FormField';
import { PageHead } from '../../components/PageHead';
import { WhitelistPicker } from '../../components/WhitelistPicker';
import { AMOUNT_PATTERN, manualSchema } from './manual-schema';
import { newRandomTransactionId } from './transaction-id';
import { toManualInput } from './to-manual-input';

/**
 * Copy written for this phase. The prototype (v0.3) predates the 2026-10-05 two-week
 * prototype decision and has no manual-entry page, so this is the plan's biggest [GAP]:
 * every field below traces to a written rule in `decisions.md` or `CLAUDE.md`, and the page
 * still needs Richie's review.
 */
const COPY = {
  submitForApproval: { en: 'Submit for approval', zh: '提交审批' },
  title: { en: 'Manual entry', zh: '手工录入' },
  lead: {
    en: 'Enter a deposit that arrived outside a channel webhook. Choose the sender account from the whitelist. After saving, it is matched to a customer and credited straight away; anything that cannot be is listed under Waiting Confirm.',
    zh: '录入未经渠道 webhook 到达的入金，付款账户从白名单中选择。保存后系统立即匹配客户并入账；无法完成的会列入待确认队列。',
  },
  channel: { en: 'Channel', zh: '渠道' },
  channelNote: {
    en: 'Manual entry is the only channel in this phase. Webhook channels come later.',
    zh: '本阶段仅支持手工录入渠道，webhook 渠道后续接入。',
  },
  kind: { en: 'Deposit type', zh: '入金类型' },
  fiat: { en: 'Fiat', zh: '法币' },
  crypto: { en: 'Crypto', zh: '加密' },
  txnId: { en: 'Transaction ID', zh: '交易号' },
  txnIdHint: {
    en: 'Required. This is the duplicate key: entering it twice is refused and stores nothing.',
    zh: '必填。这是去重键：重复录入会被拒绝且不保存任何内容。',
  },
  idSource: { en: 'Transaction ID source', zh: '交易号来源' },
  idSourceEvent: { en: 'EventID', zh: 'EventID' },
  idSourceRandom: { en: 'Random', zh: 'Random' },
  generate: { en: 'Generate ID', zh: '生成 ID' },
  generating: { en: 'Getting ID…', zh: '获取中…' },
  generateFailed: {
    en: 'Could not get an ID from RooRooEx:',
    zh: '无法从 RooRooEx 获取 ID：',
  },
  generateFailedHint: {
    en: 'Choose Random, or type one.',
    zh: '可改选 Random，或手工填写。',
  },

  occurredAt: { en: 'Arrived at', zh: '到账时间' },
  occurredAtHint: {
    en: 'When the money arrived, from the statement. Not when you are entering it.',
    zh: '按对账单上的到账时间填写，不是录入时间。',
  },
  asset: { en: 'Asset or currency', zh: '资产或币种' },
  assetHint: {
    en: 'Filled in from the sender account chosen above: each whitelist entry is for one asset. To enter another asset, choose that asset’s entry.',
    zh: '由上方选择的付款账户自动带出：每条白名单对应一个资产。要录入其他资产，请选择该资产对应的条目。',
  },
  assetEmpty: { en: 'Choose a sender account above', zh: '请先在上方选择付款账户' },
  gross: { en: 'Gross amount', zh: '总金额' },
  grossHint: {
    en: 'The gross amount is credited; the fee is not deducted. Plain decimals only, for example 12400.00',
    zh: '按总金额入账；手续费不扣减。仅支持普通小数，例如 12400.00',
  },
  fee: { en: 'Fee', zh: '手续费' },
  feeHint: { en: 'Optional. Recorded only, never deducted.', zh: '可选。仅记录，不扣减。' },
  senderName: { en: 'Sender name', zh: '付款户名' },
  senderNameHint: {
    en: 'Optional. Shown as the payer in the deposit list. Not used for matching.',
    zh: '可选。在入金列表中显示为付款方，不参与匹配。',
  },
  reference: { en: 'Reference', zh: 'Reference' },
  referenceHint: {
    en: 'Optional. Stored for tracing, and not used for matching.',
    zh: '可选。仅用于追溯，不参与匹配。',
  },
  txHash: { en: 'Transaction hash', zh: '交易哈希' },
  txHashHint: {
    en: 'Required. Used to look the transfer up on chain. The same hash cannot be entered twice.',
    zh: '必填。用于在链上核查这笔转账；同一哈希不能重复录入。',
  },
  receiving: { en: 'Our receiving account', zh: '我方收款账户' },
  receivingHint: { en: 'Optional.', zh: '可选。' },
  note: { en: 'Note', zh: '备注' },
  noteHint: {
    en: 'Optional. Why this was entered by hand, for example which statement it came from. Kept with the deposit history.',
    zh: '可选。说明为什么手工录入，例如依据哪张对账单。随这笔入金的历史一起保存。',
  },
  submit: { en: 'Save deposit', zh: '保存入金' },
  saved: { en: 'Deposit entered:', zh: '已录入入金：' },
  savedNext: {
    en: 'It is being matched to a customer and credited now; check the Deposits page for the result.',
    zh: '系统正在为其匹配客户并入账，请在入金交易页查看结果。',
  },
  duplicate: {
    en: 'This transaction ID has already been entered. Nothing was saved.',
    zh: '该交易号已录入过，本次未保存任何内容。',
  },
  duplicateHash: {
    en: 'This transaction hash has already been entered. Nothing was saved.',
    zh: '该交易哈希已录入过，本次未保存任何内容。',
  },
  unreachable: {
    en: 'The connection dropped, so it is not known whether this deposit was saved. It is safe to save again: the same entry is never recorded twice.',
    zh: '连接中断，无法确认这笔入金是否已保存。可以放心再保存一次：同一笔录入不会被记录两次。',
  },
} as const;

/**
 * Now, formatted for a `datetime-local` input, which takes local wall-clock and no zone.
 * Used as the field's default and as its `max`: a deposit cannot have arrived in the future.
 */
function nowLocal(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/**
 * A blank form, with the arrival time defaulted to now.
 *
 * Every field is listed rather than relying on `reset` with a partial object: that only
 * replaces the keys it is given, and the form kept its values while showing "Deposit entered"
 * next to them. Spelling the fields out also keeps this honest — a field added to the form and
 * not added here would stay filled, which is the bug this exists to prevent.
 */
function emptyForm(): Record<string, unknown> {
  return {
    transactionId: '',
    asset: '',
    grossAmount: '',
    fee: '',
    reference: '',
    receivingAccount: '',
    senderAccountName: '',
    note: '',
    occurredAt: nowLocal(),
    /**
     * The chosen sender account, cleared with everything else.
     *
     * This is what the deposit is matched on. Left chosen while every other field emptied, the
     * form LOOKS fresh — so the next deposit, for a different customer, carries the previous
     * sender's account, matches that customer's whitelist entry, and credits the wrong person.
     * Nothing downstream can tell that apart from a correct entry.
     */
    whitelistEntryId: '',
    // Crypto.
    txHash: '',
  };
}

export function ManualEntryPage() {
  const t = useT();
  const [kind, setKind] = useState<DepositKind>('FIAT');
  const [result, setResult] = useState<
    'none' | 'saved' | 'requested' | 'duplicate' | 'duplicateHash' | 'unreachable' | 'rejected'
  >('none');

  /**
   * The request being attempted: its idempotency key, and the body that key was sent with.
   *
   * Pressing Save again with the same contents is a retry of the same request, so it keeps the
   * key — after a dropped connection that is exactly what lets the API answer with the deposit
   * it already stored, instead of refusing it as a duplicate of itself. Changed contents are a
   * new request and get a new key; under the old one the API would answer with the first
   * attempt and refuse the correction.
   */
  // Manual transactions can need a second person: then Save only asks, with a reason.
  const needsApproval = useApprovalRequired('MANUAL_ENTRY');
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);

  const attempt = useRef<{ readonly key: string; readonly body: string } | null>(null);

  const schema = useMemo(() => manualSchema(kind, t), [kind, t]);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isSubmitSuccessful, isSubmitting },
  } = useForm({
    resolver: zodResolver(schema),
    // Today's date and time as a starting point: most manual entries are same-day. The field's
    // hint says what it means, so this is a convenience and not an assumption.
    defaultValues: { occurredAt: nowLocal() },
  });

  /** The transaction number of the deposit just stored, echoed from the API. */
  const [saved, setSaved] = useState<string | null>(null);
  /** The API's own wording when it refused the entry. */
  const [failure, setFailure] = useState<string | null>(null);
  /** How the "Generate ID" button makes an ID: EventID is RooRooEx's, Random is made here. */
  const [idSource, setIdSource] = useState<'EVENT' | 'RANDOM'>('EVENT');
  /** Remounts the account picker after a save, so its search and filters start empty too. */
  const [pickerKey, setPickerKey] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [idError, setIdError] = useState<string | null>(null);

  /**
   * Clears the form once an entry has gone through.
   *
   * In an effect rather than at the end of the submit handler: react-hook-form finishes its
   * own submit lifecycle after the handler returns and writes the submitted values back, so a
   * `reset` called inline is undone a moment later. The form kept every field, next to a
   * message saying the deposit was entered — which invites a second press of Save.
   *
   * Only on success. A refused entry keeps its values so one field can be corrected instead
   * of everything retyped.
   */
  useEffect(() => {
    if (isSubmitSuccessful && (result === 'saved' || result === 'requested')) {
      reset(emptyForm());
      setPickerKey((n) => n + 1);
    }
  }, [isSubmitSuccessful, result, reset]);

  /** A different deposit type needs a different kind of sender account, and so a new asset. */
  const changeKind = (next: DepositKind) => {
    if (next === kind) return;
    setKind(next);
    setValue('whitelistEntryId', '');
    setValue('asset', '');
  };

  /** Puts a generated ID in the field, and drops what said the last one was a duplicate. */
  const useGenerated = (id: string) => {
    setValue('transactionId', id, { shouldValidate: true, shouldDirty: true });
    setResult('none');
  };

  const generate = async () => {
    setIdError(null);
    if (idSource === 'RANDOM') {
      useGenerated(newRandomTransactionId());
      return;
    }
    setGenerating(true);
    try {
      useGenerated(await newRooRooTransactionId());
    } catch (e) {
      setIdError(e instanceof Error ? e.message : 'unknown error');
    } finally {
      setGenerating(false);
    }
  };

  const err = (name: string) =>
    (errors as Record<string, { message?: string } | undefined>)[name]?.message;

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />

      <section className="board">
        <form
          className="form formcard"
          // noValidate is load-bearing: the amount input carries a `pattern` attribute, and
          // native constraint validation would block submission and show the browser's own
          // untranslated tooltip instead of the designed, bilingual message under the field.
          // The app owns validation; `pattern` stays as machine-readable documentation of the
          // accepted shape.
          noValidate
          onSubmit={handleSubmit(async (values) => {
            setResult('none');
            setSaved(null);
            setFailure(null);
            if (needsApproval && !reason.trim()) {
              setReasonMissing(true);
              return;
            }
            setReasonMissing(false);
            const input = toManualInput(values, kind);
            const body = JSON.stringify(input);
            if (attempt.current?.body !== body)
              attempt.current = { key: newIdempotencyKey(), body };
            try {
              const made = await createManualDeposit(
                input,
                attempt.current.key,
                needsApproval ? reason.trim() : undefined,
              );
              attempt.current = null;
              // Only asked for: nothing is stored until a second person approves it.
              if (isRequested(made)) {
                setReason('');
                setResult('requested');
                return;
              }
              const deposit = made;
              // The transaction number the operator typed, echoed back from the stored row —
              // so "saved" means the database has it, not that the request left the browser.
              setSaved(deposit.providerTxnId);
              setResult('saved');
            } catch (e) {
              /**
               * No answer arrived, so the request may or may not have been stored. The key is
               * kept (see `attempt`), which is what makes saving again safe — and the operator
               * is told so, rather than "cannot reach the server", which invites them to go
               * looking for a deposit that is in fact there.
               */
              if (isApiError(e, 'API_UNREACHABLE')) {
                setResult('unreachable');
                return;
              }
              // CLAUDE.md: a repeated transaction ID on MANUAL returns 409
              // DUPLICATE_TRANSACTION_ID and stores nothing.
              if (isApiError(e, 'DUPLICATE_TRANSACTION_ID')) {
                setResult('duplicate');
                return;
              }
              // `stp.check_manual_crypto_hash`: one on-chain transfer, entered once.
              if (isApiError(e, 'DUPLICATE_TX_HASH')) {
                setResult('duplicateHash');
                return;
              }
              /**
               * The entry was kept and the reason recorded (`raw.adaptor_error`), but no
               * deposit was created. The API's message names the field and what is wrong with
               * it, which is what the operator needs — so it is shown rather than replaced
               * with something generic.
               */
              if (isApiError(e, 'DEPOSIT_NOT_UNDERSTOOD')) {
                setFailure(e.message);
                setResult('rejected');
                return;
              }
              if (isApiError(e)) {
                setFailure(e.message);
                setResult('rejected');
                return;
              }
              throw e;
            }
          })}
        >
          {/* Fixed, not chosen. decisions.md §1: MANUAL is the only channel this phase.
            Shown with the prototype's read-only look, but as text, not a control. */}
          <div className="fg">
            <span className="flabel">{t(COPY.channel)}</span>
            <div className="frozenval mono">MANUAL</div>
            <span className="hint">{t(COPY.channelNote)}</span>
          </div>

          {/* The prototype's segmented control (.seg, console-prototype.html CSS :355-358). */}
          <div className="fg">
            <span className="flabel" id="kind-label">
              {t(COPY.kind)}
            </span>
            <div className="seg" role="radiogroup" aria-labelledby="kind-label">
              <button
                type="button"
                role="radio"
                aria-checked={kind === 'FIAT'}
                onClick={() => changeKind('FIAT')}
              >
                {t(COPY.fiat)}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={kind === 'CRYPTO'}
                onClick={() => changeKind('CRYPTO')}
              >
                {t(COPY.crypto)}
              </button>
            </div>
          </div>

          <FormField
            label={COPY.txnId}
            hint={COPY.txnIdHint}
            htmlFor="transactionId"
            required
            error={err('transactionId')}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                id="transactionId"
                autoComplete="off"
                className="mono"
                style={{ flex: '1 1 14rem' }}
                {...register('transactionId')}
              />
              <div
                role="radiogroup"
                aria-label={t(COPY.idSource)}
                style={{ display: 'flex', gap: 12, alignItems: 'center' }}
              >
                {(
                  [
                    ['EVENT', COPY.idSourceEvent],
                    ['RANDOM', COPY.idSourceRandom],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input
                      type="radio"
                      name="idSource"
                      value={value}
                      checked={idSource === value}
                      onChange={() => setIdSource(value)}
                    />
                    {t(label)}
                  </label>
                ))}
              </div>
              <button
                type="button"
                className="btn"
                disabled={generating || isSubmitting}
                onClick={() => void generate()}
              >
                {t(generating ? COPY.generating : COPY.generate)}
              </button>
            </div>
          </FormField>

          {idError !== null ? (
            <div className="callout warn" role="alert">
              <span>
                <b>{t(COPY.generateFailed)}</b> {idError} {t(COPY.generateFailedHint)}
              </span>
            </div>
          ) : null}

          {/* 409 DUPLICATE_TRANSACTION_ID, shown under the field that caused it. */}
          <div
            data-testid="duplicate-error-slot"
            aria-live="polite"
            // display:contents: while empty the slot must not occupy a row of the form grid
            // (it was adding a second gap under the transaction ID).
            style={{ display: 'contents' }}
          >
            {result === 'duplicate' ? (
              <span className="err" role="alert">
                {t(COPY.duplicate)}
              </span>
            ) : null}
          </div>

          {/* The sender account comes right after the transaction ID, and decides the asset. */}
          <input type="hidden" {...register('whitelistEntryId')} />
          <WhitelistPicker
            key={`${kind}-${pickerKey}`}
            id="sender-entry"
            kind={kind === 'FIAT' ? 'BANK' : 'CRYPTO'}
            value={watch('whitelistEntryId') ?? ''}
            error={err('whitelistEntryId')}
            onChange={(entry) => {
              setValue('whitelistEntryId', entry?.entryId ?? '', {
                shouldValidate: true,
                shouldDirty: true,
              });
              // One whitelist entry is one asset, so choosing the account chooses the asset.
              setValue('asset', entry?.currency ?? '', { shouldValidate: true, shouldDirty: true });
            }}
          />

          <FormField
            label={COPY.asset}
            hint={COPY.assetHint}
            htmlFor="asset"
            required
            error={err('asset')}
          >
            {/* Shown as text, never a control: it follows the sender account. */}
            <input type="hidden" {...register('asset')} />
            <div className="frozenval mono" id="asset" data-testid="asset-value">
              {watch('asset') || <span className="nomatch">{t(COPY.assetEmpty)}</span>}
            </div>
          </FormField>

          <FormField
            label={COPY.gross}
            hint={COPY.grossHint}
            htmlFor="grossAmount"
            required
            error={err('grossAmount')}
          >
            <input
              id="grossAmount"
              // type="text", never type="number": a number input hands JavaScript a float and
              // renormalises what the operator typed.
              type="text"
              inputMode="decimal"
              autoComplete="off"
              pattern={AMOUNT_PATTERN.source}
              className="mono"
              {...register('grossAmount')}
            />
          </FormField>

          <FormField label={COPY.fee} hint={COPY.feeHint} htmlFor="fee" error={err('fee')}>
            <input id="fee" type="text" inputMode="decimal" className="mono" {...register('fee')} />
          </FormField>

          <FormField
            label={COPY.occurredAt}
            hint={COPY.occurredAtHint}
            htmlFor="occurredAt"
            required
            error={err('occurredAt')}
          >
            {/*
              `datetime-local` so the operator reads and types their own wall clock, which is
              what a statement shows. It is converted to an absolute instant on submit.
              Defaulted to now as a convenience for the common case of entering a deposit the
              same day — the hint says what the field means, so the default is a starting point
              and not an answer.
            */}
            <input
              id="occurredAt"
              type="datetime-local"
              max={nowLocal()}
              {...register('occurredAt')}
            />
          </FormField>

          {kind === 'FIAT' ? (
            <>
              <FormField
                label={COPY.senderName}
                hint={COPY.senderNameHint}
                htmlFor="senderAccountName"
                error={err('senderAccountName')}
              >
                <input
                  id="senderAccountName"
                  autoComplete="off"
                  {...register('senderAccountName')}
                />
              </FormField>

              <FormField
                label={COPY.reference}
                hint={COPY.referenceHint}
                htmlFor="reference"
                error={err('reference')}
              >
                <input id="reference" autoComplete="off" {...register('reference')} />
              </FormField>
            </>
          ) : (
            <>
              <FormField
                label={COPY.txHash}
                hint={COPY.txHashHint}
                htmlFor="txHash"
                required
                error={err('txHash')}
              >
                <input id="txHash" autoComplete="off" className="mono" {...register('txHash')} />
              </FormField>

              {result === 'duplicateHash' ? (
                <span className="err" role="alert">
                  {t(COPY.duplicateHash)}
                </span>
              ) : null}
            </>
          )}

          <FormField
            label={COPY.receiving}
            hint={COPY.receivingHint}
            htmlFor="receivingAccount"
            error={err('receivingAccount')}
          >
            <input id="receivingAccount" autoComplete="off" {...register('receivingAccount')} />
          </FormField>

          <FormField label={COPY.note} hint={COPY.noteHint} htmlFor="note" error={err('note')}>
            <textarea id="note" rows={2} {...register('note')} />
          </FormField>

          {result === 'requested' ? <RequestSentNotice /> : null}

          {result === 'saved' && saved ? (
            <div className="callout plain" role="status">
              <span>
                {`${t(COPY.saved)} `}
                {/* The list's search covers the transaction number, so this lands on the row. */}
                <Link to={`/deposits?${new URLSearchParams({ q: saved }).toString()}`}>
                  {saved}
                </Link>
                {` ${t(COPY.savedNext)}`}
              </span>
            </div>
          ) : null}

          {result === 'unreachable' ? (
            <div className="callout warn" role="alert">
              <span>{t(COPY.unreachable)}</span>
            </div>
          ) : null}

          {result === 'rejected' && failure ? (
            /**
             * The entry was kept and the reason recorded; what failed is the content. The
             * API's own wording is shown because it names the field and the problem, which is
             * what the operator has to act on — a generic "could not save" would send them
             * guessing.
             */
            <div className="callout warn" role="alert">
              <span>{failure}</span>
            </div>
          ) : null}

          {needsApproval ? (
            <ApprovalField
              idPrefix="manual"
              value={reason}
              onChange={setReason}
              missing={reasonMissing}
            />
          ) : null}

          <div className="acts-row">
            {/* Disabled while saving: a second press during a slow save is a second attempt. */}
            <button type="submit" className="btn primary" disabled={isSubmitting}>
              {t(needsApproval ? COPY.submitForApproval : COPY.submit)}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
