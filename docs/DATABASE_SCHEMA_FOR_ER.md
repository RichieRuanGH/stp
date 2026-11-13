# STP 数据库表与关系说明(用于生成 ER 图)

> **本文件的用途**:提供给 Claude 项目,据此生成**表关系图(ER 图)**。内容全部取自运行中的 PostgreSQL 16 数据库 `stp_db`(迁移到 `20261015000012`),列、类型、可空、主键、外键、唯一约束由脚本从系统目录**直接导出**,不是手抄。
> 快照日期:2026-10-13。库:`stp_db`,5 个 schema、**64 张表**(其中 29 张是字典表)、116 条外键。
> 配套文档:[CONSOLE_CONTROLS_API_DB.md](CONSOLE_CONTROLS_API_DB.md)(页面/控件/API 如何读写这些表)、[PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)(整体说明)。

---

## 0. 给绘图者的说明(请先读)

### 0.1 建议画几张图

全库一张图会密不透风。建议按下面分图,每张图都是**独立可读**的:

| 图                       | 包含的表                                                                                                                                                        | 想表达什么                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **图 1 · 入金主链路**    | `raw.raw_message`、`raw.adaptor_error`、`stp.channel*`、`stp.deposit_transaction`、`stp.status_history`                                                         | 一条报文如何变成一笔入金,以及状态历史 |
| **图 2 · 客户匹配**      | `stp.deposit_transaction`、`customer.customer`、`customer.whitelist_entry`、`stp.customer_match_attempt`、`stp.customer_match_candidate`、`customer.change_log` | 入金如何通过白名单对上客户            |
| **图 3 · RooRooEx 入账** | `stp.deposit_transaction`、`stp.rooroo_call_log`、`stp.rooroo_record`、`stp.deposit_match`、`customer.customer`                                                 | 调用、记录、配对                      |
| **图 4 · 身份与权限**    | `iam.*`(去掉字典)                                                                                                                                               | 用户、角色、权限、会话、凭据          |
| **图 5 · 审批与审计**    | `iam.approval_*`、`audit.*`、`customer.change_log`                                                                                                              | maker-checker 与哈希链                |
| 总览(可选)               | 只画 schema 方框与 5–6 条跨 schema 的粗线                                                                                                                       | 先让读者知道有哪几块                  |

### 0.2 建议省略或折叠的内容

- **字典表(`dict_*`,共 29 张)**:结构都一样(`code` 主键 + `name` + `description` + `sort_order`),被几十条外键引用。**不要画成独立的框与连线**。建议在引用它的列旁标注 `[dict]`,或在图例中统一说明。字典表清单与取值见 §5。
- **到 `iam.user_account` 的审计类外键**(列名以 `_by` 结尾的 `created_by`、`updated_by`、`changed_by`、`matched_by`、`approved_by`、`entered_by`、`requested_by`、`decided_by`、`resolved_by` 等,以及 `operator_id`,共 31 条):**不要逐条连线**,否则所有表都会拉向 `user_account`。在图例写一句「带 `*_by` 的列均引用 `iam.user_account.user_id`」即可。完整清单见 §4.2。
- 触发器、CHECK、索引不需要画;§3 里的「关键规则」可作为框旁的注释。

### 0.3 读图时容易画错的几处

1. **复合外键**:`stp.deposit_transaction` 到 `customer.whitelist_entry` 用的是 `(whitelist_entry_id, customer_id)` 两列,画成**一条**线,标签写两列名。同理 `customer_match_attempt`、`customer_match_candidate`、`customer.change_log`、`iam.approval_request` 也有复合外键(见各表的「复合」标记)。到 `customer.customer` 的外键只用 `customer_id`。
2. **入金上的客户是副本**:`deposit_transaction.customer_id / whitelist_entry_id` 是对最新一条 `MATCHED` 判定结果的**拷贝**(延迟触发器保证一致),判定的事实来源是 `customer_match_attempt`。入账到哪个账户由客户的三列 `ledger_*` 决定,入账记录 `rooroo_record` 另存当时入账的账户。
3. **法币与加密共用同一张表,但各用各的列**:`deposit_transaction` 与 `whitelist_entry` 里,法币账号是 `institution_code` + `account_number`(入金侧前缀 `sender_`),加密账号是 `network` + `address` + `memo_tag`(入金侧是 `network`、`sender_address`、`memo_tag`、`tx_hash`)。两组列互斥,由 CHECK 保证。**没有匹配键,匹配是这些列的相等比较。** 建议在这两个框里把两组列用分隔线或不同底色标出。
4. **仅追加(append-only)的表**(触发器拒绝 UPDATE/DELETE):`stp.status_history`、`stp.customer_match_attempt`、`stp.customer_match_candidate`、`stp.deposit_match`、`stp.rooroo_call_log`、`stp.rooroo_record`、`customer.change_log`、`audit.event_log`、`audit.chain_anchor`。建议用图例标记。
5. **`audit.event_log` 没有指向业务表的外键**:它用 `object_table`(文本,如 `stp.deposit_transaction`)+ `object_id`(文本)**软引用**业务对象,所以图上不要从它画线到业务表;只有 `actor_user_id`、`session_id`、`approval_request_id` 三条真外键。
6. **没有任何 ON DELETE CASCADE 的业务关系**:全库只有 `iam.role_permission.role_id → iam.role` 一条 CASCADE,其余全部 `RESTRICT`。

### 0.4 命名与类型约定

- 主键:业务主键多为 `uuid`(UUIDv7,应用生成);日志类用 `bigint` 自增(`int8`)。
- 金额一律 `numeric(38,18)`;时间一律 `timestamptz`;状态/类型列是 `text`,由外键到字典表或 CHECK 限定取值。
- 表中「可空」列为 ✓ 表示允许 NULL,空白表示 NOT NULL。

---

## 1. 概览

| schema     | 表数   | 其中字典 | 职责                                                     |
| ---------- | ------ | -------- | -------------------------------------------------------- |
| `raw`      | 4      | 2        | 渠道原始报文与转换失败清单                               |
| `stp`      | 24     | 11       | 渠道、入金、客户匹配、RooRooEx 调用与记录、状态历史      |
| `customer` | 7      | 4        | 客户、白名单、变更日志                                   |
| `iam`      | 23     | 9        | 用户、登录方式、角色权限、会话、安全策略、审批、密钥登记 |
| `audit`    | 6      | 3        | 哈希链式仅追加的操作日志                                 |
| **合计**   | **64** | **29**   |                                                          |

### 数据流(一句话版)

```text
渠道推送 / 控制台手工录入
   └─▶ raw.raw_message            (收到即落库,永不丢)
          └─▶ [适配器转换]  ──失败──▶ raw.adaptor_error (报文标 PARSE_FAILED)
                 └─成功─▶ stp.deposit_transaction (status = NEW) + stp.status_history
                              └─▶ [匹配引擎,每 5 分钟]
                                    按列相等对 customer.whitelist_entry
                                    写 stp.customer_match_attempt / _candidate
                                    ├─ 命中且客户 ACTIVE ─▶ 回填 customer_id 等三列 (PROCESSING)
                                    │       └─▶ [入账服务] stp.rooroo_call_log / rooroo_record / deposit_match ─▶ DONE
                                    └─ 否则 ─▶ WAITING_CONFIRM (+ wc_reason) ─▶ 操作员 重新匹配 / 标记失败
```

---

## 2. 关系图(Mermaid,可直接渲染或作为绘图草稿)

下面的图由外键自动生成:**只含非字典表之间的关系**,且**省略「谁创建/修改/操作」这类到 `iam.user_account` 的审计类外键**(列名以 `_by` 结尾,或为 `operator_id`;见 §0.2)。`||--o{` 表示「一对多(子表外键非空)」,`|o--o{` 表示子表外键可空,`||--o|` 表示一对一。连线标签是外键列名。

### 图 A · 入金 / 匹配 / 入账 / 客户(raw + stp + customer)

```mermaid
erDiagram
    customer_customer ||--o{ customer_change_log : "customer_id"
    customer_whitelist_entry |o--o{ customer_change_log : "entry_id, customer_id"
    customer_customer ||--o{ customer_whitelist_entry : "customer_id"
    raw_raw_message ||--o{ raw_adaptor_error : "raw_message_id"
    stp_channel_source ||--o{ raw_raw_message : "channel_code, source_address"
    stp_channel ||--o{ raw_raw_message : "channel_code"
    stp_channel ||--o{ stp_channel_rail : "channel_code"
    stp_channel ||--o{ stp_channel_source : "channel_code"
    stp_deposit_transaction ||--o{ stp_customer_match_attempt : "txn_id"
    customer_customer |o--o{ stp_customer_match_attempt : "customer_id"
    customer_whitelist_entry |o--o{ stp_customer_match_attempt : "whitelist_entry_id, customer_id"
    stp_customer_match_attempt ||--o{ stp_customer_match_candidate : "attempt_id"
    customer_whitelist_entry ||--o{ stp_customer_match_candidate : "whitelist_entry_id, customer_id"
    stp_rooroo_record ||--o{ stp_deposit_match : "rooroo_record_id"
    stp_deposit_transaction ||--o{ stp_deposit_match : "txn_id"
    stp_channel_rail ||--o{ stp_deposit_transaction : "channel_code, rail"
    customer_customer |o--o{ stp_deposit_transaction : "customer_id"
    customer_whitelist_entry |o--o{ stp_deposit_transaction : "whitelist_entry_id, customer_id"
    raw_raw_message ||--o{ stp_deposit_transaction : "raw_message_id, channel_code"
    stp_rooroo_record |o--o{ stp_ledger_balance : "source_record_id"
    stp_deposit_transaction ||--o{ stp_rooroo_call_log : "txn_id"
    stp_rooroo_call_log ||--o| stp_rooroo_record : "call_id"
    stp_rooroo_connection ||--o| stp_rooroo_session : "connection_id"
    stp_deposit_transaction ||--o{ stp_status_history : "txn_id"
```

### 图 B · 身份与权限(iam 内部)

```mermaid
erDiagram
    iam_role |o--o{ iam_approval_request : "role_id"
    iam_user_account |o--o{ iam_approval_request : "target_user_id"
    iam_user_account ||--o{ iam_local_credential : "user_id, user_type"
    iam_permission ||--o{ iam_role_permission : "permission_code"
    iam_role ||--o{ iam_role_permission : "role_id"
    iam_user_account ||--o{ iam_secret_registry : "owner_user_id"
    iam_user_account ||--o{ iam_session : "user_id, user_type"
    iam_sso_provider |o--o{ iam_session : "sso_provider"
    iam_user_account ||--o{ iam_sso_identity : "user_id, user_type"
    iam_sso_provider ||--o{ iam_sso_identity : "provider_code"
    iam_user_account ||--o{ iam_user_role : "user_id, user_type"
    iam_role ||--o{ iam_user_role : "role_id"
```

### 图 C · 跨 schema:审批、审计与业务表

```mermaid
erDiagram
    audit_event_log ||--o{ audit_chain_anchor : "last_event_id, last_row_hash"
    iam_user_account |o--o{ audit_event_log : "actor_user_id"
    iam_approval_request |o--o{ audit_event_log : "approval_request_id"
    iam_session |o--o{ audit_event_log : "session_id"
    iam_approval_request |o--o{ customer_change_log : "approval_request_id"
    iam_approval_request |o--o{ customer_change_log : "approval_request_id, operator_id, approved_by"
    customer_customer |o--o{ iam_approval_request : "customer_id"
    stp_deposit_transaction |o--o{ iam_approval_request : "txn_id"
    customer_whitelist_entry |o--o{ iam_approval_request : "entry_id, customer_id"
    stp_channel |o--o{ iam_secret_registry : "channel_code"
    iam_approval_request |o--o{ stp_customer_match_attempt : "approval_request_id, matched_by, approved_by"
    iam_approval_request |o--o{ stp_deposit_match : "approval_request_id"
    iam_approval_request |o--o{ stp_deposit_match : "approval_request_id, matched_by, approved_by"
```

---

## 3. 各 schema 的表(列、类型、键)

> 键列说明:`PK` 主键;`FK→schema.table.col` 外键(`[复合]` 表示该外键由多列组成);`UQ` 单列唯一。多列唯一约束和部分唯一索引列在每张表的表格下方。

### 3.1 raw —— 渠道原始报文(入口层)

#### `raw.adaptor_error`

适配器转换失败的记录(报文 `PARSE_FAILED` 时一条)。给开发看的原因;可被标记为 `REPROCESSED` / `IGNORED`。

| 列                | 类型        | 可空 | 键 / 外键                         |
| ----------------- | ----------- | ---- | --------------------------------- |
| `error_id`        | bigint      |      | PK                                |
| `raw_message_id`  | bigint      |      | FK→raw.raw_message.raw_message_id |
| `adaptor_version` | text        |      |                                   |
| `error_message`   | text        |      |                                   |
| `occurred_at`     | timestamptz |      |                                   |
| `resolution`      | text        |      | FK→raw.dict_error_resolution.code |
| `resolved_by`     | uuid        | ✓    | FK→iam.user_account.user_id       |
| `resolved_at`     | timestamptz | ✓    |                                   |
| `resolution_note` | text        | ✓    |                                   |

- 唯一:`(raw_message_id)` 仅当 `(resolution = 'OPEN'::text)` _(索引 `ux_adaptor_error_open`)_

关键规则:

- 同一条原始报文同时只能有一条 `OPEN`(`ux_adaptor_error_open`);`resolution <> OPEN` ⟺ 有 `resolved_by` 与 `resolved_at`。

#### `raw.raw_message`

渠道原始报文,**一条入站消息一行**,收到即落库,之后只允许 `adaptor_result` / `processed_at` 变化(`trg_raw_message_frozen`)。手工录入也走这里(`channel_code=MANUAL`,`source_address=CONSOLE`,`entered_by` 为录入人)。

| 列               | 类型        | 可空 | 键 / 外键                                                              |
| ---------------- | ----------- | ---- | ---------------------------------------------------------------------- |
| `raw_message_id` | bigint      |      | PK                                                                     |
| `channel_code`   | text        |      | FK→stp.channel_source.channel_code [复合], FK→stp.channel.channel_code |
| `source_address` | text        |      | FK→stp.channel_source.source_address [复合]                            |
| `event_id`       | text        |      |                                                                        |
| `payload_text`   | text        |      |                                                                        |
| `payload`        | jsonb       |      |                                                                        |
| `adaptor_result` | text        |      | FK→raw.dict_adaptor_result.code                                        |
| `received_at`    | timestamptz |      |                                                                        |
| `processed_at`   | timestamptz | ✓    |                                                                        |
| `entered_by`     | uuid        | ✓    | FK→iam.user_account.user_id                                            |

- 唯一:`(raw_message_id, channel_code)` _(索引 `uq_raw_id_channel`)_
- 唯一:`(source_address, event_id)` _(索引 `uq_raw_message_source_event`)_

关键规则:

- `(source_address, event_id)` 唯一 —— 渠道重复推送的去重键;手工录入的 `event_id` 就是 `Idempotency-Key`。
- `adaptor_result = CONVERTED` ⟺ 存在对应 `stp.deposit_transaction`(延迟触发器双向保证);`RECEIVED` ⟺ `processed_at IS NULL`。
- `entered_by` 非空 ⟺ `channel_code = MANUAL`,且不能是 SYSTEM 用户。
- `(channel_code, source_address)` 外键到 `stp.channel_source`;`(raw_message_id, channel_code)` 唯一,供入金表做复合外键。

_字典表(`raw`):`dict_adaptor_result`、`dict_error_resolution`。结构与取值见 §5。_

### 3.2 stp —— STP 过程数据(渠道、入金、匹配、RooRooEx 入账)

#### `stp.channel`

渠道主数据:`BCB`、`CAPAY`、`FIREBLOCKS`、`MANUAL`。基线已插入 `MANUAL`。

| 列             | 类型        | 可空 | 键 / 外键                       |
| -------------- | ----------- | ---- | ------------------------------- |
| `channel_code` | text        |      | PK                              |
| `channel_name` | text        |      |                                 |
| `status`       | text        |      | FK→stp.dict_channel_status.code |
| `created_at`   | timestamptz |      |                                 |
| `updated_at`   | timestamptz |      |                                 |

#### `stp.channel_rail`

渠道可承载的 rail(`FIAT` / `CRYPTO`)。是入金表 `(channel_code, rail)` 外键的目标。`MANUAL` 两种都有。

| 列             | 类型        | 可空 | 键 / 外键                             |
| -------------- | ----------- | ---- | ------------------------------------- |
| `channel_code` | text        |      | PK(组合), FK→stp.channel.channel_code |
| `rail`         | text        |      | PK(组合), FK→stp.dict_rail.code       |
| `created_at`   | timestamptz |      |                                       |

- 主键:`(channel_code, rail)`

#### `stp.channel_source`

渠道的推送来源地址(`source_address` 全局唯一)。`MANUAL` 的来源是 `CONSOLE`。原始报文外键到这里。

| 列               | 类型        | 可空 | 键 / 外键                             |
| ---------------- | ----------- | ---- | ------------------------------------- |
| `channel_code`   | text        |      | PK(组合), FK→stp.channel.channel_code |
| `source_address` | text        |      | PK(组合), UQ                          |
| `status`         | text        |      | FK→stp.dict_channel_status.code       |
| `note`           | text        | ✓    |                                       |
| `created_at`     | timestamptz |      |                                       |
| `updated_at`     | timestamptz |      |                                       |

- 主键:`(channel_code, source_address)`

#### `stp.customer_match_attempt`

每次「这笔钱属于谁」的判定一行,**仅追加**。`result` ∈ MATCHED/NO_MATCH/MULTIPLE_CUSTOMERS/CUSTOMER_SUSPENDED,`method` ∈ AUTO/MANUAL。

| 列                    | 类型        | 可空 | 键 / 外键                                                                        |
| --------------------- | ----------- | ---- | -------------------------------------------------------------------------------- |
| `attempt_id`          | bigint      |      | PK                                                                               |
| `txn_id`              | uuid        |      | FK→stp.deposit_transaction.txn_id                                                |
| `result`              | text        |      | FK→stp.dict_customer_match_result.code                                           |
| `method`              | text        |      | FK→stp.dict_customer_match_method.code                                           |
| `customer_id`         | uuid        | ✓    | FK→customer.customer.customer_id, FK→customer.whitelist_entry.customer_id [复合] |
| `whitelist_entry_id`  | uuid        | ✓    | FK→customer.whitelist_entry.entry_id [复合]                                      |
| `matched_by`          | uuid        |      | FK→iam.user_account.user_id, FK→iam.approval_request.requested_by [复合]         |
| `approval_request_id` | uuid        | ✓    | FK→iam.approval_request.request_id [复合]                                        |
| `approved_by`         | uuid        | ✓    | FK→iam.user_account.user_id, FK→iam.approval_request.decided_by [复合]           |
| `note`                | text        | ✓    |                                                                                  |
| `created_at`          | timestamptz |      |                                                                                  |

- 唯一:`(approval_request_id)` 仅当 `(approval_request_id IS NOT NULL)` _(索引 `ux_attempt_request`)_

关键规则:

- `result=MATCHED` ⟺ `customer_id` 非空;`method=AUTO` 时 `matched_by` 必须是 SYSTEM 用户且无审批;`method=MANUAL` 只能是 MATCHED,由真人做,可带审批请求。
- `(whitelist_entry_id, customer_id)` 复合外键保证所选白名单条目属于该客户。

#### `stp.customer_match_candidate`

一次判定命中的每个白名单条目,**仅追加**。(不再记录匹配键:匹配是账号列相等。)

| 列                   | 类型   | 可空 | 键 / 外键                                             |
| -------------------- | ------ | ---- | ----------------------------------------------------- |
| `attempt_id`         | bigint |      | PK(组合), FK→stp.customer_match_attempt.attempt_id    |
| `whitelist_entry_id` | uuid   |      | PK(组合), FK→customer.whitelist_entry.entry_id [复合] |
| `customer_id`        | uuid   |      | FK→customer.whitelist_entry.customer_id [复合]        |

- 主键:`(attempt_id, whitelist_entry_id)`

#### `stp.deposit_match`

入金与 RooRooEx 记录的配对尝试,**仅追加**。`MATCHED` 行插入时由触发器校验金额/币种/用户一致。

| 列                    | 类型        | 可空 | 键 / 外键                                                                     |
| --------------------- | ----------- | ---- | ----------------------------------------------------------------------------- |
| `match_id`            | bigint      |      | PK                                                                            |
| `txn_id`              | uuid        |      | FK→stp.deposit_transaction.txn_id                                             |
| `rooroo_record_id`    | bigint      |      | FK→stp.rooroo_record.rooroo_record_id                                         |
| `match_status`        | text        |      | FK→stp.dict_match_status.code                                                 |
| `match_method`        | text        |      | FK→stp.dict_match_method.code                                                 |
| `mismatch_fields`     | text[]      | ✓    |                                                                               |
| `matched_by`          | uuid        |      | FK→iam.user_account.user_id, FK→iam.approval_request.requested_by [复合]      |
| `approval_request_id` | uuid        | ✓    | FK→iam.approval_request.request_id, FK→iam.approval_request.request_id [复合] |
| `approved_by`         | uuid        | ✓    | FK→iam.user_account.user_id, FK→iam.approval_request.decided_by [复合]        |
| `note`                | text        | ✓    |                                                                               |
| `created_at`          | timestamptz |      |                                                                               |

- 唯一:`(rooroo_record_id)` 仅当 `(match_status = 'MATCHED'::text)` _(索引 `ux_match_record_matched`)_
- 唯一:`(approval_request_id)` 仅当 `((approval_request_id IS NOT NULL) AND (match_status = 'MATCHED'::text))` _(索引 `ux_match_request`)_
- 唯一:`(txn_id)` 仅当 `(match_status = 'MATCHED'::text)` _(索引 `ux_match_txn_matched`)_

关键规则:

- 每笔入金至多一条 `MATCHED`(`ux_match_txn_matched`),每条 RooRooEx 记录至多被一笔入金 `MATCHED`(`ux_match_record_matched`)。
- `match_status = MISMATCH` ⟺ `mismatch_fields` 非空数组。

#### `stp.deposit_transaction`

**核心表**。一条已解析入金一行。生产者(适配器)写入 `status=NEW`;消费者(匹配引擎、入账服务、操作员)推进状态。**法币与加密共用这一张表,用各自的列**。

| 列                        | 类型           | 可空 | 键 / 外键                                                                        |
| ------------------------- | -------------- | ---- | -------------------------------------------------------------------------------- |
| `txn_id`                  | uuid           |      | PK                                                                               |
| `raw_message_id`          | bigint         |      | FK→raw.raw_message.raw_message_id [复合], UQ                                     |
| `channel_code`            | text           |      | FK→stp.channel_rail.channel_code [复合], FK→raw.raw_message.channel_code [复合]  |
| `rail`                    | text           |      | FK→stp.channel_rail.rail [复合]                                                  |
| `provider_txn_id`         | text           |      |                                                                                  |
| `currency`                | text           |      |                                                                                  |
| `amount`                  | numeric(38,18) |      |                                                                                  |
| `fee_amount`              | numeric(38,18) | ✓    |                                                                                  |
| `provider_status`         | text           |      |                                                                                  |
| `adaptor_version`         | text           |      |                                                                                  |
| `sender_account_name`     | text           | ✓    |                                                                                  |
| `sender_address`          | text           | ✓    |                                                                                  |
| `network`                 | text           | ✓    |                                                                                  |
| `memo_tag`                | text           | ✓    |                                                                                  |
| `reference`               | text           | ✓    |                                                                                  |
| `tx_hash`                 | text           | ✓    |                                                                                  |
| `receiving_account`       | text           | ✓    |                                                                                  |
| `receiving_address`       | text           | ✓    |                                                                                  |
| `occurred_at`             | timestamptz    |      |                                                                                  |
| `customer_id`             | uuid           | ✓    | FK→customer.customer.customer_id, FK→customer.whitelist_entry.customer_id [复合] |
| `whitelist_entry_id`      | uuid           | ✓    | FK→customer.whitelist_entry.entry_id [复合]                                      |
| `status`                  | text           |      | FK→stp.dict_txn_status.code                                                      |
| `wc_reason`               | text           | ✓    | FK→stp.dict_wc_reason.code                                                       |
| `claimed_at`              | timestamptz    | ✓    |                                                                                  |
| `retry_count`             | smallint       |      |                                                                                  |
| `next_retry_at`           | timestamptz    | ✓    |                                                                                  |
| `created_at`              | timestamptz    |      |                                                                                  |
| `updated_at`              | timestamptz    |      |                                                                                  |
| `row_version`             | integer        |      |                                                                                  |
| `sender_institution_code` | text           | ✓    |                                                                                  |
| `sender_account_number`   | text           | ✓    |                                                                                  |

- 唯一:`(channel_code, provider_txn_id)` _(索引 `uq_txn_channel_provider_txn`)_
- 唯一:`(upper(provider_txn_id))` 仅当 `(channel_code = 'MANUAL'::text)` _(索引 `ux_txn_manual_txn_id_ci`)_

关键规则:

- `raw_message_id` 唯一 —— 一条原始报文至多产生一笔入金;`(raw_message_id, channel_code)` 复合外键到 `raw.raw_message`。
- `(channel_code, provider_txn_id)` 唯一;`MANUAL` 上另有 `upper(provider_txn_id)` 唯一(大小写无关,`ux_txn_manual_txn_id_ci`)。
- **法币列**:`sender_institution_code` + `sender_account_number`(成对,`ck_txn_sender_account_complete`)、`sender_account_name`、`reference`、`receiving_account`。**加密列**:`network`、`sender_address`、`memo_tag`、`tx_hash`、`receiving_address`。
- `ck_txn_fiat_fields`:`rail <> FIAT` 时法币列必须为空;`ck_txn_crypto_fields`:`rail <> CRYPTO` 时加密列必须为空;`ck_txn_crypto`:加密必须有 `network` 与 `tx_hash`;`ck_txn_rail_fields`:`receiving_address` 只属于加密、`receiving_account` 只属于法币。
- 账号格式由 CHECK 调用 `customer.is_institution_code` / `is_account_number` 保证(3–11 / 4–34 位字母数字),值由触发器 `trg_txn_normalise_sender` 在插入时归一化(去非字母数字、转大写;EVM 地址转小写;network 转大写)。
- **匹配结果**是两列副本:`customer_id`、`whitelist_entry_id`。`customer_id` 外键到 `customer.customer`(只用 `customer_id`,不再有 `rooroo_user_id`);`(whitelist_entry_id, customer_id)` 复合外键到 `customer.whitelist_entry`;并且必须等于最新一条 `MATCHED` 的 `customer_match_attempt`(延迟触发器)。入账到哪个账户由客户的 `ledger_*` 三列决定。
- **状态**:`status`(NEW/PROCESSING/WAITING_CONFIRM/DONE/FAILED);`status=WAITING_CONFIRM` ⟺ `wc_reason` 非空;`status=PROCESSING` ⟺ `claimed_at` 非空(租约);`next_retry_at` 仅 PROCESSING;`DONE` 必须有客户且必须存在一致的 `MATCHED` RooRoo 记录;`DONE`/`FAILED` 终态后禁止修改(`trg_txn_guard_final`);每次 UPDATE `row_version + 1`。
- `amount > 0`,`fee_amount >= 0`,金额为 `numeric(38,18)`。付款账号列在插入后冻结(`trg_txn_sender_frozen`)。

#### `stp.history_event`

Integral 上记录的、我方客户账户的入金与出金事件(`accountEvents`)的本地副本:每个 Integral 事件一行,主键是 Integral 自己的事件 ID。「历史事件」页读它;同步(`HistoryEventSyncService`)和「结果不明的入金/出金核对」写它。迁移 `20261112000021`。

| 列                        | 类型           | 可空 | 键 / 外键                                                |
| ------------------------- | -------------- | ---- | -------------------------------------------------------- |
| `transaction_id`          | text           |      | PK(Integral 的 `transactionId`,非空白)                  |
| `event_type`              | text           |      | `Deposit` / `Withdraw`(CHECK)                            |
| `external_transaction_id` | text           | ✓    | 与本系统交易关联的**唯一依据**,见下                      |
| `ticket`                  | text           | ✓    |                                                          |
| `notes`                   | text           | ✓    |                                                          |
| `integral_user`           | text           | ✓    | 事件里的 `user`                                          |
| `created_date`            | timestamptz    |      | Integral 的 `createdDate`(UTC)                          |
| `amount`                  | numeric(38,18) |      | Integral 的符号:出金为负                                 |
| `balance`                 | numeric(38,18) |      | **经纪商视角**(客户入金让它更负),**不能**写进 `ledger_balance` |
| `currency`                | text           |      | 非空白                                                   |
| `ledger_provider`         | text           |      | 读取时查询的账户(事件本身不带账户,所以随行保存)         |
| `ledger_cpty_org`         | text           |      | 同上                                                     |
| `ledger_cpty_account`     | text           |      | 同上                                                     |
| `source_stp`              | boolean        |      | 是否由本系统发起,见下                                    |
| `refreshed_at`            | timestamptz    |      | 这条事件最近一次从 Integral 读到的时间                   |

- 索引:`(created_date DESC)`、`(ledger_cpty_org, ledger_cpty_account)`、`(currency)`、`(external_transaction_id)`。
- **没有外键**:账户不是单独的表,事件与客户的关系靠三个 `ledger_*` 列。
- `source_stp`:`external_transaction_id` 等于 `stp.deposit_transaction.provider_txn_id` 或 `stp.withdrawal_transaction.external_transaction_id` 时为真(精确相等,**只看这个 ID**,不看事件类型、`transactionId`、`ticket`)。每次重新读到该事件都会重新计算,所以先看到事件、后记录交易的情况也能被补上。入金一侧用索引 `ix_txn_provider_txn_id`(迁移 `20261112000022`),出金一侧用已有的 `ux_withdrawal_external_id`。
- 不是仅追加表:事件在 Integral 上不会变,但 `source_stp` 和 `refreshed_at` 会。

#### `stp.history_event_backfill`

哪些客户账户已经把**全部历史**从 Integral 读进来了。普通同步只读「某天起」的事件,一个新账户(或刚建的表)没有历史,第一次必须读全部——靠这张表知道哪些账户做过。每个账户一行。迁移 `20261112000024`。

| 列                    | 类型        | 可空 | 键 / 外键                       |
| --------------------- | ----------- | ---- | ------------------------------- |
| `ledger_provider`     | text        |      | PK(组合)                        |
| `ledger_cpty_org`     | text        |      | PK(组合)                        |
| `ledger_cpty_account` | text        |      | PK(组合)                        |
| `attempted_at`        | timestamptz |      | 最近一次尝试全量读取的时间      |
| `backfilled_at`       | timestamptz | ✓    | 全部历史存入的时间;失败时为空   |
| `events`              | integer     |      | 那次全量读到的事件数,≥ 0       |
| `error`               | text        | ✓    | 上次失败的原因;成功时为空       |

- `ck_backfill_outcome`:`backfilled_at` 为空 ⟺ `error` 非空。
- 全量读取**全有或全无**:事件和这一行在同一个事务里写,且只在所有页都读完后才写。
- 「全量更新」会再次全量读取已有记录的账户:成功就覆盖这一行;**失败不会抹掉**之前成功的记录。尝试过但失败的账户(`backfilled_at` 为空)每次同步都会再读全量,但不会让页面打开时的检查每次都去请求 Integral(检查只看「完全没有行」的账户)。

#### `stp.history_event_sync_state`

最近一次同步做了什么。**永远只有一行**(`id = 1`,CHECK),第一次同步插入,没有种子数据。页面「60 分钟才更新」的规则和「Last refreshed」都读它,所以某天没有任何事件也不会让每次打开页面都去请求 Integral。迁移 `20261112000021`。

| 列                | 类型        | 可空 | 键 / 外键                                       |
| ----------------- | ----------- | ---- | ----------------------------------------------- |
| `id`              | smallint    |      | PK,默认 1,`CHECK (id = 1)`                      |
| `last_attempt_at` | timestamptz |      | 最近一次尝试(不论成败)                          |
| `last_success_at` | timestamptz | ✓    | 最近一次**成功**(不是所有账户都失败);从没成功过为空 |
| `last_trigger`    | text        |      | `PAGE_OPEN` / `UPDATE_BUTTON` / `NIGHTLY`       |
| `last_from_date`  | date        |      | 这次要求的起始日期                              |
| `last_ledgers`    | integer     |      | 读了多少个账户                                  |
| `last_events`     | integer     |      | Integral 返回的事件数(新的和已有的)             |
| `last_inserted`   | integer     |      | 新存入的事件数                                  |
| `last_failures`   | integer     |      | 失败的账户数                                    |
| `last_error`      | text        | ✓    | 第一条失败原因                                  |
| `updated_at`      | timestamptz |      |                                                 |

#### `stp.ledger_balance`

Integral 最近一次报告的账本余额的本地副本:**当前状态**,每个账本 × 币种一行,有两种刷新方式:① 入金/出金成功后用应答里的 `balance` / `available` 覆盖(`source = DEPOSIT / WITHDRAWAL`);② 客户页「刷新余额」从 Integral 读取后覆盖(`source = REFRESH`)。较旧的数字不覆盖较新的(看 `as_of`)。币种是 Integral 的 `ccy`。

| 列                    | 类型           | 可空 | 键 / 外键                             |
| --------------------- | -------------- | ---- | ------------------------------------- |
| `currency`            | text           |      | PK(组合)                              |
| `balance`             | numeric(38,18) |      |                                       |
| `available`           | numeric(38,18) |      |                                       |
| `source_record_id`    | bigint         | ✓    | FK→stp.rooroo_record.rooroo_record_id |
| `as_of`               | timestamptz    |      |                                       |
| `updated_at`          | timestamptz    |      |                                       |
| `ledger_provider`     | text           |      | PK(组合)                              |
| `ledger_cpty_org`     | text           |      | PK(组合)                              |
| `ledger_cpty_account` | text           |      | PK(组合)                              |
| `source`              | text           |      |                                       |

- 主键:`(ledger_provider, ledger_cpty_org, ledger_cpty_account, currency)`

关键规则:

- 主键 `(ledger_provider, ledger_cpty_org, ledger_cpty_account, currency)`:一个账户 × 币种一行(不再用拼接字符串);`source_record_id` 指向这个数字来自哪一笔入账记录;`source = REFRESH` 的数字不属于任何一笔转账,所以此时 `source_record_id` 为空(`ck_ledger_balance_record`:`source` 为 REFRESH ⟺ `source_record_id` 为空)。
- 不是仅追加表:它被覆盖;历史在 `rooroo_call_log.response_body` 里。

#### `stp.rooroo_call_log`

每次 RooRooEx 调用一行(请求体、响应体、HTTP 状态、结果、耗时),**仅追加**。Integral 的入账是**一次调用**:`CREATE_DEPOSIT` 这一行就是入账本身,其应答即确认。

| 列                | 类型        | 可空 | 键 / 外键                         |
| ----------------- | ----------- | ---- | --------------------------------- |
| `call_id`         | bigint      |      | PK                                |
| `txn_id`          | uuid        |      | FK→stp.deposit_transaction.txn_id |
| `call_type`       | text        |      | FK→stp.dict_call_type.code        |
| `attempt_no`      | smallint    |      |                                   |
| `idempotency_key` | text        |      |                                   |
| `requested_by`    | uuid        |      | FK→iam.user_account.user_id       |
| `request_body`    | jsonb       |      |                                   |
| `response_body`   | jsonb       | ✓    |                                   |
| `http_status`     | smallint    | ✓    |                                   |
| `result`          | text        |      | FK→stp.dict_call_result.code      |
| `error_message`   | text        | ✓    |                                   |
| `called_at`       | timestamptz |      |                                   |
| `duration_ms`     | integer     |      |                                   |

- 唯一:`(txn_id, call_type, attempt_no)` _(索引 `uq_call_attempt`)_
- 唯一:`(txn_id, call_type)` 仅当 `((result = 'SUCCESS'::text) AND (call_type = ANY (ARRAY['CREATE_DEPOSIT'::text, 'CONFIRM_DEPOSIT'::text])))` _(索引 `ux_call_success`)_

关键规则:

- `(txn_id, call_type, attempt_no)` 唯一;`CREATE_DEPOSIT` 与 `CONFIRM_DEPOSIT` **每笔入金最多成功一次**(部分唯一索引 `ux_call_success`)。
- `result = SUCCESS` ⟺ `error_message IS NULL`。

#### `stp.rooroo_connection`

RooRooEx(Integral)连接配置,**只有一行**(`connection_id = 1`):地址、登录组织、用户名,以及两个加密保存的密钥——登录密码和验证器(OTP)密钥。在控制台「RooRooEx 连接」页维护。

| 列                    | 类型        | 可空 | 键 / 外键                   |
| --------------------- | ----------- | ---- | --------------------------- |
| `connection_id`       | smallint    |      | PK                          |
| `base_url`            | text        |      |                             |
| `login_org`           | text        |      |                             |
| `username`            | text        |      |                             |
| `password_enc`        | text        |      |                             |
| `totp_secret_enc`     | text        |      |                             |
| `password_changed_at` | timestamptz |      |                             |
| `totp_changed_at`     | timestamptz |      |                             |
| `enabled`             | boolean     |      |                             |
| `updated_at`          | timestamptz |      |                             |
| `updated_by`          | uuid        |      | FK→iam.user_account.user_id |

关键规则:

- `password_enc` 与 `totp_secret_enc` 是 AES-256-GCM 密文(`v1:<nonce>:<tag>:<data>`),由应用用 `SECRET_BOX_KEY` 加密后才写入;数据库没有密钥,也永远看不到明文;CHECK 只保证格式,所以明文写不进去。接口从不返回这两列。
- `enabled` 默认 false:保存凭据本身不会让系统开始动钱;未启用或无此行时入账在发送前停止,入金进待确认(「未发送」,可安全重试)。
- 每次变更必须在同一事务里有审计事件(延迟触发器 `trg_audit_rooroo_connection`)。

#### `stp.rooroo_record`

我们见到的每条 RooRooEx 入账记录,**仅追加**。`source` ∈ `TRANSFER_RESPONSE`(入账调用自己的应答,Integral 现用)、`CONFIRM_RESPONSE`(独立的确认调用)、`MANUAL_QUERY`(人工查询)、`EVENT_QUERY`(入账答复丢失后,在 Integral 的历史事件里按外部交易 ID 找到并核对一致,迁移 `20261112000023`;对应的调用是 `QUERY_DEPOSIT`,可以以 `AUTO` 方式结案,不同于只能以 `MANUAL` 结案的 `MANUAL_QUERY`)。

| 列                    | 类型           | 可空 | 键 / 外键                          |
| --------------------- | -------------- | ---- | ---------------------------------- |
| `rooroo_record_id`    | bigint         |      | PK                                 |
| `rooroo_deposit_id`   | text           |      | UQ                                 |
| `source`              | text           |      | FK→stp.dict_rooroo_source.code     |
| `call_id`             | bigint         |      | FK→stp.rooroo_call_log.call_id, UQ |
| `currency`            | text           |      |                                    |
| `amount`              | numeric(38,18) |      |                                    |
| `external_ref`        | text           | ✓    |                                    |
| `confirm_ref`         | text           | ✓    |                                    |
| `credited_at`         | timestamptz    | ✓    |                                    |
| `response_body`       | jsonb          |      |                                    |
| `received_at`         | timestamptz    |      |                                    |
| `ledger_provider`     | text           |      |                                    |
| `ledger_cpty_org`     | text           |      |                                    |
| `ledger_cpty_account` | text           |      |                                    |

关键规则:

- `rooroo_deposit_id` 全局唯一(= 我方发出的 `externalTransactionId`);`confirm_ref` 存 Integral 自己的 `transactionId`;`call_id` 唯一(一次调用至多产生一条记录),外键到 `stp.rooroo_call_log`。
- 入账记录保存它入账的账户(`ledger_provider` / `ledger_cpty_org` / `ledger_cpty_account`);`stp.check_match` 与 `check_done_has_match` 拿它和入金客户的账户比较。
- `source` 与所指调用的类型必须对应(触发器 `stp.check_match` 在配对时检查):`TRANSFER_RESPONSE`→`CREATE_DEPOSIT`,`CONFIRM_RESPONSE`→`CONFIRM_DEPOSIT`,`MANUAL_QUERY`→`QUERY_DEPOSIT`。

#### `stp.rooroo_session`

Integral 会话令牌(auth token)的**加密缓存**,只有一行。登录 Integral 需要一个 OTP 并得到一个有效数小时的令牌;存在这里,重启和多实例就不必每次重新登录(省 OTP)。

| 列                   | 类型        | 可空 | 键 / 外键                                  |
| -------------------- | ----------- | ---- | ------------------------------------------ |
| `connection_id`      | smallint    |      | PK, FK→stp.rooroo_connection.connection_id |
| `connection_version` | text        |      |                                            |
| `token_enc`          | text        |      |                                            |
| `obtained_at`        | timestamptz |      |                                            |
| `expires_at`         | timestamptz |      |                                            |

关键规则:

- `token_enc` 是 AES-256-GCM 密文(`v1:…`),由应用用 `SECRET_BOX_KEY` 加密后才写入;CHECK 只保证格式,明文写不进去。令牌不会出现在任何接口答复、日志或审计里。
- `connection_version` 是「地址 + 登录组织 + 用户名 + 两个密钥最近修改时间」的 SHA-256:凭据一变就对不上,旧令牌作废;只切换启用开关不变。
- 不是仅追加,也不做审计触发器:它是可以重新获取的缓存,每次登录被覆盖。登录本身在被请求时单独审计(`ROOROO_CALLED`)。

#### `stp.status_history`

入金每次状态流转一行,**仅追加**。第一行 `from_status IS NULL → NEW`,其 `note` 存手工录入的备注。

| 列            | 类型        | 可空 | 键 / 外键                         |
| ------------- | ----------- | ---- | --------------------------------- |
| `history_id`  | bigint      |      | PK                                |
| `txn_id`      | uuid        |      | FK→stp.deposit_transaction.txn_id |
| `from_status` | text        | ✓    | FK→stp.dict_txn_status.code       |
| `to_status`   | text        |      | FK→stp.dict_txn_status.code       |
| `wc_reason`   | text        | ✓    | FK→stp.dict_wc_reason.code        |
| `changed_by`  | uuid        |      | FK→iam.user_account.user_id       |
| `note`        | text        | ✓    |                                   |
| `changed_at`  | timestamptz |      |                                   |

关键规则:

- `to_status = WAITING_CONFIRM` ⟺ `wc_reason` 非空;`changed_by` NOT NULL(自动化动作用 SYSTEM 用户)。

_字典表(`stp`):`dict_call_result`、`dict_call_type`、`dict_channel_status`、`dict_customer_match_method`、`dict_customer_match_result`、`dict_match_method`、`dict_match_status`、`dict_rail`、`dict_rooroo_source`、`dict_txn_status`、`dict_wc_reason`。结构与取值见 §5。_

#### `stp.zai_credential`

Zai API 凭证的**列表**(Zai 配置页维护):只添加不替换,同一时间**只有一条启用**。做法与 `stp.rooroo_connection` 相同:三项认证凭证用 AES-256-GCM(`v1:<nonce>:<tag>:<data>`)加密,数据库不见明文也没有密钥,CHECK 只检查形状。迁移 `20261113000025`。

| 列                  | 类型        | 可空 | 键 / 外键                                         |
| ------------------- | ----------- | ---- | ------------------------------------------------- |
| `credential_id`     | uuid        |      | PK(应用生成的 UUIDv7)                            |
| `name`              | text        |      | 不分大小写唯一(`ux_zai_credential_name`)         |
| `environment`       | text        |      | `PRODUCTION` / `PRELIVE`(CHECK)。**只是标记**,不推导任何地址 |
| `token_url`         | text        |      | `https://…` 末尾无斜杠(CHECK)                    |
| `core_api_url`      | text        |      | 同上                                              |
| `platform_api_url`  | text        |      | 同上                                              |
| `client_id_enc`     | text        |      | **密文**(`v1:…` 形状,CHECK)                      |
| `client_secret_enc` | text        |      | **密文**                                          |
| `scope_enc`         | text        |      | **密文**                                          |
| `enabled`           | boolean     |      | 默认 false                                        |
| `enabled_at`        | timestamptz | ✓    | 最近一次被启用的时间                              |
| `enabled_by`        | uuid        | ✓    | FK→iam.user_account.user_id                       |
| `created_at`        | timestamptz |      |                                                   |
| `created_by`        | uuid        |      | FK→iam.user_account.user_id                       |
| `updated_at`        | timestamptz |      |                                                   |

- **同一时间最多一条启用**:部分唯一索引 `ux_zai_credential_one_enabled ON ((true)) WHERE enabled`(常量表达式让所有启用的行互相冲突)。`ck_zai_credential_enabled`:`enabled_at` 与 `enabled_by` 同有同无,启用的必有 `enabled_at`。
- **写入后不可改**:触发器 `trg_zai_credential_guard` 拒绝改动除 `enabled`、`enabled_at`、`enabled_by`、`updated_at` 以外的任何列(要更正就**删除后重新添加**);`trg_zai_credential_no_truncate` 拒绝清空。**可以删除**(迁移 `20261113000026` 去掉了原来的 `no_delete` 触发器)。
- **每次改动都必须有审计事件**:延迟触发器 `trg_audit_zai_credential`(`audit.require_event()`),覆盖 INSERT、UPDATE 和 DELETE(删除用 `RECORD_DELETED`)。新增审计事件类型 `ZAI_CREDENTIAL_ENABLED`(`DATA_CHANGE`,只能由人触发)和 `ZAI_CALLED`(`SYSTEM`,连接测试:`/status` 健康检查加一次令牌请求)。
- 没有指向其他业务表的外键;没有任何表引用它。

### 3.3 customer —— 客户与白名单

#### `customer.change_log`

客户与白名单的变更日志,**仅追加**,带 maker-checker 列。`entry_id` 为空表示改的是客户本身。

| 列                    | 类型        | 可空 | 键 / 外键                                                                        |
| --------------------- | ----------- | ---- | -------------------------------------------------------------------------------- |
| `change_id`           | bigint      |      | PK                                                                               |
| `customer_id`         | uuid        |      | FK→customer.customer.customer_id, FK→customer.whitelist_entry.customer_id [复合] |
| `entry_id`            | uuid        | ✓    | FK→customer.whitelist_entry.entry_id [复合]                                      |
| `operation`           | text        |      | FK→customer.dict_operation_type.code                                             |
| `operator_id`         | uuid        |      | FK→iam.user_account.user_id, FK→iam.approval_request.requested_by [复合]         |
| `approval_request_id` | uuid        | ✓    | FK→iam.approval_request.request_id, FK→iam.approval_request.request_id [复合]    |
| `approved_by`         | uuid        | ✓    | FK→iam.user_account.user_id, FK→iam.approval_request.decided_by [复合]           |
| `before_data`         | jsonb       | ✓    |                                                                                  |
| `after_data`          | jsonb       |      |                                                                                  |
| `changed_at`          | timestamptz |      |                                                                                  |

关键规则:

- `operation = CREATE` ⟺ `before_data IS NULL`;审批列要么全空要么全有且 `approved_by <> operator_id`。

#### `customer.customer`

客户。一个客户对应一个 RooRooEx(Integral)账本。

| 列                    | 类型        | 可空 | 键 / 外键                             |
| --------------------- | ----------- | ---- | ------------------------------------- |
| `customer_id`         | uuid        |      | PK                                    |
| `customer_name`       | text        |      |                                       |
| `status`              | text        |      | FK→customer.dict_customer_status.code |
| `note`                | text        | ✓    |                                       |
| `created_at`          | timestamptz |      |                                       |
| `created_by`          | uuid        |      | FK→iam.user_account.user_id           |
| `updated_at`          | timestamptz |      |                                       |
| `updated_by`          | uuid        |      | FK→iam.user_account.user_id           |
| `ledger_provider`     | text        | ✓    |                                       |
| `ledger_cpty_org`     | text        | ✓    |                                       |
| `ledger_cpty_account` | text        | ✓    |                                       |

- 唯一:`(ledger_provider, ledger_cpty_org, ledger_cpty_account)` _(索引 `ux_customer_ledger`)_

关键规则:

- **`customer_id` 是唯一的键。** 在 RooRooEx 上客户由三个字段定位:`ledger_provider`(provider,我方)、`ledger_cpty_org`(cptyOrg,客户方组织,下面可有多个法人实体)、`ledger_cpty_account`(cptyAccount,法人实体,最细级别,所有上下分都指向它)。一个客户 = 一个法人实体。
- 三项合起来唯一(`ux_customer_ledger`)。三项要么全有要么全无(`ck_customer_ledger_complete`);只有账户出现之前创建的老客户为空,它们不能被匹配或入账。
- 一旦有入金匹配到该客户,账户不能再改(触发器 `trg_customer_ledger_frozen`)。

#### `customer.whitelist_entry`

白名单:**客户匹配的唯一来源**。法币账号与加密地址共用一张表,用各自的列;匹配是对这些列的相等比较。

| 列                 | 类型        | 可空 | 键 / 外键                          |
| ------------------ | ----------- | ---- | ---------------------------------- |
| `entry_id`         | uuid        |      | PK                                 |
| `customer_id`      | uuid        |      | FK→customer.customer.customer_id   |
| `entry_type`       | text        |      | FK→customer.dict_entry_type.code   |
| `label`            | text        |      |                                    |
| `currency`         | text        |      |                                    |
| `account_name`     | text        | ✓    |                                    |
| `address`          | text        | ✓    |                                    |
| `network`          | text        | ✓    |                                    |
| `memo_tag`         | text        | ✓    |                                    |
| `reference`        | text        | ✓    |                                    |
| `note`             | text        | ✓    |                                    |
| `status`           | text        |      | FK→customer.dict_entry_status.code |
| `created_at`       | timestamptz |      |                                    |
| `created_by`       | uuid        |      | FK→iam.user_account.user_id        |
| `updated_at`       | timestamptz |      |                                    |
| `updated_by`       | uuid        |      | FK→iam.user_account.user_id        |
| `institution_code` | text        | ✓    |                                    |
| `account_number`   | text        | ✓    |                                    |

- 唯一:`(entry_id, customer_id)` _(索引 `uq_entry_customer`)_
- 唯一:`(network, address, COALESCE(memo_tag, ''::text))` 仅当 `((status = 'ACTIVE'::text) AND (entry_type = 'CRYPTO_ADDRESS'::text))` _(索引 `ux_whitelist_crypto_active`)_
- 唯一:`(institution_code, account_number)` 仅当 `((status = 'ACTIVE'::text) AND (entry_type = 'FIAT_ACCOUNT'::text))` _(索引 `ux_whitelist_fiat_active`)_

关键规则:

- `entry_type = FIAT_ACCOUNT` 时必须有 `institution_code` + `account_number`,且没有 `address`/`network`/`memo_tag`(`ck_whitelist_fiat`);`entry_type = CRYPTO_ADDRESS` 时必须有 `address` + `network`,且没有 `institution_code`/`account_number`/`account_name`(`ck_whitelist_crypto`)。
- 格式 CHECK:`ck_whitelist_account_format`(3–11 / 4–34 位字母数字);触发器 `trg_whitelist_normalise` 在写入时归一化。`entry_type` 插入后冻结(`trg_whitelist_type_frozen`)。
- **活跃条目全局唯一**:法币 `(institution_code, account_number)`(`ux_whitelist_fiat_active`),加密 `(network, address, COALESCE(memo_tag, ''))`(`ux_whitelist_crypto_active`),都带 `WHERE status = 'ACTIVE' AND entry_type = …`。
- `(entry_id, customer_id)` 唯一,供入金表、判定表、变更日志的复合外键使用。

_字典表(`customer`):`dict_customer_status`、`dict_entry_status`、`dict_entry_type`、`dict_operation_type`。结构与取值见 §5。_

### 3.4 iam —— 身份、权限、会话、审批、密钥登记

#### `iam.approval_policy`

每种审批类型的模式:`LOG_ONLY`(只记录)或 `DUAL_APPROVAL`(四眼)。缺行 = 报错(失败即关闭)。

| 列             | 类型        | 可空 | 键 / 外键                         |
| -------------- | ----------- | ---- | --------------------------------- |
| `request_type` | text        |      | PK, FK→iam.dict_request_type.code |
| `mode`         | text        |      | FK→iam.dict_approval_mode.code    |
| `updated_at`   | timestamptz |      |                                   |
| `updated_by`   | uuid        |      | FK→iam.user_account.user_id       |

#### `iam.approval_request`

maker-checker 审批请求。`request_type` 决定哪些目标列必须有/必须空(`ck_request_target`)。

| 列               | 类型        | 可空 | 键 / 外键                                                                        |
| ---------------- | ----------- | ---- | -------------------------------------------------------------------------------- |
| `request_id`     | uuid        |      | PK                                                                               |
| `request_type`   | text        |      | FK→iam.dict_request_type.code                                                    |
| `status`         | text        |      | FK→iam.dict_request_status.code                                                  |
| `customer_id`    | uuid        | ✓    | FK→customer.customer.customer_id, FK→customer.whitelist_entry.customer_id [复合] |
| `entry_id`       | uuid        | ✓    | FK→customer.whitelist_entry.entry_id [复合]                                      |
| `txn_id`         | uuid        | ✓    | FK→stp.deposit_transaction.txn_id                                                |
| `target_user_id` | uuid        | ✓    | FK→iam.user_account.user_id                                                      |
| `role_id`        | uuid        | ✓    | FK→iam.role.role_id                                                              |
| `before_data`    | jsonb       | ✓    |                                                                                  |
| `proposed_data`  | jsonb       |      |                                                                                  |
| `reason`         | text        |      |                                                                                  |
| `requested_by`   | uuid        |      | FK→iam.user_account.user_id                                                      |
| `requested_at`   | timestamptz |      |                                                                                  |
| `expires_at`     | timestamptz | ✓    |                                                                                  |
| `decided_by`     | uuid        | ✓    | FK→iam.user_account.user_id                                                      |
| `decided_at`     | timestamptz | ✓    |                                                                                  |
| `decided_txid`   | bigint      | ✓    |                                                                                  |
| `decision_note`  | text        | ✓    |                                                                                  |

- 唯一:`(request_id, requested_by, decided_by)` _(索引 `uq_request_people`)_
- 唯一:`(customer_id)` 仅当 `((status = 'PENDING'::text) AND (request_type = 'CUSTOMER_UPDATE'::text))` _(索引 `ux_request_pending_customer`)_
- 唯一:`(entry_id)` 仅当 `((status = 'PENDING'::text) AND (request_type = 'WHITELIST_UPDATE'::text))` _(索引 `ux_request_pending_entry`)_
- 唯一:`(txn_id)` 仅当 `((status = 'PENDING'::text) AND (request_type = ANY (ARRAY['DEPOSIT_ASSIGN_CUSTOMER'::text, 'MANUAL_CONFIRM'::text])))` _(索引 `ux_request_pending_txn`)_
- 唯一:`(target_user_id, request_type, COALESCE(role_id, target_user_id))` 仅当 `((status = 'PENDING'::text) AND (target_user_id IS NOT NULL))` _(索引 `ux_request_pending_user`)_

关键规则:

- 四眼原则:`APPROVED`/`REJECTED` 时 `decided_by <> requested_by`;`status = APPROVED` ⟺ `decided_txid` 非空。
- `(request_id, requested_by, decided_by)` 唯一,供匹配/判定/变更日志表的复合外键使用(保证审批人与请求人和这些表里记录的一致)。
- 同一目标同时只能有一条 PENDING(`ux_request_pending_*` 四个部分唯一索引)。

#### `iam.ip_allowlist`

IP 白名单(CIDR)。

| 列           | 类型        | 可空 | 键 / 外键                   |
| ------------ | ----------- | ---- | --------------------------- |
| `allow_id`   | uuid        |      | PK                          |
| `cidr`       | cidr        |      | UQ                          |
| `label`      | text        |      |                             |
| `enabled`    | boolean     |      |                             |
| `created_at` | timestamptz |      |                             |
| `created_by` | uuid        |      | FK→iam.user_account.user_id |
| `updated_at` | timestamptz |      |                             |
| `updated_by` | uuid        |      | FK→iam.user_account.user_id |

#### `iam.local_credential`

本地登录凭据:Argon2id 口令哈希 + pepper 版本、TOTP 密文、失败计数、锁定时间。仅 HUMAN。

| 列                     | 类型        | 可空 | 键 / 外键                              |
| ---------------------- | ----------- | ---- | -------------------------------------- |
| `user_id`              | uuid        |      | PK, FK→iam.user_account.user_id [复合] |
| `user_type`            | text        |      | FK→iam.user_account.user_type [复合]   |
| `password_hash`        | text        |      |                                        |
| `pepper_version`       | smallint    |      |                                        |
| `password_changed_at`  | timestamptz |      |                                        |
| `must_change_password` | boolean     |      |                                        |
| `totp_secret_enc`      | bytea       | ✓    |                                        |
| `totp_key_version`     | smallint    | ✓    |                                        |
| `totp_enrolled_at`     | timestamptz | ✓    |                                        |
| `totp_last_step`       | bigint      | ✓    |                                        |
| `failed_attempts`      | smallint    |      |                                        |
| `locked_until`         | timestamptz | ✓    |                                        |
| `updated_at`           | timestamptz |      |                                        |

#### `iam.permission`

固定权限码(15 个,由代码决定,不可在控制台新增)。

| 列                | 类型     | 可空 | 键 / 外键                         |
| ----------------- | -------- | ---- | --------------------------------- |
| `permission_code` | text     |      | PK                                |
| `perm_group`      | text     |      | FK→iam.dict_permission_group.code |
| `name`            | text     |      |                                   |
| `description`     | text     |      |                                   |
| `sort_order`      | smallint |      |                                   |

#### `iam.role`

角色。内置 `ADMIN` / `OPERATOR` / `VIEWER`。

| 列            | 类型        | 可空 | 键 / 外键                   |
| ------------- | ----------- | ---- | --------------------------- |
| `role_id`     | uuid        |      | PK                          |
| `role_code`   | text        |      | UQ                          |
| `name`        | text        |      |                             |
| `description` | text        |      |                             |
| `is_builtin`  | boolean     |      |                             |
| `created_at`  | timestamptz |      |                             |
| `created_by`  | uuid        |      | FK→iam.user_account.user_id |
| `updated_at`  | timestamptz |      |                             |
| `updated_by`  | uuid        |      | FK→iam.user_account.user_id |

#### `iam.role_permission`

角色 ↔ 权限(多对多)。删除角色时级联删除这里的行(全库唯一的 CASCADE)。

| 列                | 类型        | 可空 | 键 / 外键                                   |
| ----------------- | ----------- | ---- | ------------------------------------------- |
| `role_id`         | uuid        |      | PK(组合), FK→iam.role.role_id               |
| `permission_code` | text        |      | PK(组合), FK→iam.permission.permission_code |
| `granted_at`      | timestamptz |      |                                             |
| `granted_by`      | uuid        |      | FK→iam.user_account.user_id                 |

- 主键:`(role_id, permission_code)`

#### `iam.secret_registry`

密钥登记(只存引用 `sm://…` 与轮换元数据,**不存密钥本身**)。

| 列                     | 类型        | 可空 | 键 / 外键                    |
| ---------------------- | ----------- | ---- | ---------------------------- |
| `secret_code`          | text        |      | PK                           |
| `kind`                 | text        |      | FK→iam.dict_secret_kind.code |
| `channel_code`         | text        | ✓    | FK→stp.channel.channel_code  |
| `description`          | text        |      |                              |
| `secret_ref`           | text        |      | UQ                           |
| `current_version`      | text        |      |                              |
| `previous_valid_until` | timestamptz | ✓    |                              |
| `rotate_every_days`    | smallint    |      |                              |
| `last_rotated_at`      | timestamptz |      |                              |
| `expires_at`           | timestamptz | ✓    |                              |
| `owner_user_id`        | uuid        |      | FK→iam.user_account.user_id  |
| `enabled`              | boolean     |      |                              |
| `updated_at`           | timestamptz |      |                              |
| `updated_by`           | uuid        |      | FK→iam.user_account.user_id  |

#### `iam.security_policy`

单行安全策略(`policy_id = 1`):空闲/绝对超时、单会话、失败锁定、口令最短长度、审批过期。

| 列                      | 类型        | 可空 | 键 / 外键                   |
| ----------------------- | ----------- | ---- | --------------------------- |
| `policy_id`             | smallint    |      | PK                          |
| `idle_timeout_min`      | smallint    |      |                             |
| `absolute_timeout_min`  | smallint    |      |                             |
| `single_session`        | boolean     |      |                             |
| `ip_allowlist_enabled`  | boolean     |      |                             |
| `max_failed_logins`     | smallint    |      |                             |
| `lockout_min`           | smallint    |      |                             |
| `password_min_length`   | smallint    |      |                             |
| `approval_expiry_hours` | smallint    | ✓    |                             |
| `updated_at`            | timestamptz |      |                             |
| `updated_by`            | uuid        |      | FK→iam.user_account.user_id |

#### `iam.session`

服务端会话。浏览器只持有不透明随机 token,表里存其 SHA-256(`token_hash` 唯一)。

| 列                    | 类型        | 可空 | 键 / 外键                            |
| --------------------- | ----------- | ---- | ------------------------------------ |
| `session_id`          | uuid        |      | PK                                   |
| `token_hash`          | bytea       |      | UQ                                   |
| `user_id`             | uuid        |      | FK→iam.user_account.user_id [复合]   |
| `user_type`           | text        |      | FK→iam.user_account.user_type [复合] |
| `auth_method`         | text        |      | FK→iam.dict_auth_method.code         |
| `sso_provider`        | text        | ✓    | FK→iam.sso_provider.provider_code    |
| `client_ip`           | inet        |      |                                      |
| `user_agent`          | text        | ✓    |                                      |
| `created_at`          | timestamptz |      |                                      |
| `last_seen_at`        | timestamptz |      |                                      |
| `absolute_expires_at` | timestamptz |      |                                      |
| `ended_at`            | timestamptz | ✓    |                                      |
| `end_reason`          | text        | ✓    | FK→iam.dict_session_end_reason.code  |
| `ended_by`            | uuid        | ✓    | FK→iam.user_account.user_id          |

关键规则:

- `ended_at IS NULL` ⟺ `end_reason IS NULL`;`end_reason = REVOKED` ⟺ 有 `ended_by`;`auth_method = SSO` ⟺ 有 `sso_provider`。

#### `iam.sso_identity`

外部身份与用户的绑定(本期未使用)。

| 列              | 类型        | 可空 | 键 / 外键                                   |
| --------------- | ----------- | ---- | ------------------------------------------- |
| `provider_code` | text        |      | PK(组合), FK→iam.sso_provider.provider_code |
| `subject`       | text        |      | PK(组合)                                    |
| `user_id`       | uuid        |      | FK→iam.user_account.user_id [复合]          |
| `user_type`     | text        |      | FK→iam.user_account.user_type [复合]        |
| `linked_at`     | timestamptz |      |                                             |
| `linked_by`     | uuid        |      | FK→iam.user_account.user_id                 |
| `last_login_at` | timestamptz | ✓    |                                             |

- 主键:`(provider_code, subject)`
- 唯一:`(user_id, provider_code)` _(索引 `uq_sso_user_provider`)_

#### `iam.sso_provider`

OIDC 提供方配置(本期未使用)。

| 列              | 类型        | 可空 | 键 / 外键                   |
| --------------- | ----------- | ---- | --------------------------- |
| `provider_code` | text        |      | PK                          |
| `display_name`  | text        |      |                             |
| `issuer_url`    | text        |      | UQ                          |
| `client_id`     | text        |      |                             |
| `enabled`       | boolean     |      |                             |
| `created_at`    | timestamptz |      |                             |
| `updated_at`    | timestamptz |      |                             |
| `updated_by`    | uuid        |      | FK→iam.user_account.user_id |

#### `iam.user_account`

用户。`user_type` 为 `HUMAN` 或 `SYSTEM`;SYSTEM 行只有一条(`ux_user_single_system`),代表自动化动作,不可登录。

| 列             | 类型        | 可空 | 键 / 外键                    |
| -------------- | ----------- | ---- | ---------------------------- |
| `user_id`      | uuid        |      | PK                           |
| `user_type`    | text        |      | FK→iam.dict_user_type.code   |
| `username`     | text        |      | UQ                           |
| `display_name` | text        |      |                              |
| `email`        | text        | ✓    |                              |
| `status`       | text        |      | FK→iam.dict_user_status.code |
| `created_at`   | timestamptz |      |                              |
| `created_by`   | uuid        |      | FK→iam.user_account.user_id  |
| `updated_at`   | timestamptz |      |                              |
| `updated_by`   | uuid        |      | FK→iam.user_account.user_id  |

- 唯一:`(user_id, user_type)` _(索引 `uq_user_type`)_
- 唯一:`(email)` 仅当 `(email IS NOT NULL)` _(索引 `ux_user_email`)_
- 唯一:`(user_type)` 仅当 `(user_type = 'SYSTEM'::text)` _(索引 `ux_user_single_system`)_

关键规则:

- `username` 唯一,`email` 唯一(非空时);`HUMAN` 必须有 email;`(user_id, user_type)` 唯一,供凭据/会话/角色的复合外键使用。

#### `iam.user_role`

用户 ↔ 角色(多对多)。仅 HUMAN。

| 列           | 类型        | 可空 | 键 / 外键                                    |
| ------------ | ----------- | ---- | -------------------------------------------- |
| `user_id`    | uuid        |      | PK(组合), FK→iam.user_account.user_id [复合] |
| `user_type`  | text        |      | FK→iam.user_account.user_type [复合]         |
| `role_id`    | uuid        |      | PK(组合), FK→iam.role.role_id                |
| `granted_at` | timestamptz |      |                                              |
| `granted_by` | uuid        |      | FK→iam.user_account.user_id                  |

- 主键:`(user_id, role_id)`

_字典表(`iam`):`dict_approval_mode`、`dict_auth_method`、`dict_permission_group`、`dict_request_status`、`dict_request_type`、`dict_secret_kind`、`dict_session_end_reason`、`dict_user_status`、`dict_user_type`。结构与取值见 §5。_

### 3.5 audit —— 哈希链式、仅追加的操作审计

#### `audit.chain_anchor`

把某个链头哈希锚定到外部(`external_ref`)的记录,**仅追加**。

| 列              | 类型        | 可空 | 键 / 外键                          |
| --------------- | ----------- | ---- | ---------------------------------- |
| `anchor_id`     | bigint      |      | PK                                 |
| `last_event_id` | bigint      |      | FK→audit.event_log.event_id [复合] |
| `last_row_hash` | bytea       |      | FK→audit.event_log.row_hash [复合] |
| `external_ref`  | text        |      |                                    |
| `anchored_at`   | timestamptz |      |                                    |

#### `audit.chain_head`

链头:单行(`head_id = 1`),记录最后一条事件的 id 与哈希。

| 列              | 类型     | 可空 | 键 / 外键 |
| --------------- | -------- | ---- | --------- |
| `head_id`       | smallint |      | PK        |
| `last_event_id` | bigint   |      |           |
| `last_hash`     | bytea    |      |           |

#### `audit.event_log`

单条哈希链、**仅追加**的全量操作日志。每行带上一行的哈希 `prev_hash` 和自身 `row_hash`;触发器 `trg_event_chain` 维护链头。

| 列                    | 类型        | 可空 | 键 / 外键                                |
| --------------------- | ----------- | ---- | ---------------------------------------- |
| `event_id`            | bigint      |      | PK                                       |
| `occurred_at`         | timestamptz |      |                                          |
| `txid`                | bigint      |      |                                          |
| `category`            | text        |      | FK→audit.dict_event_type.category [复合] |
| `event_type`          | text        |      | FK→audit.dict_event_type.code [复合]     |
| `outcome`             | text        |      | FK→audit.dict_outcome.code               |
| `actor_user_id`       | uuid        | ✓    | FK→iam.user_account.user_id              |
| `attempted_username`  | text        | ✓    |                                          |
| `session_id`          | uuid        | ✓    | FK→iam.session.session_id                |
| `client_ip`           | inet        | ✓    |                                          |
| `user_agent`          | text        | ✓    |                                          |
| `request_id`          | text        |      |                                          |
| `object_table`        | text        | ✓    |                                          |
| `object_id`           | text        | ✓    |                                          |
| `approval_request_id` | uuid        | ✓    | FK→iam.approval_request.request_id       |
| `before_data`         | jsonb       | ✓    |                                          |
| `after_data`          | jsonb       | ✓    |                                          |
| `detail`              | jsonb       |      |                                          |
| `prev_hash`           | bytea       |      |                                          |
| `row_hash`            | bytea       |      |                                          |

- 唯一:`(event_id, row_hash)` _(索引 `uq_event_hash`)_

关键规则:

- 写操作事务提交时,延迟触发器检查「本事务内必须有对应的审计行」,所以审计是写操作的一部分。
- `(event_type, category)` 外键到 `audit.dict_event_type`;`(event_id, row_hash)` 唯一,供 `chain_anchor` 外键。

_字典表(`audit`):`dict_event_category`、`dict_event_type`、`dict_outcome`。结构与取值见 §5。_

---

## 4. 外键清单

### 4.1 业务外键(不含字典、不含 §4.2 的审计类外键;画线用)

| 子表                           | 子表列                                          | → 父表                       | 父表列                                 | ON DELETE |
| ------------------------------ | ----------------------------------------------- | ---------------------------- | -------------------------------------- | --------- |
| `audit.chain_anchor`           | `last_event_id, last_row_hash`                  | `audit.event_log`            | `event_id, row_hash`                   | RESTRICT  |
| `audit.event_log`              | `actor_user_id`                                 | `iam.user_account`           | `user_id`                              | RESTRICT  |
| `audit.event_log`              | `approval_request_id`                           | `iam.approval_request`       | `request_id`                           | RESTRICT  |
| `audit.event_log`              | `session_id`                                    | `iam.session`                | `session_id`                           | RESTRICT  |
| `customer.change_log`          | `customer_id`                                   | `customer.customer`          | `customer_id`                          | RESTRICT  |
| `customer.change_log`          | `entry_id, customer_id`                         | `customer.whitelist_entry`   | `entry_id, customer_id`                | RESTRICT  |
| `customer.change_log`          | `approval_request_id`                           | `iam.approval_request`       | `request_id`                           | RESTRICT  |
| `customer.change_log`          | `approval_request_id, operator_id, approved_by` | `iam.approval_request`       | `request_id, requested_by, decided_by` | RESTRICT  |
| `customer.whitelist_entry`     | `customer_id`                                   | `customer.customer`          | `customer_id`                          | RESTRICT  |
| `iam.approval_request`         | `customer_id`                                   | `customer.customer`          | `customer_id`                          | RESTRICT  |
| `iam.approval_request`         | `role_id`                                       | `iam.role`                   | `role_id`                              | RESTRICT  |
| `iam.approval_request`         | `target_user_id`                                | `iam.user_account`           | `user_id`                              | RESTRICT  |
| `iam.approval_request`         | `txn_id`                                        | `stp.deposit_transaction`    | `txn_id`                               | RESTRICT  |
| `iam.approval_request`         | `entry_id, customer_id`                         | `customer.whitelist_entry`   | `entry_id, customer_id`                | RESTRICT  |
| `iam.local_credential`         | `user_id, user_type`                            | `iam.user_account`           | `user_id, user_type`                   | RESTRICT  |
| `iam.role_permission`          | `permission_code`                               | `iam.permission`             | `permission_code`                      | RESTRICT  |
| `iam.role_permission`          | `role_id`                                       | `iam.role`                   | `role_id`                              | CASCADE   |
| `iam.secret_registry`          | `channel_code`                                  | `stp.channel`                | `channel_code`                         | RESTRICT  |
| `iam.secret_registry`          | `owner_user_id`                                 | `iam.user_account`           | `user_id`                              | RESTRICT  |
| `iam.session`                  | `user_id, user_type`                            | `iam.user_account`           | `user_id, user_type`                   | RESTRICT  |
| `iam.session`                  | `sso_provider`                                  | `iam.sso_provider`           | `provider_code`                        | RESTRICT  |
| `iam.sso_identity`             | `user_id, user_type`                            | `iam.user_account`           | `user_id, user_type`                   | RESTRICT  |
| `iam.sso_identity`             | `provider_code`                                 | `iam.sso_provider`           | `provider_code`                        | RESTRICT  |
| `iam.user_role`                | `user_id, user_type`                            | `iam.user_account`           | `user_id, user_type`                   | RESTRICT  |
| `iam.user_role`                | `role_id`                                       | `iam.role`                   | `role_id`                              | RESTRICT  |
| `raw.adaptor_error`            | `raw_message_id`                                | `raw.raw_message`            | `raw_message_id`                       | RESTRICT  |
| `raw.raw_message`              | `channel_code, source_address`                  | `stp.channel_source`         | `channel_code, source_address`         | RESTRICT  |
| `raw.raw_message`              | `channel_code`                                  | `stp.channel`                | `channel_code`                         | RESTRICT  |
| `stp.channel_rail`             | `channel_code`                                  | `stp.channel`                | `channel_code`                         | RESTRICT  |
| `stp.channel_source`           | `channel_code`                                  | `stp.channel`                | `channel_code`                         | RESTRICT  |
| `stp.customer_match_attempt`   | `txn_id`                                        | `stp.deposit_transaction`    | `txn_id`                               | RESTRICT  |
| `stp.customer_match_attempt`   | `customer_id`                                   | `customer.customer`          | `customer_id`                          | RESTRICT  |
| `stp.customer_match_attempt`   | `whitelist_entry_id, customer_id`               | `customer.whitelist_entry`   | `entry_id, customer_id`                | RESTRICT  |
| `stp.customer_match_attempt`   | `approval_request_id, matched_by, approved_by`  | `iam.approval_request`       | `request_id, requested_by, decided_by` | RESTRICT  |
| `stp.customer_match_candidate` | `attempt_id`                                    | `stp.customer_match_attempt` | `attempt_id`                           | RESTRICT  |
| `stp.customer_match_candidate` | `whitelist_entry_id, customer_id`               | `customer.whitelist_entry`   | `entry_id, customer_id`                | RESTRICT  |
| `stp.deposit_match`            | `rooroo_record_id`                              | `stp.rooroo_record`          | `rooroo_record_id`                     | RESTRICT  |
| `stp.deposit_match`            | `txn_id`                                        | `stp.deposit_transaction`    | `txn_id`                               | RESTRICT  |
| `stp.deposit_match`            | `approval_request_id`                           | `iam.approval_request`       | `request_id`                           | RESTRICT  |
| `stp.deposit_match`            | `approval_request_id, matched_by, approved_by`  | `iam.approval_request`       | `request_id, requested_by, decided_by` | RESTRICT  |
| `stp.deposit_transaction`      | `channel_code, rail`                            | `stp.channel_rail`           | `channel_code, rail`                   | RESTRICT  |
| `stp.deposit_transaction`      | `customer_id`                                   | `customer.customer`          | `customer_id`                          | RESTRICT  |
| `stp.deposit_transaction`      | `whitelist_entry_id, customer_id`               | `customer.whitelist_entry`   | `entry_id, customer_id`                | RESTRICT  |
| `stp.deposit_transaction`      | `raw_message_id, channel_code`                  | `raw.raw_message`            | `raw_message_id, channel_code`         | RESTRICT  |
| `stp.ledger_balance`           | `source_record_id`                              | `stp.rooroo_record`          | `rooroo_record_id`                     | RESTRICT  |
| `stp.rooroo_call_log`          | `txn_id`                                        | `stp.deposit_transaction`    | `txn_id`                               | RESTRICT  |
| `stp.rooroo_record`            | `call_id`                                       | `stp.rooroo_call_log`        | `call_id`                              | RESTRICT  |
| `stp.rooroo_session`           | `connection_id`                                 | `stp.rooroo_connection`      | `connection_id`                        | RESTRICT  |
| `stp.status_history`           | `txn_id`                                        | `stp.deposit_transaction`    | `txn_id`                               | RESTRICT  |

### 4.2 到 `iam.user_account` 的审计类外键(列名以 `_by` 结尾,或 `operator_id`;画图时折叠)

| 子表                         | 列                           |
| ---------------------------- | ---------------------------- |
| `customer.change_log`        | `approved_by`、`operator_id` |
| `customer.customer`          | `created_by`、`updated_by`   |
| `customer.whitelist_entry`   | `created_by`、`updated_by`   |
| `iam.approval_policy`        | `updated_by`                 |
| `iam.approval_request`       | `decided_by`、`requested_by` |
| `iam.ip_allowlist`           | `created_by`、`updated_by`   |
| `iam.role`                   | `created_by`、`updated_by`   |
| `iam.role_permission`        | `granted_by`                 |
| `iam.secret_registry`        | `updated_by`                 |
| `iam.security_policy`        | `updated_by`                 |
| `iam.session`                | `ended_by`                   |
| `iam.sso_identity`           | `linked_by`                  |
| `iam.sso_provider`           | `updated_by`                 |
| `iam.user_account`           | `created_by`、`updated_by`   |
| `iam.user_role`              | `granted_by`                 |
| `raw.adaptor_error`          | `resolved_by`                |
| `raw.raw_message`            | `entered_by`                 |
| `stp.customer_match_attempt` | `approved_by`、`matched_by`  |
| `stp.deposit_match`          | `approved_by`、`matched_by`  |
| `stp.rooroo_call_log`        | `requested_by`               |
| `stp.rooroo_connection`      | `updated_by`                 |
| `stp.status_history`         | `changed_by`                 |

---

## 5. 字典表(图上折叠为 `[dict]` 标注)

所有字典表结构相同:`code text PK`、`name text`、`description text`、`sort_order int2`(部分多一个 `is_final bool`)。取值如下;「被引用」列出引用它的列。

| 字典表                           | 取值(`code`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 被引用                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `audit.dict_event_category`      | AUTH, DATA_CHANGE, DATA_VIEW, SYSTEM                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `audit.dict_event_type.category`                                                                   |
| `audit.dict_event_type`          | LOGIN_SUCCEEDED, LOGIN_FAILED, ACCOUNT_LOCKED, LOGOUT, SESSION_ENDED, ACCESS_DENIED, PASSWORD_CHANGED, TOTP_ENROLLED, RECORD_CREATED, RECORD_UPDATED, RECORD_DISABLED, RECORD_DELETED, APPROVAL_REQUESTED, APPROVAL_APPROVED, APPROVAL_REJECTED, APPROVAL_CANCELLED, APPROVAL_EXPIRED, CREDENTIAL_RESET, ROLE_GRANTED, ROLE_REVOKED, DEPOSIT_STATUS_SET, SECRET_ROTATED, DEPOSIT_MANUAL_ENTERED, MAKER_CHECKER_SETTING_CHANGED, SENSITIVE_VIEWED, DATA_EXPORTED, AUDIT_SEARCHED, WEBHOOK_RECEIVED, ROOROO_CALLED, MATCH_RUN, SYSTEM_ERROR | `audit.event_log.event_type,category`                                                              |
| `audit.dict_outcome`             | SUCCESS, DENIED, FAILED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `audit.event_log.outcome`                                                                          |
| `customer.dict_customer_status`  | ACTIVE, SUSPENDED, CLOSED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `customer.customer.status`                                                                         |
| `customer.dict_entry_status`     | ACTIVE, DISABLED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `customer.whitelist_entry.status`                                                                  |
| `customer.dict_entry_type`       | FIAT_ACCOUNT, CRYPTO_ADDRESS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `customer.whitelist_entry.entry_type`                                                              |
| `customer.dict_operation_type`   | CREATE, UPDATE, DISABLE, ENABLE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `customer.change_log.operation`                                                                    |
| `iam.dict_approval_mode`         | LOG_ONLY, DUAL_APPROVAL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `iam.approval_policy.mode`                                                                         |
| `iam.dict_auth_method`           | SSO, LOCAL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `iam.session.auth_method`                                                                          |
| `iam.dict_permission_group`      | DEPOSIT, CUSTOMER, INBOUND, ADMIN, AUDIT                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `iam.permission.perm_group`                                                                        |
| `iam.dict_request_status`        | PENDING, APPROVED, REJECTED, CANCELLED, EXPIRED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `iam.approval_request.status`                                                                      |
| `iam.dict_request_type`          | CUSTOMER_CREATE, CUSTOMER_UPDATE, WHITELIST_CREATE, WHITELIST_UPDATE, DEPOSIT_ASSIGN_CUSTOMER, MANUAL_CONFIRM, USER_CREATE, USER_REACTIVATE, ROLE_GRANT, CREDENTIAL_RESET                                                                                                                                                                                                                                                                                                                                                                 | `iam.approval_policy.request_type`、`iam.approval_request.request_type`                            |
| `iam.dict_secret_kind`           | WEBHOOK_SIGNING, API_KEY, API_PRIVATE_KEY, SSO_CLIENT, ENCRYPTION_KEY, DB_CREDENTIAL                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `iam.secret_registry.kind`                                                                         |
| `iam.dict_session_end_reason`    | LOGOUT, IDLE_TIMEOUT, ABSOLUTE_TIMEOUT, REPLACED, REVOKED, USER_DISABLED, IP_NOT_ALLOWED                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `iam.session.end_reason`                                                                           |
| `iam.dict_user_status`           | ACTIVE, DISABLED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `iam.user_account.status`                                                                          |
| `iam.dict_user_type`             | HUMAN, SYSTEM                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `iam.user_account.user_type`                                                                       |
| `raw.dict_adaptor_result`        | RECEIVED, CONVERTED, PARSE_FAILED, IGNORED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `raw.raw_message.adaptor_result`                                                                   |
| `raw.dict_error_resolution`      | OPEN, REPROCESSED, IGNORED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `raw.adaptor_error.resolution`                                                                     |
| `stp.dict_call_result`           | SUCCESS, RETRYABLE, FATAL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `stp.rooroo_call_log.result`                                                                       |
| `stp.dict_call_type`             | CREATE_DEPOSIT, CONFIRM_DEPOSIT, QUERY_DEPOSIT                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `stp.rooroo_call_log.call_type`                                                                    |
| `stp.dict_channel_status`        | ACTIVE, DISABLED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `stp.channel.status`、`stp.channel_source.status`                                                  |
| `stp.dict_customer_match_method` | AUTO, MANUAL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `stp.customer_match_attempt.method`                                                                |
| `stp.dict_customer_match_result` | MATCHED, NO_MATCH, MULTIPLE_CUSTOMERS, CUSTOMER_SUSPENDED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `stp.customer_match_attempt.result`                                                                |
| `stp.dict_match_method`          | AUTO, MANUAL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `stp.deposit_match.match_method`                                                                   |
| `stp.dict_match_status`          | MATCHED, MISMATCH                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `stp.deposit_match.match_status`                                                                   |
| `stp.dict_rail`                  | FIAT, CRYPTO                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `stp.channel_rail.rail`                                                                            |
| `stp.dict_rooroo_source`         | CONFIRM_RESPONSE, MANUAL_QUERY, TRANSFER_RESPONSE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `stp.rooroo_record.source`                                                                         |
| `stp.dict_txn_status`            | NEW, PROCESSING, WAITING_CONFIRM, DONE, FAILED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `stp.deposit_transaction.status`、`stp.status_history.from_status`、`stp.status_history.to_status` |
| `stp.dict_wc_reason`             | NO_CUSTOMER_MATCH, ROOROO_DEPOSIT_FAILED, OTHER, MULTIPLE_CUSTOMERS, CUSTOMER_SUSPENDED                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `stp.deposit_transaction.wc_reason`、`stp.status_history.wc_reason`                                |

---

## 6. 关键业务表的字段分组(给 `deposit_transaction` 和 `whitelist_entry` 配色用)

### `stp.deposit_transaction`

| 分组               | 列                                                                                                            | 适用             |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | ---------------- |
| 标识               | `txn_id`(PK,UUIDv7,同时作 RooRooEx 幂等引用)、`raw_message_id`(UQ)、`channel_code`、`rail`、`provider_txn_id` | 两者             |
| 金额               | `currency`、`amount`、`fee_amount`                                                                            | 两者             |
| 时间               | `occurred_at`(到账时间)、`created_at`、`updated_at`                                                           | 两者             |
| **法币账号**       | `sender_institution_code`、`sender_account_number`、`sender_account_name`、`reference`、`receiving_account`   | 仅 `rail=FIAT`   |
| **加密账号**       | `network`、`sender_address`、`memo_tag`、`tx_hash`、`receiving_address`                                       | 仅 `rail=CRYPTO` |
| 适配器             | `provider_status`、`adaptor_version`                                                                          | 两者             |
| **匹配结果(副本)** | `customer_id`、`whitelist_entry_id`                                                                           | 两者             |
| 状态机             | `status`、`wc_reason`、`claimed_at`、`retry_count`、`next_retry_at`、`row_version`                            | 两者             |

### `customer.whitelist_entry`

| 分组         | 列                                                                         | 适用                |
| ------------ | -------------------------------------------------------------------------- | ------------------- |
| 标识         | `entry_id`(PK)、`customer_id`、`entry_type`、`label`、`currency`、`status` | 两者                |
| **法币账号** | `institution_code`、`account_number`、`account_name`                       | 仅 `FIAT_ACCOUNT`   |
| **加密账号** | `address`、`network`、`memo_tag`                                           | 仅 `CRYPTO_ADDRESS` |
| 其它         | `reference`、`note`、`created_at/by`、`updated_at/by`                      | 两者                |

**匹配规则(对应图上 `deposit_transaction` ↔ `whitelist_entry` 之间的虚线,非外键)**:

```text
法币  deposit.sender_institution_code = entry.institution_code  AND  deposit.sender_account_number = entry.account_number
加密  deposit.network = entry.network  AND  deposit.sender_address = entry.address  AND  COALESCE(deposit.memo_tag,'') = COALESCE(entry.memo_tag,'')
两者都只对 entry.status = 'ACTIVE' 且客户状态 = 'ACTIVE' 生效。
```

---

## 7. 自检清单(生成图后请核对)

- [ ] 5 个 schema 全部出现;非字典表共 35 张都在某张图里。
- [ ] `deposit_transaction` 到 `customer` 与 `whitelist_entry` 各只画**一条**复合外键线。
- [ ] `audit.event_log` 没有指向业务表的线,只有 `actor_user_id`、`session_id`、`approval_request_id`。
- [ ] 字典表没有被画成独立方框与连线。
- [ ] 没有出现已删除的对象:`deposit_sender_key`、`account_scheme`、`account_scheme_field`、`match_key`、`account_fields`、`sender_account_fields`、`dict_normalise_rule`、`dict_field_validator`、`dict_scheme_status`。(这些在 `20261012000005` 中已被移除。)
- [ ] 没有出现已删除的 `rooroo_user_id`(`customer`、`deposit_transaction`、`customer_match_attempt`、`rooroo_record`、`ledger_balance` 都已不含;在 `20261014000010` 中移除)。
