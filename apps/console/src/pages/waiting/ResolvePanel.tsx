import { REASON_LABEL, type Bilingual, type WaitingConfirmReason } from '@stp/shared';
import { customerLabel } from '../../lib/customer-label';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { listCustomers, updateCustomer } from '../../api/customers';
import { isApiError } from '../../api/errors';
import {
  confirmDepositCredited,
  editWaitingDeposit,
  getDepositSender,
  getResolution,
  markDepositFailed,
  rematchDeposit,
  retryDepositCredit,
  whitelistDepositSender,
  type Resolution,
  type SenderDetails,
} from '../../api/resolve';
import type { Deposit } from '../../api/types';
import { useT } from '../../app/lang-state';
import { useApprovalRequired } from '../../app/use-approval-required';
import { ApprovalField } from '../../components/ApprovalField';
import { FormField } from '../../components/FormField';
import { RequestSentNotice } from '../../components/RequestSentNotice';
import { RiskPanel } from '../../components/RiskPanel';
import { MarkFailedForm } from './MarkFailedForm';

const COPY = {
  retry: { en: 'Retry', zh: '重试' },
  working: { en: 'Working…', zh: '处理中…' },
  cancel: { en: 'Cancel', zh: '取消' },
  save: { en: 'Save', zh: '保存' },
  markFailed: { en: 'Mark failed', zh: '标记为失败' },
  markFailedHint: {
    en: 'Closes the deposit without crediting anyone. This is final.',
    zh: '关闭该入金且不入账给任何人。此操作不可撤销。',
  },
  matched: {
    // PROCESSING, not DONE. Saying the deposit is finished would claim money moved.
    en: 'Matched. The deposit has left this queue and is being credited.',
    zh: '已匹配。该入金已离开此队列，正在入账。',
  },
  done: {
    en: 'Credited. The deposit is Done.',
    zh: '已入账。该入金已完成。',
  },
  closed: {
    en: 'Marked failed. The deposit is closed and nobody was credited.',
    zh: '已标记为失败。该入金已关闭，未入账给任何人。',
  },
  stillWaiting: { en: 'Still waiting:', zh: '仍在等待：' },
  failedTo: { en: 'Could not do that:', zh: '操作失败：' },
  latestNote: { en: 'Latest note', zh: '最新说明' },
  loading: { en: 'Loading…', zh: '加载中…' },
  noPermission: {
    en: 'You can read this queue but not act on it. Ask an administrator for the resolve permission.',
    zh: '你可以查看此队列但无法操作。请向管理员申请处理权限。',
  },

  // NO_CUSTOMER_MATCH
  addSender: { en: 'Add this sender to a whitelist', zh: '把该付款方加入白名单' },
  addSenderHint: {
    en: 'The sender’s details below are read from the deposit. Check or correct them, choose whose account it is, and review. Nothing is saved until you confirm. Then decide whether to retry.',
    zh: '下面是从入金中读取的付款方信息，可以核对或修改。选择它属于哪位客户后点击“核对”，确认之前不会保存。加入之后再决定是否重试。',
  },
  review: { en: 'Review', zh: '核对' },
  back: { en: 'Back to edit', zh: '返回修改' },
  confirmAdd: { en: 'Confirm adding to the whitelist', zh: '确认加入白名单' },
  confirmAddText: {
    en: 'This will add the account below to the customer’s whitelist. Deposits from it will then match that customer.',
    zh: '将把下面的账户加入该客户的白名单，之后来自它的入金会匹配到该客户。',
  },
  accountName: { en: 'Account holder', zh: '户名' },
  institutionCode: { en: 'Institution code', zh: '机构号' },
  accountNumber: { en: 'Account number', zh: '账号' },
  address: { en: 'Address', zh: '地址' },
  network: { en: 'Network', zh: '网络' },
  memoTag: { en: 'Memo / tag', zh: 'Memo / Tag' },
  currency: { en: 'Currency', zh: '币种' },
  customer: { en: 'Customer', zh: '客户' },
  pickCustomer: { en: 'Choose a customer…', zh: '选择客户…' },
  label: { en: 'Label', zh: '名称' },
  addToWhitelist: { en: 'Add to whitelist', zh: '加入白名单' },
  senderAdded: {
    en: 'Added to the whitelist. Press Retry to match this deposit.',
    zh: '已加入白名单。点击“重试”重新匹配该入金。',
  },

  // CUSTOMER_SUSPENDED
  checkCustomer: {
    en: 'Check the customer first: it must be Active and have a RooRooEx account. Fix it on the Customers page, then press Check again. Retry unlocks once it is.',
    zh: '请先确认客户状态：客户必须为启用状态且有 RooRooEx 账户。在客户页处理后点击“重新检查”，满足条件后“重试”才可点击。',
  },
  checkAgain: { en: 'Check again', zh: '重新检查' },
  notReadyYet: {
    en: 'Retry is locked: no candidate customer is Active with a RooRooEx account yet.',
    zh: '“重试”暂不可用：还没有一位候选客户处于启用状态且有 RooRooEx 账户。',
  },
  ready: { en: 'Ready to retry.', zh: '可以重试。' },
  noAccount: { en: 'no RooRooEx account', zh: '没有 RooRooEx 账户' },

  // MULTIPLE_CUSTOMERS
  chooseCustomer: {
    en: 'The sender belongs to more than one customer. Choose the one this deposit is for, then retry.',
    zh: '该付款方属于多位客户。请选择这笔入金所属的客户，然后重试。',
  },
  retryFor: { en: 'Retry with this customer', zh: '以该客户重试' },

  // ROOROO_DEPOSIT_FAILED
  rooRooAnswered: { en: 'RooRooEx answered:', zh: 'RooRooEx 的答复：' },
  refusedGeneric: {
    en: 'RooRooEx refused the credit. Nothing was credited. Correct what the error points at, then retry.',
    zh: 'RooRooEx 拒绝了该入账，未入账。请按错误提示修正后重试。',
  },
  refusedAccount: {
    en: 'RooRooEx does not know this provider / customer organisation / legal entity. Correct the customer’s RooRooEx account below, then retry.',
    zh: 'RooRooEx 不认识这组 Provider / 客户组织 / 法人实体。请在下方修正客户的 RooRooEx 账户，然后重试。',
  },
  notSent: {
    en: 'It was not sent (sign-in or connection failed). Nothing was credited, so it is safe to retry.',
    zh: '未能发出（登录或连接失败），未入账，可以直接重试。',
  },
  notReady: {
    en: 'It was not sent because something is not usable yet. Correct it below, then retry.',
    zh: '因有内容暂不可用，未发出。请在下方修正后重试。',
  },
  problemNoAccount: {
    en: 'The customer has no RooRooEx account.',
    zh: '该客户没有 RooRooEx 账户。',
  },
  problemNoMap: {
    en: 'RooRooEx has no currency for this asset. Correct the asset below.',
    zh: 'RooRooEx 没有与该资产对应的币种。请在下方修正资产。',
  },
  problemAmount: { en: 'The amount cannot be sent.', zh: '该金额无法发送。' },

  accountTitle: { en: 'Customer’s RooRooEx account', zh: '客户的 RooRooEx 账户' },
  provider: { en: 'Provider (us)', zh: 'Provider（我方）' },
  cptyOrg: { en: 'Customer organisation', zh: '客户组织' },
  cptyAccount: { en: 'Legal entity (account)', zh: '法人实体（账户）' },
  detailsTitle: { en: 'Asset and amount', zh: '资产与金额' },
  asset: { en: 'Asset', zh: '资产' },
  amount: { en: 'Amount', zh: '金额' },
  whyChanged: { en: 'Why you are changing it', zh: '修改原因' },
  saved: { en: 'Saved. Press Retry.', zh: '已保存。点击“重试”。' },

  unknownTitle: {
    en: 'It is not known whether RooRooEx credited this.',
    zh: '无法确定 RooRooEx 是否已入账。',
  },
  unknownBody: {
    en: 'Look for it on Integral using the external transaction ID below. If it is there, enter its transaction ID. If it is not, send it again: the same external ID is used, so it cannot be credited twice.',
    zh: '请用下方外部交易号到 Integral 查找。如果找到，填写它的交易号；如果没有，再发送一次——使用相同的外部交易号，不会重复入账。',
  },
  creditedTitle: {
    en: 'RooRooEx accepted this credit but gave no transaction ID.',
    zh: 'RooRooEx 已接受该入账，但没有返回交易号。',
  },
  creditedBody: {
    en: 'Do not send it again. Look it up on Integral by the external transaction ID below and enter its transaction ID.',
    zh: '不要再次发送。请用下方外部交易号到 Integral 查找，并填写它的交易号。',
  },
  externalId: { en: 'External transaction ID', zh: '外部交易号' },
  foundIt: { en: 'I found it on Integral', zh: '我在 Integral 找到了' },
  rooRooTxnId: { en: 'RooRoo transaction ID', zh: 'RooRoo 交易号' },
  confirmCredited: { en: 'Confirm it was credited', zh: '确认已入账' },
  notThere: { en: 'It is not there', zh: '没有找到' },
  sendAgain: { en: 'Send again', zh: '再次发送' },
  submitForApproval: { en: 'Submit for approval', zh: '提交审批' },
  reReviewed: {
    en: 'Sent to the risk party again. It will leave this list until they answer.',
    zh: '已再次交给风控方。在对方答复之前它会离开这个列表。',
  },
} as const satisfies Record<string, Bilingual>;

export type ResolvePanelProps = {
  readonly deposit: Deposit;
  /** True when the signed-in user holds DEPOSIT_RESOLVE. */
  readonly canResolve: boolean;
  /**
   * Called after an action that took the deposit out of this queue, with what to tell the
   * operator. The panel closes, and so does the row underneath it — so without a message a
   * working action and a click that did nothing look identical.
   */
  readonly onResolved: (message: Bilingual) => void;
  /** Called after any action, so the list and counts can be refreshed. */
  readonly onChanged: () => void;
};

/**
 * The actions on one Waiting Confirm deposit, chosen by what it is waiting on.
 *
 *   customer not matched   add the sender to a whitelist (from the deposit itself), then retry
 *   customer suspended     check the customer, then retry
 *   several customers      choose the customer, then retry
 *   RooRoo failed          by what Integral left behind: retry, correct the account / asset /
 *                          amount and retry, or — when it may have been credited — confirm it
 *                          from Integral's transaction ID or send it again
 *
 * Every reason can also be marked failed. What each action does is decided and enforced by the
 * API; this only shows the ones that apply, so an operator is not offered a button that cannot
 * help (or, for an unknown outcome, one that could credit twice without being asked).
 */
export function ResolvePanel({ deposit, canResolve, onResolved, onChanged }: ResolvePanelProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [failing, setFailing] = useState(false);
  const [notice, setNotice] = useState<Bilingual | null>(null);
  const [stillWaiting, setStillWaiting] = useState<string | null>(null);
  /** A change was only asked for: the deposit is still waiting, and a second person decides. */
  const [requested, setRequested] = useState(false);

  const resolution = useQuery({
    queryKey: ['resolution', deposit.txnId],
    queryFn: () => getResolution(deposit.txnId),
    enabled: canResolve,
    // Coming back from the Customers page after fixing the customer should show it fixed.
    refetchOnWindowFocus: 'always',
  });
  const info = resolution.data;

  /** After anything that changed the deposit or its customer: look again at how it stands. */
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['resolution', deposit.txnId] });
    onChanged();
  };

  /** Where a retry or a re-match left the deposit. */
  const settle = (status: string, reason: string | null) => {
    refresh();
    if (status === 'WAITING_CONFIRM') {
      setNotice(null);
      setStillWaiting(
        reason ? t(REASON_LABEL[reason as WaitingConfirmReason]) : t(COPY.stillWaiting),
      );
      return;
    }
    onResolved(status === 'DONE' ? COPY.done : COPY.matched);
  };

  const rematch = useMutation({
    mutationFn: (customerId?: string) => rematchDeposit(deposit.txnId, customerId),
    onSuccess: (o) => settle(o.status, o.reason),
  });
  const retry = useMutation({
    mutationFn: (resend: boolean) => retryDepositCredit(deposit.txnId, resend),
    onSuccess: (o) => settle(o.status, o.reason),
  });
  const confirm = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      confirmDepositCredited(deposit.txnId, id, reason),
    onSuccess: (r) => {
      refresh();
      // Asked for, not done: a second person has to approve it, so the deposit is still waiting.
      if (r.status === 'PENDING') setRequested(true);
      else onResolved(COPY.done);
    },
  });
  const markFailed = useMutation({
    mutationFn: (note: string) => markDepositFailed(deposit.txnId, note),
    onSuccess: () => {
      refresh();
      onResolved(COPY.closed);
    },
  });

  const error = rematch.error ?? retry.error ?? confirm.error ?? markFailed.error;
  const busy = rematch.isPending || retry.isPending || confirm.isPending;

  if (!canResolve) {
    /**
     * The API refuses a viewer either way, so this is not the control — but a button that always
     * answers 403 teaches an operator to ignore errors, and that is the habit that matters most
     * on the screen that moves money.
     */
    return (
      <div className="callout" role="status">
        <span>{t(COPY.noPermission)}</span>
      </div>
    );
  }

  const reason = info?.reason ?? deposit.waitingReason;
  const retryButton = (onClick: () => void, label: Bilingual = COPY.retry, locked = false) => (
    <button type="button" className="btn primary" disabled={busy || locked} onClick={onClick}>
      {t(busy ? COPY.working : label)}
    </button>
  );

  return (
    <div className="form">
      <ErrorNote error={error} />
      {requested ? <RequestSentNotice /> : null}
      {stillWaiting ? (
        <div className="callout" role="status">
          <span>
            <b>{t(COPY.stillWaiting)}</b> {stillWaiting}
          </span>
        </div>
      ) : null}
      {notice ? (
        <div className="callout" role="status">
          <span>{t(notice)}</span>
        </div>
      ) : null}
      {info?.note ? (
        <p className="note">
          <b>{t(COPY.latestNote)}:</b> {info.note}
        </p>
      ) : null}
      {resolution.isPending ? <p className="note">{t(COPY.loading)}</p> : null}

      {info && reason === 'NO_CUSTOMER_MATCH' ? (
        <>
          <AddSenderForm
            deposit={deposit}
            onAdded={(asked) => {
              if (asked) setRequested(true);
              else setNotice(COPY.senderAdded);
              setStillWaiting(null);
            }}
          />
          {retryButton(() => rematch.mutate(undefined))}
        </>
      ) : null}

      {info && reason === 'CUSTOMER_SUSPENDED' ? (
        <>
          <p className="note">{t(COPY.checkCustomer)}</p>
          <CandidateList info={info} />
          <p className="note">{t(canCredit(info) ? COPY.ready : COPY.notReadyYet)}</p>
          <span className="btnrow">
            <button
              type="button"
              className="btn"
              disabled={resolution.isFetching}
              onClick={() => void resolution.refetch()}
            >
              {t(resolution.isFetching ? COPY.working : COPY.checkAgain)}
            </button>
            {retryButton(() => rematch.mutate(undefined), COPY.retry, !canCredit(info))}
          </span>
        </>
      ) : null}

      {info && reason === 'MULTIPLE_CUSTOMERS' ? (
        <ChooseCustomer
          info={info}
          busy={busy}
          onChoose={(customerId) => rematch.mutate(customerId)}
        />
      ) : null}

      {info && reason === 'ROOROO_DEPOSIT_FAILED' && info.failure ? (
        <RooRooFailure
          deposit={deposit}
          info={info}
          busy={busy}
          onSaved={() => {
            setNotice(COPY.saved);
            setStillWaiting(null);
            refresh();
          }}
          onRetry={() => retry.mutate(false)}
          onResend={() => retry.mutate(true)}
          onConfirm={(id, reason) => confirm.mutate({ id, ...(reason ? { reason } : {}) })}
          retryButton={retryButton}
        />
      ) : null}

      {reason === 'RISK_REJECTED' || reason === 'RISK_TIMEOUT' ? (
        <RiskPanel
          kind="deposit"
          id={deposit.txnId}
          onActed={(what) => {
            refresh();
            if (what === 'RE_REVIEWED') onResolved(COPY.reReviewed);
            else setRequested(true);
          }}
        />
      ) : null}

      {failing ? (
        <MarkFailedForm
          onSubmit={(note) => markFailed.mutate(note)}
          onCancel={() => setFailing(false)}
        />
      ) : (
        <div className="fg">
          <button type="button" className="btn dangerb" onClick={() => setFailing(true)}>
            {t(COPY.markFailed)}
          </button>
          <span className="fhint">{t(COPY.markFailedHint)}</span>
        </div>
      )}
    </div>
  );
}

function ErrorNote({ error }: { readonly error: unknown }) {
  const t = useT();
  if (!error) return null;
  return (
    <div className="callout" role="alert">
      <span>
        <b>{t(COPY.failedTo)}</b> {error instanceof Error ? error.message : null}
        {isApiError(error) && error.requestId ? (
          <span className="st-sub mono">{error.requestId}</span>
        ) : null}
      </span>
    </div>
  );
}

/** Whether a candidate can be credited right now: Active, with a RooRooEx account. */
const usable = (c: Resolution['candidates'][number]) => c.status === 'ACTIVE' && c.hasAccount;
const canCredit = (info: Resolution) => info.candidates.some(usable);

/** The customers the latest match looked at, as they stand now, and whether each can be credited. */
function CandidateList({ info }: { readonly info: Resolution }) {
  const t = useT();
  if (info.candidates.length === 0) return null;
  return (
    <ul className="note">
      {info.candidates.map((c) => (
        <li key={c.customerId}>
          <b>{c.name}</b> · {c.status}
          {c.hasAccount ? '' : ` · ${t(COPY.noAccount)}`}
          {usable(c) ? ' ✓' : ''}
        </li>
      ))}
    </ul>
  );
}

function ChooseCustomer({
  info,
  busy,
  onChoose,
}: {
  readonly info: Resolution;
  readonly busy: boolean;
  readonly onChoose: (customerId: string) => void;
}) {
  const t = useT();
  const [picked, setPicked] = useState('');
  return (
    <>
      <p className="note">{t(COPY.chooseCustomer)}</p>
      <FormField label={COPY.customer} htmlFor="pick-customer" required>
        <select id="pick-customer" value={picked} onChange={(e) => setPicked(e.target.value)}>
          <option value="">{t(COPY.pickCustomer)}</option>
          {info.candidates.map((c) => (
            <option key={c.customerId} value={c.customerId} disabled={!usable(c)}>
              {c.name} · {c.status}
              {c.hasAccount ? '' : ` · ${t(COPY.noAccount)}`}
            </option>
          ))}
        </select>
      </FormField>
      <button
        type="button"
        className="btn primary"
        disabled={busy || !picked}
        onClick={() => onChoose(picked)}
      >
        {t(busy ? COPY.working : COPY.retryFor)}
      </button>
    </>
  );
}

/**
 * Puts the deposit's sender on a customer's whitelist — in two deliberate steps.
 *
 * The sender's details are read from the deposit into fields the operator can correct; they choose
 * whose account it is and review. Only a second, explicit confirmation saves anything, and
 * retrying is a separate decision after that. The details are sensitive, so they are read on
 * demand (and audited), and not kept once the panel is closed.
 */
function AddSenderForm({
  deposit,
  onAdded,
}: {
  readonly deposit: Deposit;
  readonly onAdded: (asked: boolean) => void;
}) {
  const t = useT();
  const sender = useQuery({
    queryKey: ['deposit-sender', deposit.txnId],
    queryFn: () => getDepositSender(deposit.txnId),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  return (
    <div className="sec">
      <h4>{t(COPY.addSender)}</h4>
      <p className="note">{t(COPY.addSenderHint)}</p>
      {sender.isPending ? <p className="note">{t(COPY.loading)}</p> : null}
      <ErrorNote error={sender.error} />
      {sender.data ? (
        <SenderEditor deposit={deposit} sender={sender.data} onAdded={onAdded} />
      ) : null}
    </div>
  );
}

function SenderEditor({
  deposit,
  sender,
  onAdded,
}: {
  readonly deposit: Deposit;
  readonly sender: SenderDetails;
  readonly onAdded: (asked: boolean) => void;
}) {
  const t = useT();
  const needsApproval = useApprovalRequired('WHITELIST_CREATE');
  const [reason, setReason] = useState('');
  const fiat = sender.kind === 'FIAT';
  const [step, setStep] = useState<'edit' | 'confirm' | 'done'>('edit');
  const [customerId, setCustomerId] = useState('');
  const [label, setLabel] = useState(`${deposit.senderDisplay} account`);
  const [currency, setCurrency] = useState(sender.currency);
  const [accountName, setAccountName] = useState(sender.accountName ?? '');
  const [institutionCode, setInstitutionCode] = useState(sender.institutionCode ?? '');
  const [accountNumber, setAccountNumber] = useState(sender.accountNumber ?? '');
  const [address, setAddress] = useState(sender.address ?? '');
  const [network, setNetwork] = useState(sender.network ?? '');
  const [memoTag, setMemoTag] = useState(sender.memoTag ?? '');

  const customers = useQuery({
    queryKey: ['customers', 'options', 'active'],
    queryFn: () => listCustomers({ search: '', status: 'ACTIVE', limit: 100 }),
  });
  const picked = customers.data?.rows.find((c) => c.customerId === customerId);
  const customerName = picked ? customerLabel(picked.name, picked.customerId) : '';

  const complete =
    customerId &&
    label.trim() &&
    currency.trim() &&
    (!needsApproval || reason.trim()) &&
    (fiat ? institutionCode.trim() && accountNumber.trim() : address.trim() && network.trim());

  const add = useMutation({
    mutationFn: () =>
      whitelistDepositSender(
        deposit.txnId,
        fiat
          ? {
              ...(needsApproval ? { reason: reason.trim() } : {}),
              entryType: 'FIAT_ACCOUNT',
              customerId,
              label: label.trim(),
              currency: currency.trim(),
              institutionCode: institutionCode.trim(),
              accountNumber: accountNumber.trim(),
              ...(accountName.trim() ? { accountName: accountName.trim() } : {}),
            }
          : {
              ...(needsApproval ? { reason: reason.trim() } : {}),
              entryType: 'CRYPTO_ADDRESS',
              customerId,
              label: label.trim(),
              currency: currency.trim(),
              address: address.trim(),
              network: network.trim(),
              ...(memoTag.trim() ? { memoTag: memoTag.trim() } : {}),
            },
      ),
    onSuccess: (r) => {
      setStep('done');
      onAdded(r.requestId !== undefined);
    },
  });

  if (step === 'done') return null;

  const lines: [Bilingual, string][] = [
    [COPY.customer, customerName],
    [COPY.label, label.trim()],
    [COPY.currency, currency.trim()],
    ...(fiat
      ? ([
          [COPY.accountName, accountName.trim()],
          [COPY.institutionCode, institutionCode.trim()],
          [COPY.accountNumber, accountNumber.trim()],
        ] as [Bilingual, string][])
      : ([
          [COPY.address, address.trim()],
          [COPY.network, network.trim()],
          [COPY.memoTag, memoTag.trim()],
        ] as [Bilingual, string][])),
  ];

  if (step === 'confirm') {
    return (
      <>
        <ErrorNote error={add.error} />
        <div className="callout" role="alertdialog" aria-label={t(COPY.confirmAdd)}>
          <span>
            {t(COPY.confirmAddText)}
            <dl className="kv" style={{ marginTop: 8 }}>
              {lines
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <span key={k.en} style={{ display: 'contents' }}>
                    <dt>{t(k)}</dt>
                    <dd className="mono">{v}</dd>
                  </span>
                ))}
            </dl>
          </span>
        </div>
        <span className="btnrow">
          <button
            type="button"
            className="btn primary"
            disabled={add.isPending}
            onClick={() => add.mutate()}
          >
            {t(add.isPending ? COPY.working : COPY.confirmAdd)}
          </button>
          <button
            type="button"
            className="btn"
            disabled={add.isPending}
            onClick={() => setStep('edit')}
          >
            {t(COPY.back)}
          </button>
        </span>
      </>
    );
  }

  const text = (
    id: string,
    label: Bilingual,
    value: string,
    set: (v: string) => void,
    required = false,
  ) => (
    <FormField label={label} htmlFor={id} required={required}>
      <input id={id} className="mono" value={value} onChange={(e) => set(e.target.value)} />
    </FormField>
  );
  return (
    <>
      <FormField label={COPY.customer} htmlFor="ws-customer" required>
        <select id="ws-customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
          <option value="">{t(COPY.pickCustomer)}</option>
          {(customers.data?.rows ?? []).map((c) => (
            <option key={c.customerId} value={c.customerId}>
              {customerLabel(c.name, c.customerId)}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label={COPY.label} htmlFor="ws-label" required>
        <input id="ws-label" value={label} onChange={(e) => setLabel(e.target.value)} />
      </FormField>
      {text('ws-currency', COPY.currency, currency, setCurrency, true)}
      {fiat ? (
        <>
          {text('ws-name', COPY.accountName, accountName, setAccountName)}
          {text('ws-inst', COPY.institutionCode, institutionCode, setInstitutionCode, true)}
          {text('ws-acct', COPY.accountNumber, accountNumber, setAccountNumber, true)}
        </>
      ) : (
        <>
          {text('ws-addr', COPY.address, address, setAddress, true)}
          {text('ws-net', COPY.network, network, setNetwork, true)}
          {text('ws-memo', COPY.memoTag, memoTag, setMemoTag)}
        </>
      )}
      {needsApproval ? (
        <ApprovalField idPrefix="sender" value={reason} onChange={setReason} missing={false} />
      ) : null}
      <button type="button" className="btn" disabled={!complete} onClick={() => setStep('confirm')}>
        {t(COPY.review)}
      </button>
    </>
  );
}

/** What to do about a credit RooRooEx did not make (or may not have). */
function RooRooFailure({
  deposit,
  info,
  busy,
  onSaved,
  onRetry,
  onResend,
  onConfirm,
  retryButton,
}: {
  readonly deposit: Deposit;
  readonly info: Resolution;
  readonly busy: boolean;
  readonly onSaved: () => void;
  readonly onRetry: () => void;
  readonly onResend: () => void;
  readonly onConfirm: (rooRooTransactionId: string, reason?: string) => void;
  readonly retryButton: (onClick: () => void, label?: Bilingual, locked?: boolean) => ReactNode;
}) {
  const t = useT();
  const failure = info.failure;
  if (!failure) return null;

  const ErrorLine = () =>
    failure.errorCode || failure.message ? (
      <p className="note">
        <b>{t(COPY.rooRooAnswered)}</b>{' '}
        <span className="mono">{failure.errorCode ?? failure.message}</span>
      </p>
    ) : null;

  if (failure.kind === 'UNKNOWN' || failure.kind === 'CREDITED') {
    return (
      <>
        <div className="callout" role="note">
          <span>
            <b>{t(failure.kind === 'UNKNOWN' ? COPY.unknownTitle : COPY.creditedTitle)}</b>{' '}
            {t(failure.kind === 'UNKNOWN' ? COPY.unknownBody : COPY.creditedBody)}
          </span>
        </div>
        <p className="note">
          {t(COPY.externalId)}: <span className="mono">{failure.externalTransactionId}</span>
        </p>
        <ConfirmCreditedForm busy={busy} onConfirm={onConfirm} />
        {failure.kind === 'UNKNOWN' ? (
          <div className="sec">
            <h4>{t(COPY.notThere)}</h4>
            <button type="button" className="btn" disabled={busy} onClick={onResend}>
              {t(busy ? COPY.working : COPY.sendAgain)}
            </button>
          </div>
        ) : null}
      </>
    );
  }

  if (failure.kind === 'NOT_SENT') {
    return (
      <>
        <p className="note">{t(COPY.notSent)}</p>
        <ErrorLine />
        {retryButton(onRetry)}
      </>
    );
  }

  const showAccount = failure.kind === 'REFUSED' || failure.problems.includes('NO_ACCOUNT');
  const showDetails =
    failure.kind === 'REFUSED' ||
    failure.problems.includes('NO_CURRENCY_MAP') ||
    failure.problems.includes('BAD_AMOUNT');
  const accountRefused = failure.errorCode?.endsWith('Invalid.TradingParty') ?? false;

  return (
    <>
      {failure.kind === 'REFUSED' ? (
        <>
          <p className="note">{t(accountRefused ? COPY.refusedAccount : COPY.refusedGeneric)}</p>
          <ErrorLine />
        </>
      ) : (
        <>
          <p className="note">{t(COPY.notReady)}</p>
          <ul className="note">
            {failure.problems.includes('NO_ACCOUNT') ? <li>{t(COPY.problemNoAccount)}</li> : null}
            {failure.problems.includes('NO_CURRENCY_MAP') ? <li>{t(COPY.problemNoMap)}</li> : null}
            {failure.problems.includes('BAD_AMOUNT') ? <li>{t(COPY.problemAmount)}</li> : null}
          </ul>
        </>
      )}
      {showAccount && info.customer ? (
        <AccountForm customer={info.customer} onSaved={onSaved} />
      ) : null}
      {showDetails ? <DetailsForm deposit={deposit} onSaved={onSaved} /> : null}
      {retryButton(onRetry)}
    </>
  );
}

/** Corrects the customer's RooRooEx account: the three fields that locate it. */
function AccountForm({
  customer,
  onSaved,
}: {
  readonly customer: NonNullable<Resolution['customer']>;
  readonly onSaved: () => void;
}) {
  const t = useT();
  const [provider, setProvider] = useState(customer.ledgerProvider ?? '');
  const [org, setOrg] = useState(customer.ledgerCptyOrg ?? '');
  const [account, setAccount] = useState(customer.ledgerCptyAccount ?? '');
  const save = useMutation({
    // Only what changed, as everywhere else: a field sent is a field the change log says changed.
    mutationFn: () =>
      updateCustomer(customer.customerId, {
        ...(provider.trim() !== (customer.ledgerProvider ?? '')
          ? { ledgerProvider: provider.trim() }
          : {}),
        ...(org.trim() !== (customer.ledgerCptyOrg ?? '') ? { ledgerCptyOrg: org.trim() } : {}),
        ...(account.trim() !== (customer.ledgerCptyAccount ?? '')
          ? { ledgerCptyAccount: account.trim() }
          : {}),
      }),
    onSuccess: onSaved,
  });
  const changed =
    provider.trim() !== (customer.ledgerProvider ?? '') ||
    org.trim() !== (customer.ledgerCptyOrg ?? '') ||
    account.trim() !== (customer.ledgerCptyAccount ?? '');
  const complete = provider.trim() && org.trim() && account.trim();
  return (
    <div className="sec">
      <h4>
        {t(COPY.accountTitle)} · {customer.name}
      </h4>
      <ErrorNote error={save.error} />
      <FormField label={COPY.provider} htmlFor="acc-provider" required>
        <input id="acc-provider" value={provider} onChange={(e) => setProvider(e.target.value)} />
      </FormField>
      <FormField label={COPY.cptyOrg} htmlFor="acc-org" required>
        <input id="acc-org" value={org} onChange={(e) => setOrg(e.target.value)} />
      </FormField>
      <FormField label={COPY.cptyAccount} htmlFor="acc-account" required>
        <input id="acc-account" value={account} onChange={(e) => setAccount(e.target.value)} />
      </FormField>
      <button
        type="button"
        className="btn"
        disabled={save.isPending || !changed || !complete}
        onClick={() => save.mutate()}
      >
        {t(save.isPending ? COPY.working : COPY.save)}
      </button>
    </div>
  );
}

/** Corrects the asset or the amount. A reason is required: it is a change to a financial record. */
function DetailsForm({
  deposit,
  onSaved,
}: {
  readonly deposit: Deposit;
  readonly onSaved: () => void;
}) {
  const t = useT();
  const [asset, setAsset] = useState(deposit.asset);
  const [amount, setAmount] = useState(deposit.grossAmount);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      editWaitingDeposit(deposit.txnId, {
        ...(asset.trim() !== deposit.asset ? { asset: asset.trim() } : {}),
        ...(amount.trim() !== deposit.grossAmount ? { grossAmount: amount.trim() } : {}),
        note: note.trim(),
      }),
    onSuccess: onSaved,
  });
  const changed = asset.trim() !== deposit.asset || amount.trim() !== deposit.grossAmount;
  return (
    <div className="sec">
      <h4>{t(COPY.detailsTitle)}</h4>
      <ErrorNote error={save.error} />
      <FormField label={COPY.asset} htmlFor="det-asset" required>
        <input id="det-asset" value={asset} onChange={(e) => setAsset(e.target.value)} />
      </FormField>
      <FormField label={COPY.amount} htmlFor="det-amount" required>
        <input id="det-amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </FormField>
      <FormField label={COPY.whyChanged} htmlFor="det-note" required>
        <input id="det-note" value={note} onChange={(e) => setNote(e.target.value)} />
      </FormField>
      <button
        type="button"
        className="btn"
        disabled={save.isPending || !changed || !note.trim()}
        onClick={() => save.mutate()}
      >
        {t(save.isPending ? COPY.working : COPY.save)}
      </button>
    </div>
  );
}

/** The operator found the credit on Integral and enters its transaction ID. */
function ConfirmCreditedForm({
  busy,
  onConfirm,
}: {
  readonly busy: boolean;
  readonly onConfirm: (id: string, reason?: string) => void;
}) {
  const t = useT();
  const needsApproval = useApprovalRequired('MANUAL_CONFIRM');
  const [id, setId] = useState('');
  const [reason, setReason] = useState('');
  return (
    <div className="sec">
      <h4>{t(COPY.foundIt)}</h4>
      <FormField label={COPY.rooRooTxnId} htmlFor="conf-id" required>
        <input id="conf-id" className="mono" value={id} onChange={(e) => setId(e.target.value)} />
      </FormField>
      {needsApproval ? (
        <ApprovalField idPrefix="confirm" value={reason} onChange={setReason} missing={false} />
      ) : null}
      <button
        type="button"
        className="btn primary"
        disabled={busy || !id.trim() || (needsApproval && !reason.trim())}
        onClick={() => onConfirm(id.trim(), needsApproval ? reason.trim() : undefined)}
      >
        {t(busy ? COPY.working : needsApproval ? COPY.submitForApproval : COPY.confirmCredited)}
      </button>
    </div>
  );
}
