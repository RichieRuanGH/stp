import type { Bilingual } from '@stp/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { isApiError } from '../../api/errors';
import { listZaiLinks, type ZaiLink, type ZaiLinkList } from '../../api/zai-users';
import type { ZaiEnvironment } from '../../api/zai';
import { useT } from '../../app/lang-state';
import { SideNotice, SideNoticeStack, type SideNoticeTone } from '../../components/SideNotice';

/** The Zai users and accounts pages read the same list, so it has one query key and one cache. */
export const LINKS_KEY = ['zai-links'] as const;

/** The list, only for someone allowed to see it. Pay-in details are in it, so it is not kept once the page is left. */
export function useZaiLinks(allowed: boolean) {
  return useQuery({ queryKey: LINKS_KEY, queryFn: listZaiLinks, enabled: allowed, gcTime: 0 });
}

const COPY = {
  noValid: {
    en: 'No valid credential is enabled. Please check.',
    zh: '未有有效凭证开启，请确认检查。',
  },
  environment: { en: 'Environment', zh: '环境' },
  prelive: { en: 'Pre-live', zh: 'Pre-live' },
  production: { en: 'Production', zh: 'Production' },
  onlyThis: {
    en: 'Only this environment’s users are listed.',
    zh: '只列出此环境下的用户。',
  },
  held: { en: 'On hold', zh: '被冻结' },
  notRead: { en: 'Not read yet', zh: '尚未读取' },
  close: { en: 'Close', zh: '关闭' },
} as const;

export const envLabel = (e: ZaiEnvironment): Bilingual =>
  e === 'PRODUCTION' ? COPY.production : COPY.prelive;

export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : '');

/** Cents as dollars, for a Zai balance. */
export const dollars = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));

/** The failure's request id, so a person can quote it. */
export function RequestId({ error }: { readonly error: unknown }) {
  return isApiError(error) && error.requestId ? (
    <span className="st-sub mono">{error.requestId}</span>
  ) : null;
}

/**
 * Where the user is in Zai's review, and whether Zai is holding them. Only `approved` is good news:
 * the others are not yet able to receive, which is why they are not drawn as done.
 */
export function StatePill({
  state,
  held,
}: {
  readonly state: string | null;
  readonly held: boolean | null;
}) {
  const t = useT();
  if (state === null) return <span className="st-sub">{t(COPY.notRead)}</span>;
  return (
    <>
      <span className={`st ${state === 'approved' ? 's-done' : 's-wait'}`}>{state}</span>
      {held ? <span className="st s-fail">{t(COPY.held)}</span> : null}
    </>
  );
}

/** Whether the list is for a live connection: if not, the one line that says to check. Else which environment this is. */
export function ConnectionBanner({ list }: { readonly list: ZaiLinkList }) {
  const t = useT();
  if (!list.connected || !list.environment) {
    return (
      <div className="callout" role="alert">
        <span>{t(COPY.noValid)}</span>
      </div>
    );
  }
  return (
    <div className="callout info" role="status">
      <span>
        <b>{t(COPY.environment)}:</b> {t(envLabel(list.environment))}
        {list.credentialName ? ` (${list.credentialName})` : ''}
        <span className="st-sub">{t(COPY.onlyThis)}</span>
      </span>
    </div>
  );
}

/** What the cards say. Kept as data so a language switch applies to a card already shown. */
export type Toast = {
  readonly id: number;
  readonly tone: SideNoticeTone;
  readonly title: Bilingual;
  readonly text: string;
};

export function useToasts() {
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const next = useRef(0);
  const push = useCallback((tone: SideNoticeTone, title: Bilingual, text: string) => {
    setToasts((l) => [...l, { id: next.current++, tone, title, text }]);
  }, []);
  const dismiss = useCallback((id: number) => setToasts((l) => l.filter((n) => n.id !== id)), []);
  return { toasts, push, dismiss };
}

/** The right-hand cards that go away by themselves after three seconds. */
export function ToastStack({
  toasts,
  dismiss,
}: {
  readonly toasts: readonly Toast[];
  readonly dismiss: (id: number) => void;
}) {
  const t = useT();
  return (
    <SideNoticeStack>
      {toasts.map((n) => (
        <SideNotice
          key={n.id}
          tone={n.tone}
          title={t(n.title)}
          closeLabel={t(COPY.close)}
          onDismiss={() => dismiss(n.id)}
        >
          <span>{n.text}</span>
        </SideNotice>
      ))}
    </SideNoticeStack>
  );
}

/** A link's BPAY biller code and reference on one line, or why there is none. */
export function BpayCell({ link }: { readonly link: ZaiLink }) {
  const t = useT();
  if (link.bpay?.billerCode && link.bpay.crn) {
    return (
      <span className="mono">
        {link.bpay.billerCode} · {link.bpay.crn}
      </span>
    );
  }
  return (
    <span className="st-sub">
      {t(
        link.canReceive
          ? { en: 'Not read yet — Refresh', zh: '尚未读取，请点刷新' }
          : { en: 'Hidden until approved', zh: '批准前不显示' },
      )}
    </span>
  );
}

/** A link's virtual account on one line, or why there is nothing to show. */
export function VirtualAccountCell({ link }: { readonly link: ZaiLink }) {
  const t = useT();
  const va = link.virtualAccount;
  if (!va) return <span className="st-sub">—</span>;
  if (va.bsb === null || va.accountNumber === null) {
    return (
      <>
        <span className="st s-wait">{va.status}</span>
        <span className="st-sub">{t({ en: 'Hidden until approved', zh: '批准前不显示' })}</span>
      </>
    );
  }
  return (
    <>
      <span className="mono">
        {va.bsb} · {va.accountNumber}
      </span>
      <span className={`st ${va.status === 'active' ? 's-done' : 's-wait'}`}>{va.status}</span>
    </>
  );
}
