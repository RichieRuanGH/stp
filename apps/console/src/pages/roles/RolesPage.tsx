import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { isApiError } from '../../api/errors';
import {
  createRole,
  deleteRole,
  listPermissions,
  listRoles,
  updateRole,
  type Permission,
  type Role,
} from '../../api/iam';
import { useT } from '../../app/lang-state';
import { ConfirmButton } from '../../components/ConfirmButton';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { FormField } from '../../components/FormField';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';

const COPY = {
  title: { en: 'Roles and permissions', zh: '角色与权限' },
  lead: {
    en: 'A role is a set of permissions; a person can hold several, and what they may do is the union. Changing a role takes effect at their next request and is logged. Permissions themselves are fixed by the system.',
    zh: '角色是一组权限；一个人可以有多个角色，权限取并集。修改角色在其下一次请求时生效并记入日志。权限本身由系统固定。',
  },
  newRole: { en: 'New role', zh: '新建角色' },
  empty: { en: 'No roles.', zh: '暂无角色。' },
  cols: {
    role: { en: 'Role', zh: '角色' },
    perms: { en: 'Permissions', zh: '权限' },
    users: { en: 'Users', zh: '人数' },
  },
  builtin: { en: 'built-in', zh: '内置' },
  none: { en: 'none', zh: '无' },
  code: { en: 'Code', zh: '代码' },
  codeHint: {
    en: 'Upper case letters, digits and _ (2 to 32), starting with a letter. Cannot be changed later.',
    zh: '大写字母、数字和 _（2–32 位），以字母开头。创建后不能修改。',
  },
  name: { en: 'Name', zh: '名称' },
  description: { en: 'Description', zh: '说明' },
  permissions: { en: 'Permissions', zh: '权限' },
  save: { en: 'Save', zh: '保存' },
  create: { en: 'Create role', zh: '创建角色' },
  delete: { en: 'Delete role', zh: '删除角色' },
  deleteQ: { en: 'Delete this role? Nobody holds it.', zh: '删除该角色？目前没有人拥有它。' },
  adminNote: {
    en: 'The built-in Admin role keeps all its permissions; you can only add to it.',
    zh: '内置的管理员角色保留全部权限，只能增加，不能减少。',
  },
  builtinNote: {
    en: 'A built-in role cannot be renamed or deleted.',
    zh: '内置角色不能改名或删除。',
  },
  saved: { en: 'Saved.', zh: '已保存。' },
  failedTo: { en: 'Could not do that:', zh: '操作失败：' },
} as const satisfies Record<string, Bilingual | Record<string, Bilingual>>;

type DrawerState = { mode: 'create' } | { mode: 'edit'; roleId: string } | null;

const GROUP: Record<string, Bilingual> = {
  DEPOSIT: { en: 'Deposits', zh: '入金' },
  CUSTOMER: { en: 'Customers', zh: '客户' },
  INBOUND: { en: 'Inbound', zh: '入站数据' },
  ADMIN: { en: 'Administration', zh: '管理' },
  AUDIT: { en: 'Audit', zh: '审计' },
};

export function RolesPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const [drawer, setDrawer] = useState<DrawerState>(null);
  const [saved, setSaved] = useState(false);

  const roles = useQuery({ queryKey: ['roles'], queryFn: listRoles });
  const permissions = useQuery({ queryKey: ['permissions'], queryFn: listPermissions });
  const rows = roles.data?.rows ?? [];
  const selected =
    drawer?.mode === 'edit' ? rows.find((r) => r.roleId === drawer.roleId) : undefined;

  const refresh = () => {
    setSaved(true);
    void queryClient.invalidateQueries({ queryKey: ['roles'] });
  };

  const columns: readonly Column<Role>[] = [
    {
      id: 'role',
      header: COPY.cols.role,
      cell: (r) => (
        <>
          <span className="cname">{r.name}</span>
          <span className="st-sub mono">
            {r.code}
            {r.builtin ? ` · ${t(COPY.builtin)}` : ''}
          </span>
        </>
      ),
    },
    {
      id: 'perms',
      header: COPY.cols.perms,
      cell: (r) =>
        r.permissions.length === 0 ? (
          <span className="st-sub">{t(COPY.none)}</span>
        ) : (
          <span style={{ whiteSpace: 'normal' }}>
            {r.permissions.map((p) => (
              <span key={p} className="chip mono" style={{ marginRight: 4 }}>
                {p}
              </span>
            ))}
          </span>
        ),
    },
    { id: 'users', header: COPY.cols.users, cell: (r) => r.users, align: 'end' },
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
              setSaved(false);
              setDrawer({ mode: 'create' });
            }}
          >
            {t(COPY.newRole)}
          </button>
        }
      />
      {saved ? (
        <div className="callout" role="status">
          <span>{t(COPY.saved)}</span>
        </div>
      ) : null}
      <ListNotice
        error={roles.error}
        notWired={false}
        onRetry={() => {
          void roles.refetch();
        }}
      />
      <section className="board" aria-label={t(COPY.title)}>
        <DataTable
          rows={rows}
          columns={columns}
          empty={COPY.empty}
          onRowClick={(r) => {
            setSaved(false);
            setDrawer({ mode: 'edit', roleId: r.roleId });
          }}
        />
      </section>

      <Drawer
        open={drawer !== null}
        title={drawer?.mode === 'create' ? COPY.newRole : (selected?.name ?? '')}
        onClose={() => setDrawer(null)}
      >
        {drawer?.mode === 'create' ? (
          <RoleForm
            permissions={permissions.data?.rows ?? []}
            onDone={() => {
              refresh();
              setDrawer(null);
            }}
          />
        ) : null}
        {selected ? (
          <RoleForm
            key={selected.roleId}
            role={selected}
            permissions={permissions.data?.rows ?? []}
            onDone={() => {
              refresh();
              setDrawer(null);
            }}
          />
        ) : null}
      </Drawer>
    </div>
  );
}

function RoleForm({
  role,
  permissions,
  onDone,
}: {
  readonly role?: Role;
  readonly permissions: readonly Permission[];
  readonly onDone: () => void;
}) {
  const t = useT();
  const [code, setCode] = useState('');
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(role?.permissions ?? []));

  const save = useMutation({
    mutationFn: async (): Promise<void> => {
      if (role) {
        await updateRole(role.roleId, {
          ...(name.trim() !== role.name ? { name: name.trim() } : {}),
          ...(description.trim() !== role.description ? { description: description.trim() } : {}),
          permissions: [...picked],
        });
        return;
      }
      await createRole({
        roleCode: code.trim(),
        name: name.trim(),
        description: description.trim(),
        permissions: [...picked],
      });
    },
    onSuccess: onDone,
  });
  const remove = useMutation({
    mutationFn: () => deleteRole(role?.roleId ?? ''),
    onSuccess: onDone,
  });

  const toggle = (c: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(c)) next.add(c);
      return next;
    });
  const groups = [...new Set(permissions.map((p) => p.group))];
  const isAdmin = role?.code === 'ADMIN';
  const error = save.error ?? remove.error;
  const complete = (role || code.trim()) && name.trim() && description.trim();

  return (
    <div className="form">
      {error ? (
        <div className="callout" role="alert">
          <span>
            <b>{t(COPY.failedTo)}</b> {error instanceof Error ? error.message : String(error)}
            {isApiError(error) && error.requestId ? (
              <span className="st-sub mono">{error.requestId}</span>
            ) : null}
          </span>
        </div>
      ) : null}
      {role?.builtin ? (
        <p className="note">{t(role.code === 'ADMIN' ? COPY.adminNote : COPY.builtinNote)}</p>
      ) : null}

      {!role ? (
        <FormField label={COPY.code} hint={COPY.codeHint} htmlFor="rl-code" required>
          <input
            id="rl-code"
            className="mono"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
          />
        </FormField>
      ) : null}
      <FormField label={COPY.name} htmlFor="rl-name" required>
        <input
          id="rl-name"
          value={name}
          disabled={role?.builtin === true}
          onChange={(e) => setName(e.target.value)}
        />
      </FormField>
      <FormField label={COPY.description} htmlFor="rl-desc" required>
        <textarea
          id="rl-desc"
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>

      <div className="sec">
        <h4>{t(COPY.permissions)}</h4>
        {groups.map((g) => (
          <fieldset key={g} style={{ border: 0, padding: 0, margin: '0 0 8px' }}>
            <legend className="st-sub">{GROUP[g] ? t(GROUP[g]) : g}</legend>
            {permissions
              .filter((p) => p.group === g)
              .map((p) => {
                const locked = isAdmin && role?.permissions.includes(p.code);
                return (
                  <label
                    key={p.code}
                    style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '3px 0' }}
                    title={p.description}
                  >
                    <input
                      type="checkbox"
                      checked={picked.has(p.code)}
                      disabled={locked}
                      onChange={() => toggle(p.code)}
                      style={{ width: 'auto' }}
                    />
                    <span className="mono">{p.code}</span>
                    <span className="st-sub" style={{ marginTop: 0 }}>
                      {p.name}
                    </span>
                  </label>
                );
              })}
          </fieldset>
        ))}
      </div>

      <div className="btnrow">
        <button
          type="button"
          className="btn primary"
          disabled={save.isPending || !complete}
          onClick={() => save.mutate()}
        >
          {t(role ? COPY.save : COPY.create)}
        </button>
      </div>
      {role && !role.builtin && role.users === 0 ? (
        <ConfirmButton
          label={COPY.delete}
          question={COPY.deleteQ}
          pending={remove.isPending}
          onConfirm={() => remove.mutate()}
        />
      ) : null}
    </div>
  );
}
