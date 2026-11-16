import type { Bilingual } from '@stp/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { showZaiLink, type ZaiLinkDetail } from '../../api/zai-users';
import { useT } from '../../app/lang-state';
import { Drawer } from '../../components/Drawer';
import {
  dollars,
  envLabel,
  errorText,
  RequestId,
  StatePill,
  VirtualAccountCell,
  when,
} from './zai-shared';

const COPY = {
  title: { en: 'Zai user', zh: 'Zai 用户' },
  loading: { en: 'Reading from Zai…', zh: '正在从 Zai 读取…' },
  failed: { en: 'Could not read from Zai:', zh: '无法从 Zai 读取：' },
  note: {
    en: 'Read from Zai just now. Nothing here can be changed; use Refresh in the list to store what Zai reports.',
    zh: '刚刚从 Zai 读取。这里不能修改任何内容；要保存 Zai 当前的状态，请在列表里点“刷新”。',
  },
  customer: { en: 'Customer', zh: '客户' },
  environment: { en: 'Environment', zh: '环境' },
  zaiUserId: { en: 'Zai user ID', zh: 'Zai 用户 ID' },
  origin: { en: 'How it was set up', zh: '建立方式' },
  created: { en: 'Created by this system', zh: '由本系统创建' },
  linked: { en: 'Linked to an existing Zai user', zh: '关联了 Zai 上已有的用户' },
  name: { en: 'Name at Zai', zh: 'Zai 上的姓名' },
  email: { en: 'Email at Zai', zh: 'Zai 上的邮箱' },
  state: { en: 'Verification', zh: '验证状态' },
  receive: { en: 'Can receive', zh: '可收款' },
  yes: { en: 'Yes', zh: '可以' },
  no: { en: 'No', zh: '不可以' },
  wallets: { en: 'Wallets', zh: '钱包' },
  walletLinked: { en: 'linked', zh: '已关联' },
  balance: { en: 'Balance', zh: '余额' },
  deposits: { en: 'Deposits received', zh: '已收到的入金' },
  virtualAccount: { en: 'Virtual account', zh: '虚拟账户' },
  none: { en: 'None yet', zh: '尚无' },
  bpay: { en: 'BPAY', zh: 'BPAY' },
  biller: { en: 'Biller code', zh: 'Biller code' },
  crn: { en: 'Reference (CRN)', zh: '参考号（CRN）' },
  refreshed: { en: 'Last stored', zh: '上次保存' },
  added: { en: 'Added', zh: '添加' },
  linkId: { en: 'Link ID', zh: '关联 ID' },
} as const;

/**
 * Everything about one customer's Zai user, read from Zai when the panel opens. Read-only: it holds
 * no control. The BSB, account number and BPAY reference only come back for an approved user; for
 * anyone else the panel says why, and never has them to show.
 */
export function ZaiLinkDetailDrawer({
  linkId,
  onClose,
}: {
  readonly linkId: string | null;
  readonly onClose: () => void;
}) {
  const t = useT();
  const detail = useQuery({
    queryKey: ['zai-link', linkId],
    queryFn: () => showZaiLink(linkId as string),
    enabled: linkId !== null,
    gcTime: 0,
    retry: false,
  });
  return (
    <Drawer
      open={linkId !== null}
      title={detail.data?.link.customerName ?? COPY.title}
      onClose={onClose}
    >
      {detail.isPending ? <p className="hint">{t(COPY.loading)}</p> : null}
      {detail.isError ? (
        <div className="callout" role="alert">
          <span>
            <b>{t(COPY.failed)}</b> {errorText(detail.error)}
            <RequestId error={detail.error} />
          </span>
        </div>
      ) : null}
      {detail.data ? <Body d={detail.data} /> : null}
    </Drawer>
  );
}

function Body({ d }: { readonly d: ZaiLinkDetail }) {
  const t = useT();
  const row = (label: Bilingual, value: ReactNode) => (
    <>
      <dt>{t(label)}</dt>
      <dd>{value}</dd>
    </>
  );
  const l = d.link;
  return (
    <>
      <p className="hint">{t(COPY.note)}</p>
      <dl className="kv">
        {row(COPY.customer, l.customerName)}
        {row(COPY.environment, t(envLabel(l.environment)))}
        {row(COPY.zaiUserId, <span className="mono">{l.zaiUserId}</span>)}
        {row(COPY.origin, t(l.origin === 'CREATED' ? COPY.created : COPY.linked))}
        {row(COPY.name, d.user.name ?? '—')}
        {row(COPY.email, d.user.email ?? '—')}
        {row(COPY.state, <StatePill state={d.user.verificationState} held={d.user.heldState} />)}
        {row(
          COPY.receive,
          l.canReceive ? (
            t(COPY.yes)
          ) : (
            <>
              {t(COPY.no)}
              <span className="st-sub">{l.receiveBlockedReason}</span>
            </>
          ),
        )}
        {row(
          COPY.wallets,
          d.wallets.length === 0 ? (
            '—'
          ) : (
            <>
              {d.wallets.map((w) => (
                <div key={w.id} style={{ marginBottom: 8 }}>
                  <span className="mono">{w.id}</span>
                  {w.linked ? <span className="st s-new">{t(COPY.walletLinked)}</span> : null}
                  <span className="st-sub">
                    {t(COPY.balance)}: {dollars(w.balance)} {w.currency ?? ''} · {t(COPY.deposits)}:{' '}
                    {w.depositsReceived}
                  </span>
                </div>
              ))}
            </>
          ),
        )}
        {row(
          COPY.virtualAccount,
          l.virtualAccount ? <VirtualAccountCell link={l} /> : t(COPY.none),
        )}
        {row(
          COPY.bpay,
          d.bpay ? (
            <>
              <div>
                {t(COPY.biller)}: <span className="mono">{d.bpay.billerCode ?? '—'}</span>
              </div>
              <div>
                {t(COPY.crn)}: <span className="mono">{d.bpay.crn ?? '—'}</span>
              </div>
            </>
          ) : (
            <span className="st-sub">{d.bpayNote ?? '—'}</span>
          ),
        )}
        {row(COPY.refreshed, when(l.stateRefreshedAt) || '—')}
        {row(
          COPY.added,
          <>
            {when(l.createdAt)}
            {l.createdBy ? ` · ${l.createdBy}` : ''}
          </>,
        )}
        {row(COPY.linkId, <span className="mono">{l.linkId}</span>)}
      </dl>
    </>
  );
}
