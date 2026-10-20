import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getHealth, type Health } from '../api/health';
import { useT } from './lang-state';

const COPY = {
  button: { en: 'Back-end status', zh: '后台服务状态' },
  title: { en: 'Back-end status', zh: '后台服务状态' },
  api: { en: 'API service', zh: 'API 服务' },
  database: { en: 'Database', zh: '数据库' },
  ok: { en: 'Healthy', zh: '正常' },
  down: { en: 'Not responding', zh: '无响应' },
  unreachable: { en: 'Unreachable', zh: '无法连接' },
  unknown: { en: 'Unknown', zh: '未知' },
  checking: { en: 'Checking…', zh: '检查中…' },
  checked: { en: 'Checked at', zh: '检查时间' },
  allOk: { en: 'All services healthy', zh: '服务全部正常' },
  problem: { en: 'A service has a problem', zh: '有服务出现问题' },
} as const;

type Tone = 'ok' | 'bad' | 'idle';

function toneOf(h: Health | undefined): Tone {
  if (!h) return 'idle';
  return h.api === 'ok' && h.database === 'ok' ? 'ok' : 'bad';
}

/**
 * A status light for the back end. Its colour is the answer at a glance; clicking it opens a
 * small window with the detail, and the window goes away when the pointer leaves (or on Escape).
 */
export function HealthStatus() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { data, isFetching, refetch } = useQuery({
    queryKey: ['health'],
    queryFn: getHealth,
    // The light should notice an outage without being clicked.
    refetchInterval: 30_000,
  });
  const tone = toneOf(data);

  return (
    <span
      className="health"
      onMouseLeave={() => setOpen(false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <button
        type="button"
        className={`healthbtn ${tone}`}
        aria-label={t(COPY.button)}
        aria-expanded={open}
        title={t(COPY.button)}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void refetch();
        }}
      >
        <span className="healthdot" />
      </button>
      {open ? (
        <div className="healthpop" role="status">
          <b>{t(COPY.title)}</b>
          <span className={`healthsum ${tone}`}>
            {data ? t(tone === 'ok' ? COPY.allOk : COPY.problem) : t(COPY.checking)}
          </span>
          <Row label={t(COPY.api)} value={data?.api} pending={isFetching && !data} />
          <Row label={t(COPY.database)} value={data?.database} pending={isFetching && !data} />
          {data ? (
            <span className="healthtime">
              {t(COPY.checked)} {data.checkedAt.toLocaleTimeString()}
            </span>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}

function Row({
  label,
  value,
  pending,
}: {
  readonly label: string;
  readonly value: 'ok' | 'down' | 'unreachable' | 'unknown' | undefined;
  readonly pending: boolean;
}) {
  const t = useT();
  const tone: Tone = value === undefined ? 'idle' : value === 'ok' ? 'ok' : 'bad';
  return (
    <span className="healthrow">
      <span>{label}</span>
      <span className={`healthval ${tone}`}>
        {value === undefined ? (pending ? t(COPY.checking) : '—') : t(COPY[value])}
      </span>
    </span>
  );
}
