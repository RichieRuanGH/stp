import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { newRooRooTransactionId } from '../../api/deposits';
import { isApiError } from '../../api/errors';
import { isRequested } from '../../api/iam';
import type { ManualWithdrawalInput } from '../../api/types';
import { enterWithdrawal, listEntryLocks } from '../../api/withdrawals';
import { newIdempotencyKey } from '../../api/deposits';
import { useT } from '../../app/lang-state';
import { useApprovalRequired } from '../../app/use-approval-required';
import { ApprovalField } from '../../components/ApprovalField';
import { FormField } from '../../components/FormField';
import { PageHead } from '../../components/PageHead';
import { RequestSentNotice } from '../../components/RequestSentNotice';
import { newRandomTransactionId } from '../manual/transaction-id';
import { CustomerPicker } from './CustomerPicker';
import { useEntrySession } from './use-entry-session';
import {
  exceeds,
  withdrawableOf,
  withdrawalSchema,
  type WithdrawalFormValues,
} from './withdrawal-schema';

const COPY = {
  title: { en: 'Withdrawal manual entry', zh: '出金手工录入' },
  lead: {
    en: 'Enter a withdrawal by hand. Choose the customer: their live balance is read from RooRooEx, and the amount you can withdraw is that balance less what other unfinished withdrawals already hold. After saving, the debit is sent to RooRooEx; the result shows on the Withdrawal transactions page.',
    zh: '手工录入一笔出金。先选择客户：系统会实时读取其在 RooRooEx 上的余额，可提金额为该余额减去其他未完成出金已占用的金额。保存后向 RooRooEx 发出扣款，结果在出金交易页查看。',
  },
  starting: { en: 'Reading the balance from RooRooEx…', zh: '正在从 RooRooEx 读取余额…' },
  retry: { en: 'Try again', zh: '重试' },
  lockedBy: {
    en: 'is entering a withdrawal for this customer. Choose another customer, or unlock below.',
    zh: '正在录入该客户的出金。请选择其他客户，或在下方解除锁定。',
  },
  unavailable: {
    en: 'The balance could not be read from RooRooEx, so nothing can be entered for this customer now. Nothing is held.',
    zh: '无法从 RooRooEx 读取余额，暂时不能为该客户录入。目前没有占用任何锁。',
  },
  other: { en: 'Could not start the entry:', zh: '无法开始录入：' },
  heldUntil: { en: 'You are entering for', zh: '你正在为以下客户录入：' },
  endsBy: { en: 'This entry ends by', zh: '本次录入最迟到' },
  lost: {
    en: 'Your entry for this customer has ended: it timed out, or someone else took it over. What you typed is kept. Start again to continue.',
    zh: '你对该客户的录入已结束：已超时，或被他人接管。已填内容保留。请重新开始。',
  },
  startAgain: { en: 'Start again', zh: '重新开始' },
  figuresHead: { en: 'Balance on RooRooEx', zh: 'RooRooEx 上的余额' },
  currency: { en: 'Currency', zh: '币种' },
  available: { en: 'Available', zh: '可用' },
  reserved: { en: 'Held by other withdrawals', zh: '其他出金占用' },
  withdrawable: { en: 'You can withdraw', zh: '可提金额' },
  asOf: { en: 'Read at', zh: '读取时间' },
  refresh: { en: 'Refresh balance', zh: '刷新余额' },
  refreshing: { en: 'Refreshing…', zh: '刷新中…' },
  refreshFailed: {
    en: 'The balance could not be refreshed; the figures above are from the earlier read.',
    zh: '余额刷新失败，上表为之前读取的数据。',
  },
  noCurrencies: {
    en: 'This customer holds nothing on RooRooEx, so there is nothing to withdraw.',
    zh: '该客户在 RooRooEx 上没有任何余额，无可提金额。',
  },
  chooseCurrency: { en: 'Choose a currency…', zh: '选择币种…' },
  amount: { en: 'Amount', zh: '金额' },
  amountHint: {
    en: 'Plain decimals only, for example 250.00. It cannot be more than the amount you can withdraw.',
    zh: '仅支持普通小数，例如 250.00。不能超过可提金额。',
  },
  over: { en: 'More than you can withdraw:', zh: '超过可提金额：' },
  txnId: { en: 'Transaction ID', zh: '交易号' },
  txnIdHint: {
    en: 'Required. It is sent to RooRooEx as the external transaction ID; entering it twice is refused.',
    zh: '必填。作为外部交易号发送给 RooRooEx；重复录入会被拒绝。',
  },
  idSource: { en: 'Transaction ID source', zh: '交易号来源' },
  generate: { en: 'Generate ID', zh: '生成 ID' },
  generating: { en: 'Getting ID…', zh: '获取中…' },
  generateFailed: { en: 'Could not get an ID from RooRooEx:', zh: '无法从 RooRooEx 获取 ID：' },
  generateFailedHint: { en: 'Choose Random, or type one.', zh: '可改选 Random，或手工填写。' },
  note: { en: 'Note', zh: '备注' },
  noteHint: {
    en: 'Optional. Why this withdrawal is being made.',
    zh: '可选。说明为什么做这笔出金。',
  },
  save: { en: 'Save withdrawal', zh: '保存出金' },
  submitForApproval: { en: 'Submit for approval', zh: '提交审批' },
  confirmHead: { en: 'Confirm', zh: '请确认' },
  confirmGo: { en: 'Confirm and withdraw', zh: '确认并出金' },
  confirmBack: { en: 'Back', zh: '返回修改' },
  saved: { en: 'Withdrawal entered:', zh: '已录入出金：' },
  savedNext: {
    en: 'The debit is being sent to RooRooEx. See the result on the',
    zh: '正在向 RooRooEx 发出扣款，请在',
  },
  savedLink: { en: 'Withdrawal transactions', zh: '出金交易' },
  savedAfter: { en: 'page.', zh: '页查看结果。' },
  duplicate: {
    en: 'This transaction ID has already been used. Nothing was saved.',
    zh: '该交易号已被使用，本次未保存任何内容。',
  },
  unreachable: {
    en: 'The connection dropped, so it is not known whether this withdrawal was saved. It is safe to save again: the same entry is never recorded twice.',
    zh: '连接中断，无法确认这笔出金是否已保存。可以放心再保存一次：同一笔录入不会被记录两次。',
  },
  rejected: { en: 'Not saved:', zh: '未保存：' },
} as const;

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const empty = (): WithdrawalFormValues => ({
  transactionId: '',
  currency: '',
  amount: '',
  note: '',
});

type Result = 'none' | 'saved' | 'requested' | 'duplicate' | 'unreachable' | 'rejected';

export function WithdrawalEntryPage() {
  const t = useT();
  const entry = useEntrySession();
  const { phase, session, customerId } = entry;
  const needsApproval = useApprovalRequired('WITHDRAWAL_ENTRY');

  const [result, setResult] = useState<Result>('none');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const [confirming, setConfirming] = useState<WithdrawalFormValues | null>(null);
  const [sending, setSending] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);
  /** The chosen customer's name, as the picker showed it, for the lines that name them. */
  const [customerName, setCustomerName] = useState('');
  const [idSource, setIdSource] = useState<'EVENT' | 'RANDOM'>('EVENT');
  const [generating, setGenerating] = useState(false);
  const [idError, setIdError] = useState<string | null>(null);
  const attempt = useRef<{ readonly key: string; readonly body: string } | null>(null);

  const schema = useMemo(() => withdrawalSchema(t), [t]);
  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors },
  } = useForm<WithdrawalFormValues>({ resolver: zodResolver(schema), defaultValues: empty() });

  const locks = useQuery({
    queryKey: ['withdrawal-entry-locks', session?.sessionToken ?? ''],
    queryFn: () => listEntryLocks(session?.sessionToken),
    refetchInterval: 10_000,
  });

  const figures = session?.figures ?? [];
  const currency = watch('currency');
  const amount = watch('amount');
  const tooMuch = exceeds(amount, currency, figures);
  const err = (name: string) =>
    (errors as Record<string, { message?: string } | undefined>)[name]?.message;
  const entering = phase === 'active' || phase === 'lost';

  const choose = (id: string, name: string, takeOver = false) => {
    setCustomerName(name);
    setResult('none');
    setConfirming(null);
    void entry.start(id, takeOver);
  };

  const generate = async () => {
    setIdError(null);
    if (idSource === 'RANDOM') {
      setValue('transactionId', newRandomTransactionId(), {
        shouldValidate: true,
        shouldDirty: true,
      });
      return;
    }
    setGenerating(true);
    try {
      setValue('transactionId', await newRooRooTransactionId(), {
        shouldValidate: true,
        shouldDirty: true,
      });
    } catch (e) {
      setIdError(e instanceof Error ? e.message : 'unknown error');
    } finally {
      setGenerating(false);
    }
  };

  const send = async (values: WithdrawalFormValues) => {
    if (!session || !customerId) return;
    setSending(true);
    setResult('none');
    setFailure(null);
    const input: ManualWithdrawalInput = {
      customerId,
      transactionId: values.transactionId,
      currency: values.currency,
      amount: values.amount,
      ...(values.note ? { note: values.note } : {}),
    };
    const body = JSON.stringify(input);
    if (attempt.current?.body !== body) attempt.current = { key: newIdempotencyKey(), body };
    try {
      const made = await enterWithdrawal(
        input,
        session.sessionToken,
        attempt.current.key,
        needsApproval ? reason.trim() : undefined,
      );
      attempt.current = null;
      setConfirming(null);
      if (isRequested(made)) {
        setReason('');
        setResult('requested');
      } else {
        setSavedId(made.withdrawal.externalTransactionId);
        setResult('saved');
      }
      // The server released the lock with the save; leaving the page's copy would only look held.
      reset(empty());
      entry.finish();
      setPickerKey((n) => n + 1);
    } catch (e) {
      setConfirming(null);
      if (isApiError(e, 'API_UNREACHABLE')) setResult('unreachable');
      else if (isApiError(e, 'ENTRY_LOCK_LOST')) entry.lose();
      else if (isApiError(e, 'DUPLICATE_TRANSACTION_ID')) setResult('duplicate');
      else if (isApiError(e)) {
        setFailure(e.message);
        setResult('rejected');
        // A refusal for the balance means the figures on screen are old: show the current ones.
        if (isApiError(e, 'INSUFFICIENT_AVAILABLE_BALANCE')) void entry.refresh();
      } else throw e;
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />

      <section className="board">
        <form
          className="form formcard"
          noValidate
          onSubmit={handleSubmit((values) => {
            setResult('none');
            if (needsApproval && !reason.trim()) {
              setReasonMissing(true);
              return;
            }
            setReasonMissing(false);
            setConfirming(values);
          })}
        >
          <CustomerPicker
            key={pickerKey}
            id="wd-customer"
            value={customerId ?? ''}
            locks={locks.data ?? []}
            onPick={(id, name) => choose(id, name)}
            onTakeOver={(id, name) => choose(id, name, true)}
          />

          {phase === 'starting' ? (
            <div className="callout" role="status">
              <span>{t(COPY.starting)}</span>
            </div>
          ) : null}

          {phase === 'error' && entry.error ? (
            <div className="callout warn" role="alert">
              <span>
                {entry.error.code === 'CUSTOMER_LOCKED' ? (
                  <>
                    <b>{String(entry.error.details?.['heldByName'] ?? '')}</b> {t(COPY.lockedBy)}
                  </>
                ) : entry.error.code === 'BALANCE_UNAVAILABLE' ? (
                  t(COPY.unavailable)
                ) : (
                  <>
                    {t(COPY.other)} {entry.error.message}
                  </>
                )}
              </span>
              {customerId && entry.error.code !== 'CUSTOMER_LOCKED' ? (
                <span className="btnrow">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => choose(customerId, customerName)}
                  >
                    {t(COPY.retry)}
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}

          {phase === 'lost' ? (
            <div className="callout warn" role="alert">
              <span>{t(COPY.lost)}</span>
              {customerId ? (
                <span className="btnrow">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => choose(customerId, customerName)}
                  >
                    {t(COPY.startAgain)}
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}

          {phase === 'active' && session ? (
            <>
              <div className="callout info" role="status" data-testid="lock-line">
                <span>
                  {t(COPY.heldUntil)} <b>{customerName}</b>. {t(COPY.endsBy)}{' '}
                  {timeOf(session.hardExpiresAt)}.
                </span>
              </div>
              <div className="fg">
                <span className="flabel">{t(COPY.figuresHead)}</span>
                {figures.length === 0 ? (
                  <span className="hint">{t(COPY.noCurrencies)}</span>
                ) : (
                  <table className="tbl" data-testid="figures">
                    <thead>
                      <tr>
                        <th>{t(COPY.currency)}</th>
                        <th>{t(COPY.available)}</th>
                        <th>{t(COPY.reserved)}</th>
                        <th>{t(COPY.withdrawable)}</th>
                        <th>{t(COPY.asOf)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {figures.map((f) => (
                        <tr key={f.currency}>
                          <td className="mono">{f.currency}</td>
                          <td className="mono">{f.roorooAvailable}</td>
                          <td className="mono">{f.reserved}</td>
                          <td className="mono">
                            <b>{f.withdrawable}</b>
                          </td>
                          <td>{timeOf(f.asOf)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <span className="btnrow">
                  <button
                    type="button"
                    className="btn"
                    disabled={entry.refreshing}
                    onClick={() => void entry.refresh()}
                  >
                    {t(entry.refreshing ? COPY.refreshing : COPY.refresh)}
                  </button>
                </span>
                {entry.refreshError ? (
                  <span className="err" role="alert">
                    {t(COPY.refreshFailed)}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}

          {entering ? (
            <fieldset disabled={phase === 'lost'} style={{ border: 0, padding: 0, margin: 0 }}>
              <FormField
                label={COPY.currency}
                htmlFor="wd-currency"
                required
                error={err('currency')}
              >
                <select id="wd-currency" {...register('currency')}>
                  <option value="">{t(COPY.chooseCurrency)}</option>
                  {figures.map((f) => (
                    <option key={f.currency} value={f.currency}>
                      {f.currency}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField
                label={COPY.amount}
                hint={COPY.amountHint}
                htmlFor="wd-amount"
                required
                error={
                  err('amount') ??
                  (tooMuch
                    ? `${t(COPY.over)} ${withdrawableOf(currency, figures)} ${currency}`
                    : undefined)
                }
              >
                <input
                  id="wd-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  className="mono"
                  {...register('amount')}
                />
              </FormField>

              <FormField
                label={COPY.txnId}
                hint={COPY.txnIdHint}
                htmlFor="wd-txn"
                required
                error={err('transactionId')}
              >
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    id="wd-txn"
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
                    {(['EVENT', 'RANDOM'] as const).map((value) => (
                      <label key={value} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <input
                          type="radio"
                          name="wd-idSource"
                          value={value}
                          checked={idSource === value}
                          onChange={() => setIdSource(value)}
                        />
                        {value === 'EVENT' ? 'EventID' : 'Random'}
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={generating}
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
              {result === 'duplicate' ? (
                <span className="err" role="alert">
                  {t(COPY.duplicate)}
                </span>
              ) : null}

              <FormField
                label={COPY.note}
                hint={COPY.noteHint}
                htmlFor="wd-note"
                error={err('note')}
              >
                <textarea id="wd-note" rows={2} {...register('note')} />
              </FormField>

              {needsApproval ? (
                <ApprovalField
                  idPrefix="wd"
                  value={reason}
                  onChange={setReason}
                  missing={reasonMissing}
                />
              ) : null}

              {confirming ? (
                <div className="callout warn" role="alertdialog" aria-label={t(COPY.confirmHead)}>
                  <span>
                    {t({
                      en: `Debit ${confirming.amount} ${confirming.currency} from ${customerName}.`,
                      zh: `将从 ${customerName} 扣除 ${confirming.amount} ${confirming.currency}。`,
                    })}
                  </span>
                  <span className="btnrow">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={sending}
                      onClick={() => void send(confirming)}
                    >
                      {t(COPY.confirmGo)}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={sending}
                      onClick={() => setConfirming(null)}
                    >
                      {t(COPY.confirmBack)}
                    </button>
                  </span>
                </div>
              ) : (
                <div className="btnrow">
                  <button
                    type="submit"
                    className="btn primary"
                    disabled={phase !== 'active' || tooMuch || sending || entry.refreshing}
                  >
                    {t(needsApproval ? COPY.submitForApproval : COPY.save)}
                  </button>
                </div>
              )}
            </fieldset>
          ) : null}

          {result === 'saved' ? (
            <div className="callout info" role="status">
              <span>
                <b>{t(COPY.saved)}</b> <span className="mono">{savedId}</span> {t(COPY.savedNext)}{' '}
                <Link to="/withdrawals">{t(COPY.savedLink)}</Link> {t(COPY.savedAfter)}
              </span>
            </div>
          ) : null}
          {result === 'requested' ? <RequestSentNotice /> : null}
          {result === 'unreachable' ? (
            <div className="callout warn" role="alert">
              <span>{t(COPY.unreachable)}</span>
            </div>
          ) : null}
          {result === 'rejected' && failure ? (
            <div className="callout warn" role="alert">
              <span>
                <b>{t(COPY.rejected)}</b> {failure}
              </span>
            </div>
          ) : null}
        </form>
      </section>
    </div>
  );
}
