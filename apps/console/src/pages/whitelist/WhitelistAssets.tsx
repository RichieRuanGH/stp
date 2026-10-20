import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { WhitelistEntry } from '../../api/types';
import { addWhitelistAssets, listAccountAssets, updateWhitelistEntry } from '../../api/whitelist';
import { useT } from '../../app/lang-state';
import { useApprovalRequired } from '../../app/use-approval-required';
import { ApprovalField } from '../../components/ApprovalField';
import { ConfirmButton } from '../../components/ConfirmButton';

const COPY = {
  title: { en: 'Assets of this account', zh: '该账户的资产' },
  hint: {
    en: 'Each asset is its own entry. Adding makes a new entry; removing switches that asset’s entry off.',
    zh: '每个资产是一条独立的白名单。添加会新增一条，移除会停用该资产对应的条目。',
  },
  removed: { en: 'Removed', zh: '已移除' },
  remove: { en: 'Remove', zh: '移除' },
  removeQ: {
    en: 'Switch this asset off? Deposits from this account stop matching it for this asset’s entry.',
    zh: '停用该资产？该资产对应的条目将不再用于识别付款方。',
  },
  add: { en: 'Add asset', zh: '添加资产' },
  adding: { en: 'Adding…', zh: '添加中…' },
  placeholder: { en: 'e.g. USD', zh: '例如 USD' },
  failed: { en: 'Could not change the assets:', zh: '资产修改失败：' },
  asked: {
    en: 'Asked for. Nothing is added until a second person approves it.',
    zh: '已提交申请，需第二个人批准后才会新增。',
  },
} as const;

/**
 * The assets (currencies) an account is whitelisted for, in the edit drawer: one entry each.
 * Adding creates a new entry; removing switches that asset's entry off, never deletes it.
 */
export function WhitelistAssets({
  entry,
  onRemovedSelf,
  onRequested,
}: {
  readonly entry: WhitelistEntry;
  /** The entry open in the drawer was the one removed. */
  readonly onRemovedSelf: () => void;
  readonly onRequested: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const needsApproval = useApprovalRequired('WHITELIST_CREATE');
  const [asset, setAsset] = useState('');
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const [asked, setAsked] = useState(false);

  const assets = useQuery({
    queryKey: ['whitelist-assets', entry.entryId],
    queryFn: () => listAccountAssets(entry.entryId),
  });
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['whitelist-assets'] }),
      queryClient.invalidateQueries({ queryKey: ['whitelist'] }),
      queryClient.invalidateQueries({ queryKey: ['whitelist-counts'] }),
    ]);
  };

  const add = useMutation({
    mutationFn: () =>
      addWhitelistAssets(entry.entryId, {
        currencies: [asset.trim()],
        ...(needsApproval ? { reason: reason.trim() } : {}),
      }),
    onSuccess: async (made) => {
      setAsset('');
      setReason('');
      setAsked(made.requestIds.length > 0);
      if (made.requestIds.length > 0) onRequested();
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (entryId: string) => updateWhitelistEntry(entryId, { status: 'DISABLED' }),
    onSuccess: async (_made, entryId) => {
      await refresh();
      if (entryId === entry.entryId) onRemovedSelf();
    },
  });

  const error = add.error ?? remove.error;
  return (
    <div className="fg">
      <span className="flabel">{t(COPY.title)}</span>
      <p className="note">{t(COPY.hint)}</p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
        {(assets.data ?? []).map((a) => (
          <li
            key={a.entryId}
            style={{
              display: 'flex',
              gap: 12,
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span>
              <b className="mono">{a.currency}</b>
              {a.status === 'DISABLED' ? <span className="st-sub">{t(COPY.removed)}</span> : null}
            </span>
            {a.status === 'ACTIVE' ? (
              <ConfirmButton
                label={COPY.remove}
                question={COPY.removeQ}
                tone="warn"
                pending={remove.isPending}
                onConfirm={() => remove.mutate(a.entryId)}
              />
            ) : null}
          </li>
        ))}
      </ul>

      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <input
          aria-label={t(COPY.add)}
          className="mono"
          autoComplete="off"
          style={{ flex: 1 }}
          placeholder={t(COPY.placeholder)}
          value={asset}
          onChange={(e) => setAsset(e.target.value)}
        />
      </div>
      {needsApproval ? (
        <ApprovalField
          idPrefix="asset"
          value={reason}
          onChange={setReason}
          missing={reasonMissing}
        />
      ) : null}
      <div style={{ marginTop: 8 }}>
        <button
          type="button"
          className="btn primary"
          disabled={add.isPending || !asset.trim()}
          onClick={() => {
            if (needsApproval && !reason.trim()) {
              setReasonMissing(true);
              return;
            }
            setReasonMissing(false);
            setAsked(false);
            add.mutate();
          }}
        >
          {t(add.isPending ? COPY.adding : COPY.add)}
        </button>
      </div>
      {asked ? (
        <div className="callout" role="status" style={{ marginTop: 8 }}>
          <span>{t(COPY.asked)}</span>
        </div>
      ) : null}
      {error ? (
        <div className="callout" role="alert" style={{ marginTop: 8 }}>
          <span>
            <b>{t(COPY.failed)}</b> {error.message}
          </span>
        </div>
      ) : null}
    </div>
  );
}
