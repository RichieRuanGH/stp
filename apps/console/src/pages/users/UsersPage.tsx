import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isApiError } from '../../api/errors';
import {
  createUser,
  disableUser,
  endUserSessions,
  grantRole,
  listRoles,
  listUsers,
  reactivateUser,
  resetCredential,
  revokeRole,
  updateUser,
  type ConsoleUser,
  isRequested,
  type UserChangeResult,
} from '../../api/iam';
import { useT } from '../../app/lang-state';
import { useApprovalRequired } from '../../app/use-approval-required';
import { ConfirmButton } from '../../components/ConfirmButton';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { IssuedPassword } from '../../components/IssuedPassword';
import { FormField } from '../../components/FormField';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { Pager } from '../../components/Pager';
import { ReasonAction } from '../../components/ReasonAction';
import { usePaging } from '../../lib/use-paging';

const COPY = {
  title: { en: 'Users', zh: '用户' },
  lead: {
    en: 'The people who use this console. Whether creating a user, bringing one back, giving a role and a password reset need a second administrator is set on the Access policy page; disabling, taking a role away and signing someone out always happen at once. Every change is logged under your name.',
    zh: '使用本控制台的人员。新建用户、重新启用、授予角色、重置密码是否需要第二位管理员审批，在“访问策略”页设置；停用、收回角色、强制下线始终立即生效。所有变更都以你的名义记入审计日志。',
  },
  newUser: { en: 'New user', zh: '新建用户' },
  search: { en: 'Search', zh: '搜索' },
  searchPh: { en: 'Username, name or email', zh: '用户名、姓名或邮箱' },
  statusL: { en: 'Status', zh: '状态' },
  all: { en: 'All', zh: '全部' },
  active: { en: 'Active', zh: '启用' },
  disabled: { en: 'Disabled', zh: '已停用' },
  empty: { en: 'No users match.', zh: '没有符合条件的用户。' },
  cols: {
    user: { en: 'User', zh: '用户' },
    roles: { en: 'Roles', zh: '角色' },
    status: { en: 'Status', zh: '状态' },
    last: { en: 'Last sign-in', zh: '最近登录' },
    waiting: { en: 'Waiting', zh: '待审批' },
  },
  noRoles: { en: 'no role', zh: '无角色' },
  never: { en: 'never', zh: '从未' },
  mustChange: { en: 'on a one-time password', zh: '使用一次性密码' },
  sent: {
    en: 'Request sent. Nothing has changed yet: a second administrator has to approve it in the',
    zh: '请求已发出。目前还没有任何变更：需要第二位管理员在',
  },
  sentLink: { en: 'Approval queue', zh: '审批队列' },
  sentEnd: { en: '.', zh: '中审批。' },
  done: { en: 'Done.', zh: '已完成。' },
  failedTo: { en: 'Could not do that:', zh: '操作失败：' },

  // new user
  newTitle: { en: 'New user', zh: '新建用户' },
  emailHint: {
    en: 'Also the username they sign in with. Not case sensitive (kept in lower case). Cannot be changed later.',
    zh: '同时也是登录用户名，不区分大小写（统一按小写保存）。创建后不能修改。',
  },
  displayName: { en: 'Name', zh: '姓名' },
  email: { en: 'Email (username)', zh: '邮箱（即用户名）' },
  reason: { en: 'Why this person needs access', zh: '为什么需要开通' },
  reasonOptional: { en: 'Why (optional)', zh: '原因（可选）' },
  askCreate: { en: 'Ask for this user', zh: '提交创建申请' },
  createNote: {
    en: 'The account is created when a second administrator approves. They are then shown a one-time password for this person, who must change it at first sign-in. Roles are asked for separately once the account exists.',
    zh: '账号在第二位管理员批准后创建，批准人会看到该用户的一次性密码，该用户首次登录必须修改。账号创建后再单独申请角色。',
  },
  createNow: {
    en: 'The account is created at once and you are shown a one-time password for this person, once. They must change it at first sign-in. Give them a role afterwards.',
    zh: '账号立即创建，你会看到该用户的一次性密码（仅显示一次），该用户首次登录必须修改。创建后再授予角色。',
  },
  createDone: { en: 'User created.', zh: '用户已创建。' },
  create: { en: 'Create user', zh: '创建用户' },
  addRoleNow: { en: 'Give the role', zh: '授予角色' },
  nowHint: { en: 'Takes effect at once.', zh: '立即生效。' },
  reactivateNow: { en: 'Re-enable user', zh: '重新启用用户' },
  resetNow: { en: 'Password Reset', zh: '重置密码' },
  resetNowHint: {
    en: 'At once: a new one-time password is shown to you, once, and they are signed out everywhere.',
    zh: '立即生效：你会看到新的一次性密码（仅显示一次），并强制该用户全部下线。',
  },

  // detail
  details: { en: 'Details', zh: '资料' },
  save: { en: 'Save', zh: '保存' },
  rolesTitle: { en: 'Roles', zh: '角色' },
  remove: { en: 'Remove', zh: '收回' },
  removeQ: {
    en: 'Take this role away now? It takes effect at once.',
    zh: '立即收回该角色？立即生效。',
  },
  addRole: { en: 'Ask for a role', zh: '申请授予角色' },
  pickRole: { en: 'Choose a role…', zh: '选择角色…' },
  accountTitle: { en: 'Account', zh: '账号' },
  disable: { en: 'Disable user', zh: '停用用户' },
  disableHint: {
    en: 'Takes effect at once and signs them out. Refused if it would leave fewer than two active administrators.',
    zh: '立即生效并强制下线。如果会导致启用的管理员少于两位，将被拒绝。',
  },
  reactivate: { en: 'Ask to re-enable', zh: '申请重新启用' },
  reactivateHint: { en: 'Needs a second administrator.', zh: '需要第二位管理员审批。' },
  reset: { en: 'Ask for Password Reset', zh: '申请重置密码' },
  resetHint: {
    en: 'Needs a second administrator. When approved they get a new one-time password and are signed out everywhere.',
    zh: '需要第二位管理员审批。批准后生成新的一次性密码并强制全部下线。',
  },
  signOutAll: { en: 'Sign out everywhere', zh: '强制下线' },
  signOutQ: { en: 'Sign this user out of every session now?', zh: '立即结束该用户的所有会话？' },
  ended: { en: 'session(s) ended.', zh: '个会话已结束。' },
} as const satisfies Record<string, Bilingual | Record<string, Bilingual>>;

type DrawerState = { mode: 'create' } | { mode: 'edit'; userId: string } | null;

/**
 * Users. A change that needs a second administrator is submitted as a request and the page says so
 * in so many words — "nothing has changed yet" — because the alternative is an administrator who
 * believes they have created an account that does not exist.
 */
export function UsersPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | 'ACTIVE' | 'DISABLED'>('');
  const [drawer, setDrawer] = useState<DrawerState>(null);
  const [flash, setFlash] = useState<'sent' | { ended: number } | 'done' | null>(null);
  /** A one-time password from a user created or a login reset at once. Shown once. */
  const [issued, setIssued] = useState<{ username: string; password: string } | null>(null);

  const paging = usePaging(JSON.stringify([search, status]));
  const users = useQuery({
    queryKey: ['users', { search, status, offset: paging.offset }],
    queryFn: () => listUsers({ search, status, offset: paging.offset }),
  });
  const roles = useQuery({ queryKey: ['roles'], queryFn: listRoles });
  const rows = users.data?.rows ?? [];
  const selected =
    drawer?.mode === 'edit' ? (rows.find((u) => u.userId === drawer.userId) ?? null) : null;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['users'] });
    void queryClient.invalidateQueries({ queryKey: ['approval-counts'] });
  };
  /** A change was asked for (nothing changed, and the page says so) or made (maybe with a password). */
  const opened = (r: UserChangeResult) => {
    if (isRequested(r)) {
      setFlash('sent');
    } else {
      setFlash('done');
      if (r.temporaryPassword) {
        setIssued({ username: r.username ?? '', password: r.temporaryPassword });
      }
    }
    refresh();
  };
  const changed = () => {
    setFlash('done');
    refresh();
  };

  const columns: readonly Column<ConsoleUser>[] = [
    {
      id: 'user',
      header: COPY.cols.user,
      cell: (u) => (
        <>
          <span className="cname">{u.displayName}</span>
          <span className="st-sub mono">
            {u.username}
            {u.email && u.email !== u.username ? ` · ${u.email}` : ''}
          </span>
        </>
      ),
    },
    {
      id: 'roles',
      header: COPY.cols.roles,
      cell: (u) =>
        u.roles.length === 0 ? (
          <span className="st-sub">{t(COPY.noRoles)}</span>
        ) : (
          u.roles.map((r) => (
            <span key={r.roleId} className="chip" style={{ marginRight: 4 }}>
              {r.name}
            </span>
          ))
        ),
    },
    {
      id: 'status',
      header: COPY.cols.status,
      cell: (u) => (
        <>
          <span className={`st ${u.status === 'ACTIVE' ? 's-done' : 's-new'}`}>
            {t(u.status === 'ACTIVE' ? COPY.active : COPY.disabled)}
          </span>
          {u.mustChangePassword ? <span className="st-sub">{t(COPY.mustChange)}</span> : null}
        </>
      ),
    },
    {
      id: 'last',
      header: COPY.cols.last,
      cell: (u) => (u.lastSignIn ? new Date(u.lastSignIn).toLocaleString() : t(COPY.never)),
      className: 'num',
    },
    {
      id: 'waiting',
      header: COPY.cols.waiting,
      cell: (u) => (u.pendingRequests > 0 ? u.pendingRequests : '–'),
      align: 'end',
    },
  ];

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
              setFlash(null);
              setDrawer({ mode: 'create' });
            }}
          >
            {t(COPY.newUser)}
          </button>
        }
      />

      {issued ? (
        <IssuedPassword
          username={issued.username}
          password={issued.password}
          onDismiss={() => setIssued(null)}
        />
      ) : null}
      {flash === 'sent' ? (
        <div className="callout" role="status">
          <span>
            {t(COPY.sent)} <Link to="/approvals">{t(COPY.sentLink)}</Link>
            {t(COPY.sentEnd)}
          </span>
        </div>
      ) : null}
      {flash === 'done' ? (
        <div className="callout" role="status">
          <span>{t(COPY.done)}</span>
        </div>
      ) : null}
      {typeof flash === 'object' && flash !== null ? (
        <div className="callout" role="status">
          <span>
            {flash.ended} {t(COPY.ended)}
          </span>
        </div>
      ) : null}

      <ListNotice
        error={users.error}
        notWired={false}
        onRetry={() => {
          void users.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <div className="filters">
          <div className="field grow">
            <label htmlFor="uq">{t(COPY.search)}</label>
            <input
              id="uq"
              type="search"
              value={search}
              placeholder={t(COPY.searchPh)}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="us">{t(COPY.statusL)}</label>
            <select
              id="us"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="">{t(COPY.all)}</option>
              <option value="ACTIVE">{t(COPY.active)}</option>
              <option value="DISABLED">{t(COPY.disabled)}</option>
            </select>
          </div>
        </div>

        <DataTable
          rows={rows}
          columns={columns}
          empty={COPY.empty}
          onRowClick={(u) => {
            setFlash(null);
            setDrawer({ mode: 'edit', userId: u.userId });
          }}
        />
        <Pager
          total={users.data?.total ?? 0}
          shown={rows.length}
          offset={paging.offset}
          note={rows.length === 0 && paging.offset === 0 ? COPY.empty : undefined}
          onPrev={paging.prev}
          onNext={paging.next}
        />
      </section>

      <Drawer
        open={drawer !== null}
        title={drawer?.mode === 'create' ? COPY.newTitle : (selected?.displayName ?? '')}
        onClose={() => setDrawer(null)}
      >
        {drawer?.mode === 'create' ? (
          <NewUserForm
            onOpened={(r) => {
              opened(r);
              setDrawer(null);
            }}
          />
        ) : null}
        {selected ? (
          <UserDetail
            // Keyed, so the form never shows the previous person's name while the next one loads.
            key={selected.userId}
            user={selected}
            allRoles={roles.data?.rows ?? []}
            onOpened={opened}
            onChanged={changed}
            onEnded={(n) => {
              setFlash({ ended: n });
              refresh();
            }}
          />
        ) : null}
      </Drawer>
    </div>
  );
}

function Failure({ error }: { readonly error: unknown }) {
  const t = useT();
  if (!error) return null;
  return (
    <div className="callout" role="alert">
      <span>
        <b>{t(COPY.failedTo)}</b> {error instanceof Error ? error.message : String(error)}
        {isApiError(error) && error.requestId ? (
          <span className="st-sub mono">{error.requestId}</span>
        ) : null}
      </span>
    </div>
  );
}

function NewUserForm({ onOpened }: { readonly onOpened: (r: UserChangeResult) => void }) {
  const t = useT();
  const needsApproval = useApprovalRequired('USER_CREATE');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const create = useMutation({
    mutationFn: () =>
      createUser({
        email: email.trim().toLowerCase(),
        displayName: displayName.trim(),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      }),
    onSuccess: onOpened,
  });
  const complete = email.trim() && displayName.trim() && (!needsApproval || reason.trim());
  const reasonField = (
    <FormField
      label={needsApproval ? COPY.reason : COPY.reasonOptional}
      htmlFor="nu-reason"
      required={needsApproval}
    >
      <textarea
        id="nu-reason"
        rows={2}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </FormField>
  );
  return (
    <div className="form">
      {needsApproval ? null : <p className="note">{t(COPY.createNow)}</p>}
      <Failure error={create.error} />
      <FormField label={COPY.email} hint={COPY.emailHint} htmlFor="nu-email" required>
        <input
          id="nu-email"
          className="mono"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </FormField>
      <FormField label={COPY.displayName} htmlFor="nu-name" required>
        <input id="nu-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      </FormField>
      {needsApproval ? <p className="note">{t(COPY.createNote)}</p> : null}
      {reasonField}
      <button
        type="button"
        className="btn primary"
        disabled={create.isPending || !complete}
        onClick={() => create.mutate()}
      >
        {t(needsApproval ? COPY.askCreate : COPY.create)}
      </button>
    </div>
  );
}

function UserDetail({
  user,
  allRoles,
  onOpened,
  onChanged,
  onEnded,
}: {
  readonly user: ConsoleUser;
  readonly allRoles: readonly { roleId: string; name: string; code: string }[];
  readonly onOpened: (r: UserChangeResult) => void;
  readonly onChanged: () => void;
  readonly onEnded: (n: number) => void;
}) {
  const t = useT();
  const [displayName, setDisplayName] = useState(user.displayName);
  const [roleId, setRoleId] = useState('');
  const grantNeedsApproval = useApprovalRequired('ROLE_GRANT');
  const reactivateNeedsApproval = useApprovalRequired('USER_REACTIVATE');
  const resetNeedsApproval = useApprovalRequired('CREDENTIAL_RESET');

  const update = useMutation({
    mutationFn: () =>
      updateUser(user.userId, {
        ...(displayName.trim() !== user.displayName ? { displayName: displayName.trim() } : {}),
      }),
    onSuccess: onChanged,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeRole(user.userId, id),
    onSuccess: onChanged,
  });
  const disable = useMutation({
    mutationFn: (reason: string) => disableUser(user.userId, reason || undefined),
    onSuccess: onChanged,
  });
  const reactivate = useMutation({
    mutationFn: (reason: string) => reactivateUser(user.userId, reason || undefined),
    onSuccess: onOpened,
  });
  const grant = useMutation({
    mutationFn: (reason: string) => grantRole(user.userId, roleId, reason || undefined),
    onSuccess: (r) => {
      setRoleId('');
      onOpened(r);
    },
  });
  const reset = useMutation({
    mutationFn: (reason: string) => resetCredential(user.userId, reason || undefined),
    onSuccess: onOpened,
  });
  const signOut = useMutation({
    mutationFn: () => endUserSessions(user.userId),
    onSuccess: (r) => onEnded(r.ended),
  });

  const changedForm = displayName.trim() !== user.displayName;
  const available = allRoles.filter((r) => !user.roles.some((h) => h.roleId === r.roleId));
  const error =
    update.error ??
    revoke.error ??
    disable.error ??
    reactivate.error ??
    grant.error ??
    reset.error ??
    signOut.error;

  return (
    <div className="form">
      <Failure error={error} />

      <div className="sec">
        <h4>{t(COPY.details)}</h4>
        <p className="st-sub mono">{user.username}</p>
        <FormField label={COPY.displayName} htmlFor="ud-name" required>
          <input
            id="ud-name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </FormField>
        <button
          type="button"
          className="btn"
          disabled={update.isPending || !changedForm || !displayName.trim()}
          onClick={() => update.mutate()}
        >
          {t(COPY.save)}
        </button>
      </div>

      <div className="sec">
        <h4>{t(COPY.rolesTitle)}</h4>
        {user.roles.length === 0 ? <p className="note">{t(COPY.noRoles)}</p> : null}
        {user.roles.map((r) => (
          <div key={r.roleId} className="btnrow" style={{ alignItems: 'center' }}>
            <span className="chip">{r.name}</span>
            <ConfirmButton
              label={COPY.remove}
              question={COPY.removeQ}
              tone="warn"
              pending={revoke.isPending}
              onConfirm={() => revoke.mutate(r.roleId)}
            />
          </div>
        ))}
        {user.status === 'ACTIVE' && available.length > 0 ? (
          <>
            <FormField label={COPY.addRole} htmlFor="ud-role">
              <select id="ud-role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                <option value="">{t(COPY.pickRole)}</option>
                {available.map((r) => (
                  <option key={r.roleId} value={r.roleId}>
                    {r.name}
                  </option>
                ))}
              </select>
            </FormField>
            {roleId ? (
              <ReasonAction
                label={grantNeedsApproval ? COPY.addRole : COPY.addRoleNow}
                hint={grantNeedsApproval ? COPY.reactivateHint : COPY.nowHint}
                tone="primary"
                required={grantNeedsApproval}
                pending={grant.isPending}
                onSubmit={(reason) => grant.mutateAsync(reason)}
              />
            ) : null}
          </>
        ) : null}
      </div>

      <div className="sec">
        <h4>{t(COPY.accountTitle)}</h4>
        {user.status === 'ACTIVE' ? (
          <ReasonAction
            label={COPY.disable}
            hint={COPY.disableHint}
            tone="danger"
            required={false}
            pending={disable.isPending}
            onSubmit={(reason) => disable.mutateAsync(reason)}
          />
        ) : (
          <ReasonAction
            label={reactivateNeedsApproval ? COPY.reactivate : COPY.reactivateNow}
            hint={reactivateNeedsApproval ? COPY.reactivateHint : COPY.nowHint}
            tone="primary"
            required={reactivateNeedsApproval}
            pending={reactivate.isPending}
            onSubmit={(reason) => reactivate.mutateAsync(reason)}
          />
        )}
        <ReasonAction
          label={resetNeedsApproval ? COPY.reset : COPY.resetNow}
          hint={resetNeedsApproval ? COPY.resetHint : COPY.resetNowHint}
          tone="warn"
          required={resetNeedsApproval}
          pending={reset.isPending}
          onSubmit={(reason) => reset.mutateAsync(reason)}
        />
        <ConfirmButton
          label={COPY.signOutAll}
          question={COPY.signOutQ}
          tone="warn"
          pending={signOut.isPending}
          onConfirm={() => signOut.mutate()}
        />
      </div>
    </div>
  );
}
