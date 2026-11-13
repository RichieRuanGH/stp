import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { isApiError } from '../../api/errors';
import {
  addZaiCredential,
  deleteZaiCredential,
  enableZaiCredential,
  listZaiCredentials,
  testZaiCredential,
  type ZaiCheckStep,
  type ZaiCredential,
  type ZaiEnvironment,
  type ZaiInUse,
} from '../../api/zai';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { ConfirmButton } from '../../components/ConfirmButton';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { SideNotice, SideNoticeStack } from '../../components/SideNotice';
import { ZaiCredentialForm } from './ZaiCredentialForm';

const COPY = {
  title: { en: 'Zai configuration', zh: 'Zai 配置' },
  lead: {
    en: 'The credentials the system uses to call the Zai API. They are added to this list. A stored credential cannot be edited: to correct one, delete it and add it again. Exactly one is in use at a time; switch it with Enable. The client id, secret and scope are stored encrypted and are never shown again.',
    zh: '系统调用 Zai API 所用的凭证。凭证添加到这个列表。已保存的凭证不能修改：要更正就删除后重新添加。同一时间只能启用一条，用“启用”按钮切换。Client ID、Secret 和 Scope 加密保存，保存后不再显示。',
  },
  add: { en: 'Add credential', zh: '添加凭证' },
  addTitle: { en: 'Add a Zai credential', zh: '添加 Zai 凭证' },
  noPermission: {
    en: 'You need the channel-management permission to see or change the Zai credentials.',
    zh: '查看或修改 Zai 凭证需要渠道管理权限。',
  },
  noKey: {
    en: 'The server has no SECRET_BOX_KEY, so credentials cannot be stored. Create one with "pnpm secret:key", set it, and restart the API.',
    zh: '服务器未配置 SECRET_BOX_KEY，无法保存凭证。请用 "pnpm secret:key" 生成并配置，然后重启 API。',
  },
  inUse: { en: 'In use', zh: '当前使用' },
  noValid: {
    en: 'No valid credential is enabled. Please check.',
    zh: '未有有效凭证开启，请确认检查。',
  },
  prelive: { en: 'Pre-live', zh: 'Pre-live' },
  production: { en: 'Production', zh: 'Production' },
  notInUse: { en: 'Not in use', zh: '未使用' },
  enable: { en: 'Enable', zh: '启用' },
  delete: { en: 'Delete', zh: '删除' },
  test: { en: 'Test connection', zh: '测试连接' },
  testing: { en: 'Testing…', zh: '测试中…' },
  empty: { en: 'No Zai credentials yet. Add one.', zh: '还没有 Zai 凭证，请添加。' },
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  close: { en: 'Close', zh: '关闭' },
  detailTitle: { en: 'Zai credential', zh: 'Zai 凭证' },
  detailCredentials: {
    en: 'Client ID, client secret, scope',
    zh: 'Client ID、Client Secret、Scope',
  },
  detailCredentialsValue: {
    en: 'Stored encrypted. They are never shown, not even here.',
    zh: '已加密保存，任何地方都不会显示，这里也不会。',
  },
  detailNeverEnabled: { en: 'Never switched on', zh: '从未启用' },
  detailId: { en: 'Credential ID', zh: '凭证 ID' },
  addFailed: { en: 'Could not add the credential:', zh: '添加凭证失败：' },
  enableFailed: { en: 'Could not switch the credential:', zh: '切换凭证失败：' },
  deleteFailed: { en: 'Could not delete the credential:', zh: '删除凭证失败：' },
  testFailed: { en: 'Connection test failed', zh: '连接测试失败' },
  testPassed: { en: 'Connection test passed', zh: '连接测试通过' },
  stepService: { en: 'Zai service (/status)', zh: 'Zai 服务（/status）' },
  stepCredentials: { en: 'Credentials (token)', zh: '凭证（令牌）' },
  stepOk: { en: 'OK', zh: '正常' },
  testFailedFor: { en: 'Could not run the check:', zh: '无法执行检查：' },
  added: { en: 'Credential added', zh: '凭证已添加' },
  enabledNow: { en: 'Now in use', zh: '已切换为当前使用' },
  deleted: { en: 'Credential deleted', zh: '凭证已删除' },
  cols: {
    name: { en: 'Name', zh: '名称' },
    environment: { en: 'Environment', zh: '环境' },
    tokenUrl: { en: 'Token endpoint', zh: 'Token Endpoint' },
    coreApiUrl: { en: 'Core API', zh: '核心 API' },
    platformApiUrl: { en: 'Platform API', zh: '平台 API' },
    status: { en: 'Status', zh: '状态' },
    added: { en: 'Added', zh: '添加' },
    actions: { en: 'Actions', zh: '操作' },
  },
} as const;

/** What the cards say. Kept as data and turned into words when drawn, so a language switch applies. */
type NoticeBody =
  | { readonly kind: 'added'; readonly name: string; readonly enabled: boolean }
  | { readonly kind: 'enabled'; readonly name: string }
  | { readonly kind: 'deleted'; readonly name: string }
  | {
      readonly kind: 'test';
      readonly name: string;
      readonly ok: boolean;
      readonly service: ZaiCheckStep;
      readonly credentials: ZaiCheckStep;
    }
  | {
      readonly kind: 'error';
      readonly title: 'addFailed' | 'enableFailed' | 'deleteFailed' | 'testFailedFor';
      readonly message: string;
    };
type Notice = NoticeBody & { readonly id: number };

const envLabel = (e: ZaiEnvironment): Bilingual =>
  e === 'PRODUCTION' ? COPY.production : COPY.prelive;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');
const errorText = (e: unknown): string => (e instanceof Error ? e.message : '');

/**
 * Zai configuration: the list of Zai credentials, which one is in use, and how to add another.
 *
 * Nothing is replaced. A credential is added with its addresses typed in (nothing is preset; the
 * environment is only a label), stored encrypted, and from then on can be tested and switched on;
 * switching one on switches the other off. The client id, secret and scope never come back.
 */
export function ZaiConfigPage() {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const allowed = can('CHANNEL_MANAGE');

  const list = useQuery({
    queryKey: ['zai-credentials'],
    queryFn: listZaiCredentials,
    enabled: allowed,
    // Nothing secret is in the answer, but there is no reason to keep it once the page is left.
    gcTime: 0,
  });

  const [drawerOpen, setDrawerOpen] = useState(false);
  /** The credential whose details are open. Kept as an id, so the panel follows the list. */
  const [viewId, setViewId] = useState<string | null>(null);
  const [notices, setNotices] = useState<readonly Notice[]>([]);
  const nextId = useRef(0);
  const notify = useCallback((body: NoticeBody) => {
    setNotices((l) => [...l, { ...body, id: nextId.current++ }]);
  }, []);
  const dismiss = useCallback((id: number) => setNotices((l) => l.filter((n) => n.id !== id)), []);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['zai-credentials'] });
  };

  const add = useMutation({
    mutationFn: addZaiCredential,
    onSuccess: (c) => {
      setDrawerOpen(false);
      refreshAll();
      notify({ kind: 'added', name: c.name, enabled: c.enabled });
    },
  });
  const enable = useMutation({
    mutationFn: (c: { id: string; name: string }) => enableZaiCredential(c.id),
    onSuccess: (data, c) => {
      queryClient.setQueryData(['zai-credentials'], data);
      notify({ kind: 'enabled', name: c.name });
    },
    onError: (e) => notify({ kind: 'error', title: 'enableFailed', message: errorText(e) }),
  });
  const remove = useMutation({
    mutationFn: (c: { id: string; name: string }) => deleteZaiCredential(c.id),
    onSuccess: (data, c) => {
      queryClient.setQueryData(['zai-credentials'], data);
      notify({ kind: 'deleted', name: c.name });
    },
    onError: (e) => notify({ kind: 'error', title: 'deleteFailed', message: errorText(e) }),
  });
  const test = useMutation({
    mutationFn: (c: { id: string; name: string }) => testZaiCredential(c.id),
    onSuccess: (r, c) =>
      notify({
        kind: 'test',
        name: c.name,
        ok: r.ok,
        service: r.service,
        credentials: r.credentials,
      }),
    onError: (e) => notify({ kind: 'error', title: 'testFailedFor', message: errorText(e) }),
  });

  const credentials = list.data?.credentials ?? [];
  /** Gone from the list (deleted) closes the panel with it. */
  const viewed = credentials.find((c) => c.credentialId === viewId);

  const columns = useMemo<readonly Column<ZaiCredential>[]>(
    () => [
      {
        id: 'name',
        header: COPY.cols.name,
        cell: (c) => (
          <span className="cname" title={c.name}>
            {c.name}
          </span>
        ),
        className: 'zai-cut zai-name',
      },
      {
        id: 'environment',
        header: COPY.cols.environment,
        cell: (c) => (
          <span className={`st ${c.environment === 'PRODUCTION' ? 's-wait' : 's-new'}`}>
            {t(envLabel(c.environment))}
          </span>
        ),
      },
      {
        id: 'tokenUrl',
        header: COPY.cols.tokenUrl,
        cell: (c) => <span title={c.tokenUrl}>{c.tokenUrl}</span>,
        mono: true,
        className: 'zai-cut zai-url',
      },
      {
        id: 'coreApiUrl',
        header: COPY.cols.coreApiUrl,
        cell: (c) => <span title={c.coreApiUrl}>{c.coreApiUrl}</span>,
        mono: true,
        className: 'zai-cut zai-url',
      },
      {
        id: 'platformApiUrl',
        header: COPY.cols.platformApiUrl,
        cell: (c) => <span title={c.platformApiUrl}>{c.platformApiUrl}</span>,
        mono: true,
        className: 'zai-cut zai-url',
      },
      {
        id: 'status',
        header: COPY.cols.status,
        cell: (c) =>
          c.enabled ? (
            <>
              <span className="st s-done">{t(COPY.inUse)}</span>
              <span className="st-sub">{when(c.enabledAt)}</span>
            </>
          ) : (
            <span className="st-sub">{t(COPY.notInUse)}</span>
          ),
      },
      {
        id: 'added',
        header: COPY.cols.added,
        cell: (c) => (
          <>
            {when(c.createdAt)}
            {c.createdBy ? <span className="st-sub">{c.createdBy}</span> : null}
          </>
        ),
      },
      {
        id: 'actions',
        header: COPY.cols.actions,
        cell: (c) => (
          // The row opens the details; the buttons in it only do their own job.
          <span
            className="btnrow"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn"
              disabled={test.isPending && test.variables?.id === c.credentialId}
              onClick={() => test.mutate({ id: c.credentialId, name: c.name })}
            >
              {t(
                test.isPending && test.variables?.id === c.credentialId ? COPY.testing : COPY.test,
              )}
            </button>
            {c.enabled ? null : (
              <ConfirmButton
                label={COPY.enable}
                tone="primary"
                pending={enable.isPending}
                question={{
                  en: `Use "${c.name}" (${envLabel(c.environment).en}) for every Zai call from now on? The credential in use is switched off.`,
                  zh: `从现在起所有 Zai 调用都使用“${c.name}”（${envLabel(c.environment).zh}）？当前使用的凭证会被停用。`,
                }}
                onConfirm={() => enable.mutate({ id: c.credentialId, name: c.name })}
              />
            )}
            <ConfirmButton
              label={COPY.delete}
              tone="danger"
              pending={remove.isPending}
              question={{
                en: c.enabled
                  ? `Delete "${c.name}" for good? It is the credential in use: Zai cannot be connected until another is switched on. To correct it, add it again afterwards.`
                  : `Delete "${c.name}" for good? To correct it, add it again afterwards.`,
                zh: c.enabled
                  ? `永久删除“${c.name}”？它是当前使用的凭证，删除后在启用另一条之前无法连接 Zai。要更正的话，请之后重新添加。`
                  : `永久删除“${c.name}”？要更正的话，请之后重新添加。`,
              }}
              onConfirm={() => remove.mutate({ id: c.credentialId, name: c.name })}
            />
          </span>
        ),
      },
    ],
    [t, test, enable, remove],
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
            onClick={() => {
              add.reset();
              setDrawerOpen(true);
            }}
          >
            {t(COPY.add)}
          </button>
        }
      />

      {list.data && !list.data.secretKeyConfigured ? (
        <div className="callout" role="alert">
          <span>{t(COPY.noKey)}</span>
        </div>
      ) : null}

      {list.data ? <InUseBanner inUse={list.data.inUse} /> : null}

      <ListNotice
        error={list.error}
        notWired={false}
        onRetry={() => {
          void list.refetch();
        }}
      />

      <section className="board zai-list" aria-label={t(COPY.title)}>
        <DataTable
          rows={credentials}
          columns={columns}
          empty={list.isError ? COPY.emptyFailed : COPY.empty}
          onRowClick={(c) => setViewId(c.credentialId)}
          isSelected={(c) => c.credentialId === viewId}
        />
      </section>

      <Drawer open={drawerOpen} title={COPY.addTitle} onClose={() => setDrawerOpen(false)}>
        {drawerOpen ? (
          <>
            <ZaiCredentialForm
              pending={add.isPending}
              onSubmit={(values) => add.mutate(values)}
              onCancel={() => setDrawerOpen(false)}
            />
            {/* A refused add keeps the panel open with what was typed in it. */}
            {add.isError ? (
              <div className="callout" role="alert" style={{ marginTop: 12 }}>
                <span>
                  <b>{t(COPY.addFailed)}</b> {errorText(add.error)}
                  {isApiError(add.error) && add.error.requestId ? (
                    <span className="st-sub mono">{add.error.requestId}</span>
                  ) : null}
                </span>
              </div>
            ) : null}
          </>
        ) : null}
      </Drawer>

      {/* Details only: nothing here can change or delete the credential. */}
      <Drawer
        open={viewed !== undefined}
        title={viewed?.name ?? COPY.detailTitle}
        onClose={() => setViewId(null)}
        sub={
          viewed ? (
            viewed.enabled ? (
              <span className="st s-done">{t(COPY.inUse)}</span>
            ) : (
              <span className="st-sub">{t(COPY.notInUse)}</span>
            )
          ) : null
        }
      >
        {viewed ? <CredentialDetail credential={viewed} /> : null}
      </Drawer>

      <SideNoticeStack>
        {notices.map((n) => {
          const close = () => dismiss(n.id);
          switch (n.kind) {
            case 'added':
              return (
                <SideNotice
                  key={n.id}
                  title={t(COPY.added)}
                  closeLabel={t(COPY.close)}
                  onDismiss={close}
                >
                  <span>{n.name}</span>
                </SideNotice>
              );
            case 'deleted':
              return (
                <SideNotice
                  key={n.id}
                  title={t(COPY.deleted)}
                  closeLabel={t(COPY.close)}
                  onDismiss={close}
                >
                  <span>{n.name}</span>
                </SideNotice>
              );
            case 'enabled':
              return (
                <SideNotice
                  key={n.id}
                  title={t(COPY.enabledNow)}
                  closeLabel={t(COPY.close)}
                  onDismiss={close}
                >
                  <span>{n.name}</span>
                </SideNotice>
              );
            case 'test':
              return (
                <SideNotice
                  key={n.id}
                  tone={n.ok ? 'info' : 'error'}
                  title={t(n.ok ? COPY.testPassed : COPY.testFailed)}
                  closeLabel={t(COPY.close)}
                  onDismiss={close}
                >
                  <span>{n.name}</span>
                  <StepLine label={COPY.stepService} step={n.service} />
                  <StepLine label={COPY.stepCredentials} step={n.credentials} />
                </SideNotice>
              );
            case 'error':
              return (
                <SideNotice
                  key={n.id}
                  tone="error"
                  title={t(COPY[n.title])}
                  closeLabel={t(COPY.close)}
                  onDismiss={close}
                >
                  <span>{n.message}</span>
                </SideNotice>
              );
          }
        })}
      </SideNoticeStack>
    </div>
  );
}

/** Everything the list holds about one credential, in full: nothing is cut here, and nothing is a control. */
function CredentialDetail({ credential: c }: { readonly credential: ZaiCredential }) {
  const t = useT();
  const row = (label: Bilingual, value: ReactNode) => (
    <>
      <dt>{t(label)}</dt>
      <dd>{value}</dd>
    </>
  );
  return (
    <dl className="kv">
      {row(COPY.cols.name, c.name)}
      {row(
        COPY.cols.environment,
        <span className={`st ${c.environment === 'PRODUCTION' ? 's-wait' : 's-new'}`}>
          {t(envLabel(c.environment))}
        </span>,
      )}
      {row(
        COPY.cols.status,
        c.enabled ? (
          <>
            <span className="st s-done">{t(COPY.inUse)}</span>
            <span className="st-sub">
              {when(c.enabledAt)}
              {c.enabledBy ? ` · ${c.enabledBy}` : ''}
            </span>
          </>
        ) : (
          <>
            {t(COPY.notInUse)}
            <span className="st-sub">
              {c.enabledAt
                ? `${when(c.enabledAt)}${c.enabledBy ? ` · ${c.enabledBy}` : ''}`
                : t(COPY.detailNeverEnabled)}
            </span>
          </>
        ),
      )}
      {row(COPY.cols.tokenUrl, <span className="mono">{c.tokenUrl}</span>)}
      {row(COPY.cols.coreApiUrl, <span className="mono">{c.coreApiUrl}</span>)}
      {row(COPY.cols.platformApiUrl, <span className="mono">{c.platformApiUrl}</span>)}
      {row(COPY.detailCredentials, t(COPY.detailCredentialsValue))}
      {row(
        COPY.cols.added,
        <>
          {when(c.createdAt)}
          {c.createdBy ? ` · ${c.createdBy}` : ''}
        </>,
      )}
      {row(COPY.detailId, <span className="mono">{c.credentialId}</span>)}
    </dl>
  );
}

/** One check of a connection test: its name, and that it passed or why it did not. */
function StepLine({ label, step }: { readonly label: Bilingual; readonly step: ZaiCheckStep }) {
  const t = useT();
  return (
    <span>
      <b>{t(label)}:</b> {step.ok ? t(COPY.stepOk) : (step.reason ?? '')}
    </span>
  );
}

/**
 * Which credential the system uses right now, in one line; or, when there is none that can be used,
 * one short instruction to check. A credential that is enabled but cannot be opened is the second
 * case too, with the reason underneath.
 */
function InUseBanner({ inUse }: { readonly inUse: ZaiInUse }) {
  const t = useT();
  if (inUse.source === 'DATABASE' && inUse.name && inUse.environment) {
    return (
      <div className="callout info" role="status">
        <span>
          <b>{t(COPY.inUse)}:</b> {inUse.name} ({t(envLabel(inUse.environment))})
        </span>
      </div>
    );
  }
  return (
    <div className="callout" role="alert">
      <span>
        {t(COPY.noValid)}
        {inUse.problem ? <span className="st-sub">{inUse.problem}</span> : null}
      </span>
    </div>
  );
}
