#!/usr/bin/env node
/**
 * 把 project_description/<模块>/ 下的 Markdown 说明渲染成一个自包含的 HTML 文件。
 *
 *   node docs/project_description/build_html.mjs customers [mermaid.min.js 路径]
 *
 * - 前端页面、数据库表：渲染对应 Markdown（ER 图用 Mermaid）。
 * - 后端 API：接口部分直接由 docs/openapi.json 生成（OpenAPI 形式），其余章节取自 03_后端API.md。
 * - 给出 mermaid.min.js 路径时内联（可离线查看）；否则引用 jsdelivr 上固定版本。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const moduleName = process.argv[2] ?? 'customers';
const mermaidPath = process.argv[3];
const dir = join(here, moduleName);
const spec = JSON.parse(readFileSync(join(here, '..', 'openapi.json'), 'utf8'));
const cfg = JSON.parse(readFileSync(join(dir, 'html.config.json'), 'utf8'));

// ---------------------------------------------------------------------------------------------
// 小型 Markdown 渲染（只支持这些文档用到的子集）
// ---------------------------------------------------------------------------------------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts
    .map((p) => {
      if (p.startsWith('`') && p.endsWith('`') && p.length > 1) return `<code>${esc(p.slice(1, -1))}</code>`;
      return esc(p)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
    })
    .join('');
}

function splitRow(line) {
  const cells = [];
  let cur = '';
  let tick = false;
  for (const ch of line.trim().replace(/^\||\|$/g, '')) {
    if (ch === '`') tick = !tick;
    if (ch === '|' && !tick) {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const slug = (s) =>
  s
    .toLowerCase()
    .replace(/[`*]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');

function markdown(md, { baseLevel = 0, idPrefix = '' } = {}) {
  const lines = md.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++]);
      i++;
      if (fence[1] === 'mermaid') out.push(`<pre class="mermaid">${esc(body.join('\n'))}</pre>`);
      else out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = Math.min(6, h[1].length + baseLevel);
      out.push(`<h${level} id="${idPrefix}${slug(h[2])}">${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }
    if (line.trim().startsWith('|') && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(splitRow(lines[i++]));
      out.push(
        `<div class="tw"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`,
      );
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ''));
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+\.\s+/, ''));
      out.push(`<ol>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ol>`);
      continue;
    }
    const para = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6}\s|```|\s*\|)/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
      para.push(lines[i++]);
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

/** 把 Markdown 按“## ”切成 {标题: 正文}。 */
function sections(md) {
  const map = new Map();
  let title = '';
  let buf = [];
  for (const line of md.split('\n')) {
    const m = line.match(/^## (.*)$/);
    if (m) {
      if (title) map.set(title, buf.join('\n'));
      title = m[1];
      buf = [];
    } else buf.push(line);
  }
  if (title) map.set(title, buf.join('\n'));
  return map;
}
const pick = (map, start) => {
  for (const [k, v] of map) if (k.startsWith(start)) return [k, v];
  throw new Error(`section not found: ${start}`);
};

// ---------------------------------------------------------------------------------------------
// OpenAPI 渲染
// ---------------------------------------------------------------------------------------------
const schemas = spec.components?.schemas ?? {};
const refName = (r) => r.split('/').pop();
const mdInline = (s) => inline(String(s ?? '').replace(/\n/g, ' '));

function typeOf(s) {
  if (!s) return '';
  if (s.$ref) return `<a href="#schema-${refName(s.$ref)}">${esc(refName(s.$ref))}</a>`;
  if (s.enum) return `枚举：${s.enum.map((e) => `<code>${esc(e)}</code>`).join(' | ')}`;
  if (s.type === 'array') return `array&lt;${typeOf(s.items)}&gt;`;
  const base = esc(s.type ?? (s.oneOf ? 'oneOf' : 'any'));
  return s.format ? `${base} (${esc(s.format)})` : base;
}

function constraints(s) {
  const c = [];
  if (!s || s.$ref) return '';
  if (s.minLength !== undefined) c.push(`最短 ${s.minLength}`);
  if (s.maxLength !== undefined) c.push(`最长 ${s.maxLength}`);
  if (s.minimum !== undefined) c.push(`≥ ${s.minimum}`);
  if (s.maximum !== undefined) c.push(`≤ ${s.maximum}`);
  if (s.minItems !== undefined) c.push(`至少 ${s.minItems} 项`);
  if (s.maxItems !== undefined) c.push(`至多 ${s.maxItems} 项`);
  if (s.pattern) c.push(`格式 <code>${esc(s.pattern)}</code>`);
  if (s.type === 'array' && s.items && !s.items.$ref) {
    const ic = constraints(s.items);
    if (ic) c.push(`每项：${ic}`);
  }
  if (s.nullable) c.push('可为 null');
  return c.join('，');
}

function propsTable(schema) {
  if (!schema) return '';
  if (schema.$ref) schema = schemas[refName(schema.$ref)];
  if (!schema?.properties) return `<p class="muted">${typeOf(schema)}</p>`;
  const req = new Set(schema.required ?? []);
  const rows = Object.entries(schema.properties).map(
    ([name, p]) =>
      `<tr><td><code>${esc(name)}</code></td><td>${typeOf(p)}</td><td>${req.has(name) ? '是' : ''}</td><td>${constraints(p)}</td><td>${mdInline(p.description)}</td></tr>`,
  );
  return `<div class="tw"><table><thead><tr><th>字段</th><th>类型</th><th>必填</th><th>限制</th><th>说明</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function collectRefs(node, found = new Set()) {
  if (!node || typeof node !== 'object') return found;
  if (typeof node.$ref === 'string') {
    const name = refName(node.$ref);
    if (!found.has(name)) {
      found.add(name);
      collectRefs(schemas[name], found);
    }
  }
  for (const v of Object.values(node)) collectRefs(v, found);
  return found;
}

const NOTES = cfg.notes ?? {};

const METHOD_ORDER = ['get', 'post', 'put', 'patch', 'delete'];
function operations() {
  const list = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const m of METHOD_ORDER) {
      const op = item[m];
      if (!op) continue;
      const tag = (op.tags ?? [])[0];
      if (
        !(cfg.api.excludeOps ?? []).includes(op.operationId) &&
        (cfg.api.tags.includes(tag) || (cfg.api.extraOps ?? []).includes(op.operationId))
      ) {
        list.push({ path, method: m, op, tag });
      }
    }
  }
  const rank = (x) => {
    const i = cfg.api.tags.indexOf(x.tag);
    return i === -1 ? cfg.api.tags.length : i;
  };
  return list.map((x, i) => ({ ...x, i })).sort((a, b) => rank(a) - rank(b) || a.i - b.i);
}

function renderOperation({ path, method, op }) {
  const id = op.operationId;
  const [fn, fe] = NOTES[id] ?? ['', ''];
  const perm = (op.description ?? '').match(/Requires `([A-Z_]+)`/)?.[1];
  const params = (op.parameters ?? []).filter((p) => p.name !== 'X-Requested-With');
  const csrf = (op.parameters ?? []).some((p) => p.name === 'X-Requested-With');
  const body = op.requestBody?.content?.['application/json'];
  const parts = [];
  parts.push(
    `<section class="op" id="op-${id}"><h4><span class="m ${method}">${method.toUpperCase()}</span> <code class="path">${esc(path)}</code> <span class="sum">${esc(op.summary ?? '')}</span></h4>`,
  );
  parts.push('<dl class="meta">');
  parts.push(`<dt>operationId</dt><dd><code>${esc(id)}</code></dd>`);
  if (perm) parts.push(`<dt>权限</dt><dd><code>${perm}</code></dd>`);
  if (fn) parts.push(`<dt>功能</dt><dd>${esc(fn)}</dd>`);
  parts.push(`<dt>前端交互</dt><dd>${esc(fe || '无')}</dd>`);
  if (csrf) parts.push('<dt>请求头</dt><dd><code>X-Requested-With</code>（写请求必带，任意值）</dd>');
  parts.push('</dl>');
  if (op.description) parts.push(`<details><summary>OpenAPI description（原文）</summary><p class="muted">${mdInline(op.description)}</p></details>`);
  if (params.length) {
    parts.push('<h5>Parameters</h5>');
    parts.push(
      `<div class="tw"><table><thead><tr><th>名称</th><th>位置</th><th>必填</th><th>类型</th><th>限制</th><th>说明</th></tr></thead><tbody>${params
        .map(
          (p) =>
            `<tr><td><code>${esc(p.name)}</code></td><td>${esc(p.in)}</td><td>${p.required ? '是' : ''}</td><td>${typeOf(p.schema)}</td><td>${constraints(p.schema)}</td><td>${mdInline(p.description)}</td></tr>`,
        )
        .join('')}</tbody></table></div>`,
    );
  }
  if (body) {
    parts.push(`<h5>Request body <span class="muted">application/json${op.requestBody.required ? ' · required' : ''}</span></h5>`);
    parts.push(propsTable(body.schema));
  }
  parts.push('<h5>Responses</h5>');
  const rows = Object.entries(op.responses ?? {}).map(([code, r]) => {
    const schema = r.content?.['application/json']?.schema;
    return `<tr><td><span class="code c${code[0]}">${esc(code)}</span></td><td>${mdInline(r.description)}</td><td>${schema ? typeOf(schema) : ''}</td></tr>`;
  });
  parts.push(`<div class="tw"><table><thead><tr><th>状态码</th><th>说明</th><th>Schema</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
  parts.push('</section>');
  return parts.join('\n');
}

function renderApiSection(ops) {
  const out = [];
  let lastTag = '';
  const names = cfg.api.tagNames ?? {};
  for (const o of ops) {
    if (o.tag !== lastTag) {
      lastTag = o.tag;
      out.push(`<h3 id="tag-${o.tag}">${names[o.tag] ?? o.tag}</h3>`);
    }
    out.push(renderOperation(o));
  }
  return out.join('\n');
}

function renderSchemas(ops) {
  const used = new Set();
  for (const { op } of ops) collectRefs(op, used);
  used.delete('ErrorResponse');
  const names = [...used].sort();
  const err = schemas.ErrorResponse ? `<section class="schema" id="schema-ErrorResponse"><h4>ErrorResponse</h4>${propsTable(schemas.ErrorResponse)}</section>` : '';
  return (
    names
      .map((n) => `<section class="schema" id="schema-${n}"><h4>${esc(n)}</h4>${schemas[n].description ? `<p class="muted">${mdInline(schemas[n].description)}</p>` : ''}${propsTable(schemas[n])}</section>`)
      .join('\n') + err
  );
}

function specFragment(ops) {
  const paths = {};
  for (const { path, method, op } of ops) (paths[path] ??= {})[method] = op;
  const used = new Set();
  for (const { op } of ops) collectRefs(op, used);
  used.add('ErrorResponse');
  const components = { schemas: Object.fromEntries([...used].filter((n) => schemas[n]).sort().map((n) => [n, schemas[n]])) };
  return JSON.stringify({ openapi: spec.openapi, info: spec.info, paths, components }, null, 2);
}

// ---------------------------------------------------------------------------------------------
// 组装页面
// ---------------------------------------------------------------------------------------------
const read = (f) => readFileSync(join(dir, f), 'utf8');
const front = read(cfg.files.front);
const db = read(cfg.files.db);
const api = sections(read(cfg.files.api));
const ops = operations();

const stripTitle = (md) => md.replace(/^# .*\n/, '');
const title = (front.match(/^# (.*)$/m) ?? ['', moduleName])[1].replace(/ · .*/, '');

const [, general] = pick(api, cfg.api.general);
const [, others] = pick(api, cfg.api.others);
const [, background] = pick(api, cfg.api.background);
const [, errors] = pick(api, cfg.api.errors);
const details = (cfg.api.detail ?? []).map((p) => pick(api, p));

const toc = [
  ['frontend', cfg.headings.front],
  ['database', cfg.headings.db],
  ['api', cfg.headings.api],
];

const mermaidTag = mermaidPath
  ? `<script>${readFileSync(mermaidPath, 'utf8').replace(/<\/script/gi, '<\\/script')}</script>`
  : '<script src="https://cdn.jsdelivr.net/npm/mermaid@10.9.3/dist/mermaid.min.js"></script>';

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · 模块说明</title>
<style>
:root{--bg:#f6f8fb;--panel:#fff;--fg:#14202e;--muted:#5a6b80;--line:#d9e0ea;--accent:#0870b8;--code:#eef2f7;--get:#1d7f5a;--post:#0870b8;--put:#a35d00;--patch:#7a4fc2;--delete:#c03434}
@media (prefers-color-scheme:dark){:root{--bg:#0d1520;--panel:#142030;--fg:#e4ecf6;--muted:#93a4ba;--line:#26364a;--accent:#4aa8e8;--code:#1b2b3f}}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;display:grid;grid-template-columns:260px minmax(0,1fr)}
nav.side{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;padding:20px 16px;border-right:1px solid var(--line);background:var(--panel);font-size:13.5px}
nav.side h1{font-size:15px;margin:0 0 12px}
nav.side a{display:block;color:var(--fg);text-decoration:none;padding:3px 8px;border-radius:5px;overflow-wrap:anywhere}
nav.side a:hover{background:var(--code)}
nav.side .l2{padding-left:20px;color:var(--muted);font-size:12.5px}
main{padding:28px 40px 80px;max-width:1180px}
h2{font-size:24px;margin:48px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--accent)}
h3{font-size:19px;margin:32px 0 10px}
h4{font-size:16px;margin:24px 0 8px}
h5{font-size:13.5px;margin:16px 0 6px;color:var(--muted);text-transform:none}
p{margin:8px 0}
code{background:var(--code);padding:1px 5px;border-radius:4px;font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace}
pre{background:var(--code);padding:12px;border-radius:8px;overflow:auto}
pre code{background:none;padding:0}
pre.mermaid{background:var(--panel);border:1px solid var(--line);text-align:center;padding:16px;overflow:auto}
.tw{overflow-x:auto;margin:8px 0 14px}
table{border-collapse:collapse;width:100%;background:var(--panel);font-size:13.5px}
th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}
th{background:var(--code);white-space:nowrap}
ul,ol{padding-left:22px}
.muted{color:var(--muted);font-size:13px}
section.op{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:4px 18px 14px;margin:16px 0}
section.op h4{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:baseline;margin:14px 0 8px}
.m{display:inline-block;min-width:58px;text-align:center;color:#fff;border-radius:5px;padding:1px 8px;font:700 12px ui-monospace,Menlo,monospace}
.m.get{background:var(--get)}.m.post{background:var(--post)}.m.put{background:var(--put)}.m.patch{background:var(--patch)}.m.delete{background:var(--delete)}
.path{font-size:14px}.sum{color:var(--muted);font-weight:400;font-size:13.5px}
dl.meta{display:grid;grid-template-columns:90px 1fr;gap:4px 12px;margin:6px 0 10px;font-size:13.5px}
dl.meta dt{color:var(--muted)}dl.meta dd{margin:0}
.code{display:inline-block;border-radius:4px;padding:0 8px;font:700 12.5px ui-monospace,Menlo,monospace;color:#fff}
.c2{background:var(--get)}.c4{background:var(--put)}.c5{background:var(--delete)}
details{margin:6px 0}summary{cursor:pointer;color:var(--accent);font-size:13px}
section.schema{border-left:3px solid var(--accent);padding-left:14px;margin:18px 0}
pre.spec{max-height:520px}
@media (max-width:900px){body{grid-template-columns:1fr}nav.side{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line)}main{padding:20px 16px 60px}}
@media print{nav.side{display:none}body{display:block}section.op{break-inside:avoid}}
</style>
</head>
<body>
<nav class="side">
<h1>${esc(title)}</h1>
${toc.map(([id, t]) => `<a href="#${id}">${t}</a>`).join('')}
<a class="l2" href="#api-general">通用规则</a>
${ops.map((o) => `<a class="l2" href="#op-${o.op.operationId}">${o.method.toUpperCase()} ${esc(o.path.replace('/api/v1', ''))}</a>`).join('')}
${details.length ? '<a class="l2" href="#api-details">接口处理说明</a>' : ''}
<a class="l2" href="#api-others">与本模块交互的其他接口</a>
<a class="l2" href="#api-background">后台处理</a>
<a class="l2" href="#api-errors">错误码</a>
<a class="l2" href="#api-schemas">Schemas</a>
<a class="l2" href="#api-spec">OpenAPI 片段</a>
</nav>
<main>
<h1>${esc(title)} · 模块说明</h1>
<p class="muted">前端页面、数据库表来自本目录的 Markdown；后端接口由 <code>docs/openapi.json</code> 生成，随接口代码更新。</p>

<h2 id="frontend">${esc(cfg.headings.front)}</h2>
${markdown(stripTitle(front), { baseLevel: 1, idPrefix: 'fe-' })}

<h2 id="database">${esc(cfg.headings.db)}</h2>
${markdown(stripTitle(db), { baseLevel: 1, idPrefix: 'db-' })}

<h2 id="api">${esc(cfg.headings.api)}</h2>
<p class="muted">OpenAPI ${esc(spec.openapi)} · 基础路径 <code>/api/v1</code> · 认证：会话 Cookie。每个接口列出 Parameters、Request body、Responses，并注明与前端的交互位置。</p>
<h3 id="api-general">通用规则</h3>
${markdown(general, { baseLevel: 2 })}
<h3 id="api-ops">接口</h3>
${renderApiSection(ops)}
${details.length ? `<h3 id="api-details">接口处理说明</h3>\n${details.map(([t, md]) => `<h4>${esc(t)}</h4>\n${markdown(md, { baseLevel: 3 })}`).join('\n')}` : ''}
<h3 id="api-others">与本模块交互的其他接口</h3>
${markdown(others, { baseLevel: 2 })}
<h3 id="api-background">后台处理（无前端交互）</h3>
${markdown(background, { baseLevel: 2 })}
<h3 id="api-errors">错误码</h3>
${markdown(errors, { baseLevel: 2 })}
<h3 id="api-schemas">Schemas</h3>
${renderSchemas(ops)}
<h3 id="api-spec">OpenAPI 片段（JSON）</h3>
<details><summary>展开本模块相关的 paths 与 components</summary><pre class="spec"><code>${esc(specFragment(ops))}</code></pre></details>
</main>
${mermaidTag}
<script>
(function(){
  if(!window.mermaid) return;
  var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  mermaid.initialize({startOnLoad:true, theme: dark ? 'dark' : 'default', er:{useMaxWidth:false}});
})();
</script>
</body>
</html>
`;

const outFile = join(dir, `${moduleName}.html`);
writeFileSync(outFile, html);
console.log(`written ${outFile} (${(html.length / 1024).toFixed(0)} KB, ${ops.length} operations)`);
