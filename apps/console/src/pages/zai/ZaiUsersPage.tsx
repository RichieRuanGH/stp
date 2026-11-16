import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { refreshZaiLink, unlinkZaiUser, type ZaiLink, type ZaiLinkList } from '../../api/zai-users';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { ConfirmButton } from '../../components/ConfirmButton';
import { DataTable, type Column } from '../../components/DataTable';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { ZaiAddUserDrawer } from './ZaiAddUserDrawer';
import { ZaiLinkDetailDrawer } from './ZaiLinkDetailDrawer';
import {
  ConnectionBanner,
  errorText,
  LINKS_KEY,
  StatePill,
  ToastStack,
  useToasts,
  useZaiLinks,
  when,
} from './zai-shared';

const COPY = {
  title: { en: 'Zai users', zh: 'Zai 用户管理' },
  lead: {
    en: 'Which Zai user belongs to which customer. Create a user at Zai for a customer, or link one that already exists. Only a user Zai has approved, and is not holding, can receive. Unlinking only removes the link here: nothing changes at Zai.',
    zh: '我们的客户对应 Zai 上的哪个用户。可以为客户在 Zai 创建用户，或关联 Zai 上已有的用户。只有 Zai 已批准（approved）且未冻结的用户才能收款。解除关联只删除这里的关联，Zai 上不会有任何变化。',
  },
  add: { en: 'Add Zai user', zh: '添加 Zai 用户' },
  noPermission: {
    en: 'You need the channel-management permission to see or change Zai users.',
    zh: '查看或修改 Zai 用户需要渠道管理权限。',
  },
  empty: {
    en: 'No customer has a Zai user yet. Add one.',
    zh: '还没有客户拥有 Zai 用户，请添加。',
  },
  emptyOff: {
    en: 'Nothing to show — no credential is enabled.',
    zh: '无内容可显示——没有开启的凭证。',
  },
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  refresh: { en: 'Refresh', zh: '刷新' },
  refreshing: { en: 'Refreshing…', zh: '刷新中…' },
  unlink: { en: 'Unlink', zh: '解除关联' },
  created: { en: 'Created', zh: '新建' },
  linked: { en: 'Linked', zh: '关联' },
  yes: { en: 'Yes', zh: '可以' },
  no: { en: 'No', zh: '不可以' },
  cols: {
    customer: { en: 'Customer', zh: '客户' },
    zaiUserId: { en: 'Zai user ID', zh: 'Zai 用户 ID' },
    source: { en: 'Source', zh: '来源' },
    state: { en: 'Verification', zh: '验证状态' },
    receive: { en: 'Can receive', zh: '可收款' },
    refreshed: { en: 'Last read', zh: '上次读取' },
    actions: { en: 'Actions', zh: '操作' },
  },
  toast: {
    createdTitle: { en: 'Zai user created', zh: 'Zai 用户已创建' },
    linkedTitle: { en: 'Zai user linked', zh: 'Zai 用户已关联' },
    refreshedTitle: { en: 'Refreshed from Zai', zh: '已从 Zai 刷新' },
    unlinkedTitle: { en: 'Unlinked', zh: '已解除关联' },
    refreshFailed: { en: 'Could not refresh', zh: '刷新失败' },
    unlinkFailed: { en: 'Could not unlink', zh: '解除关联失败' },
  },
} as const;

/**
 * Zai users: the customers that have a Zai user, which user it is, and where Zai's review of it
 * stands. A row opens a read-only panel read live from Zai. Adding is a panel with two ways in
 * (create one at Zai, or link one that exists).
 */
export function ZaiUsersPage() {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const allowed = can('CHANNEL_MANAGE');
  const list = useZaiLinks(allowed);
  const { toasts, push, dismiss } = useToasts();
  const [adding, setAdding] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);

  const refresh = useMutation({
    mutationFn: (l: ZaiLink) => refreshZaiLink(l.linkId),
    onSuccess: (l) => {
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
      push('info', COPY.toast.refreshedTitle, l.customerName);
    },
    onError: (e) => push('error', COPY.toast.refreshFailed, errorText(e)),
  });
  const unlink = useMutation({
    mutationFn: (l: ZaiLink) => unlinkZaiUser(l.linkId),
    onSuccess: (data: ZaiLinkList, l) => {
      queryClient.setQueryData(LINKS_KEY, data);
      if (viewId === l.linkId) setViewId(null);
      push('info', COPY.toast.unlinkedTitle, l.customerName);
    },
    onError: (e) => push('error', COPY.toast.unlinkFailed, errorText(e)),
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
        id: 'zaiUserId',
        header: COPY.cols.zaiUserId,
        cell: (l) => <span title={l.zaiUserId}>{l.zaiUserId}</span>,
        mono: true,
        className: 'zai-cut zai-url',
      },
      {
        id: 'source',
        header: COPY.cols.source,
        cell: (l) => (
          <span className={`st ${l.origin === 'CREATED' ? 's-new' : 's-proc'}`}>
            {t(l.origin === 'CREATED' ? COPY.created : COPY.linked)}
          </span>
        ),
      },
      {
        id: 'state',
        header: COPY.cols.state,
        cell: (l) => <StatePill state={l.verificationState} held={l.heldState} />,
      },
      {
        id: 'receive',
        header: COPY.cols.receive,
        cell: (l) =>
          l.canReceive ? (
            t(COPY.yes)
          ) : (
            <span title={l.receiveBlockedReason ?? ''}>{t(COPY.no)}</span>
          ),
      },
      {
        id: 'refreshed',
        header: COPY.cols.refreshed,
        cell: (l) => when(l.stateRefreshedAt),
      },
      {
        id: 'actions',
        header: COPY.cols.actions,
        cell: (l) => (
          // The row opens the details; the buttons in it only do their own job.
          <span
            className="btnrow"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn"
              disabled={refresh.isPending && refresh.variables?.linkId === l.linkId}
              onClick={() => refresh.mutate(l)}
            >
              {t(
                refresh.isPending && refresh.variables?.linkId === l.linkId
                  ? COPY.refreshing
                  : COPY.refresh,
              )}
            </button>
            <ConfirmButton
              label={COPY.unlink}
              tone="danger"
              pending={unlink.isPending}
              question={{
                en: `Unlink ${l.customerName} from Zai user ${l.zaiUserId}? Only the link here is removed; nothing changes at Zai.`,
                zh: `解除 ${l.customerName} 与 Zai 用户 ${l.zaiUserId} 的关联？只删除这里的关联，Zai 上不会有任何变化。`,
              }}
              onConfirm={() => unlink.mutate(l)}
            />
          </span>
        ),
      },
    ],
    [t, refresh, unlink],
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
      <PageHead
        title={COPY.title}
        lead={COPY.lead}
        actions={
          <button
            type="button"
            className="btn primary"
            disabled={!connected}
            onClick={() => setAdding(true)}
          >
            {t(COPY.add)}
          </button>
        }
      />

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

      <ZaiAddUserDrawer
        open={adding}
        onClose={() => setAdding(false)}
        onDone={(l, how) => {
          setAdding(false);
          void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
          void queryClient.invalidateQueries({ queryKey: ['zai-customers'] });
          push(
            'info',
            how === 'CREATED' ? COPY.toast.createdTitle : COPY.toast.linkedTitle,
            l.customerName,
          );
        }}
      />

      <ZaiLinkDetailDrawer linkId={viewId} onClose={() => setViewId(null)} />

      <ToastStack toasts={toasts} dismiss={dismiss} />
    </div>
  );
}
