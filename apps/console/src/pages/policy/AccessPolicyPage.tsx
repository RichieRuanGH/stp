import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { isApiError } from '../../api/errors';
import {
  getSecurityPolicy,
  listApprovalPolicy,
  setApprovalMode,
  updateSecurityPolicy,
  type ApprovalMode,
  type ApprovalPolicyItem,
  type SecurityPolicy,
} from '../../api/iam';
import { useT } from '../../app/lang-state';
import { ConfirmButton } from '../../components/ConfirmButton';
import { FormField } from '../../components/FormField';
import { PageHead } from '../../components/PageHead';
import { wholeNumber } from '../../lib/whole-number';

const COPY = {
  title: { en: 'Access policy', zh: '访问策略' },
  lead: {
    en: 'How people sign in, and which changes need a second person. Changes here take effect at once and are logged.',
    zh: '登录规则，以及哪些变更需要第二个人审批。这里的修改立即生效并记入日志。',
  },
  signIn: { en: 'Sign-in rules', zh: '登录规则' },
  idle: { en: 'Idle timeout (minutes)', zh: '空闲超时（分钟）' },
  idleHint: { en: '5 to 120', zh: '5–120' },
  absolute: { en: 'Longest session (minutes)', zh: '会话最长时长（分钟）' },
  absoluteHint: { en: '60 to 1440, and above the idle timeout', zh: '60–1440，且大于空闲超时' },
  single: { en: 'One session per person', zh: '每人只允许一个会话' },
  singleHint: {
    en: 'Signing in elsewhere signs out the first session.',
    zh: '在别处登录会使之前的会话下线。',
  },
  failures: { en: 'Failed sign-ins before a lock', zh: '锁定前允许的登录失败次数' },
  failuresHint: { en: '3 to 10', zh: '3–10' },
  lock: { en: 'Lock time (minutes)', zh: '锁定时长（分钟）' },
  lockHint: { en: '5 to 1440', zh: '5–1440' },
  retention: { en: 'Delete closed customers after (days)', zh: '已关闭客户保留天数（之后删除）' },
  retentionHint: {
    en: '1 to 3650. A closed customer is removed from every list and menu this long after it was closed. Its history is kept.',
    zh: '1–3650。客户关闭满这么多天后，从所有列表和下拉菜单中移除，历史记录保留。',
  },
  minLength: { en: 'Minimum password length', zh: '密码最短长度' },
  minLengthHint: {
    en: '10 to 20. Applies when someone chooses a new password; existing passwords are not checked. A password is at most 20 characters and must contain an upper-case letter, a lower-case letter and a special character: those are fixed.',
    zh: '10–20。在设置新密码时生效，不检查已有密码。密码最长 20 位，且必须同时包含大写字母、小写字母和特殊字符，这些是固定规则。',
  },
  expiry: { en: 'Approval requests expire after (hours)', zh: '审批请求过期时间（小时）' },
  expiryHint: { en: '1 to 168. Leave empty for never.', zh: '1–168。留空表示永不过期。' },
  ip: { en: 'IP allowlist', zh: 'IP 白名单' },
  ipOn: { en: 'On (managed in the database for now)', zh: '已启用（目前在数据库中维护）' },
  ipOff: { en: 'Off (managed in the database for now)', zh: '未启用（目前在数据库中维护）' },
  save: { en: 'Save sign-in rules', zh: '保存登录规则' },
  saved: { en: 'Saved.', zh: '已保存。' },
  approvalsTitle: { en: 'Approval Setting', zh: '审批设置' },
  approvalsNote: {
    en: 'Dual approval: the change is asked for, and a different person with the approve permission makes it. Log only: it applies at once and is logged. Requests already waiting are not affected by a switch. With a kind on log only, one person can do it alone, so it is logged under their name. Exception: Local risk release always needs two people; its switch only decides whether that path exists (Always or Off).',
    zh: '双人审批：先提出申请，由另一位有审批权限的人批准后才生效。只记日志：立即生效并记录。切换不影响已在等待的请求。设为只记日志后，一个人即可单独完成该类变更，并以其名义记入日志。例外：“Local risk release”（风控超时后的本地放行）永远需要两个人，这一行的开关只决定这条路径是否可用（始终可用 / 已关闭）。',
  },
  dual: { en: 'Dual approval', zh: '双人审批' },
  logOnly: { en: 'Log only', zh: '只记日志' },
  locked: { en: 'Always', zh: '固定' },
  toDual: { en: 'Switch to dual approval', zh: '改为双人审批' },
  toLog: { en: 'Switch to log only', zh: '改为只记日志' },
  toDualQ: {
    en: 'From now on this change is only asked for, and a second person has to approve it.',
    zh: '之后这类变更只会先提出申请，需要第二个人批准才生效。',
  },
  toLogQ: {
    en: 'From now on this change applies at once, without a second person.',
    zh: '之后这类变更将立即生效，不再需要第二个人。',
  },
  releaseOn: { en: 'Always', zh: '始终可用' },
  releaseOff: { en: 'Off', zh: '已关闭' },
  releaseTurnOff: { en: 'Turn off', zh: '关闭' },
  releaseTurnOn: { en: 'Turn on', zh: '开启' },
  releaseOffQ: {
    en: 'From now on a risk review that timed out can no longer be released locally, and a request already waiting fails when it is approved. Timed-out items can only be sent for review again, marked failed or cancelled.',
    zh: '之后风控审核超时的单子不能再走本地放行；已在等待的申请批准时会失败。超时的单子只能再次送审、标记失败或取消。',
  },
  releaseOnQ: {
    en: 'From now on a risk review that timed out can be released locally. A different person with the approve permission is still always needed.',
    zh: '之后风控审核超时的单子可以走本地放行，仍然始终需要另一位有批准权限的人。',
  },
  failedTo: { en: 'Could not do that:', zh: '操作失败：' },
} as const satisfies Record<string, Bilingual>;

/** Whole numbers only: these are minutes and counts, never money (see `lib/whole-number.ts`). */
const whole = wholeNumber;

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

export function AccessPolicyPage() {
  const t = useT();
  const policy = useQuery({ queryKey: ['security-policy'], queryFn: getSecurityPolicy });
  const approvals = useQuery({ queryKey: ['approval-policy'], queryFn: listApprovalPolicy });

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />
      <section className="board" style={{ padding: 16 }}>
        <h3>{t(COPY.signIn)}</h3>
        {policy.data ? <SecurityForm key={policy.data.updatedAt} policy={policy.data} /> : null}
        <Failure error={policy.error} />
      </section>
      <section className="board" style={{ padding: 16, marginTop: 16 }}>
        <h3>{t(COPY.approvalsTitle)}</h3>
        <p className="note">{t(COPY.approvalsNote)}</p>
        <Failure error={approvals.error} />
        {(approvals.data?.rows ?? []).map((row) => (
          <ApprovalRow key={row.requestType} row={row} />
        ))}
      </section>
    </div>
  );
}

function SecurityForm({ policy }: { readonly policy: SecurityPolicy }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [idle, setIdle] = useState(String(policy.idleTimeoutMin));
  const [absolute, setAbsolute] = useState(String(policy.absoluteTimeoutMin));
  const [single, setSingle] = useState(policy.singleSession);
  const [failures, setFailures] = useState(String(policy.maxFailedLogins));
  const [lock, setLock] = useState(String(policy.lockoutMin));
  const [minLength, setMinLength] = useState(String(policy.passwordMinLength));
  const [expiry, setExpiry] = useState(
    policy.approvalExpiryHours === null ? '' : String(policy.approvalExpiryHours),
  );
  const [retention, setRetention] = useState(String(policy.closedCustomerRetentionDays));
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      updateSecurityPolicy({
        idleTimeoutMin: whole(idle),
        absoluteTimeoutMin: whole(absolute),
        singleSession: single,
        maxFailedLogins: whole(failures),
        lockoutMin: whole(lock),
        passwordMinLength: whole(minLength),
        approvalExpiryHours: expiry.trim() === '' ? null : whole(expiry),
        closedCustomerRetentionDays: whole(retention),
      }),
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['security-policy'] });
    },
  });

  const number = (
    id: string,
    label: Bilingual,
    hint: Bilingual,
    v: string,
    set: (s: string) => void,
  ) => (
    <FormField label={label} hint={hint} htmlFor={id} required>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        value={v}
        onChange={(e) => set(e.target.value)}
      />
    </FormField>
  );

  return (
    <div className="form">
      {saved ? (
        <div className="callout" role="status">
          <span>{t(COPY.saved)}</span>
        </div>
      ) : null}
      <Failure error={save.error} />
      {number('sp-idle', COPY.idle, COPY.idleHint, idle, setIdle)}
      {number('sp-abs', COPY.absolute, COPY.absoluteHint, absolute, setAbsolute)}
      <FormField label={COPY.single} hint={COPY.singleHint} htmlFor="sp-single">
        <input
          id="sp-single"
          type="checkbox"
          checked={single}
          onChange={(e) => setSingle(e.target.checked)}
          style={{ width: 'auto' }}
        />
      </FormField>
      {number('sp-fail', COPY.failures, COPY.failuresHint, failures, setFailures)}
      {number('sp-lock', COPY.lock, COPY.lockHint, lock, setLock)}
      {number('sp-min', COPY.minLength, COPY.minLengthHint, minLength, setMinLength)}
      <FormField label={COPY.expiry} hint={COPY.expiryHint} htmlFor="sp-exp">
        <input
          id="sp-exp"
          type="number"
          inputMode="numeric"
          value={expiry}
          onChange={(e) => setExpiry(e.target.value)}
        />
      </FormField>
      {number('sp-ret', COPY.retention, COPY.retentionHint, retention, setRetention)}
      <p className="note">
        {t(COPY.ip)}: {t(policy.ipAllowlistEnabled ? COPY.ipOn : COPY.ipOff)}
      </p>
      <div className="btnrow">
        <button
          type="button"
          className="btn primary"
          disabled={save.isPending}
          onClick={() => {
            setSaved(false);
            save.mutate();
          }}
        >
          {t(COPY.save)}
        </button>
      </div>
    </div>
  );
}

function ApprovalRow({ row }: { readonly row: ApprovalPolicyItem }) {
  const t = useT();
  const queryClient = useQueryClient();
  const set = useMutation({
    mutationFn: (mode: ApprovalMode) => setApprovalMode(row.requestType, mode),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['approval-policy'] }),
  });
  const dual = row.mode === 'DUAL_APPROVAL';
  // A local release of a risk review is never done by one person, so its switch is not "who must
  // approve" but whether the local path exists at all: on ("Always") by default, or off.
  const release = row.requestType === 'RISK_OVERRIDE';
  const modeLabel = release
    ? dual
      ? COPY.releaseOn
      : COPY.releaseOff
    : dual
      ? COPY.dual
      : COPY.logOnly;
  const buttonLabel = release
    ? dual
      ? COPY.releaseTurnOff
      : COPY.releaseTurnOn
    : dual
      ? COPY.toLog
      : COPY.toDual;
  const question = release
    ? dual
      ? COPY.releaseOffQ
      : COPY.releaseOnQ
    : dual
      ? COPY.toLogQ
      : COPY.toDualQ;
  return (
    <div className="policy-row">
      <span>
        <b>{row.name}</b>
        <span className="st-sub">{row.description}</span>
        <Failure error={set.error} />
      </span>
      <span className={`st policy-mode ${dual ? 's-done' : 's-wait'}`}>{t(modeLabel)}</span>
      {row.locked ? (
        <span className="st-sub policy-switch policy-locked">{t(COPY.locked)}</span>
      ) : (
        <span className="policy-switch">
          <ConfirmButton
            label={buttonLabel}
            question={question}
            tone={dual ? 'warn' : 'primary'}
            pending={set.isPending}
            onConfirm={() => set.mutate(dual ? 'LOG_ONLY' : 'DUAL_APPROVAL')}
          />
        </span>
      )}
    </div>
  );
}
