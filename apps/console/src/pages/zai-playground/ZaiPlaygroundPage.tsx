import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { isApiError } from '../../api/errors';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';
import { PageHead } from '../../components/PageHead';
import {
  listPlaygroundOperations,
  runPlaygroundOperation,
  type PlaygroundField,
  type PlaygroundOperation,
  type PlaygroundOperations,
  type PlaygroundResult,
} from './playground-api';
import s from './ZaiPlayground.module.css';

const COPY = {
  title: { en: 'Zai API test console', zh: 'Zai API 测试台' },
  lead: {
    en: 'Send the common Zai transaction calls to pre-live by hand, and see exactly what Zai answers. For quick tests while building. Nothing here is saved, and nothing is filled in for you.',
    zh: '手动向 pre-live 发送常用的 Zai 交易接口，并原样看到 Zai 的返回。用于开发时快速测试。这里不保存任何东西，也不会替你填参数。',
  },
  noPermission: {
    en: 'You need the channel-management permission to use the Zai test console.',
    zh: '使用 Zai 测试台需要渠道管理权限。',
  },
  noValid: {
    en: 'No valid credential is enabled. Please check.',
    zh: '未有有效凭证开启，请确认检查。',
  },
  production: {
    en: 'A production credential is enabled. The test console only works with pre-live, so nothing can be sent. Switch a pre-live credential on in Zai configuration.',
    zh: '当前开启的是生产凭证。测试台只能用于 pre-live，所以什么都发不出去。请到 Zai 配置里开启 pre-live 凭证。',
  },
  prelive: {
    en: 'Pre-live. Calls marked with a dot change data at Zai.',
    zh: 'Pre-live。带圆点的接口会改动 Zai 上的数据。',
  },
  loadFailed: { en: 'The list of calls could not be loaded.', zh: '接口列表加载失败。' },
  loading: { en: 'Loading…', zh: '加载中…' },
  changes: { en: 'Changes data at Zai', zh: '会改动 Zai 上的数据' },
  send: { en: 'Send', zh: '发送' },
  sending: { en: 'Sending…', zh: '发送中…' },
  clear: { en: 'Clear', zh: '清空' },
  copy: { en: 'Copy', zh: '复制' },
  copied: { en: 'Copied', zh: '已复制' },
  result: { en: 'Result', zh: '结果' },
  request: { en: 'Request sent', zh: '发出的请求' },
  response: { en: 'Zai answered', zh: 'Zai 的返回' },
  empty: { en: '(empty)', zh: '（空）' },
  none: { en: 'Nothing sent yet.', zh: '还没有发送过。' },
  history: { en: 'This visit', zh: '本次打开期间' },
  historyHint: {
    en: 'Kept in this page only: gone when you leave it.',
    zh: '只存在于这个页面：离开后就没有了。',
  },
  refused: { en: 'Zai refused it', zh: 'Zai 拒绝了' },
  ok: { en: 'Accepted', zh: '已接受' },
  notSent: { en: 'Not sent', zh: '未发送' },
  required: { en: 'Required', zh: '必填' },
  integer: { en: 'Whole number', zh: '整数' },
  pick: { en: 'Choose…', zh: '请选择…' },
} as const;

type Values = Record<string, Record<string, string>>;

const bi = (b: { readonly en: string; readonly zh: string }): Bilingual => b as Bilingual;

/**
 * The Zai test console: pick a call, type its parameters, send it to Zai pre-live, read Zai's own
 * answer. A throwaway developer tool kept apart from the rest of the Zai pages: it shares nothing
 * with them but the credential in use, and is removed by deleting this folder.
 */
export function ZaiPlaygroundPage() {
  const t = useT();
  const { can } = useAuth();
  const allowed = can('CHANNEL_MANAGE');
  const list = useQuery({
    queryKey: ['zai-playground', 'operations'],
    queryFn: listPlaygroundOperations,
    enabled: allowed,
    gcTime: 0,
  });

  const [selected, setSelected] = useState<string | null>(null);
  const [values, setValues] = useState<Values>({});
  const [history, setHistory] = useState<readonly PlaygroundResult[]>([]);
  const [shown, setShown] = useState<PlaygroundResult | null>(null);

  const data = list.data;
  const op = useMemo(
    () => data?.operations.find((o) => o.id === (selected ?? data.operations[0]?.id)) ?? null,
    [data, selected],
  );

  const run = useMutation({
    mutationFn: (o: PlaygroundOperation) => runPlaygroundOperation(o.id, values[o.id] ?? {}),
    onSuccess: (result) => {
      setShown(result);
      setHistory((h) => [result, ...h].slice(0, 50));
    },
  });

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

  const setValue = (opId: string, name: string, value: string) =>
    setValues((v) => ({ ...v, [opId]: { ...v[opId], [name]: value } }));

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />
      {list.isPending ? <p className="hint">{t(COPY.loading)}</p> : null}
      {list.isError ? (
        <div className="callout" role="alert">
          <span>{t(COPY.loadFailed)}</span>
        </div>
      ) : null}
      {data ? <Banner data={data} /> : null}
      {data && op ? (
        <div className={s['layout']}>
          <Menu
            data={data}
            current={op.id}
            onPick={(id) => {
              setSelected(id);
              run.reset();
            }}
          />
          <div className={s['main']}>
            <OperationCard
              op={op}
              data={data}
              values={values[op.id] ?? {}}
              onChange={(name, value) => setValue(op.id, name, value)}
              onClear={() => setValues((v) => ({ ...v, [op.id]: {} }))}
              onSend={() => run.mutate(op)}
              sending={run.isPending}
            />
            {run.isError ? (
              <div className="callout" role="alert">
                <span>
                  <b>{t(COPY.notSent)}:</b> {run.error.message}
                  {isApiError(run.error) && run.error.requestId ? (
                    <span className="st-sub mono"> {run.error.requestId}</span>
                  ) : null}
                </span>
              </div>
            ) : null}
            <ResultCard result={shown} operations={data.operations} />
            <HistoryCard
              history={history}
              operations={data.operations}
              current={shown}
              onPick={setShown}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Banner({ data }: { readonly data: PlaygroundOperations }) {
  const t = useT();
  if (!data.connected) {
    return (
      <div className="callout" role="alert">
        <span>{t(COPY.noValid)}</span>
      </div>
    );
  }
  if (!data.allowed) {
    return (
      <div className="callout" role="alert">
        <span>{t(COPY.production)}</span>
      </div>
    );
  }
  return (
    <div className="callout info" role="status">
      <span>
        <b>{data.credentialName ?? 'Pre-live'}.</b> {t(COPY.prelive)}
      </span>
    </div>
  );
}

function Menu({
  data,
  current,
  onPick,
}: {
  readonly data: PlaygroundOperations;
  readonly current: string;
  readonly onPick: (id: string) => void;
}) {
  const t = useT();
  return (
    <nav className={s['menu']} aria-label="Zai calls">
      {Object.entries(data.groups).map(([group, title]) => {
        const ops = data.operations.filter((o) => o.group === group);
        if (ops.length === 0) return null;
        return (
          <div key={group}>
            <div className={s['groupTitle']}>{t(bi(title))}</div>
            {ops.map((o) => (
              <button
                key={o.id}
                type="button"
                className={s['op']}
                aria-current={o.id === current}
                onClick={() => onPick(o.id)}
              >
                <span>{t(bi(o.title))}</span>
                {o.changes ? (
                  <span
                    className={s['dot']}
                    role="img"
                    aria-label={t(COPY.changes)}
                    title={t(COPY.changes)}
                  />
                ) : null}
              </button>
            ))}
          </div>
        );
      })}
    </nav>
  );
}

function OperationCard({
  op,
  data,
  values,
  onChange,
  onClear,
  onSend,
  sending,
}: {
  readonly op: PlaygroundOperation;
  readonly data: PlaygroundOperations;
  readonly values: Record<string, string>;
  readonly onChange: (name: string, value: string) => void;
  readonly onClear: () => void;
  readonly onSend: () => void;
  readonly sending: boolean;
}) {
  const t = useT();
  const [tried, setTried] = useState(false);
  const problem = (f: PlaygroundField): string | undefined => {
    const v = (values[f.name] ?? '').trim();
    if (v === '') return f.required ? t(COPY.required) : undefined;
    if (f.kind === 'integer' && !/^\d{1,15}$/.test(v)) return t(COPY.integer);
    return undefined;
  };
  const valid = op.fields.every((f) => problem(f) === undefined);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (valid && data.allowed) onSend();
  };

  return (
    <form className={s['card']} onSubmit={submit} noValidate>
      <h2>{t(bi(op.title))}</h2>
      <p className={s['summary']}>
        {t(bi(op.summary))}
        {op.note ? ` ${t(bi(op.note))}` : ''}
      </p>
      <div className={s['route']}>
        <span className={s['method']}>{op.method}</span>
        <span>{op.path}</span>
      </div>
      <div className={s['fields']}>
        {op.fields.map((f) => {
          const id = `pg-${op.id}-${f.name}`;
          const common = {
            id,
            value: values[f.name] ?? '',
            onChange: (e: { target: { value: string } }) => onChange(f.name, e.target.value),
          };
          return (
            <FormField
              key={f.name}
              htmlFor={id}
              label={bi(f.label)}
              hint={f.hint ? bi(f.hint) : undefined}
              error={tried ? problem(f) : undefined}
              required={f.required}
            >
              {f.kind === 'select' ? (
                <select {...common}>
                  <option value="">{t(COPY.pick)}</option>
                  {f.options?.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  {...common}
                  type="text"
                  inputMode={f.kind === 'integer' ? 'numeric' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.placeholder ?? ''}
                />
              )}
            </FormField>
          );
        })}
      </div>
      <div className={s['bar']}>
        <button type="submit" className="btn primary" disabled={sending || !data.allowed}>
          {t(sending ? COPY.sending : COPY.send)}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setTried(false);
            onClear();
          }}
        >
          {t(COPY.clear)}
        </button>
      </div>
    </form>
  );
}

const pretty = (v: unknown) => (v === null || v === undefined ? '' : JSON.stringify(v, null, 2));

function ResultCard({
  result,
  operations,
}: {
  readonly result: PlaygroundResult | null;
  readonly operations: readonly PlaygroundOperation[];
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  if (!result) {
    return (
      <div className={s['card']}>
        <h2>{t(COPY.result)}</h2>
        <p className={s['summary']}>{t(COPY.none)}</p>
      </div>
    );
  }
  const op = operations.find((o) => o.id === result.operationId);
  const answer = pretty(result.body);
  const copy = () => {
    void navigator.clipboard.writeText(answer).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  const sent = { query: result.request.query, body: result.request.body };
  return (
    <div className={s['card']}>
      <div className={s['resultHead']}>
        <h2 style={{ margin: 0 }}>{op ? t(bi(op.title)) : result.operationId}</h2>
        <span className={`st ${result.ok ? 's-done' : 's-fail'}`}>
          {result.status} · {t(result.ok ? COPY.ok : COPY.refused)}
        </span>
        <span className="st-sub">{result.durationMs} ms</span>
      </div>
      <div className={s['label']}>{t(COPY.request)}</div>
      <pre className={s['pre']}>
        {result.request.method} {result.request.url}
        {sent.query || sent.body ? `\n${pretty(sent)}` : ''}
      </pre>
      <div className={s['label']}>{t(COPY.response)}</div>
      <pre className={s['pre']}>{answer || t(COPY.empty)}</pre>
      <button type="button" className="btn" onClick={copy} disabled={!answer}>
        {t(copied ? COPY.copied : COPY.copy)}
      </button>
    </div>
  );
}

function HistoryCard({
  history,
  operations,
  current,
  onPick,
}: {
  readonly history: readonly PlaygroundResult[];
  readonly operations: readonly PlaygroundOperation[];
  readonly current: PlaygroundResult | null;
  readonly onPick: (r: PlaygroundResult) => void;
}) {
  const t = useT();
  if (history.length === 0) return null;
  return (
    <div className={s['card']}>
      <h2>{t(COPY.history)}</h2>
      <p className={s['summary']}>{t(COPY.historyHint)}</p>
      <ul className={s['history']}>
        {history.map((r) => {
          const op = operations.find((o) => o.id === r.operationId);
          return (
            <li key={r.sentAt + r.operationId}>
              <button type="button" aria-current={r === current} onClick={() => onPick(r)}>
                <span className="st-sub">{new Date(r.sentAt).toLocaleTimeString()}</span>
                <span>{op ? t(bi(op.title)) : r.operationId}</span>
                <span className={`st ${r.ok ? 's-done' : 's-fail'}`}>{r.status}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
