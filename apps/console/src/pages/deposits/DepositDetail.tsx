import { REASON_LABEL } from '@stp/shared';
import { Link } from 'react-router-dom';
import type { Deposit } from '../../api/types';
import { useT } from '../../app/lang-state';
import { RiskPanel } from '../../components/RiskPanel';
import { DepositHistory } from './DepositHistory';

/** Copy from the prototype's detail panel, console-prototype.html:518-527. */
const COPY = {
  deposit: { en: 'Deposit', zh: '入金' },
  channel: { en: 'Channel', zh: '渠道' },
  received: { en: 'Received', zh: '接收时间' },
  senderAcc: { en: 'Sender account', zh: '付款账户' },
  senderAddr: { en: 'Sender address', zh: '付款地址' },
  ref: { en: 'Reference', zh: 'Reference' },
  net: { en: 'Network', zh: '网络' },
  txHash: { en: 'Transaction hash', zh: '交易哈希' },
  enteredBy: { en: 'Entered by', zh: '录入人' },
  note: { en: 'Note', zh: '备注' },
  asset: { en: 'Asset', zh: '资产' },
  asSent: { en: '(as sent by channel)', zh: '（按渠道原样显示）' },
  gross: { en: 'Gross amount', zh: '总金额' },
  fiat: { en: 'Fiat', zh: '法币' },
  crypto: { en: 'Crypto', zh: '加密' },
  match: { en: 'Customer match', zh: '客户匹配' },
  customer: { en: 'Customer', zh: '客户' },
  rooRooTxn: { en: 'RooRoo transaction ID', zh: 'RooRoo 交易号' },
  notMatched: { en: 'Not matched', zh: '未匹配' },
  noEntry: { en: 'No whitelist entry found', zh: '未找到白名单记录' },
  history: { en: 'History', zh: '处理历史' },
  raw: { en: 'Raw message', zh: '原始报文' },
  auditNote: {
    en: 'Opening a raw message is recorded in the audit log.',
    zh: '打开原始报文会记录到审计日志。',
  },
  openRaw: { en: 'Open in Raw messages', zh: '在原始报文中打开' },
  resolve: { en: 'Resolve in Waiting Confirm', zh: '在待确认中处理' },
} as const;

/**
 * The deposit panel body, with the prototype's markup (console-prototype.html:763-775):
 * an optional .callout for Waiting Confirm, then .sec blocks of dl.kv, the .tl history and
 * the raw-message note.
 *
 * The raw body itself is NOT shown here, unlike the prototype: decisions.md §5 hides it by
 * default and logs revealing it as a sensitive view, which belongs on the Raw messages page.
 */
export function DepositDetail({ deposit: d }: { readonly deposit: Deposit }) {
  const t = useT();
  const fiat = d.kind === 'FIAT';

  return (
    <>
      {d.status === 'WAITING_CONFIRM' && d.waitingReason ? (
        <div className="sec">
          <div className="callout">
            <span>
              <b>{t(REASON_LABEL[d.waitingReason])}.</b>
            </span>
            <div className="acts">
              <Link className="btn primary" to="/deposits/waiting">
                {t(COPY.resolve)}
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      <RiskPanel kind="deposit" id={d.txnId} />

      <div className="sec">
        <h4>{t(COPY.deposit)}</h4>
        <dl className="kv">
          <dt>{t(COPY.channel)}</dt>
          <dd>
            {d.channel} ({t(fiat ? COPY.fiat : COPY.crypto)})
          </dd>
          <dt>{t(COPY.received)}</dt>
          <dd className="num">{d.receivedAt}</dd>
          <dt>{t(fiat ? COPY.senderAcc : COPY.senderAddr)}</dt>
          <dd className="mono">{d.senderDisplay}</dd>
          {fiat ? (
            <>
              <dt>{t(COPY.ref)}</dt>
              <dd>{d.reference ?? '–'}</dd>
            </>
          ) : (
            <>
              <dt>{t(COPY.net)}</dt>
              <dd>{d.network ?? '–'}</dd>
              <dt>{t(COPY.txHash)}</dt>
              <dd className="mono">{d.txHashDisplay ?? '–'}</dd>
            </>
          )}
          <dt>{t(COPY.asset)}</dt>
          <dd className="mono">
            {d.asset} <span className="note">{t(COPY.asSent)}</span>
          </dd>
          <dt>{t(COPY.gross)}</dt>
          {/* The exact string the API gave. Never reformatted. */}
          <dd className="amt">{d.grossAmount}</dd>
          {/* Only for a typed-in deposit: nobody entered one a channel pushed. */}
          {d.enteredBy ? (
            <>
              <dt>{t(COPY.enteredBy)}</dt>
              <dd>{d.enteredBy}</dd>
            </>
          ) : null}
          {d.note ? (
            <>
              <dt>{t(COPY.note)}</dt>
              <dd>{d.note}</dd>
            </>
          ) : null}
        </dl>
      </div>

      <div className="sec">
        <h4>{t(COPY.match)}</h4>
        <dl className="kv">
          <dt>{t(COPY.customer)}</dt>
          <dd>
            {d.customerName ? (
              <>
                {d.customerName} <span className="mono">{d.customerId}</span>
              </>
            ) : (
              <span className="nomatch">{t(COPY.notMatched)}</span>
            )}
          </dd>
          {d.status === 'DONE' && d.rooRooTransactionId ? (
            <>
              <dt>{t(COPY.rooRooTxn)}</dt>
              <dd className="mono">{d.rooRooTransactionId}</dd>
            </>
          ) : null}
          {!d.customerName ? (
            <>
              <dt />
              <dd className="note">{t(COPY.noEntry)}</dd>
            </>
          ) : null}
        </dl>
      </div>

      <div className="sec">
        <h4>{t(COPY.history)}</h4>
        <DepositHistory txnId={d.txnId} />
      </div>

      <div className="sec">
        <h4>{t(COPY.raw)}</h4>
        <p className="note">{t(COPY.auditNote)}</p>
        <button type="button" className="btn" disabled>
          {t(COPY.openRaw)}
        </button>
      </div>
    </>
  );
}
