# STP 中间件项目说明（代码 / 目录 / 数据库 / 模块使用）

> 面向：接手或参与 `stp/` 开发的工程师。
> 代码现状快照：2026-10-09。本文只描述仓库里**真实存在**的代码与 schema，设计意图引用自
> `newSTPrequirements/stp-design-package/`（设计包，源头文档）。
> 代码、注释、提交信息按 `CLAUDE.md` 约定用英文；本说明用中文便于内部阅读。

---

## 1. 这个系统是什么

交易所入金的**直通处理（STP）中间件**。一笔入金从进入系统到入账的完整链路：

```text
渠道推送 / 运营手工录入
        │
        ▼
 raw.raw_message          原始报文原样落库（byte-for-byte），按 (source_address, event_id) 去重
        │  ChannelAdaptor.convert()
        ▼
 UnifiedDepositMessage    各渠道报文统一成一种结构（纯内存对象，不落表）
        │  writeDeposit()
        ▼
 stp.deposit_transaction  status = NEW   ← 这张表是「生产者/消费者」的交接点
        │  MatchEngine（每 5 分钟）
        ▼
 status = PROCESSING → 按付款账号（法币：机构号+账号；加密：网络+地址+memo）逐列比对 customer.whitelist_entry
        │
        ├── 唯一命中且客户 ACTIVE  → 写 customer_match_attempt(MATCHED)，回填客户，保持 PROCESSING
        │                           → 入账服务调用 RooRooEx（应答即确认）→ DONE 或 Waiting Confirm
        │
        └── 没命中 / 多客户 / 客户停用 → status = WAITING_CONFIRM + wc_reason
                                        运营在控制台处理：重新匹配 / 标记失败
```

**状态机**（`CLAUDE.md` 的硬规则，代码在 `apps/api/src/modules/stp/status.service.ts`）：

```text
NEW             → PROCESSING
PROCESSING      → DONE | WAITING_CONFIRM | FAILED
WAITING_CONFIRM → PROCESSING（重试 / 重新匹配） | FAILED（必须给理由）
DONE / FAILED   → 终态，数据库触发器 stp.guard_final 拒绝任何改动
```

### 当前范围（Sprint 1，两周原型，2026-10-05 起）

| 已建成                                                     | 未建成（刻意不做）                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| MANUAL 渠道（运营在控制台手工录入入金）                    | BCB / CApay / Fireblocks webhook 适配器                                                           |
| 状态机 + 状态流转审计                                      | RooRooEx 入账的重试 / 人工确认                                                                    |
| 匹配引擎（白名单匹配客户）+ 定时任务                       | （审批队列与审批设置页已于 2026-10-15 建成；业务类审批默认仍为 LOG_ONLY，需在访问策略页手动切换） |
| 本地账密登录、会话、权限守卫                               | SSO、TOTP                                                                                         |
| 用户 / 角色 / 访问策略页、审批队列、修改密码（2026-10-15） | 出金的外部付款（钱怎么真正打到客户银行或链上）                                                    |
| 客户 / 白名单 API 与页面                                   | 入站数据页、报表、风控                                                                            |
| 审计写入（哈希链）                                         | 换汇、冲正退款                                                                                    |
| 出金手工录入与下分（2026-11-05，见 §5.11）                 |                                                                                                   |

因此：**一笔匹配成功的入金会停在 `PROCESSING`**，这是预期行为，不是 bug——入账环节是下一个切片。
同理，`WAITING_CONFIRM` 现在只剩 5 个原因（2026-10-15 删去 `ROOROO_CONFIRM_FAILED` 与 `CONFIRM_MISMATCH`）。
客户类 3 个靠「重试」（重新匹配）解决；RooRoo 入账失败按 Integral 留下的结果分情形处理（重试 / 修改后重试 /
人工确认到账 / 再次发送），详见 `CONSOLE_CONTROLS_API_DB.md` §6 和 `integrations/rooroo-ex.md` §9。

### 为什么代码在 `stp/` 子目录而不是仓库根

仓库根是仍在运行的老 Express 系统，用 npm 管理（`package.json` + `package-lock.json` +
`node_modules/`）。pnpm workspace 放在根目录会导致同一目录两个 lockfile，或者要把线上老系统迁到
pnpm 的 symlink 式 `node_modules`。`stp/` 内部完全遵循设计包 developer-guide 第 2 节的布局，
老系统下线后把 `stp/` 的内容整体上移即可。

---

## 2. 技术栈

| 层     | 选型                                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------- |
| 运行时 | Node.js ≥ 22（`.nvmrc` = 22；开发机实测 Node 26 亦可，目标版本待定）                                                |
| 包管理 | pnpm 12 workspace（`packageManager` 已 pin；Node 25+ 移除 corepack，需 `npm i -g pnpm`）                            |
| 语言   | TypeScript 5.7，`strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` + `verbatimModuleSyntax`       |
| API    | NestJS 11、Kysely 0.28 + `pg`（**无 ORM**）、class-validator DTO、zod（配置校验）、argon2、uuidv7、@nestjs/schedule |
| 数据库 | PostgreSQL 16，迁移用 dbmate（Docker 镜像方式运行）                                                                 |
| 前端   | React 19 + Vite 8、React Router 7、TanStack Query/Table、react-hook-form + zod、无组件库                            |
| 测试   | Jest 30 + supertest（API，集成测试跑真实 PostgreSQL）、Vitest 5 + Testing Library（控制台）                         |
| 质量   | ESLint 9（typescript-eslint strict）+ Prettier                                                                      |

**代码体量**：API 85 个 `.ts`（源码约 7.3k 行，9 个单元 spec + 17 个集成 int-spec）、
控制台 85 个 `.ts/.tsx`（约 5.7k 行，30 个测试文件）、shared 12 个文件（约 0.9k 行）。

---

## 3. 目录结构

```text
stp/
├── package.json                 workspace 根：全部 pnpm 脚本入口（dev/build/lint/test/db:*）
├── pnpm-workspace.yaml          packages: apps/*, packages/*
├── tsconfig.base.json           共享编译选项（strict 全家桶）
├── eslint.config.js             含「金额必须是字符串」的禁用规则（见 §9）
├── .env.example                 只有变量名，没有值；真实值放仓库根 .env（git 忽略）
├── README.md                    ⚠️ 已过期：仍写「phase 1 — interface only」
│
├── db/                          数据库唯一源
│   ├── create-databases.sql     在既有 PG 容器里创建 stp_user / stp_db / stp_db_test
│   ├── migrations/              dbmate 迁移（3 个，见 §4.6）
│   │   ├── 20261007000001_schema_v0_7.sql              基线（2463 行，由脚本从设计包生成）
│   │   ├── 20261008000002_converted_has_deposit.sql    CONVERTED ⟺ 有 deposit 的双向约束
│   │   └── 20261008000003_shared_crypto_normalisation.sql  两侧共用的 crypto 归一化函数
│   └── seed/dev-seed.sql        开发用户 lena(OPERATOR) / mia(ADMIN)，幂等
│
├── scripts/
│   ├── db.sh                    create/migrate/status/rollback/seed/demo/reset-test/types/psql
│   ├── dev-api.sh               从仓库根 .env 取 STP_* 并启动 API
│   └── build-baseline-migration.mjs  由设计包 3 个 SQL 拼出基线迁移
│
├── packages/shared/             @stp/shared —— API 与控制台共用的类型与码表
│   └── src/
│       ├── index.ts             统一出口
│       ├── i18n/types.ts        Bilingual / b(en,zh) / resolve()
│       ├── status.ts            DepositStatus、7 个 WaitingConfirmReason、标签与样式类
│       ├── raw.ts               ADAPTOR_RESULTS、ERROR_RESOLUTIONS、MANUAL_CHANNEL、CONSOLE_SOURCE
│       ├── bank-account.ts      机构号/账号格式、归一化（与 DB 函数一致）、双语提示
│       ├── nav.ts               导航清单：10 个分组 / 23 个页面项（6 个本期真实）
│       └── amount.ts            AMOUNT_PATTERN / isValidAmount / isPositiveAmount
│
├── apps/api/                    @stp/api —— NestJS 服务
│   ├── jest.config.js           两个 project：unit（*.spec.ts）与 integration（*.int-spec.ts）
│   ├── src/
│   │   ├── main.ts              bootstrap + configureApp（管道/过滤器/全局守卫/CORS）
│   │   ├── app.module.ts        应用依赖图 + 两个中间件
│   │   ├── config/              app-config.ts（zod 环境校验）、config.module.ts
│   │   ├── common/
│   │   │   ├── db/              db.ts(Kysely/Pool)、with-tx.ts、pg-errors.ts、types.ts(生成)
│   │   │   ├── audit/           audit.service.ts、mask.ts
│   │   │   └── http/            request-id、request-log、api-exception.filter、health.controller
│   │   ├── modules/
│   │   │   ├── auth/            登录、会话、SessionGuard、PermissionsGuard、PasswordService
│   │   │   ├── raw/             原始报文 → 统一报文 → deposit（含 adaptors/manual.adaptor.ts）
│   │   │   ├── stp/             状态机、匹配引擎、定时任务、Waiting Confirm 处理
│   │   │   ├── deposits/        入金读取 + 手工录入 HTTP 面
│   │   │   └── customers/       客户与白名单（一个模块，两个 controller）
│   │   └── scripts/seed-demo.ts 用真实服务灌开发样例数据
│   └── test/                    集成测试基础设施 + 跨模块集成测试
│
└── apps/console/                @stp/console —— React 运营控制台
    ├── vite.config.ts           端口 5173（strictPort）+ vitest 配置
    └── src/
        ├── main.tsx, app/       AppShell、NavRail、TopBar、router、RequireAuth、
        │                        auth-state、role-state、lang-state、theme-state、safe-storage
        ├── api/                 唯一数据边界（http.ts、errors.ts、auth/customers/deposits/whitelist/resolve）
        ├── pages/               login、choose、manual、deposits、waiting、customers、whitelist、not-found
        ├── components/          DataTable、Drawer、Pager、StatusBadge、StagePipeline、FormField、
        │                        FrozenField、FormatFields、Toast、EmptyState、ListNotice、PageHead、Icon
        ├── lib/                 account-fields-schema.ts
        └── styles/              prototype.css（原型样式，**永不修改**）+ extras.css + global.css
```

---

## 4. 数据库

### 4.1 部署形态

- 一个 PostgreSQL 16 数据库 `stp_db`（测试库 `stp_db_test`），运行在**老项目既有的容器**
  `balance-ops-postgres` 里（宿主端口 5433），属主 `stp_user`。
- 隔离级别是「独立 database，不是独立实例」：PG 的 database 之间不能互查，所以这里的代码**读不到**
  老系统的 `balance_ops_db`。共享的是进程、数据卷和端口——在老项目执行 `docker compose down -v`
  会同时删掉两个库。生产环境要独立实例。
- `db/create-databases.sql` 只做三件事：建角色、建两个库、在**新库上**撤销 PUBLIC 的 CONNECT。
  老库的权限一行都不改。

### 4.2 总览

5 个 schema，**67 张表、60 个函数、95 个触发器、105 个索引**。

| schema     | 表数 | 职责                                                         |
| ---------- | ---- | ------------------------------------------------------------ |
| `raw`      | 4    | 渠道原始报文与解析失败清单                                   |
| `stp`      | 24   | STP 过程数据：渠道、入金、匹配、RooRoo 调用与记录、状态历史  |
| `customer` | 7    | 客户、白名单、状态字典、变更日志                             |
| `iam`      | 23   | 用户、登录方式、角色权限、会话、安全策略、maker-checker 审批 |
| `audit`    | 6    | 单条哈希链式、仅追加的全量操作日志                           |

**全局约定**

- 所有「状态类」取值都放在 `dict_*` 表里（`code` PK、`name`、`description`、`sort_order`），
  业务表用外键引用——不用 enum，改动即迁移。
- 主键：业务实体用**应用生成的 UUIDv7**；日志类表用 `bigint GENERATED ALWAYS AS IDENTITY`。
- 时间统一 `timestamptz`；金额 `numeric(38,18)`，在 JSON 与 TS 里**始终是字符串**。
- SYSTEM 用户 ID 固定 `00000000-0000-7000-8000-000000000001`，代表自动化动作。
- 两个共享触发器函数：`stp.touch_row()`（维护 `updated_at`）、`stp.forbid_change()`（仅追加表拒绝
  UPDATE/DELETE/TRUNCATE）。

### 4.3 `raw` —— 原始报文

| 表                      | 说明                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dict_adaptor_result`   | `RECEIVED` / `CONVERTED` / `PARSE_FAILED` / `IGNORED`。**没有** `DUPLICATE_TXN`：重复的渠道交易号整笔回滚，不留行                                                                                        |
| `raw_message`           | 原始报文。`payload_text` 原样字节（争议时的证据）+ `payload` jsonb（可查询）。唯一键 `(source_address, event_id)`；`entered_by` 仅 MANUAL 有值且必须是真人；触发器 `raw_message_frozen` 冻结报文与录入人 |
| `dict_error_resolution` | `OPEN` / `REPROCESSED` / `IGNORED`                                                                                                                                                                       |
| `adaptor_error`         | 解析失败清单，每条报文最多一个 OPEN（部分唯一索引）；`PARSE_FAILED` 的报文必须有对应行（延迟约束触发器）                                                                                                 |

### 4.4 `stp` —— 过程数据

**渠道**

| 表                    | 说明                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `dict_rail`           | `FIAT` / `CRYPTO`                                                                                           |
| `dict_channel_status` | `ACTIVE` / `DISABLED`                                                                                       |
| `channel`             | 渠道（`BCB`、`CAPAY`、`FIREBLOCKS`、`MANUAL`）。基线已插入 `MANUAL`                                         |
| `channel_rail`        | 渠道承载的 rail。webhook 渠道一种；`MANUAL` 两种都有。是入金 `(channel, rail)` 外键的目标                   |
| `channel_source`      | 渠道的推送来源地址，全局唯一（所以 `(source_address, event_id)` 去重是安全的）。`MANUAL` 的来源是 `CONSOLE` |

**入金主表与匹配**

| 表                         | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deposit_transaction`      | **核心表**。`txn_id`（UUIDv7，同时作 RooRoo 幂等键）、`raw_message_id` UNIQUE、`provider_txn_id`、`currency`（原样）、`amount`（毛额）、`fee_amount`、付款账号（法币：`sender_institution_code` + `sender_account_number`；加密：`network` + `sender_address` + `memo_tag`；两组互斥，由 `ck_txn_fiat_fields` / `ck_txn_crypto_fields` 双向保证）、`receiving_*`、`occurred_at`、匹配结果（`customer_id` / `whitelist_entry_id`，复合外键绑在一起）、`status`、`wc_reason`、`claimed_at`（租约）、`retry_count`/`next_retry_at`、`row_version`（乐观锁）。约束见 §4.7 |
| `status_history`           | 每次状态流转一行，仅追加。`changed_by` NOT NULL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `customer_match_attempt`   | 每次「这笔钱属于谁」的判定一行，仅追加。`result` ∈ MATCHED / NO_MATCH / MULTIPLE_CUSTOMERS / CUSTOMER_SUSPENDED，`method` ∈ AUTO / MANUAL                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `customer_match_candidate` | 一次判定命中的每个白名单条目，仅追加                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**RooRoo 侧（表已就位，代码未实现）**

| 表                | 说明                                                                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rooroo_call_log` | 每次 RooRoo 调用一行（请求体/响应体/HTTP 状态/结果/耗时）。`CREATE_DEPOSIT`、`CONFIRM_DEPOSIT` 每笔最多成功一次（部分唯一索引）。Integral 的入账是一次调用，应答即确认，所以只会有 `CREATE_DEPOSIT` 这一行 |
| `rooroo_record`   | 我们见到的每条 RooRoo 入账记录（来自确认响应或人工查询），仅追加                                                                                                                                           |
| `deposit_match`   | 入金与 RooRoo 记录的配对尝试，仅追加。`MATCHED` 行在插入时由 `stp.check_match()` 校验金额/币种/用户一致                                                                                                    |

**历史事件**（迁移 21–24；详见 `integrations/rooroo-ex.md` 的「History events」）

| 表                           | 说明                                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `history_event`              | Integral 上我方客户账户的入金/出金事件的本地副本，主键是 Integral 的 `transactionId`。带读取时的账户三项、`source_stp`（外部交易 ID 是否对上本系统的入金/出金）、`refreshed_at`。`balance` 是经纪商视角，不写进余额表 |
| `history_event_backfill`     | 哪些账户已把**全部历史**读进来（每账户一行，失败记 `error`）。第一次读账户时不带日期读全部，之后只读新事件                                                                                  |
| `history_event_sync_state`   | 最近一次同步做了什么，**永远一行**。页面「60 分钟才更新」和「上次刷新」读它                                                                                                                |

**字典**：`dict_txn_status`（5）、`dict_wc_reason`（7）、`dict_call_type`（3）、`dict_call_result`（3）、
`dict_rooroo_source`（4：`CONFIRM_RESPONSE`、`MANUAL_QUERY`、`TRANSFER_RESPONSE`、`EVENT_QUERY`）、`dict_match_status`（2）、`dict_match_method`（2）、
`dict_customer_match_result`（4）、`dict_customer_match_method`（2）。

### 4.5 `customer`、`iam`、`audit`

**customer**

| 表                | 说明                                                                                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customer`        | 客户。`customer_id` 是唯一的键；在 RooRooEx 上由 `ledger_provider`（我方）+ `ledger_cpty_org`（客户组织）+ `ledger_cpty_account`（法人实体，所有上下分指向它）三项定位，合起来唯一                                                                                                     |
| `whitelist_entry` | 白名单，法币与加密同一张表、各用自己的列：法币 `institution_code` + `account_number`，加密 `network` + `address` + `memo_tag`，两组互斥（CHECK）。值由触发器归一化后存入；活跃条目按账号全局唯一（`ux_whitelist_fiat_active` / `ux_whitelist_crypto_active`）；`entry_type` 插入后冻结 |
| `change_log`      | 客户/白名单变更日志，仅追加，带 maker-checker 列                                                                                                                                                                                                                                       |
| 字典              | `dict_customer_status`、`dict_entry_type`、`dict_entry_status`、`dict_operation_type`                                                                                                                                                                                                  |

账号归一化与格式函数（**系统里唯一定义「同一个账号」的地方**，迁移 `20261012000005`）：
`normalise_account_part`（去掉非字母数字，再转大写）、`is_institution_code`（3–11 位）、
`is_account_number`（4–34 位）、`check_account_parts`（供触发器给出可读错误），
以及第 3 个迁移的 `normalise_network`、`normalise_crypto_address`（EVM 地址转小写）。

**没有匹配键**：账号就是几列，匹配是普通的列相等（见 §4.6 第 5 个迁移）：

```text
法币  (institution_code, account_number)   例：(062000, 10482231)
加密  (network, address, memo_tag)         例：(ETHEREUM, 0xab…34, 空)
```

**iam**

| 表                                                                      | 说明                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permission`                                                            | 15 个固定权限码（代码决定，不可在控制台新增）：`DEPOSIT_VIEW/RESOLVE/APPROVE/MANUAL_ENTRY`、`CUSTOMER_VIEW/VIEW_FULL/EDIT/APPROVE`、`INBOUND_VIEW/RESOLVE`、`CHANNEL_MANAGE`、`USER_MANAGE`、`ROLE_MANAGE`、`SECURITY_POLICY_MANAGE`、`AUDIT_VIEW` |
| `role` / `role_permission` / `user_role`                                | 角色自由组合权限。内置三角色：`ADMIN`（全部）、`OPERATOR`（10 个业务权限）、`VIEWER`（3 个只读）                                                                                                                                                   |
| `user_account`                                                          | 用户。`HUMAN` / `SYSTEM`，SYSTEM 行只有一条且不可改                                                                                                                                                                                                |
| `local_credential`                                                      | 本地登录：Argon2id 口令哈希 + pepper 版本、TOTP 密文、失败计数、锁定时间                                                                                                                                                                           |
| `sso_provider` / `sso_identity`                                         | OIDC 配置与身份绑定（本期未用）                                                                                                                                                                                                                    |
| `session`                                                               | 服务端会话；浏览器只拿一个不透明随机 token，表里存其 SHA-256                                                                                                                                                                                       |
| `security_policy`                                                       | 单行策略：空闲 15 分钟、绝对 480 分钟、单会话、失败 5 次锁 30 分钟、口令最短 14、审批过期 NULL（永不过期）                                                                                                                                         |
| `ip_allowlist`                                                          | IP 白名单（默认关闭）                                                                                                                                                                                                                              |
| `approval_request` + `dict_request_type`(10) + `dict_request_status`(5) | maker-checker 请求                                                                                                                                                                                                                                 |
| `approval_policy` + `dict_approval_mode`                                | **每种请求类型**是 `LOG_ONLY` 还是 `DUAL_APPROVAL`。原型播种：业务动作 LOG_ONLY，用户/角色管理 DUAL_APPROVAL                                                                                                                                       |
| `secret_registry`                                                       | 第三方凭据的**元数据**（种类/版本/属主），永不存值                                                                                                                                                                                                 |

**audit**

| 表                                                                   | 说明                                                                                                                                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dict_event_category`(4) / `dict_event_type`(31) / `dict_outcome`(3) | 事件分类字典；`human_only` 标记 SYSTEM 不得作为行为人的事件                                                                                        |
| `event_log`                                                          | 全量操作日志：谁、哪个请求（`request_id` 与应用日志、HTTP 响应共享）、动了哪张表哪一行、before/after（敏感字段由应用遮蔽）、`prev_hash`/`row_hash` |
| `chain_head`                                                         | 哈希链的唯一链头，其行锁使 `event_id` 的顺序 = 提交顺序（无空洞）                                                                                  |
| `chain_anchor`                                                       | 链锚点；`audit.verify_chain(from,to)` 可验证链完整性                                                                                               |

### 4.6 迁移

dbmate，`db/migrations/`，**已应用的迁移文件永不修改**，任何变更都是新文件。

1. `20261007000001_schema_v0_7.sql` —— 基线。由 `pnpm db:build-baseline` 按
   `schema.sql`（v0.7） → `auth_audit.sql`（v0.5） → `schema_iam_links.sql` 的顺序，从设计包
   拼成。整个迁移在一个事务里，失败不留痕。
2. `20261008000002_converted_has_deposit.sql` —— 补上唯一缺失的方向：
   `adaptor_result = 'CONVERTED'` ⟺ 存在对应 deposit 行，双向延迟约束。
   动因是「原始数据存了但在 Transaction 里找不到记录」这种状态必须不可能发生。
3. `20261008000003_shared_crypto_normalisation.sql` —— 把 crypto 归一化抽成共享函数。
   原问题：白名单侧把 EVM 地址转小写、network 转大写后再建键，而入金侧直接用渠道原值建键，
   于是同一个账户两侧算出不同的键，**不报错**地让所有 checksum 大小写的 EVM 入金落进
   Waiting Confirm。教训写在文件头：两侧的归一化必须共用同一个数据库函数。
4. `20261009000004_customer_ledger.sql` —— 客户的 RooRoo 账本三列（provider / cptyOrg / cptyAccount），见 `integrations/rooroo-ex.md`。
5. `20261012000005_single_account_identity.sql` —— **不可逆**。需求确认：不论国家地区，
   法币都是「机构号 + 账号」定位一个账号（同一 Swyft 结算系统），所以删掉匹配键设计：
   去掉 `account_scheme(_field)`、5 张字典、`deposit_sender_key`、`match_key`（白名单与候选表）、
   `account_fields` / `sender_account_fields` 与全部匹配键函数；白名单与入金改为明确的列，
   由 CHECK 与触发器保证格式与归一化，匹配改为列相等。已有数据按旧格式回填。
   决策背景见本文末「决策记录」。
6. `20261013000006_rooroo_transfer_response.sql` —— Integral 的入账是**一次调用**（应答里带 `transactionId`
   和入账币种），不像 v0.7 设想的「创建 + 确认」两步。新增 `rooroo_record.source = TRANSFER_RESPONSE`，
   `stp.check_match` 接受「记录指向 `CREATE_DEPOSIT` 调用」这一种配对，其余规则不变。详见
   `integrations/rooroo-ex.md`。
7. `20261013000007_ledger_balance.sql` —— 新表 `stp.ledger_balance`：Integral 最近一次报告的账本余额
   （`balance` / `available`）的本地副本，每个账本 × 币种一行，每次入账成功后用应答覆盖。入账记录
   （`rooroo_record.rooroo_deposit_id`）现在以 Integral 返回的 `transactionId` 为键。
8. `20261013000008_rooroo_connection.sql` —— 新表 `stp.rooroo_connection`（单行）：RooRooEx 连接的
   地址、登录组织、用户名，以及加密保存的登录密码和验证器（OTP）密钥。在控制台「RooRooEx 连接」页
   维护，密钥保存后不再显示。详见 `integrations/rooroo-ex.md`。
9. `20261013000009_rooroo_session.sql` —— 新表 `stp.rooroo_session`（单行）：登录 Integral 后拿到的会话令牌
   （auth token）的**加密**缓存，与登录凭据版本绑定，重启和多实例复用，省 OTP。控制台「测试登录」按钮
   真实登录一次以确认账号、密码和验证器可用。
10. `20261014000010_customer_located_by_ledger.sql` —— **不可逆**。RooRooEx 上客户由三个字段定位：`provider`（我方）、
    `cptyOrg`（客户组织，下面可有多个法人实体）、`cptyAccount`（法人实体，最细级别，所有上下分都指向它）。
    删除没有用处的 `customer.rooroo_user_id` 及其唯一键、复合外键和 `ck_customer_ledger_key`，`customer_id` 成为唯一的键；
    三项合起来唯一（`ux_customer_ledger`）。入金与判定改为只用 `customer_id` 指向客户；入账记录（`rooroo_record`）和
    本地余额（`ledger_balance`）改存三列账户而不是拼接字符串；`stp.check_match` / `check_done_has_match` 通过客户比较三列；
    新增触发器 `trg_customer_ledger_frozen`：已有入金匹配到该客户后，账户不能再改。老客户（账户出现之前创建的）三项仍可为空，
    只能看、不能入账；新建客户三项必填。
11. `20261014000011_ledger_balance_refresh.sql` —— `stp.ledger_balance` 新增 `source`（`DEPOSIT` / `WITHDRAWAL` / `REFRESH`），
    `source_record_id` 允许为空：客户页「刷新余额」读到的数字不属于任何一笔转账（`REFRESH` ⟺ 无来源记录，`ck_ledger_balance_record`）。
    已有行都是入账应答，回填为 `DEPOSIT`。
12. `20261015000012_waiting_confirm_rework.sql` —— 删除原因 `ROOROO_CONFIRM_FAILED`、`CONFIRM_MISMATCH`（没有单独的确认环节，
    Integral 也不回显金额）；客户的 RooRooEx 账户只在**真正入过账**（存在 MATCHED 的入金配对）后才冻结，而不是一有入金指向客户就冻结，
    这样 Integral 拒绝账户后还能改正账户。
13. `20261015000013_password_length_range.sql` —— 安全策略的「密码最短长度」范围由 12–128 改为 **10–20**。密码规则：10–20 位，
    且含大写字母、小写字母和特殊字符（规则在 `packages/shared/src/password.ts`）。
14. `20261015000014_username_may_be_email.sql` —— `username` 约束放宽为：必须全小写，且是短登录名或邮箱地址。
    控制台新建用户时**邮箱即用户名**（不区分大小写，统一小写保存；邮箱创建后不可改）。
15. `20261015000015_rename_reset_login.sql` —— 审批类型 `CREDENTIAL_RESET` 的显示名由 “Reset login” 改为 “Password Reset”（代码不变）。
16. `20261015000016_manual_entry_approval.sql` —— 新增审批类型 `MANUAL_ENTRY`（“Manual transaction”，默认只记日志）：所有手工提交的交易（现在是入金，将来的
    手工出金同用）可设为双人审批。申请里存完整录入内容（`proposed_data.payload`）和将用的幂等键（`event_id`）；批准时在同一事务里以提出人名义入库。
    数据库触发器 `trg_raw_manual_approval` 保证设为双人审批后，手工原始报文只能在批准它的事务里写入。
17. `20261015000017_closed_customer_cleanup.sql` —— 已关闭客户满保留天数后由系统转为 `DELETED`（从所有列表和下拉菜单消失，不能再改；行本身保留，
    因为变更历史不可删、入金/账本/审批都以 RESTRICT 引用它）。保留天数在 Access policy（`closed_customer_retention_days`，1–3650，默认 30）。
    已关闭/已删除客户名下的白名单不能是启用状态：关闭客户时同一事务里自动停用；另有每 5 分钟的清扫和手工录入前的检查（`CustomerCleanupService`）。
18. `20261015000018_whitelist_assets_and_shared_accounts.sql` —— 白名单改为「每客户 × 每账户 × 每资产一条」（唯一索引含 `customer_id`、`upper(currency)`）；
    同一账户可被多个客户使用，但必须由操作人确认并填原因：新增列 `shared_account_reason`，触发器 `trg_whitelist_shared_account` 保证共用账户的启用条目带原因，
    审计事件 `WHITELIST_ACCOUNT_SHARED` 记录其他客户与原因。共用账户的入金匹配到多个客户时进入待确认（MULTIPLE_CUSTOMERS）；
    同一客户的多个资产条目优先选与入金同币种的。白名单账户信息不再打码。
19. `20261022000019_zai_channel.sql` —— 新增渠道 `ZAI`（rail `FIAT`）和来源 `ZAI_WEBHOOK`（状态 `ACTIVE`）。Zai 不公布来源 IP，推送靠签名识别，不靠地址。
20. `20261105000020_withdrawal.sql` —— 出金手工录入与下分（设计：`docs/superpowers/specs/2026-11-05-withdrawal-manual-entry-design.md`）。
    入金的 RooRooEx 调用日志和记录表在库里直接指向入金单，出金用不了，所以出金有自己的一套表（都在 `stp` schema）：
    - `dict_withdrawal_status` —— 状态字典：`PENDING`（已录入未发送）、`PROCESSING`（已占用、正在发送）、`DONE`、
      `FAILED`（RooRooEx 明确拒绝或没发出，**没扣款**）、`NEEDS_REVIEW`（结果不明，**不自动重发**，继续占用资金，等人工结案）。
    - `withdrawal_transaction` —— 出金单：客户、固定下来的 RooRooEx 账户、币种、金额、外部交易号（不分大小写唯一）、幂等键（唯一）、
      录入时服务端检查用的三个数（`rooroo_available`、`reserved_amount`、`checked_at`，作为证据，非空）、RooRooEx 确认后的交易号和余额、
      录入原文 `request_body`（冻结）、录入人/审批人/结案人。触发器：录入人必须持有 `WITHDRAWAL_ENTRY`；需要审批时必须同事务内批准过同一请求；
      `DONE`/`FAILED` 终态不可改；`NEEDS_REVIEW` 只能被持有 `WITHDRAWAL_RESOLVE` 的人变成 `DONE`/`FAILED`；录入时的金额、账户、检查数字不可改。
    - `withdrawal_status_history` —— 每次状态变化一行，只追加。
    - `withdrawal_rooroo_call` —— 每次向 RooRooEx 发出扣款的调用记录（请求不含密码和 OTP），只追加。确认信息直接放在出金单上，
      不另建「RooRooEx 记录」表，因为出金没有配对步骤。
    - `withdrawal_entry_lock` —— 录入锁，每个客户最多一行：保证同一客户同一时刻只有一个人在录入，避免两个人各看到同一个可提金额、各提一笔而合起来超额。
      租约 2 分钟（页面每 30 秒续约），绝对上限 10 分钟；到期的行直接被下一次申请覆盖，不需要清理任务。

    同时：`stp.ledger_balance` 的约束改为「来源为 `DEPOSIT` 当且仅当带入金记录」，使 `WITHDRAWAL` 来源的余额可以不带记录；
    新增请求类型 `WITHDRAWAL_ENTRY`（默认 `LOG_ONLY`）、权限 `WITHDRAWAL_ENTRY` / `WITHDRAWAL_APPROVE` / `WITHDRAWAL_RESOLVE`（授予 ADMIN 和 OPERATOR）、
    八个审计事件类型（`WITHDRAWAL_ENTERED` 等）。

21. `20261112000021_history_event.sql` —— 历史事件两张表：`stp.history_event`（Integral 事件副本）和 `stp.history_event_sync_state`（单行：最近一次同步）。
22. `20261112000022_deposit_provider_txn_index.sql` —— `stp.deposit_transaction (provider_txn_id)` 上的普通索引。`source_stp` 要按交易号查入金，而已有的唯一索引以 `channel_code` 开头，不带渠道的查询会扫全表。
23. `20261112000023_event_query_source.sql` —— `dict_rooroo_source` 新增 `EVENT_QUERY`，并重建 `stp.check_match()` 认可「`EVENT_QUERY` 记录必须指向 `QUERY_DEPOSIT` 调用」。入金答复丢失后，在 Integral 的事件里找到并核对一致，可以以 `AUTO` 方式结案。
24. `20261112000024_history_event_backfill.sql` —— `stp.history_event_backfill`：每个账户是否已读过全部历史（全有或全无，失败留 `error`）。

25. `20261113000025_zai_credential.sql` —— `stp.zai_credential`：Zai API 凭证的列表。三项认证凭证（client id、client secret、scope）AES-256-GCM 加密，做法同 `stp.rooroo_connection`；地址由页面按所选环境预填默认值（可改），接口要求明确传入，`environment`（`PRODUCTION` / `PRELIVE`）只是标记；部分唯一索引保证同一时间最多一条启用；写入后除启用标记外不可改（迁移 26 起可以删除）。新增审计事件类型 `ZAI_CREDENTIAL_ENABLED`、`ZAI_CALLED`。

26. `20261113000026_zai_credential_deletable.sql` —— 允许删除 `stp.zai_credential`：去掉 `no_delete` 触发器，审计触发器改为也覆盖 DELETE。写入后不可修改的保护（`trg_zai_credential_guard`）不变，所以更正凭证的方式是删除后重新添加。

### 4.7 必须知道的数据库级不变式

写代码时这些规则不需要你在应用层重复实现——但违反它们时你会在 COMMIT 收到报错：

1. **原始报文与入金一一对应**：`CONVERTED` ⟺ 有 deposit；deposit 必须挂在 `CONVERTED` 的报文上。
2. **账号归一化只由数据库定义**（`normalise_account_part` 与白名单/入金两个触发器）；匹配是列相等，没有匹配键；
   `reference` 永不参与匹配；白名单是客户匹配的唯一来源。
3. **仅追加**：`status_history`、`rooroo_call_log`、`rooroo_record`、`deposit_match`、
   `customer_match_attempt`、`customer_match_candidate`、
   `customer.change_log`、`audit.event_log` 等 13 张表拒绝 UPDATE / DELETE / TRUNCATE。
4. **DONE 必须有凭据**：延迟触发器要求存在一条金额/币种/用户都一致的 `MATCHED` RooRoo 记录。
5. **入金上的客户是副本**：必须等于它最新一条 `MATCHED` 的 `customer_match_attempt`（延迟校验）。
6. **终态保护**：`DONE`/`FAILED` 后 status、amount、currency、customer 都改不动；
   每次 UPDATE 自动 `row_version + 1`。
7. **审计不可缺**：13 个延迟触发器在 COMMIT 时检查「本事务内有对应的 `audit.event_log` 行」，
   没有就整笔拒绝。所以审计不是事后报表，而是写操作的一部分。
8. **maker-checker**：`iam.approval_required(type)` 失败即关闭（缺策略行 = 报错；本事务内刚被改过的
   策略行一律当作 DUAL_APPROVAL，防止「关掉→动手→打开」）；四眼原则由 CHECK 保证；
   至少保留两名活跃 Admin（首次安装时 `bootstrap_open()` 为真，放行引导脚本）。
9. **MANUAL 专属**：`provider_txn_id` 大小写无关唯一；手工录入的 crypto 交易哈希跨渠道唯一
   （用 advisory lock 防并发）；`entered_by` 必须是持有 `DEPOSIT_MANUAL_ENTRY` 的真人。
10. **冻结字段**：白名单的 `entry_type`、入金的付款账号列（`sender_institution_code` / `sender_account_number` 等）、
    原始报文本体 —— 都在插入后不可改，UI 也不该把它们做成可编辑项。

---

## 5. 后端模块说明（`apps/api`）

### 5.1 启动与全局装配

`main.ts` 的 `configureApp()` 是**所有路由共同生效的东西的唯一所在**（集成测试也调用它，
保证测的是真正部署的那个 app）：

- `cookie-parser`
- `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`
  —— 未声明的查询参数直接 400，而不是被静默丢弃（「筛选条件被丢了但页面看起来正常」最危险）
- `ApiExceptionFilter`
- 全局守卫，**顺序重要**：`SessionGuard` → `PermissionsGuard`（后者要读前者建立的会话）
- `app.enableShutdownHooks()` —— 否则连接池的关闭钩子是死代码
- CORS：单一 origin（不能用 `*`，因为带 cookie 凭据）+ 显式 `allowedHeaders`
  （含 `idempotency-key`；漏一个头会让浏览器在 preflight 就拒绝，而 supertest 完全测不出来）
- `unhandledRejection` / `uncaughtException` 先记日志再退出进程（不「记下来继续跑」）

`app.module.ts` 装配依赖图并注册两个中间件（`RequestIdMiddleware` → `RequestLogMiddleware`）。
`ScheduleModule.forRoot()` 注册 cron 运行器，但引擎是否真跑由配置开关决定。

### 5.2 `config/`

`app-config.ts` 用 zod 在启动时一次性校验环境变量，**`process.env` 只在这一个文件里被读取**。
校验失败列出所有问题并抛错，但**绝不打印变量值**（`DATABASE_URL` 含密码、`AUTH_PEPPER` 是密钥）。

| 变量                   | 默认                    | 说明                                                         |
| ---------------------- | ----------------------- | ------------------------------------------------------------ |
| `NODE_ENV`             | `development`           |                                                              |
| `DATABASE_URL`         | 必填                    | 只校验以 `postgres://` / `postgresql://` 开头                |
| `DB_POOL_MAX`          | `10`                    | 刻意偏小：与老系统共用一个 PG 实例                           |
| `AUTH_PEPPER`          | 必填，≥32 字符          | 不给默认值：默认值会在每台机器上相同；换了它所有口令立即失效 |
| `SESSION_COOKIE_NAME`  | `stp_session`           | 改名 = 所有人被登出                                          |
| `PORT`                 | `3100`                  | 不是 3000：老 Express 系统占着 3000                          |
| `CORS_ORIGIN`          | `http://localhost:5173` |                                                              |
| `MATCH_ENGINE_ENABLED` | 非 test 环境默认 on     | 测试里必须 off，否则引擎会抢走测试自己的入金                 |

### 5.3 `common/db/`

- **`db.ts`**：建 Kysely + `pg.Pool`（`connectionTimeoutMillis` 10s、`statement_timeout` 30s）。
  导出三个类型：`Database`（池）、`Tx`（事务）、`Queryable`（二者皆可，repository 函数都收它）；
  以及 `DATABASE` 注入 token 和 `SYSTEM_USER_ID`。
  **不注册任何类型解析器**：`numeric` 和 `bigint` 保持字符串返回，这是刻意的。
- **`with-tx.ts`**：`withTx(db, work)`。所有状态变更都走它，因为 schema 的规则**只在事务里可满足**
  （审计事件、`change_log` 都由 COMMIT 时的延迟触发器检查）。传入已有事务时**加入**它而不是
  再开一个（嵌套事务会独立提交，正是延迟触发器要防的半写状态）。隔离级别 READ COMMITTED。
- **`pg-errors.ts`**：`ApiError(status, code, message)` + `mapDbError(e)`。
  因为本系统大量业务规则住在约束与触发器里，被拒绝的写入通常是 schema 在正确回答，
  当成 500 会让运营为自己输重的交易号去找技术支持。映射规则：

  | PG 错误                                     | 结果                                                                                              |
  | ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
  | `23505` unique_violation，已知约束名        | 409 + 专用 code（如 `DUPLICATE_TRANSACTION_ID`、`DUPLICATE_WHITELIST_ENTRY`、`DUPLICATE_LEDGER`） |
  | `23505` 未知约束                            | 409 `CONFLICT`（降级为正确但笼统，而不是 500）                                                    |
  | `23514` / `23502` / `P0001`（触发器 RAISE） | 422 `BUSINESS_RULE_REFUSED`                                                                       |
  | `23503`                                     | 422 `REFERENCE_NOT_FOUND`                                                                         |
  | `42501`                                     | 403 `PERMISSION_DENIED`                                                                           |
  | `40001` / `40P01`                           | 409 `CONCURRENT_CHANGE`                                                                           |
  | 其它                                        | 返回 `null` → 由过滤器按 500 处理（带堆栈）                                                       |

  数据库原文消息**永不**返回给前端（含行 ID、约束名，有时含冲突的字段值）。

- **`types.ts`**：`kysely-codegen` 从活库生成的 781 行类型。**生成物，禁止手改**；
  每次迁移后跑 `pnpm db:types`。

### 5.4 `common/audit/`

`AuditService.record(tx, input)` 必须在「产生该变更的同一个事务」里调用。

- `category` 由同一条 SQL 从 `audit.dict_event_type` join 出来，而不是 TS 里的映射表 ——
  复合外键 `(event_type, category)` 使二者不可能不一致，新增事件类型也不用改这里。
- `event_id`、`occurred_at`、`txid`、`prev_hash`、`row_hash` 全由数据库触发器
  `audit.chain_event` 赋值（哈希链必须由数据库拥有才具备防篡改意义）。
- 未知事件码会**立刻**抛错并指明「去迁移里加进 `audit.dict_event_type`」，否则表现为
  COMMIT 时抱怨「缺审计事件」，完全看不出是拼错了码。
- `mask.ts`：按键名遮蔽。`PARTIAL`（保留后 4 位）覆盖 schema 里真实存在的账号字段
  （`account_number`、`bsb`、`sort_code`、`routing_number`、`iban`、`bic`、`address`、`tx_hash`、
  `memo_tag`、`email` 等）；`FULL`（整体隐藏）覆盖口令、token 等。
  第三方原始 payload 这类「结构由别人决定」的东西整体隐藏，因为键名清单不可能在未见过的结构里
  找到账号。

### 5.5 `common/http/`

- `RequestIdMiddleware`：每个请求一个 id，回写 `X-Request-Id` 响应头；入站的
  `X-Request-Id` 只在匹配 `^[\w.-]{1,128}$` 时沿用（这个值会进审计表和日志行）。
  这一个 id 串起「浏览器里的 500」「日志行」「审计行」。
- `RequestLogMiddleware`：`finish` 时一行日志（method/path/status/ms/requestId）。
  **刻意不记 query string**——里面有运营的搜索词，可能是客户名。5xx 记 error，4xx 记 info。
- `ApiExceptionFilter`：统一错误体 `{ code, message, requestId }`。
  已知拒绝记 debug（这不是服务的故障）；未识别异常记 error + 堆栈，对外只给
  500 `INTERNAL_ERROR` + requestId。`ValidationPipe` 的字段级消息会被保留并拍平成同一形状。
- `HealthController`：`GET /healthz`（进程活着 → 挂了就重启）、
  `GET /readyz`（能干活吗 → 失败应摘流量但**不要**重启）。两者都 `@Public()`。
  `readyz` 失败返回 **200 + `status: "not-ready"`**，而不是抛错——500 会读成「这个进程坏了」，
  而真相是「它的数据库坏了」。

### 5.6 `modules/auth/`

| 文件                           | 职责                                                                                                                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `password.service.ts`          | Argon2id，pepper 作为 argon2 的 `secret` 混入（不出现在存储串里，所以仅拖走 `local_credential` 表无法离线爆破）                                                                                                                          |
| `auth.service.ts`              | `login` / `logout` / `validateSession` / `setPassword`。读 `iam.security_policy` 得到空闲与绝对超时、失败次数与锁定；写 `LOGIN_SUCCEEDED` / `LOGIN_FAILED` / `ACCOUNT_LOCKED` / `LOGOUT` / `SESSION_ENDED` 审计；会话 token 只存 SHA-256 |
| `session.guard.ts`             | 全局守卫。**CSRF 检查在 `@Public()` 判定之前**——否则唯一一个可公开的写路由 `POST /auth/login` 毫无防护，第三方页面能让受害者浏览器登进**攻击者**的账号。非 GET/HEAD/OPTIONS 必须带 `X-Requested-With`                                    |
| `permissions.guard.ts`         | `@RequirePermission(code)`。拒绝时写一条 `ACCESS_DENIED` 审计（连续若干条就是账号被探测的样子）                                                                                                                                          |
| `current-session.decorator.ts` | `@CurrentSession()` 取已校验会话                                                                                                                                                                                                         |

Cookie：`httpOnly` + `sameSite=strict` + 生产环境 `secure`。**token 绝不出现在响应体里**。

### 5.7 `modules/raw/` —— 入口层

**`ChannelAdaptor` 契约**（新增渠道时必须守住的 4 条）：

1. `convert` **永不抛异常** —— 任何失败都返回 `PARSE_FAILED`（抛异常对 webhook 意味着丢消息）。
2. `convert` **是纯函数** —— 不碰数据库、时钟、网络，所以渠道规则可以脱离整个系统做单测。
3. **不归一化账号** —— 只原样报告 `senderInstitutionCode` / `senderAccountNumber`（或网络/地址/memo），由数据库归一化并决定它匹配谁。
4. **不改写值** —— 只做 trim，以及按规范把 `network` 转大写；币种、资产、金额原样保存。

**`IntakeService.receive(tx, input, actor)`** 是两种入金来源（webhook 与控制台）的共同入口，
返回 4 种结果之一：`CONVERTED` / `DUPLICATE` / `IGNORED` / `PARSE_FAILED`（**四种都已落库**原始报文）。

其中最值得记住的是 **savepoint 策略**：

- 数据库拒绝某个值（机构号或账号格式不合法）= 转换失败 → 回滚到 savepoint、把报文标
  `PARSE_FAILED`、**提交**，于是「有人输错了账号」这件事被保留下来。
- 交易号重复 = 冲突 → 异常向上抛，整个事务（含原始报文）一起回滚，**什么都不存**。

没有 savepoint 就没得选：PG 里第一条失败语句就会终止事务，于是第一类也会表现成第二类。

其它构件：`RawMessageService`（`store` / `markConverted` / `markIgnored` / `markParseFailed` /
`trace` / `findById` / `countUnaccounted` / `revealPayload`——后者写 `SENSITIVE_VIEWED` 审计）、
`deposit-writer.repository.ts` 的 `writeDeposit()`（写 deposit + 全部 sender keys + 第一条
`NULL → NEW` 历史）、`manual.adaptor.ts`（MANUAL 渠道实现）。

本模块**没有 controller**（入站数据页不在本期），对外导出 `IntakeService`、`RawMessageService` 与 `ConnectorRegistry`。

**渠道连接器（`ChannelConnector`）**：一个渠道的全部内容放在一个对象里，注册表只按渠道代码查这一个对象。

| 成员                            | 作用                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `channelCode` / `sourceAddress` | 对应 `stp.channel` / `stp.channel_source` 的行                                                                      |
| `authenticate(req)`             | 校验请求确实来自该渠道，返回 `ok` 或失败原因 `NOT_CONFIGURED` / `BAD_SIGNATURE` / `STALE` / `MALFORMED`；永不抛异常 |
| `eventId(payload, rawBody)`     | 去重键（与 `sourceAddress` 一起）；渠道没有事件 ID 时由报文推导；永不抛异常                                         |
| `adaptor`                       | `ChannelAdaptor`（契约不变）                                                                                        |

- 注册点只有一个：`connectors/index.ts` 的 `REGISTERED_CHANNELS`（每个渠道一行：Adaptor 类 + 连接器类）。`RawModule` 据此注册全部提供者并派生 `CHANNEL_CONNECTORS`；`IntakeService` 使用的 `CHANNEL_ADAPTORS` 再由注册表派生，所以没有验签的 Adaptor 注册不了。
- 新增渠道：新建连接器目录，在 `REGISTERED_CHANNELS` 加一行，迁移里加渠道、rail、来源三处数据。完整步骤、自检清单和当前不支持的情形见 [`docs/integrations/adding-a-channel.md`](integrations/adding-a-channel.md)。`connectors/registered-channels.spec.ts` 会自动对每个已登记渠道做契约检查（命名、source 唯一、Adaptor 不抛异常、无凭据请求不被接受等）。连接器必须声明 `rails`（它会产生的 FIAT / CRYPTO），注册表拒绝没有 rail 的连接器。
- 启动自检：`ChannelCatalogCheck` 在 API 启动时把代码里的连接器与数据库的 `stp.channel` / `channel_rail` / `channel_source` 对照，缺迁移、缺来源、缺 rail、或数据库里 ACTIVE 的渠道没有连接器，都会在日志里报 `channel set-up: …` 错误。只报告，不阻止启动。
- 公共小工具在 `adaptors/support/`：`fields.ts`（安全读取、成对字段、必填检查）、`money.ts`（`minorUnitsToDecimal`，最小单位换算为小数字符串）。
- 契约第 4 条的唯一例外：渠道以最小单位报金额（Zai：`100` = $1.00）时，写成小数字符串是格式转换，不是改值。
- 签名密钥通过 `WebhookSecretProvider` 取得；当前实现 `EnvWebhookSecretProvider` 按渠道代码读环境变量，**新增渠道不需要改这个类，也不需要改配置模块**：`WEBHOOK_SECRET_<渠道代码>` 是该渠道自己的密钥，没有设置的渠道使用共用的 `WEBHOOK_SECRET`，所以多个渠道可以用同一个密钥验证。一个值里可以写多个密钥（逗号分隔，当前的在前），轮换时旧密钥继续被接受；每个至少 16 个可打印 ASCII 字符。Zai 的 `ZAI_WEBHOOK_SECRET` 仍然有效，且优先于共用密钥。取值规则在 `webhookSecretsFor`（`app-config.ts`）一处。以后可换成加密入库的实现，连接器不用改。

**Webhook 端点 `POST /api/v1/webhooks/:channel`**（`modules/webhooks/`，所有 webhook 渠道共用）

- 路由标记 `@Webhook()`：不要求会话，也不要求 `X-Requested-With`（`SessionGuard` 只对它豁免 CSRF 头检查）。凭据是签名。
- `configureApp`（`main.ts`）为 `/api/v1/webhooks/` 路径注册 `raw` 请求体解析器（不论内容类型），签名和保存的都是请求体的原始字节；Nest 自带的 JSON 解析器会先解析、先于所有守卫拒绝非法 JSON，所以不能用于 webhook。其他路由不受影响。
- 处理顺序：按渠道代码取连接器（无则 404）→ `authenticate`（未配置密钥 503；签名错误、过期、请求头格式错误 401，不保存任何内容）→ 渠道和来源是否 `ACTIVE`（否则 403 `CHANNEL_DISABLED`）→ 请求体解析 JSON（不是 JSON 则 400 `BODY_NOT_JSON`，不保存；签名先于 JSON 检查）→ `IntakeService.receive`（同一事务，操作者为 SYSTEM）。
- 响应：`CONVERTED`、`DUPLICATE`、`IGNORED`、`PARSE_FAILED` 都返回 200（无法解析的报文重发也不会变好，已记入 `raw.adaptor_error`）；入金交易号或交易哈希已存在返回 200 `ALREADY_PROCESSED`，不保存；其他错误 500，渠道会重试，事件 ID 保证重试安全。

**Zai 连接器（`connectors/zai/`，Adaptor 版本 `zai-1`）**

- 验签：请求头 `Webhooks-signature: t=<unix 秒>,v=<签名>`，可有多个 `v`；签名内容 `t + "." + 原始请求体`，HMAC-SHA256，base64url 不带填充，恒定时间比较；时间戳与接收时刻相差超过容差（默认 300 秒）为过期。
- 事件 ID：`<transactions.id>:<transactions.state>`；没有这两项时为 `sha256:<原始请求体的 SHA-256>`（例如创建 webhook 时的测试报文）。
- 转换：只有 `transactions` 对象且 `type = deposit`、`state = successful` 才转换；其他状态、类型、对象一律 `IGNORED` 并保存原文。金额为最小单位整数，换算成小数字符串（仅登记 AUD，两位小数；未登记币种、零、负数、小数、超出安全整数范围的数字为 `PARSE_FAILED`）。
- 付款方：`payin_details.debtor_name`、`debtor_bsb` + `debtor_account`（成对出现才使用，否则两者都为空）、`remittance_information`。只有 PayID 方式的 NPP 入金带这些信息；虚拟账户 BSB+账号的 NPP、Direct Credit、BPAY 没有，入金进入待确认（`NO_CUSTOMER_MATCH`）。
- 环境变量：`STP_ZAI_WEBHOOK_SECRET`（至少 32 个可打印 ASCII 字符；未设置且没有共用的 `STP_WEBHOOK_SECRET` 时，Zai 的推送返回 503）、`STP_WEBHOOK_TOLERANCE_SECONDS`（30–3600，默认 300）。`dev-api.sh` 把它们以去掉 `STP_` 前缀的名字传给 API。
- 联调脚本 `pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai`：默认只打印将要发送的请求（凭据打码），加 `--apply` 才发送；步骤为取令牌、设置签名密钥、创建或更新 `transactions` webhook。用到 `STP_ZAI_CLIENT_ID`、`STP_ZAI_CLIENT_SECRET`、`STP_ZAI_SCOPE`，地址默认指向 pre-live，可用 `STP_ZAI_AUTH_URL`、`STP_ZAI_WEBHOOKS_API_URL` 覆盖。

### 5.8 `modules/stp/` —— 处理核心

- **`StatusService.transition(tx, input)`** —— **全系统唯一**修改 `deposit_transaction.status`
  的地方。状态机写成数据表 `ALLOWED` 而不是 if 分支。它同时拥有三个与状态由 CHECK 绑定的列：
  `claimed_at`（仅 PROCESSING）、`wc_reason`（仅 WAITING_CONFIRM）、`next_retry_at`（仅 PROCESSING）。
  入参 `from` 是必填的并落为 `where status = from`：抢输竞争的调用方会被明确告知
  409 `STATUS_CHANGED_MEANWHILE`，而不是覆盖掉它没看见的决定。每次流转写 `status_history` +
  `DEPOSIT_STATUS_SET` 审计。
- **`decide-match.ts` / `decideMatch(candidates)`** —— 纯函数，四种结果。判断顺序即问题顺序：
  能不能判定（多客户 → `MULTIPLE_CUSTOMERS`）→ 客户状态能否入账（非 ACTIVE 或没有
  没有 RooRooEx 账户 → `CUSTOMER_SUSPENDED`）→ 才算 `MATCHED`。
  命中多个同客户条目时取 **`entryId` 最小**的那个：`customer_match_attempt` 仅追加，
  重跑必须得到相同选择。
- **`MatchEngineService.runOnce(runId, options)`** —— 引擎的全部公开面（定时任务与将来的
  管理员手动触发走同一条代码路径）。事务刻意拆小：
  1. 一个事务 claim 一批（默认 50 笔）并提交 —— 提交才让 claim 对其它 run 可见；
  2. 每笔入金在**自己的事务**里匹配 —— 一笔失败不回滚别人的工作，崩溃最多损失一笔的处理。
     claim 用 `FOR UPDATE SKIP LOCKED` + 加锁后复查状态，所以两个 run 重叠是安全的；
     租约默认 15 分钟（= 调度间隔的 3 倍）。单笔异常只计数 + error 日志，入金留在 PROCESSING
     等租约到期被下一轮捡回。有 claim 才写 `MATCH_RUN` 审计（空跑不写，否则一小时 12 条噪声）。
     **顺序关键**：先写 attempt 再回填入金的客户列，因为 `check_txn_customer_copy` 要求后者是前者的副本。
- **`MatchEngineJob`** —— `@Cron('0 */5 * * * *')`，受 `MATCH_ENGINE_ENABLED` 控制，
  自带 `running` 防重入，异常**绝不重抛**（Node 里调度任务的未处理拒绝会把整个进程带走）。
- **`ResolveService`** —— 运营对 Waiting Confirm 的两个动作：
  - `rematch`：**同步**执行（引擎只看 NEW 和租约过期的 PROCESSING，永远不看 Waiting Confirm，
    排队会让运营最多等 5 分钟，开发环境则永远等不到）。一个事务内完成，返回新状态与新原因。
  - `markFailed`：必须给理由（FAILED 是终态，这条理由是唯一的「为什么没给人入账」记录）。
  - `REMATCHABLE` 只有三个客户类原因；RooRoo 类原因的重试属于入账环节，刻意不做
    ——那会把入金推进 PROCESSING 交给一个还不存在的 worker，它会永远卡住**并离开这个队列**，
    即「唯一能看见卡单的那个页面也不再显示它」。

### 5.9 `modules/deposits/`

HTTP 面：手工录入 + 列表 / 待确认 / 计数 + 两个 Waiting Confirm 动作（后两者委托
`ResolveService`，录入委托 `IntakeService`）。

`ManualEntryService.enter()` 只加三件属于这个入口的事：渠道**固定** `MANUAL`/`CONSOLE`
（请求体若能自报渠道，就能让手输入金伪装成渠道推送）、操作人取自会话、结果转成 HTTP 答案。
`Idempotency-Key` 请求头被用作原始报文的 `event_id`，于是「双击返回第一次的结果而不是 409」
就直接复用了 raw 层已有的去重：**201** = 新建，**200** = 这次请求重复了同一个 key 已处理过的那次。

`escape-like.ts`：搜索词进 `%…%` 前转义 `\ % _`。
发现方式是探测运行中的 API：搜 `%` 返回了全部入金，搜 `USDT_ERC20` 的下划线也过度匹配 ——
不是安全漏洞（一直是绑定参数），是正确性问题，而「看起来合理的错结果」最糟。

### 5.10 `modules/customers/`

客户与白名单是**一个模块两个 controller**：它们是同一块业务、同一个 schema，白名单条目属于客户，
两者共用 `customer.change_log` 与同一批审计触发器。拆开会变成「一个模块写另一个模块的表」。

要点：

- 写操作在一个事务里完成「业务行 + `change_log` 行 + 审计事件」，少一样 COMMIT 就被拒。
- 白名单的 `?full=true` 需要 `CUSTOMER_VIEW_FULL`，该检查**写在 controller 里而不是装饰器上**
  ——它取决于请求内容；做成路由级装饰器会把整个列表对所有有权看遮蔽版的人锁死（即所有处理入金的人）。
  未遮蔽读写一条 `SENSITIVE_VIEWED` 审计（每请求一条，不是每行一条）。
- 遮蔽读：`institutionCode` 明文（它是机构号，不敏感），`accountNumber` 遮蔽为后 4 位；创建响应返回未遮蔽的完整值。
- `PATCH` 而非 `PUT`：整表提交会让变更历史塞满「名字变了」的假记录（实际只改了备注）。

### 5.11 `modules/withdrawals/` —— 出金手工录入与下分

运营手工录入一笔出金，系统调用 RooRooEx 的 `withdrawAmount` 从客户账户扣款（下分）。**不涉及出金的外部付款**。结构仿照入金的上分，但不共用文件和表。

流程：

1. **选客户**（`POST /withdrawals/entry-sessions`，`EntrySessionService`）：校验客户（ACTIVE 且有完整 RooRooEx 账户）→ 申请该客户的录入锁
   （被别人持有 409 `CUSTOMER_LOCKED`；`takeOver: true` 则原子接管并审计）→ 实时从 RooRooEx 读余额。读不到就 503 `BALANCE_UNAVAILABLE` 并释放锁——**拿不到余额就不能录入**。
2. **算可提金额**（`WithdrawalBalanceService`）：`可提 = RooRooEx 可用余额 − 未完成出金占用`，不低于 0。占用（`reserved.repository.ts`）= 该客户同币种的
   `PENDING` / `PROCESSING` / `NEEDS_REVIEW` 出金单 + 待批准的 `WITHDRAWAL_ENTRY` 请求。**先读占用、再读余额**，两次读取之间有单据完成时误差落在偏小一侧。金额一律用字符串和 BigInt 比较，不转 JS 数字。
3. **保存**（`POST /withdrawals/manual`，`WithdrawalService.enter`）：头 `Idempotency-Key`（必填）和 `X-Entry-Session`。服务端用自己的数字再检查一次，超出可提金额 422 `INSUFFICIENT_AVAILABLE_BALANCE`
   （页面传来的余额不被采信）；外部交易号同时与出金单和入金单比对（不分大小写）。**幂等检查在锁检查之前**：成功后锁已删除，重复请求必须得到第一次的结果。
   需要审批时只提交请求（202），请求也在同一事务内释放锁；批准时（`WithdrawalApprovalHandler`）以录入人名义写入出金单。写入出金单与删除锁在同一事务内，
   下一个拿到锁的人一定看得到这笔占用。
4. **发送**（`WithdrawalSenderService`，照搬 `CreditingService`）：占用（`PENDING→PROCESSING`，提交）→ 在事务外调用 `client.withdraw`（`beforeSend` 先把外部交易号写进审计）→ 单独提交调用日志
   → 再结算。`WithdrawalProcessor.kick` 在保存提交后立即发送，`WithdrawalJob` 每 5 分钟补发超过 1 分钟还是 `PENDING` 的单据，并把超过 15 分钟没有结果的 `PROCESSING` 转 `NEEDS_REVIEW`。
   结算规则在 `withdrawal-settlement.ts`：只有 RooRooEx 明确拒绝或没发出才是 `FAILED`；已确认但币种与请求不符、已接受但无交易号、无应答，都是 `NEEDS_REVIEW`，**绝不重发**。
   确认后用响应里的余额写 `stp.ledger_balance`（`source = 'WITHDRAWAL'`）。
5. **人工结案**（`POST /withdrawals/:id/resolve`，`WITHDRAWAL_RESOLVE`）：运营到 Integral 核实后选「确认已扣款」（→`DONE`）或「确认未扣款」（→`FAILED`），说明至少 5 个字符。不调用 RooRooEx，不走审批，写审计；两人同时结案只有一个成功（409 `ALREADY_RESOLVED`）。结案后占用释放。
6. **录入锁**（`EntryLockService`）：页面每 30 秒 `renew`；离开页面、切换客户、保存成功时释放。`DELETE /withdrawals/entry-locks/:customerId` 强制解锁（审计，不影响占用）。

`ApiError` 新增可选 `details`，错误响应里原样返回（锁的持有人姓名、三个余额数字等），供页面据此提示。

### 5.12 `modules/account-events/` 与 `modules/history-events/` —— Integral 的入金/出金事件

**`account-events/`（可被任何功能复用）**：`AccountEventsService.fetch(query)` 是代码里**唯一**向 Integral 要事件（`GET accountEvents`）的入口，`AccountEventsModule` 只依赖 RooRooEx 客户端，不碰数据库。调用本身（翻页、解析、会话）在 `packages/rooroo-ex-client/src/account-events.ts`：每页 1000 条、最多 100 页；`amount` / `balance` 是 JSON 数字，**在原文里加引号后再解析**，所以不经过浮点数，指数形式等非普通小数整个调用判失败。`utcDate(d, minusDays)` 也在这里：事件相关的日期都是 UTC。

**`history-events/`**：

- `HistoryEventSyncService`：见 `CONSOLE_CONTROLS_API_DB.md` §9.5。逐个账户读（不带币种；没读过全部历史的账户读全部，否则从某天起），失败的账户只记录并继续；有新事件的账户刷新一次余额；每次同步记在 `history_event_sync_state`。`refreshIfStale`：最近一次成功超过 60 分钟，或有账户从没尝试过全量读取，且上次失败后已过 5 分钟。同一时间一次运行，要得更多的请求排在后面。
- `HistoryEventJob`：每天 03:00 从 3 天前读起。
- `HistoryEventsController`（权限都是 `CUSTOMER_VIEW`）：列表、币种、导出 CSV、`refresh`（可带 `{full: true}`）、`refresh-if-stale`。筛选：`cptyOrg` / `cptyLe` / `externalTransactionId` 包含（不分大小写，`%`、`_` 当普通字符），`provider` 精确，`exact=true` 让组织和法人实体精确，`currency` 逗号分隔多个，`fromDate` / `toDate` 按 `tz`（`UTC` 或 `Australia/Sydney`）的整天。CSV：UTF-8 带 BOM、带偏移的 ISO 时间、自由文本以 `= + - @` 开头加 `'`，最多 50 000 行。
- `TransferEventLookup`（在单独的 `EventLookupModule` 里，因为 `HistoryEventsModule` 要导入 `StpModule` 刷余额，而 `StpModule` 又要用它，放一起会循环导入）：入金/出金答复丢失或一次发送没结束时，先在 Integral 的事件里按外部交易 ID 找，核对类型、币种、金额。一致就结案为 `DONE`；其他情况交给人，**从不重发**。见 §9.7。入金侧的清理 `sweepStuck` 被拆成「选出来 → 事务之外查 Integral → 逐单结算」，因为不能在数据库事务里调用 Integral。

### 5.13 `modules/zai/` —— Zai API 凭证与客户端

- `ZaiCredentialService`：凭证列表的读写。添加时用 `SECRET_BOX_KEY` 加密三项凭证（`common/crypto/secret-box.ts`，和 RooRooEx 同一套），在一个事务里插入 + 审计（`RECORD_CREATED`、`SECRET_ROTATED`，均不含凭证）；启用时锁住全部行，先停用当前的、再启用这条，审计 `ZAI_CREDENTIAL_ENABLED`；`test` 用某条凭证现取一次令牌，审计 `ZAI_CALLED`。只有 `open*()` 会解密，返回给调用者的东西都不含凭证。
- `ZaiClientSource`：**任何要调用 Zai 的代码都向它要客户端，不自己建**。`current()` 每次查「现在启用的是哪条」：只用数据库里启用的那条凭证；没有启用的就没有客户端，Zai 无法连接，**不会回退到环境变量 `STP_ZAI_*`**（应用不再读取它们；联调脚本 `zai:prelive-setup` 仍直接读环境变量，与应用无关）。只有启用的凭证变了才重建客户端，所以切换后**下一次调用就生效**，不用重启。（取代了原来启动时一次性建好的 `ZAI_CLIENT`。）
- `ZaiConnectionService` / `ZaiConnectionController`：只读地报告当前使用的连接（来源、名称、环境、地址、webhook 密钥是否设置）和令牌检查。
- webhook 签名密钥**不在这里**，仍然来自环境变量（设计文档第二批才会入库）。

---

## 6. HTTP API 清单

统一前缀 `/api/v1`。除标注 `@Public()` 外，**每个端点都带会话守卫 + 一个权限**。
错误体恒为 `{ code, message, requestId }`。写操作必须带 `X-Requested-With` 头。

| 方法  | 路径                              | 权限                                                     | 说明                                                                                    |
| ----- | --------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| GET   | `/healthz`                        | 公开                                                     | 进程存活                                                                                |
| GET   | `/readyz`                         | 公开                                                     | 依赖可用（失败也返回 200 + `not-ready`）                                                |
| POST  | `/api/v1/auth/login`              | 公开（但仍查 CSRF 头）                                   | 登录，设置 httpOnly 会话 cookie；返回 `{ user, permissions }`                           |
| POST  | `/api/v1/auth/logout`             | 需会话                                                   | 结束会话并清 cookie                                                                     |
| GET   | `/api/v1/auth/me`                 | 需会话                                                   | 控制台冷启动判断去 app 还是登录页                                                       |
| POST  | `/api/v1/deposits/manual`         | `DEPOSIT_MANUAL_ENTRY`                                   | 手工录入。201 新建 / 200 幂等重复 / 409 交易号重复 / 422 内容不可理解                   |
| GET   | `/api/v1/deposits`                | `DEPOSIT_VIEW`                                           | 列表。参数 `status, reason, search, channel, kind, limit(≤100), offset`                 |
| GET   | `/api/v1/deposits/waiting`        | `DEPOSIT_VIEW`                                           | 待确认队列（同上，少 `status`）                                                         |
| GET   | `/api/v1/deposits/counts`         | `DEPOSIT_VIEW`                                           | 各状态计数 + 按 Waiting Confirm 原因分组                                                |
| POST  | `/api/v1/deposits/:txnId/rematch` | `DEPOSIT_RESOLVE`                                        | 立即重新匹配，返回新状态与原因；不在 Waiting Confirm 则 409                             |
| POST  | `/api/v1/deposits/:txnId/fail`    | `DEPOSIT_RESOLVE`                                        | 标记失败，`reason` 必填（1–1000 字，会 trim）                                           |
| GET   | `/api/v1/customers`               | `CUSTOMER_VIEW`                                          | 列表，参数 `search, status, limit, offset`                                              |
| GET   | `/api/v1/customers/counts`        | `CUSTOMER_VIEW`                                          | 按状态计数（只接 `search`：页签本身就是状态筛选）                                       |
| POST  | `/api/v1/customers`               | `CUSTOMER_EDIT`                                          | 新建客户                                                                                |
| PATCH | `/api/v1/customers/:customerId`   | `CUSTOMER_EDIT`                                          | 改客户（只提交变更字段）                                                                |
| GET   | `/api/v1/whitelist`               | `CUSTOMER_VIEW`（`full=true` 另需 `CUSTOMER_VIEW_FULL`） | 列表，参数 `customerId, entryType, status, search, full, limit, offset`                 |
| GET   | `/api/v1/whitelist/counts`        | `CUSTOMER_VIEW`                                          | 按条目类型计数                                                                          |
| POST  | `/api/v1/whitelist`               | `CUSTOMER_EDIT`                                          | 新增条目（`label`、`currency` 必填，NOT NULL）                                          |
| PATCH | `/api/v1/whitelist/:entryId`      | `CUSTOMER_EDIT`                                          | 改条目；`entry_type` 被数据库冻结；机构号与账号文本不可改（要改就停用旧条目、新增一条） |

| POST | `/api/v1/withdrawals/entry-sessions` | `WITHDRAWAL_ENTRY` | 选客户：加锁 + 实时余额；`takeOver` 接管他人的锁 |
| POST | `/api/v1/withdrawals/entry-sessions/:token/renew` | `WITHDRAWAL_ENTRY` | 续约，不调用 RooRooEx |
| POST | `/api/v1/withdrawals/entry-sessions/:token/refresh` | `WITHDRAWAL_ENTRY` | 续约并重新读余额；读不到 503 但保留锁 |
| DELETE | `/api/v1/withdrawals/entry-sessions/:token` | `WITHDRAWAL_ENTRY` | 释放锁（幂等） |
| GET | `/api/v1/withdrawals/entry-locks` | `WITHDRAWAL_ENTRY` | 被别人持有的锁，`exceptSession` 排除自己的 |
| DELETE | `/api/v1/withdrawals/entry-locks/:customerId` | `WITHDRAWAL_ENTRY` | 强制解锁（审计） |
| POST | `/api/v1/withdrawals/manual` | `WITHDRAWAL_ENTRY` | 录入出金；头 `Idempotency-Key`、`X-Entry-Session`；需审批时 202 |
| GET | `/api/v1/withdrawals`、`/api/v1/withdrawals/:id` | 登录即可 | 列表（状态/客户/搜索）与详情（历史、调用摘要，不含请求响应体） |
| POST | `/api/v1/withdrawals/:id/resolve` | `WITHDRAWAL_RESOLVE`| 对 `NEEDS_REVIEW` 结案：`DEBITED` / `NOT_DEBITED` |
| GET | `/api/v1/zai/credentials` | `CHANNEL_MANAGE` | Zai 凭证列表（当前使用的在前）和「当前用的是哪来的凭证」；从不返回 client id / secret / scope |
| POST | `/api/v1/zai/credentials` | `CHANNEL_MANAGE` | 添加一条凭证（加密保存，默认不启用；`enable: true` 则同时启用）。409 `DUPLICATE_ZAI_CREDENTIAL_NAME`、503 `SECRET_KEY_NOT_CONFIGURED` |
| DELETE | `/api/v1/zai/credentials/:id` | `CHANNEL_MANAGE` | 删除一条凭证（含当前使用的那条；之后 Zai 无法连接，直到启用另一条）。凭证不能修改，这是更正的方式：删除后重新添加。审计 `RECORD_DELETED`，不含凭证；不存在 404 |
| POST | `/api/v1/zai/credentials/:id/enable` | `CHANNEL_MANAGE` | 启用这条，原来启用的同一事务里停用；已启用则什么也不做；404 `ZAI_CREDENTIAL_NOT_FOUND` |
| POST | `/api/v1/zai/credentials/:id/test` | `CHANNEL_MANAGE` | 测试到 Zai 的连接，不论是否在使用：①`GET <Token Endpoint 域名>/status`（认证服务主机的健康检查，不需要令牌）；②用这条凭证取一次令牌。服务连不上则跳过②。总是 200，`service` / `credentials` 各带 `ok`、`ran`、`reason`，不返回令牌；审计 `ZAI_CALLED` |
| GET / POST | `/api/v1/zai/connection`、`/zai/connection/check` | `CHANNEL_MANAGE` | 当前使用的 Zai 连接（来源、名称、环境、地址、webhook 密钥是否设置）和一次令牌检查 |
| GET | `/api/v1/history-events` | `CUSTOMER_VIEW` | 历史事件列表（读本地表）。参数 `cptyOrg, cptyLe, externalTransactionId, provider, exact, currency(逗号分隔), fromDate, toDate, tz, limit(≤100), offset`；返回 `{ events, total, lastRefreshedAt }` |
| GET | `/api/v1/history-events/currencies` | `CUSTOMER_VIEW` | 表里出现过的币种（去重、排序） |
| GET | `/api/v1/history-events/export` | `CUSTOMER_VIEW` | 同样的筛选导出 CSV，最多 50 000 行（422 `EXPORT_TOO_LARGE`） |
| POST | `/api/v1/history-events/refresh` | `CUSTOMER_VIEW` | 立即从 Integral 读事件（只读）。体 `{ "full": true }` = 每个账户从头读全部历史。所有账户都失败才 502 `HISTORY_REFRESH_FAILED` |
| POST | `/api/v1/history-events/refresh-if-stale` | `CUSTOMER_VIEW` | 页面打开时调用：最近一次成功同步超过 60 分钟，或有账户从没读过全部历史，才同步，否则什么也不做 |

**尚不存在**（设计里有、代码里没有）：入金详情 `GET /deposits/:id`、
管理员手动触发 `POST /stp/match-runs`、原始报文与适配器错误的任何端点、用户/角色/策略管理、
审批队列。

**接口文档**由代码自动生成(`@nestjs/swagger` + 编译期插件):开发环境下运行中的 API 提供
`/api/docs`(可交互页面)和 `/api/docs-json`;文件版本是 [openapi.json](openapi.json),用
`pnpm api:openapi` 重新生成,用 `pnpm api:openapi:check` 检查是否最新。生产环境默认不提供,
需要时设置 `API_DOCS_ENABLED=true`。

---

## 7. 前端控制台（`apps/console`）

### 7.1 外壳与全局状态

外壳由 `AppShell`、`NavRail`、`TopBar` 组成，结构与 class 名完全照搬原型：
`div.app > aside.rail + div.work > header.topbar + main.main`。全局状态都在 `src/app/`：

| 文件              | 作用                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth-state.tsx`  | **唯一**读写会话状态的地方。冷启动问一次 `GET /auth/me`；`loading` 存在是为了让守卫等答案，而不是把已登录的人闪一帧踢去登录页。会话本身是读不到的 httpOnly cookie —— 这正是重点 |
| `RequireAuth.tsx` | 路由守卫。只塑造**导航流程**，**不提供任何安全保障**：真正的鉴权在服务端（每个端点都有守卫 + 权限）                                                                             |
| `role-state.tsx`  | 由登录会话的 `roles` 得出当前角色（不再能手动切换），只决定**导航显示哪些项**，**不是**安全控制                                                                                 |
| `lang-state.tsx`  | EN / 中文切换（文案都是 `b(en, zh)` 对）                                                                                                                                        |
| `theme-state.tsx` | 跟随系统的明暗主题                                                                                                                                                              |
| `safe-storage.ts` | localStorage 的安全包装（隐私模式/被禁用时不炸）                                                                                                                                |
| `router.tsx`      | 路由表**由导航清单生成**，所以不可能出现「鉴里有项但没有路由」或反之；测试断言所有 `inSprint` 项都有真实页面                                                                    |

### 7.2 `src/api/` —— 唯一数据边界

`http.ts` 是全站唯一的 fetch，把每次调用都必须做的事集中在一处：

- `credentials: 'include'`（不加则浏览器不发 cookie，所有请求 401）
- 写操作自动加 `X-Requested-With`（跨站表单设不了请求头，这就是意义）
- 非 2xx → 抛 `ApiError(status, code, message, requestId)`，**页面只按 code 分支，绝不按消息**
- 网络层失败 → `API_UNREACHABLE`（「连不上服务器」和「服务器拒绝了」对运营是两回事）
- `onUnauthorized(listener)`：会话是按时钟过期的（空闲 15 分钟），运营还在看着屏幕就已被登出；
  集中通知避免每个页面各自显示自己版本的「没有数据」。`/auth/me` 与 `/auth/login` 豁免。
- `qs()` 组装查询串，空值丢弃。
- 只提供 `get` / `post`（可带 `idempotencyKey`）/ `patch`（不提供 `put`，理由同 §5.10）。

边界规则（`src/api/README.md` 里有更详细版，但该文件**已过期**，仍在描述「phase 1 无 API」
的状态；实际 deposits / customers / whitelist 都已接通并返回 `wired: true`）：

- **金额处处是 `string`**，`Money = string`。ESLint 在 `api/` 与 `pages/` 下禁用
  `Number()`、`parseFloat`、`parseInt` 和一元 `+`；`amount-safety.test.ts` 还会扫源码，
  防止有人用行内注释把规则关掉。
- 数据库是 snake_case，这一层转 camelCase，**`api/` 之外看不到 snake_case 键**。
- 币种/资产是不透明字符串，不做格式校验、不维护清单。
- **这里不做账号归一化**：账号按输入原样发送，归一化与最终校验在数据库；前端只做相同规则的预校验（`@stp/shared/bank-account`）。

### 7.3 页面

导航里入金、出金页面归在「Transactions / 交易」一组下（入金手工录入、入金交易、待确认、出金手工录入、出金交易）。其余未建的导航项渲染 `PlaceholderPage`，
显示原型对该页未来职责的描述。

| 页面                                                                                                    | 内容                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login/LoginPage`                                                                                       | 账密登录                                                                                                                                                                                                                        |
| `choose/ChoosePage`                                                                                     | 新旧系统选择页（在 AppShell 之外，没有导航鉴）                                                                                                                                                                                  |
| `manual/ManualEntryPage`                                                                                | 手工录入。`manual-schema.ts`（zod）+ `to-manual-input.ts`（表单 → 请求体：空值转 `null`、法币只发机构号+账号、加密只发网络/哈希/地址，值按输入原样发送由数据库归一化）。⚠️ 原型没有这个页面，字段是推导出来的，**仍待业务确认** |
| `deposits/DepositsPage` + `DepositDetail`                                                               | 入金交易列表、阶段流水线头、抽屉详情                                                                                                                                                                                            |
| `waiting/WaitingConfirmPage` + `ResolvePanel` + `MarkFailedForm`                                        | 待确认队列与两个处理动作                                                                                                                                                                                                        |
| `customers/CustomersPage` + `CustomerForm`                                                              | 客户列表与新增/编辑                                                                                                                                                                                                             |
| `rooroo/RooRooConnectionPage`                                                                           | RooRooEx 连接设置（管理员，`CHANNEL_MANAGE`）：地址、登录组织、用户名、密码和验证器密钥（加密保存，只在输入或修改时可见）、启用开关                                                                                             |
| `whitelist/WhitelistPage` + `WhitelistForm`                                                             | 白名单列表与表单（法币：机构号+账号；加密：网络+地址+memo；编辑时账号文本冻结）                                                                                                                                                 |
| `withdrawals/WithdrawalEntryPage`（+ `CustomerPicker`、`use-entry-session.ts`、`withdrawal-schema.ts`） | 出金手工录入：选客户即加锁并读实时余额（可用 / 占用 / 可提），金额超出可提金额时保存按钮不可用，保存前有确认框；被别人录入的客户灰显，可确认后「解除锁定并录入」                                                                |
| `zai/ZaiConfigPage` + `ZaiCredentialForm` | Zai 配置（Zai 管理 → Zai 配置，仅 admin / `CHANNEL_MANAGE`）：凭证列表（当前使用的在前），「添加凭证」抽屉（名称、环境选项、Token Endpoint、核心 API / 平台 API 地址、Client ID / Secret / Scope，可选「立即启用」），每行「测试」和「启用」（再确认一次）；状态框显示当前使用哪条（或环境变量、或没有）和 webhook 密钥是否设置；提示用右侧卡片。详见 `CONSOLE_CONTROLS_API_DB.md` §8H |
| `history-events/HistoryEventsPage` | 历史事件（客户 → 历史事件，时钟图标）：两行搜索区（客户组织、法人实体、External transaction ID、币种多选；起止日期；应用 / 清除全部），搜索条件**点「应用」或回车才生效**并同步到地址栏；右上角「更新 ▾」拆分按钮（更新 / 全量更新）、导出 CSV、带边框的 TZ 开关（UTC / AU）；8 列表格，点行开右侧抽屉看全部 14 项；所有提示是右侧滑入、约 3 秒淡出的卡片。从客户页余额的币种链接跳转时按账户精确筛选。通用组件：`MultiSelect`、`SplitButton`、`SideNotice` / `SideNoticeStack`；`lib/format-time.ts`。详见 `CONSOLE_CONTROLS_API_DB.md` §8G |
| `withdrawals/WithdrawalsPage` + `WithdrawalDetail` + `ResolveWithdrawalForm`                            | 出金交易列表、抽屉详情（历史、RooRooEx 调用）；`NEEDS_REVIEW` 的单据可由持有 `WITHDRAWAL_RESOLVE` 的人结案                                                                                                                      |

**样式**：`styles/prototype.css` 是设计原型 `console-prototype.html` 样式表的逐字拷贝，
**永不编辑**；组件使用原型的 class 名；额外样式一律进 `extras.css`。字体用系统字体
（不发 Google Fonts 请求）。

---

## 8. `@stp/shared`

API 与控制台共用的那一层。放在这里的理由很实际：两份定义漂移是本仓库真实发生过的故障
——控制台的 `SWIFT_ACCOUNT` 正则曾与数据库的不一致，表单接受了列会拒绝的账号。

| 模块              | 导出                                                                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `i18n/types`      | `Lang`、`Bilingual`、`b(en, zh)`、`resolve(v, lang)`                                                                                                                    |
| `status`          | `DepositStatus` / `DEPOSIT_STATUSES`、`WaitingConfirmReason` / `WAITING_CONFIRM_REASONS`（7 个）、`STATUS_LABEL`、`STATUS_CLASS`、`REASON_LABEL`                        |
| `raw`             | `ADAPTOR_RESULTS`、`ERROR_RESOLUTIONS`、`MANUAL_CHANNEL`、`CONSOLE_SOURCE`                                                                                              |
| `account-formats` | 5 种格式 + 每个字段的 label / 必填 / `keyOrder` / 归一化规则 / 正则 / 校验器 / 提示                                                                                     |
| `nav`             | `NAV_ITEMS`（10 分组 22 项，带 `inSprint`、`roles`、权限与职责文案）                                                                                                    |
| `amount`          | `AMOUNT_PATTERN`、`isValidAmount`、`isPositiveAmount`（拒绝科学计数法与千分位：`1e3` 只有当你决定按浮点解析时才无歧义，`1,000` 在不同约定下含义不同，猜错就是记错金额） |

码表与数据库字典是否一致由 `apps/api/src/common/db/dictionaries.int-spec.ts` 对**真实数据库**断言。

---

## 9. 本地开发与运维

### 9.1 前置条件

1. 老项目的 compose 已启动，容器 `balance-ops-postgres` 在跑（PG 暴露在宿主 **5433**）。
2. 全局 pnpm：`npm install -g pnpm`（Node 25+ 已不自带 corepack）。
3. **仓库根** `.env`（git 忽略）里有这些变量 —— 变量名见 `stp/.env.example`，值自己填：

```bash
STP_DB_PASSWORD=...                  # 只被 db:create 用一次
STP_DATABASE_URL=postgres://stp_user:PASSWORD@localhost:5433/stp_db?sslmode=disable
STP_DATABASE_URL_TEST=postgres://stp_user:PASSWORD@localhost:5433/stp_db_test?sslmode=disable
STP_AUTH_PEPPER=...                  # ≥32 字符，openssl rand -base64 48
STP_API_PORT=3100
STP_MATCH_ENGINE_ENABLED=true
```

### 9.2 从零到能点的顺序

```bash
cd stp
pnpm i
pnpm db:create      # 建 stp_user / stp_db / stp_db_test（需要容器里的超级用户）
pnpm db:migrate     # dbmate up，同时作用于 stp_db 与 stp_db_test
pnpm db:seed        # 开发用户 lena(OPERATOR) / mia(ADMIN)，无口令
pnpm db:types       # 重新生成 Kysely 类型（每次迁移后都要跑）
pnpm db:demo        # 样例数据 + 给 lena/mia 设开发口令（只允许对 stp_db 执行）
pnpm dev:api        # API → http://localhost:3100
pnpm dev            # 控制台 → http://localhost:5173
```

开发登录（**仅 `pnpm db:demo` 之后存在**）：用户 `lena` 或 `mia`，口令
`operator-dev-password-2026`（见 `apps/api/src/scripts/seed-demo.ts`，仅开发）。
`db:seed` 本身不建口令，它只造「能作为数据库行为人、但登不进来」的用户。

### 9.3 命令表

| 命令                                                          | 作用                                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pnpm dev`                                                    | 控制台（5173，strictPort）                                                    |
| `pnpm dev:api`                                                | 从仓库根 `.env` 取值启动 API（3100）                                          |
| `pnpm build`                                                  | 依次构建 shared → api → console                                               |
| `pnpm lint` / `pnpm format` / `pnpm typecheck`                | ESLint / Prettier / 全 workspace `tsc --noEmit`                               |
| `pnpm test`                                                   | 全 workspace 单元测试（API 的 unit project + console vitest + shared vitest） |
| `pnpm test:int`                                               | API 集成测试（需要容器 + `stp_db_test`，串行）                                |
| `pnpm db:create` / `db:migrate` / `db:status` / `db:rollback` | 建库 / 迁移 / 查看状态 / 回滚一个                                             |
| `pnpm db:seed` / `db:demo`                                    | 开发用户 / 样例数据                                                           |
| `pnpm db:types`                                               | 由活库重新生成 `types.ts`                                                     |
| `pnpm db:reset-test`                                          | 测试库清白：**逐个回滚到零**再 up + seed                                      |
| `pnpm db:psql [db]`                                           | 进 psql                                                                       |
| `pnpm db:build-baseline`                                      | 从设计包重建基线迁移（仅首次发布前）                                          |
| `pnpm api:openapi` / `pnpm api:openapi:check`                 | 从构建产物重新生成 `docs/openapi.json` / 检查它是否最新                       |

`db:reset-test` 为什么要循环回滚：`dbmate down` 只回滚**一个**迁移。第二个迁移落地后，
原先的「reset」就只是把最新那个迁移重放一遍，表和数据全留着 —— 这个命令曾经静默地什么都没重置。

### 9.4 测试策略

- **两个 Jest project**，因为两类测试成本和前置条件不同：`unit`（`*.spec.ts`，无依赖）
  与 `integration`（`*.int-spec.ts`，需要真实 PG，`--runInBand`，`maxWorkers: 1`）。
  是不是集成测试由**文件名**决定，不由目录决定，所以规则的测试可以紧挨着实现它的代码。
- **集成测试不清表**，这是刻意的：schema 本身就是仅追加的（13 张表拒绝 DELETE/TRUNCATE，
  `audit.chain_head` 回滚会破坏哈希链，少于两名活跃 Admin 时 `user_role` 行根本删不掉）。
  清表等于和被测规则对打。于是每个测试靠**身份**隔离：`uniqueId()` 生成交易号、事件号、
  请求号，断言只针对这些值而不是行数。需要干净环境时用 `pnpm db:reset-test`。
- 当前：9 个单元 spec + 17 个集成 int-spec（API），30 个测试文件（控制台），shared 有自己的 vitest。
- **宣称「做完了」之前**：`pnpm lint && pnpm typecheck && pnpm test`，
  碰到数据库就再加 `pnpm test:int`。

---

## 10. 写代码必须守住的红线

来自 `CLAUDE.md` 与代码里已固化的决定：

1. **只有 `StatusService.transition` 能改 `status`**；每次流转都写 `status_history` + 审计事件。
   流水线失败要变成一个 Waiting Confirm 原因，**不能**是被吞掉的异常。
2. **每个状态变更都在一个事务里**（`withTx`）连同它的审计事件（客户/白名单还要 `change_log`）。
   自动化动作用 SYSTEM 用户。
3. **手工录入的原始报文、入金、sender keys、状态历史、审计在同一个事务**。
   MANUAL 上重复的交易号返回 409 `DUPLICATE_TRANSACTION_ID` 且**什么都不存**。
4. **金额在 JSON 里是字符串、在代码里用 Decimal 语义**；永不浮点、永不四舍五入。
   币种/资产按录入原样保存（仅 trim）。
5. **账号归一化只由数据库定义，匹配是列相等**；白名单是客户匹配的唯一来源；`reference` 永不参与匹配。
   归一化同样必须共用数据库函数（见 §4.6 第 3 个迁移的教训）。
6. **数据库事务里不做任何第三方调用。** RooRooEx 入账用 `txn_id` 作为我们的引用；
   结果未知（超时、5xx）时**绝不盲目重发**，交给操作员。
7. **RooRooEx 代码在 `packages/rooroo-ex-client/`**，藏在 `RooRooExClient` 接口后面；接口只有 `deposit` /
   `withdraw`。账号、密码和验证器密钥由控制台页面维护、加密保存，**任何接口和日志都不返回明文**。
8. **冻结字段永不做成可编辑项**（白名单条目类型/格式、入金 sender 字段）。
9. **除登录与健康检查，每个端点都有会话守卫和 `@RequirePermission(...)`。**
10. **密钥只来自运行时环境/密钥管理器**，绝不进代码、`.env.example`、测试、日志或 prompt。
    日志与审计里的账号与地址必须遮蔽。
11. 发现设计缺失或矛盾时**停下来问**，不要自己编行为；设计决定变更要同 PR 更新设计包的
    `decisions.md`，schema 变更回到设计负责人那里。

---

## 11. 已知缺口与注意事项

**功能缺口**（按「下一步」的自然顺序）

1. **RooRooEx 真实联调** —— 客户端、入账服务和连接设置页已就位，默认 mock；尚未对 UAT 真实调用
   （需要在页面填入账号、密码和验证器密钥并启用，且服务以 `ROOROO_EX_MODE=http` 运行）。
2. Waiting Confirm 的 RooRoo 类处理动作（重试入账、人工确认）—— 目前这几类原因只能标记失败。
3. webhook 渠道适配器（BCB / CApay / Fireblocks）—— 加一个文件 + 在 `raw.module.ts` 的
   `CHANNEL_ADAPTORS` 列表加一行即可，契约见 §5.7。
4. 入站数据页与端点（原始报文、适配器错误）、入金详情端点、管理员手动触发匹配。
5. 审批队列与审批设置页；上线前需把业务动作从 `LOG_ONLY` 调回 `DUAL_APPROVAL`
   （`iam.approval_policy`，见基线迁移里的说明）。
6. 管理页（用户、角色、安全策略）、SSO、TOTP。

**文档/配置待修正**

- `stp/README.md` 与 `apps/console/src/api/README.md` 都还写着「phase 1 — interface only，
  没有 API、没有数据库」，与现状不符，应更新或删除。
- `.nvmrc` 写 22、开发机实测 26、CI 目标未定 —— `apps/api` 已经开工，**这个版本需要定下来**。
- `db/seed/dev-seed.sql` 的注释说「auth 模块还不存在所以没有口令」，实际 auth 已就位，
  口令由 `db:demo` 设置；注释可以更新。
- 手工录入页的字段集合是从规则推导的（原型里没有这个页面），仍需业务确认。
- 白名单表单的 Label 与 Currency 两个输入已在后端成为 NOT NULL，确认前端已覆盖。

**运维注意**

- 开发库与老系统共用容器与数据卷：在老项目执行 `docker compose down -v` 会**同时删掉**
  `stp_db` 与 `stp_db_test`。
- `db:demo` 会设置已知口令，脚本里硬编码了只允许对 `stp_db` 执行 —— 不要绕过这个判断。
- 已应用的迁移文件永不修改；改 schema 就是新建一个迁移文件，然后跑 `pnpm db:types`。
- 新建管理员：`pnpm user:create-admin <用户名>`（例如 `richie`）。密码在**你自己的终端**里用隐藏输入设定，两次确认，至少 6 位（暂定；`security_policy` 里的 14 目前没有任何地方在用，要调高就改脚本里的 `MIN_PASSWORD_LENGTH`），
  不出现在参数、环境变量、日志或命令历史里；它用与开发 seed 相同的方式建用户、授予 ADMIN 并写审计，再按「用户自己改密码」设定密码。
  可重复运行：用户已存在且有密码则不动。邮箱默认是占位符，可用 `--email` 指定。
- 手工录入的入金**保存后立即**匹配并上分（`DepositProcessor`，在接口返回之后后台执行），5 分钟定时任务只作兜底。
  两者受同一个开关 `STP_MATCH_ENGINE_ENABLED` 控制；测试环境关闭。
- `20261012000005` 不可逆（`down` 会直接报错）。应用到真实数据之前先备份；回滚靠恢复备份，不靠 `down`。
- 开发库里有三个演示客户（`111/11`、`WCDEMOWWII8/CREDITEDWWII8`、`WCDEMOWXGLE/CREDITEDWXGLE`）在 Integral 上不存在，历史事件同步时会报 `INVALID_ORGANIZATION`。这**不影响**其他账户（失败的只记录、继续下一个），结果卡片里会列出它们；想去掉提示就关闭这几个客户。它们的全量读取会在每次同步时重试一次。
- 「全量更新」会把每个账户的全部历史重新读一遍，量取决于历史长度；日常用普通更新。单个账户超过 100 页（10 万条）会判失败。
- 事件里的 `balance` 是经纪商视角（客户入金更负），与 `ledger_balance`（客户视角）相反，两者不要混用；有新事件时系统改为从 Integral 的余额接口刷新那个账户的余额。
- `pnpm db:reset-test` 现在是**删掉各 schema 后重新迁移**（而不是逐个回滚），所以不可逆迁移也能重置测试库；
  脚本仍只允许对 `stp_db_test` 执行。

---

## 决策记录

### 2026-10-12 · 账号只用「机构号 + 账号」，取消匹配键

**背景**：最初担心法币会有多种账号格式与报文，所以设计了 `account_scheme` 字典 + 每格式一组字段 +
由触发器拼出的 `match_key` 字符串。需求确认后：各国账号格式虽不同，但都通过同一个 Swyft 结算系统结算，
基本都是「机构号 + 账号」定位一个账号。

**决定**：

- 法币与加密继续放同一张表，但用各自的列：法币 `institution_code` + `account_number`，
  加密 `network` + `address` + `memo_tag`。白名单与入金两侧结构一致，两组列互斥由 CHECK 双向保证。
- 删除 `match_key`、`deposit_sender_key`、账号格式字典及全部匹配键函数；匹配是列相等的 SQL join。
- 归一化只在数据库：`normalise_account_part` = 去掉非字母数字再转大写；白名单与入金两侧用同一个函数
  （第 3 个迁移的教训）。原文仍保留在 `raw.raw_message`。
- 格式规则放宽并统一：机构号 3–11 位、账号 4–34 位，字母数字。**不再校验 IBAN mod-97 等各国校验位**
  —— 校验位错的账号现在会被接受并因匹配不上而进入 Waiting Confirm，而不是在录入时被拒。

**后果**：

- 适配器版本 `manual-3`：必须同时给出机构号与账号；数字类型输入被拒（避免前导零丢失）。
- `MULTIPLE_CUSTOMERS` 在当前 schema 下不会再出现（一个账号至多一条活跃条目），代码保留作防御。
- 白名单编辑时机构号/账号文本冻结；要换账号请新增条目。
- 这是 schema 层的变化，与设计包（`schema.sql` v0.7 的负责人）需要同步，否则下次从设计包重建会把旧结构带回来。
