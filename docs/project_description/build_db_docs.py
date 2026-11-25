#!/usr/bin/env python3
"""
Generates docs/project_description/db/schema.sql and er_model.dbml from the live database.

The database is the result of every file in db/migrations applied in order, so it is the latest
form of every table. Needs the dev PostgreSQL container (balance-ops-postgres) to be running.

    python3 docs/project_description/build_db_docs.py
"""
import json
import re
import subprocess
from collections import defaultdict
from datetime import date
from pathlib import Path

CONTAINER = "balance-ops-postgres"
DB = "stp_db"
USER = "balance_ops_user"
SCHEMAS = ["audit", "iam", "customer", "raw", "stp", "risk"]  # dependency-friendly order for readers
OUT = Path(__file__).resolve().parent / "db"
MIGRATIONS = Path(__file__).resolve().parents[2] / "db" / "migrations"


def run(cmd: list[str]) -> str:
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def psql(sql: str) -> str:
    return run(["docker", "exec", CONTAINER, "psql", "-U", USER, "-d", DB, "-At", "-c", sql])


def dump(schema: str, section: str) -> str:
    return run(
        [
            "docker", "exec", CONTAINER, "pg_dump", "-U", USER, "-d", DB, "-n", schema,
            "--schema-only", f"--section={section}", "--no-owner", "--no-privileges",
            "--no-comments",
        ]
    )


def statements(text: str) -> list[str]:
    """Splits a pg_dump into statements, keeping $$ bodies whole."""
    out, cur, in_dollar = [], [], False
    for line in text.splitlines():
        if line.startswith("\\"):  # psql meta-commands (\restrict / \unrestrict)
            continue
        if (line.startswith("--") or not line.strip()) and not cur:
            continue
        cur.append(line)
        in_dollar ^= (line.count("$$") % 2 == 1)
        if not in_dollar and line.rstrip().endswith(";"):
            out.append("\n".join(cur).strip())
            cur = []
    return [s for s in out if s]


def is_noise(s: str) -> bool:
    return bool(
        re.match(r"(SET |SELECT pg_catalog\.set_config|CREATE SCHEMA)", s)
        or s.startswith("COMMENT ON EXTENSION")
    )


def ddl() -> str:
    migrations = sorted(p.name for p in MIGRATIONS.glob("*.sql"))
    parts = [
        "-- =====================================================================================",
        "-- STP 数据库结构（按 schema 分类）",
        f"-- 生成日期 {date.today().isoformat()}；来源：db/migrations 全部 {len(migrations)} 个文件依次执行后的最新结构",
        f"-- 最新迁移：{migrations[-1]}",
        "-- 内容：表、字段、默认值、主键与唯一约束、检查约束、索引、触发器、函数。字典表数据见文件末尾。",
        "-- 顺序：1 建 schema；2 各 schema 的函数与表；3 各 schema 的主键、唯一约束、检查约束、索引、触发器；",
        "--       4 全部外键（跨 schema 引用放在最后，保证整个文件可从头执行）。",
        "-- =====================================================================================",
        "",
        "SET check_function_bodies = false;",
        "",
    ]
    parts += [f"CREATE SCHEMA {s};" for s in SCHEMAS] + [""]

    # 2. objects per schema
    for s in SCHEMAS:
        parts += ["", "-- " + "=" * 86, f"-- schema {s}：函数与表", "-- " + "=" * 86, ""]
        parts += [x + "\n" for x in statements(dump(s, "pre-data")) if not is_noise(x)]

    # 3 + 4. constraints, indexes, triggers; foreign keys last
    fks: list[tuple[str, str]] = []
    for s in SCHEMAS:
        parts += ["", "-- " + "=" * 86, f"-- schema {s}：主键、唯一约束、检查约束、索引、触发器", "-- " + "=" * 86, ""]
        for st in statements(dump(s, "post-data")):
            if is_noise(st):
                continue
            if "FOREIGN KEY" in st:
                fks.append((s, st))
            else:
                parts.append(st + "\n")
    parts += ["", "-- " + "=" * 86, "-- 外键（含跨 schema 引用）", "-- " + "=" * 86, ""]
    current = None
    for s, st in fks:
        if s != current:
            parts.append(f"-- {s}")
            current = s
        parts.append(st + "\n")
    parts += dict_data()
    return "\n".join(parts).rstrip() + "\n"


# Reference table that the dict tables point at (dict_request_type.*_permission -> permission), listed
# with the dict tables so the data section can be loaded as it stands. Order = foreign-key order.
DICT_ORDER_FIRST = ["iam.dict_permission_group", "iam.permission", "audit.dict_event_category"]


def dict_data() -> list[str]:
    """INSERT statements for every dict_* table (plus iam.permission), in foreign-key order."""
    names = psql(
        "select table_schema||'.'||table_name from information_schema.tables "
        "where table_name like 'dict\\_%' and table_schema in ('audit','iam','customer','raw','stp','risk')"
    ).split()
    tables = DICT_ORDER_FIRST[:1] + ["iam.permission"] + [t for t in DICT_ORDER_FIRST[2:]] + [
        t for t in sorted(names) if t not in DICT_ORDER_FIRST
    ]
    parts = [
        "",
        "-- " + "=" * 86,
        "-- 字典表数据（全部 dict_* 表；iam.permission 被 iam.dict_request_type 引用，一并列出）",
        "-- 来源：db/migrations 依次执行后的最新数据（已含后续迁移对字典值的新增、改名、删除）",
        "-- " + "=" * 86,
        "",
    ]
    for t in tables:
        schema, name = t.split(".")
        cols = psql(
            "select column_name from information_schema.columns "
            f"where table_schema='{schema}' and table_name='{name}' order by ordinal_position"
        ).split()
        col_list = ", ".join(cols)
        lits = " || ',' || ".join(f"quote_nullable({c})" for c in cols)
        order = "sort_order, 1" if "sort_order" in cols else "1"
        rows = psql(f"select '(' || {lits} || ')' from {t} order by {order}").splitlines()
        parts.append(f"-- {t}（{len(rows)} 行）")
        parts.append(f"INSERT INTO {t} ({col_list}) VALUES")
        parts.append(",\n".join("  " + r for r in rows) + ";")
        parts.append("")
    return parts


# ------------------------------------------------------------------------------------------
# DBML
# ------------------------------------------------------------------------------------------
META_SQL = r"""
select json_build_object(
 'columns', (select json_agg(row_to_json(c) order by c.table_schema, c.table_name, c.ordinal_position) from (
    select n.nspname as table_schema, t.relname as table_name, a.attnum as ordinal_position,
           a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as not_null,
           pg_get_expr(d.adbin, d.adrelid) as default_expr, a.attidentity as identity
    from pg_attribute a
    join pg_class t on t.oid = a.attrelid and t.relkind = 'r'
    join pg_namespace n on n.oid = t.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname in ('audit','iam','customer','raw','stp','risk') and a.attnum > 0 and not a.attisdropped) c),
 'constraints', (select json_agg(row_to_json(k) order by k.table_schema, k.table_name, k.name) from (
    select n.nspname as table_schema, t.relname as table_name, c.conname as name, c.contype as type,
           pg_get_constraintdef(c.oid) as def,
           (select json_agg(a.attname order by x.ord) from unnest(c.conkey) with ordinality x(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = x.attnum) as cols,
           rn.nspname as ref_schema, rt.relname as ref_table,
           (select json_agg(a.attname order by x.ord) from unnest(c.confkey) with ordinality x(attnum, ord)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = x.attnum) as ref_cols,
           c.confdeltype as on_delete, c.condeferrable as deferrable
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    left join pg_class rt on rt.oid = c.confrelid
    left join pg_namespace rn on rn.oid = rt.relnamespace
    where n.nspname in ('audit','iam','customer','raw','stp','risk') and t.relkind = 'r') k),
 'indexes', (select json_agg(row_to_json(i) order by i.table_schema, i.table_name, i.name) from (
    select n.nspname as table_schema, t.relname as table_name, ic.relname as name, ix.indisunique as is_unique,
           ix.indisprimary as is_primary, pg_get_indexdef(ix.indexrelid) as def,
           pg_get_expr(ix.indpred, ix.indrelid) as predicate,
           (select json_agg(pg_get_indexdef(ix.indexrelid, k, true) order by k)
              from generate_series(1, ix.indnkeyatts) k) as keys,
           exists (select 1 from pg_constraint c where c.conindid = ix.indexrelid and c.contype in ('p','u')) as backs_constraint
    from pg_index ix
    join pg_class ic on ic.oid = ix.indexrelid
    join pg_class t on t.oid = ix.indrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname in ('audit','iam','customer','raw','stp','risk') and t.relkind = 'r') i)
)
"""


def dict_values(schema: str, table: str) -> list[str]:
    """One line per row of a dict_* table, for the table's Note: code | name | description | the rest."""
    rows = json.loads(
        psql(f"select coalesce(json_agg(t order by sort_order, code), '[]') from {schema}.{table} t")
    )
    out = []
    for r in rows:
        extra = [f"{k}={json.dumps(v, ensure_ascii=False)}" for k, v in r.items()
                 if k not in ("code", "name", "description", "sort_order")]
        line = " | ".join([r["code"], r["name"], re.sub(r"\s+", " ", r["description"])] + extra)
        out.append(line.replace("'''", "''"))
    return out


def dbml_type(t: str) -> str:
    t = t.replace("timestamp with time zone", "timestamptz").replace("character varying", "varchar")
    t = t.replace("double precision", "float8")
    return t


def q(name: str) -> str:
    return name  # identifiers here are plain lower-case words


def dbml(meta: dict) -> str:
    cols = defaultdict(list)
    for c in meta["columns"]:
        cols[(c["table_schema"], c["table_name"])].append(c)
    cons = defaultdict(list)
    for k in meta["constraints"]:
        cons[(k["table_schema"], k["table_name"])].append(k)
    idxs = defaultdict(list)
    for i in meta["indexes"]:
        idxs[(i["table_schema"], i["table_name"])].append(i)

    # Column sets that are unique across the whole table: the primary key and full unique indexes.
    not_null = {(c["table_schema"], c["table_name"], c["name"]): c["not_null"] for c in meta["columns"]}
    unique_sets = defaultdict(set)
    for key, items in idxs.items():
        for i in items:
            if i["is_primary"] or (i["is_unique"] and not i["predicate"]):
                names = [k.strip() for k in i["keys"]]
                if all(re.fullmatch(r"\w+", n) for n in names):
                    unique_sets[key].add(tuple(names))

    out = [
        "// STP 数据库 ER 模型（DBML）",
        f"// 生成日期 {date.today().isoformat()}；来源：db/migrations 全部迁移依次执行后的最新结构",
        "// 可粘贴到 https://dbdiagram.io/d 查看；关系只写外键（含复合外键）；外键列本身唯一（含主键即外键）的写成一对一（-），其余为多对一（>）；外键列全部可空的写成可选（-? / >?，表示 0 或 1 个上级）。",
        "// 约定：主键 pk；唯一约束 unique；部分唯一索引与表达式索引在 indexes 中；检查约束见表的 Note。",
        "",
        "Project stp {",
        "  database_type: 'PostgreSQL'",
        "  Note: 'STP 入金中间件：raw 原始报文；stp 入金与 RooRooEx；customer 客户与白名单；iam 用户、角色、审批；audit 审计'",
        "}",
        "",
    ]
    groups = defaultdict(list)
    refs = []
    for key in sorted(cols):
        schema, table = key
        groups[schema].append(table)
        pk_cols = next((k["cols"] for k in cons[key] if k["type"] == "p"), [])
        single_unique = {
            k["cols"][0] for k in cons[key] if k["type"] == "u" and len(k["cols"]) == 1
        }
        out.append(f"Table {schema}.{table} {{")
        for c in cols[key]:
            settings = []
            if len(pk_cols) == 1 and c["name"] == pk_cols[0]:
                settings.append("pk")
            if c["identity"] in ("a", "d"):
                settings.append("increment")
            if c["not_null"] and c["name"] not in pk_cols:
                settings.append("not null")
            if c["name"] in single_unique:
                settings.append("unique")
            if c["default_expr"] and c["identity"] not in ("a", "d"):
                d = c["default_expr"].replace("'", "\\'")
                settings.append(f"default: `{d}`" if not re.match(r"^'.*'(::\w+)?$", c["default_expr"]) else "default: " + "'" + re.sub(r"::\w+$", "", c["default_expr"]).strip("'").replace("'", "\\'") + "'")
            out.append(f"  {c['name']} {dbml_type(c['type'])}" + (f" [{', '.join(settings)}]" if settings else ""))
        # indexes: composite pk, composite unique, other indexes
        lines = []
        if len(pk_cols) > 1:
            lines.append(f"    ({', '.join(pk_cols)}) [pk]")
        for i in idxs[key]:
            if i["is_primary"]:
                continue
            key_cols = [k.strip() for k in i["keys"]]
            single_plain = len(key_cols) == 1 and re.fullmatch(r"\w+", key_cols[0]) and i["backs_constraint"] and not i["predicate"]
            if single_plain:
                continue  # already shown as a column-level unique
            rendered = ", ".join(k if re.fullmatch(r"\w+", k) else f"`{k}`" for k in key_cols)
            opts = []
            # A partial unique index only limits the rows matching its WHERE, so the column set is
            # not unique in the table: it goes in the note, not in the `unique` flag.
            if i["is_unique"] and not i["predicate"]:
                opts.append("unique")
            opts.append(f"name: '{i['name']}'")
            if i["predicate"]:
                prefix = "UNIQUE " if i["is_unique"] else ""
                opts.append("note: '" + prefix + "WHERE " + i["predicate"].replace("'", "\\'") + "'")
            lines.append(f"    ({rendered}) [{', '.join(opts)}]" if len(key_cols) > 1 or not re.fullmatch(r"\w+", key_cols[0]) else f"    {rendered} [{', '.join(opts)}]")
        if lines:
            out.append("")
            out.append("  indexes {")
            out += lines
            out.append("  }")
        checks = [k for k in cons[key] if k["type"] == "c"]
        values = dict_values(schema, table) if table.startswith("dict_") else []
        if checks or values:
            out.append("")
            out.append("  Note: '''")
            if values:
                out.append(f"  字典值（共 {len(values)} 项，格式：代码 | 名称 | 说明 | 其他列）：")
                out += [f"  - {v}" for v in values]
            if values and checks:
                out.append("")
            if checks:
                out.append("  检查约束：")
            for k in checks:
                d = re.sub(r"\s+", " ", k["def"]).replace("'''", "''")
                out.append(f"  - {k['name']}: {d}")
            out.append("  '''")
        out.append("}")
        out.append("")
        for k in cons[key]:
            if k["type"] != "f":
                continue
            left = f"{schema}.{table}." + (k["cols"][0] if len(k["cols"]) == 1 else "(" + ", ".join(k["cols"]) + ")")
            right = f"{k['ref_schema']}.{k['ref_table']}." + (k["ref_cols"][0] if len(k["ref_cols"]) == 1 else "(" + ", ".join(k["ref_cols"]) + ")")
            rule = {"a": "no action", "r": "restrict", "c": "cascade", "n": "set null", "d": "set default"}[k["on_delete"]]
            # A foreign key whose columns are all nullable means "0 or 1 parent": DBML's optional
            # operators (-? for one-to-one, >? for many-to-one) say so; otherwise the diagram would
            # claim a parent is mandatory.
            nullable = all(not not_null[(schema, table, c)] for c in k["cols"])
            one = tuple(k["cols"]) in unique_sets[key]
            op = ("-" if one else ">") + ("?" if nullable else "")
            refs.append(f"Ref {k['name']}: {left} {op} {right} [delete: {rule}]")
    out.append("// ---------------------------------------------------------------- 关系")
    out += refs
    out.append("")
    out.append("// ---------------------------------------------------------------- 分组")
    for schema in SCHEMAS:
        out.append(f"TableGroup {schema} {{")
        out += [f"  {schema}.{t}" for t in groups[schema]]
        out.append("}")
        out.append("")
    return "\n".join(out).rstrip() + "\n"


def main() -> None:
    OUT.mkdir(exist_ok=True)
    (OUT / "schema.sql").write_text(ddl(), encoding="utf-8")
    meta = json.loads(psql(META_SQL))
    (OUT / "er_model.dbml").write_text(dbml(meta), encoding="utf-8")
    print("written", OUT / "schema.sql", OUT / "er_model.dbml")


if __name__ == "__main__":
    main()
