import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  getRiskPolicy,
  updateRiskPolicy,
  type RiskPolicy,
  type RiskPolicyPatch,
} from '../../api/risk';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';
import { PageHead } from '../../components/PageHead';
import { wholeNumber } from '../../lib/whole-number';

const COPY = {
  title: { en: 'Risk review settings', zh: '风控审核设置' },
  lead: {
    en: 'How long the risk party has to answer, and what can be done when it does not. Every change is recorded.',
    zh: '风控方的应答时限，以及它没有答复时可以怎么办。每次修改都会留下记录。',
  },
  enabled: { en: 'Show reviews to the risk party', zh: '向风控方开放审核' },
  enabledHint: {
    en: 'Switching this off hides every review and report from the risk party. Nothing is released by it: reviews still time out.',
    zh: '关闭后风控方看不到任何审核和回执。这不会放行任何单据：审核照常超时。',
  },
  timeoutDeposit: { en: 'Deposit answer time (minutes)', zh: '入金应答时限（分钟）' },
  timeoutWithdrawal: { en: 'Withdrawal answer time (minutes)', zh: '出金应答时限（分钟）' },
  timeoutHint: {
    en: 'Counted from when the review is opened. Applies to reviews opened after the change.',
    zh: '从审核开出的时刻算起。只对修改后开出的审核生效。',
  },
  reReview: { en: 'Allow re-review', zh: '允许复审' },
  reReviewHint: {
    en: 'Lets an operator send a rejected or timed-out item to the risk party again.',
    zh: '允许运营把被拒绝或超时的单据再次交给风控方。',
  },
  overrideMin: { en: 'Timeouts before a local release', zh: '本地放行前所需超时次数' },
  overrideMinHint: {
    en: 'A timed-out review can be released by two people only after it has timed out this many times.',
    zh: '同一单据超时达到这个次数后，才可以由两个人在本地放行。',
  },
  overdue: { en: 'Report confirmation overdue after (minutes)', zh: '回执确认超期（分钟）' },
  overdueHint: {
    en: 'Only marks a completion report the risk party has not confirmed. Nothing waits on it.',
    zh: '只用来标记风控方尚未确认的回执。没有任何流程会等待它。',
  },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved.', zh: '已保存。' },
  working: { en: 'Working…', zh: '处理中…' },
  failed: { en: 'Could not save:', zh: '保存失败：' },
  readOnly: {
    en: 'You can read these settings but not change them.',
    zh: '你可以查看这些设置，但不能修改。',
  },
  updated: { en: 'Last changed', zh: '最后修改' },
  notWhole: {
    en: 'Use whole numbers only (digits, no units).',
    zh: '只能填整数（数字，不带单位）。',
  },
  nothing: { en: 'Nothing has changed.', zh: '没有任何修改。' },
} as const satisfies Record<string, Bilingual>;

type Draft = {
  enabled: boolean;
  timeoutMinutesDeposit: string;
  timeoutMinutesWithdrawal: string;
  reReviewEnabled: boolean;
  overrideMinTimeouts: string;
  completionAckOverdueMinutes: string;
};

/**
 * Only what the person changed, because the API takes only what changes: sending the whole form
 * would put back, unseen, a setting someone else changed since this page was loaded.
 * `null` when a number is not a whole number, so nothing is sent for it.
 */
function patchOf(base: RiskPolicy, d: Draft): RiskPolicyPatch | null {
  const patch: { -readonly [K in keyof RiskPolicyPatch]: RiskPolicyPatch[K] } = {};
  if (d.enabled !== base.enabled) patch.enabled = d.enabled;
  if (d.reReviewEnabled !== base.reReviewEnabled) patch.reReviewEnabled = d.reReviewEnabled;
  const numbers = [
    'timeoutMinutesDeposit',
    'timeoutMinutesWithdrawal',
    'overrideMinTimeouts',
    'completionAckOverdueMinutes',
  ] as const;
  for (const key of numbers) {
    if (d[key] === String(base[key])) continue;
    const value = wholeNumber(d[key]);
    if (Number.isNaN(value)) return null;
    patch[key] = value;
  }
  return patch;
}

const draftOf = (p: RiskPolicy): Draft => ({
  enabled: p.enabled,
  timeoutMinutesDeposit: String(p.timeoutMinutesDeposit),
  timeoutMinutesWithdrawal: String(p.timeoutMinutesWithdrawal),
  reReviewEnabled: p.reReviewEnabled,
  overrideMinTimeouts: String(p.overrideMinTimeouts),
  completionAckOverdueMinutes: String(p.completionAckOverdueMinutes),
});

/** The risk review's control settings: Administration → Risk review settings. */
export function RiskPolicyPage() {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const canChange = can('RISK_MANAGE');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<Bilingual | null>(null);

  const policy = useQuery({ queryKey: ['risk-policy'], queryFn: getRiskPolicy });
  useEffect(() => {
    if (policy.data) setDraft(draftOf(policy.data));
  }, [policy.data]);

  const save = useMutation({
    mutationFn: (patch: RiskPolicyPatch) => updateRiskPolicy(patch),
    onSuccess: (p) => {
      queryClient.setQueryData(['risk-policy'], p);
      setSaved(true);
    },
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setSaved(false);
    setProblem(null);
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  };
  const number = (id: string, key: keyof Draft, label: Bilingual, hint?: Bilingual) =>
    draft ? (
      <FormField label={label} hint={hint} htmlFor={id}>
        <input
          id={id}
          className="mono"
          inputMode="numeric"
          disabled={!canChange}
          value={draft[key] as string}
          onChange={(e) => set(key, e.target.value as never)}
        />
      </FormField>
    ) : null;

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />
      <section className="board">
        {!canChange ? <p className="note">{t(COPY.readOnly)}</p> : null}
        {draft ? (
          <form
            className="form formcard"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setSaved(false);
              const patch = policy.data ? patchOf(policy.data, draft) : null;
              if (!patch) return setProblem(COPY.notWhole);
              if (Object.keys(patch).length === 0) return setProblem(COPY.nothing);
              setProblem(null);
              save.mutate(patch);
            }}
          >
            <div className="fg">
              <label htmlFor="rp-enabled" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  id="rp-enabled"
                  type="checkbox"
                  disabled={!canChange}
                  checked={draft.enabled}
                  onChange={(e) => set('enabled', e.target.checked)}
                />
                {t(COPY.enabled)}
              </label>
              <span className="hint">{t(COPY.enabledHint)}</span>
            </div>
            {number('rp-td', 'timeoutMinutesDeposit', COPY.timeoutDeposit, COPY.timeoutHint)}
            {number('rp-tw', 'timeoutMinutesWithdrawal', COPY.timeoutWithdrawal)}
            <div className="fg">
              <label htmlFor="rp-rr" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  id="rp-rr"
                  type="checkbox"
                  disabled={!canChange}
                  checked={draft.reReviewEnabled}
                  onChange={(e) => set('reReviewEnabled', e.target.checked)}
                />
                {t(COPY.reReview)}
              </label>
              <span className="hint">{t(COPY.reReviewHint)}</span>
            </div>
            {number('rp-om', 'overrideMinTimeouts', COPY.overrideMin, COPY.overrideMinHint)}
            {number('rp-od', 'completionAckOverdueMinutes', COPY.overdue, COPY.overdueHint)}

            {problem ? (
              <div className="callout warn" role="alert">
                <span>{t(problem)}</span>
              </div>
            ) : null}
            {save.isError ? (
              <div className="callout warn" role="alert">
                <span>
                  <b>{t(COPY.failed)}</b> {save.error instanceof Error ? save.error.message : null}
                </span>
              </div>
            ) : null}
            {saved ? (
              <div className="callout" role="status">
                <span>{t(COPY.saved)}</span>
              </div>
            ) : null}
            {canChange ? (
              <div className="btnrow">
                <button type="submit" className="btn primary" disabled={save.isPending}>
                  {t(save.isPending ? COPY.working : COPY.save)}
                </button>
              </div>
            ) : null}
            {policy.data ? (
              <p className="note">
                {t(COPY.updated)}: {new Date(policy.data.updatedAt).toLocaleString()}
              </p>
            ) : null}
          </form>
        ) : null}
      </section>
    </div>
  );
}
