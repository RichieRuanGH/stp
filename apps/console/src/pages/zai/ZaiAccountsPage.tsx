import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { createZaiVirtualAccount, refreshZaiLink, type ZaiLink } from '../../api/zai-users';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { ConfirmButton } from '../../components/ConfirmButton';
import { DataTable, type Column } from '../../components/DataTable';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { ZaiLinkDetailDrawer } from './ZaiLinkDetailDrawer';
import {
  BpayCell,
  ConnectionBanner,
  errorText,
  LINKS_KEY,
  StatePill,
  ToastStack,
  useToasts,
  useZaiLinks,
  VirtualAccountCell,
} from './zai-shared';

const COPY = {
  title: { en: 'Zai accounts', zh: 'Zai 账户配置' },
  lead: {
    en: 'Where each customer pays in. Two ways, both on the customer’s Zai wallet: the virtual account (BSB and account number, created here) and BPAY (biller code and reference, which Zai gives every wallet). Nothing is shown, and no virtual account can be created, until Zai has approved the user and is not holding it. A new virtual account is “pending_activation” until Refresh shows it active.',
    zh: '每个客户往哪里付款。两种方式，都挂在客户的 Zai 钱包上：虚拟账户（BSB 和账号，在这里创建）和 BPAY（Biller code 和参考号，Zai 给每个钱包自带）。在 Zai 批准该用户且未冻结之前，这里不显示任何收款信息，也不能创建虚拟账户。新建的虚拟账户处于 “pending_activation”，点“刷新”看到 active 后才可用。',
  },
  noPermission: {
    en: 'You need the channel-management permission to see or change Zai accounts.',
    zh: '查看或修改 Zai 账户需要渠道管理权限。',
  },
  empty: {
    en: 'No customer has a Zai user yet. Add one on the Zai users page first.',
    zh: '还没有客户拥有 Zai 用户，请先在“Zai 用户管理”页添加。',
  },
  emptyOff: {
    en: 'Nothing to show — no credential is enabled.',
    zh: '无内容可显示——没有开启的凭证。',
  },
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  createVa: { en: 'Create virtual account', zh: '创建虚拟账户' },
  refresh: { en: 'Refresh', zh: '刷新' },
  working: { en: 'Working…', zh: '处理中…' },
  blocked: { en: 'Not yet', zh: '暂不可以' },
  cols: {
    customer: { en: 'Customer', zh: '客户' },
    state: { en: 'Verification', zh: '验证状态' },
    va: { en: 'Virtual account (BSB · account)', zh: '虚拟账户（BSB · 账号）' },
    bpay: { en: 'BPAY (biller code · CRN)', zh: 'BPAY（Biller code · CRN）' },
    wallet: { en: 'Wallet', zh: '钱包' },
    actions: { en: 'Actions', zh: '操作' },
  },
  toast: {
    vaTitle: { en: 'Virtual account created', zh: '虚拟账户已创建' },
    vaFailed: { en: 'Could not create the virtual account', zh: '创建虚拟账户失败' },
    refreshedTitle: { en: 'Refreshed from Zai', zh: '已从 Zai 刷新' },
    refreshFailed: { en: 'Could not refresh', zh: '刷新失败' },
  },
} as const;

/**
 * Zai accounts: where each customer pays in. The virtual account is created here, and only for a
 * user Zai approves (the server decides, from Zai's answer at that moment; the button only follows
 * what was last read). A row opens the live, read-only panel with the wallets and BPAY details.
 */
export function ZaiAccountsPage() {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const allowed = can('CHANNEL_MANAGE');
  const list = useZaiLinks(allowed);
  const { toasts, push, dismiss } = useToasts();
  const [viewId, setViewId] = useState<string | null>(null);

  const createVa = useMutation({
    mutationFn: (l: ZaiLink) => createZaiVirtualAccount(l.linkId),
    onSuccess: (l) => {
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
      push('info', COPY.toast.vaTitle, l.customerName);
    },
    onError: (e) => {
      // A refusal because Zai no longer approves the user means the list is out of date.
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
      push('error', COPY.toast.vaFailed, errorText(e));
    },
  });
  const refresh = useMutation({
    mutationFn: (l: ZaiLink) => refreshZaiLink(l.linkId),
    onSuccess: (l) => {
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
      push('info', COPY.toast.refreshedTitle, l.customerName);
    },
    onError: (e) => push('error', COPY.toast.refreshFailed, errorText(e)),
  });

  const links = list.data?.links ?? [];
  const connected = list.data?.connected ?? false;

  const columns = useMemo<readonly Column<ZaiLink>[]>(
    () => [
      {
        id: 'customer',
        header: COPY.cols.customer,
        cell: (l) => (
          <span className="cname" title={l.customerName}>
            {l.customerName}
          </span>
        ),
        className: 'zai-cut zai-name',
      },
      {
        id: 'state',
        header: COPY.cols.state,
        cell: (l) => (
          <>
            <StatePill state={l.verificationState} held={l.heldState} />
            {l.canReceive ? null : (
              <span className="st-sub" title={l.receiveBlockedReason ?? ''}>
                {t(COPY.blocked)}
              </span>
            )}
          </>
        ),
      },
      {
        id: 'va',
        header: COPY.cols.va,
        cell: (l) => <VirtualAccountCell link={l} />,
      },
      {
        id: 'bpay',
        header: COPY.cols.bpay,
        cell: (l) => <BpayCell link={l} />,
      },
      {
        id: 'wallet',
        header: COPY.cols.wallet,
        cell: (l) => <span title={l.walletAccountId ?? ''}>{l.walletAccountId ?? '—'}</span>,
        mono: true,
        className: 'zai-cut zai-url',
      },
      {
        id: 'actions',
        header: COPY.cols.actions,
        cell: (l) => (
          <span
            className="btnrow"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {l.canCreateVirtualAccount ? (
              <ConfirmButton
                label={COPY.createVa}
                tone="primary"
                pending={createVa.isPending}
                question={{
                  en: `Create the virtual account for ${l.customerName}? Zai gives it a BSB and account number the customer can pay to.`,
                  zh: `为 ${l.customerName} 创建虚拟账户？Zai 会给它一个客户可以付款的 BSB 和账号。`,
                }}
                onConfirm={() => createVa.mutate(l)}
              />
            ) : null}
            <button
              type="button"
              className="btn"
              disabled={refresh.isPending && refresh.variables?.linkId === l.linkId}
              onClick={() => refresh.mutate(l)}
            >
              {t(
                refresh.isPending && refresh.variables?.linkId === l.linkId
                  ? COPY.working
                  : COPY.refresh,
              )}
            </button>
          </span>
        ),
      },
    ],
    [t, createVa, refresh],
  );

  if (!allowed) {
    return (
      <div className="page">
        <PageHead title={COPY.title} />
        <div className="callout" role="alert">
          <span>{t(COPY.noPermission)}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />

      {list.data ? <ConnectionBanner list={list.data} /> : null}

      <ListNotice
        error={list.error}
        notWired={false}
        onRetry={() => {
          void list.refetch();
        }}
      />

      <section className="board zai-list" aria-label={t(COPY.title)}>
        <DataTable
          rows={links}
          columns={columns}
          empty={
            list.isError ? COPY.emptyFailed : connected || !list.data ? COPY.empty : COPY.emptyOff
          }
          onRowClick={(l) => setViewId(l.linkId)}
          isSelected={(l) => l.linkId === viewId}
        />
      </section>

      <ZaiLinkDetailDrawer linkId={viewId} onClose={() => setViewId(null)} />

      <ToastStack toasts={toasts} dismiss={dismiss} />
    </div>
  );
}
