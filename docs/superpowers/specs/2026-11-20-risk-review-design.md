# 外部风控审核（risk-review）：设计

日期：2026-11-20　状态：已批准，进入实施（第 5 版）

修订记录：第 5 版删去只用于"我们主动发送、对方回调"的设计，只保留数据库表交换（A2）；风控环节只用 `risk` 一个 schema；新增"入账完成回执"（第 7 节）。

## 1. 目标与范围

**目标：** 公司规定，收到外部资金到账信息后，必须先把解析出的交易信息和"准备执行的入账/出账指令"交给公司指定的风控方审核，风控方确认并回传结果，系统才可以真实执行出入金；执行完成后，还要把"已完成"的数据交给风控方，由风控方确认已入账。本设计在匹配和入账/出账之间加一道**强制的、默认拒绝的放行门槛**，并在完成之后提供一份回执。

**两个方向的数据交换，都在同一个数据库的 `risk` schema 里完成，风控方的数据库账号只对其中几个对象有权限：**

| 方向 | 内容 | 我们写 | 对方读 | 对方写 | 我们读 |
| --- | --- | --- | --- | --- | --- |
| 送审（事前） | 待审的指令 | `risk_review` | 视图 `v_open_review` | 表 `review_decision_inbox`（只能插入） | inbox |
| 回执（事后） | 已完成的入账/出账 | `completion_report` | 视图 `v_completion_report` | 表 `completion_ack_inbox`（只能插入） | inbox |

**批准有两条来源，任何一条都能放行，先到先得：**

- **通道 A，风控方审核。** 风控方读 `v_open_review`，把决定插入 `review_decision_inbox`，由我们的任务校验后生效。
- **通道 B，本地双人审批（maker-checker）。** 沿用现有审批机制。风控端出问题、多次或长时间不响应时，一个人发起、另一个人批准，代替风控方放行。

**本期范围**

1. 入金：匹配成功后送审；"通过"才入账；"拒绝"和"超时"转 Waiting Confirm 交运营处理。
2. 出金：手工出金单经内部审批后送审；"通过"才扣款；"拒绝"和"超时"后单子**保持 PENDING**（占用保持），由人决定：申请复审、本地审批放行（仅超时）或取消。
3. 入账/出账完成后生成回执，由风控方确认（第 7 节）。
4. 新建数据库 schema `risk` 和后端模块 `risk-review`。
5. 通道 B（新审批类型 `RISK_OVERRIDE`）。
6. 复审：被拒绝或超时后可以申请复审，是否允许由参数控制（默认允许）。
7. 风控方的专用数据库角色，和"只能碰指定对象"的权限测试。
8. 开发环境的模拟风控方（往 inbox 里插结果）。

**不在本期（不要做，也不要预留）**

- 我们主动调用风控方的接口、风控方回调我们的接口、报文签名、`RiskVendorClient`、`packages/risk-client`。对方走数据库表。以后若需要 HTTP，只需另加一个入口调用同一个 `applyDecision`。
- 风控规则本身（评分、名单）：那是风控方的事。
- 对"被风控方拒绝过的指令"做本地放行：禁止（第 9.1 节）。
- 对风控方回执确认的任何"阻断"或"回滚"：回执只是通知（第 7 节）。
- 按数据库角色拆应用权限：第二期，不在本次实施内。

**反目标：** 任何情况下，都不能因为漏发、表内记录被伪造、重复记录、进程重启、人工重试，让一笔没有有效批准的入金被入账或一笔出金被扣款。**任何单人都不能放行**：放行要么来自风控方，要么来自两个不同的人。**宁可让单子停着等人，也不放行。**

## 2. 现有代码的约束（已读过）

- **发钱的地方只有两处。** `RooRooExClient.deposit` 只在 `CreditingService.creditOne` 调用（`crediting.service.ts:203`），`withdraw` 只在 `WithdrawalSenderService.sendOne` 调用（`withdrawal-sender.service.ts:111`）。两者前面各有一个"领取"查询：入金是 `lockCreditCandidates`，出金是 `claimPending`。**门槛放在这两个领取查询里，所有发送路径（定时、立即、重试、再次发送）都经过它们。**
- **`lockCreditCandidates` 覆盖普通发送和 `allowUnknown` 再次发送。** 它只取 `status='PROCESSING'` 且已有客户的入金（`crediting.repository.ts:38`）。
- **"人工确认到账"（`applyConfirm`）不发钱。** 它记录的是 Integral 已经入过的账（`resolve.service.ts:401`），不经过领取查询，不需要门槛。出金的 `resolveReview` 同理。
- **匹配引擎会回收过期租约的 PROCESSING 入金。** `claimDeposits` 取 `status='PROCESSING' and retry_count = 0 and claimed_at` 早于 15 分钟的行重新匹配（`match-engine.repository.ts:53` 一带）。风控超时也是 15 分钟，等风控的单子正好满足这个条件，会被反复重新匹配。**必须把它排除**（第 10.3 节）。
- **`lockStuckDeposits` 不受影响。** 它只处理已经开始过入账尝试或结果未知的单子，等风控的单子 `retry_count = 0`。
- **入金状态机是硬规则。** `NEW → PROCESSING → DONE | WAITING_CONFIRM | FAILED`，`WAITING_CONFIRM → PROCESSING | FAILED`，终态由触发器 `stp.guard_final` 保护。本设计**不新增入金状态**。`WAITING_CONFIRM` 的原因目前只有 5 个（`packages/shared/src/status.ts`），本设计增加 2 个。
- **出金状态机只允许 `PENDING → PROCESSING`**（`stp.withdrawal_guard`，`20261105000020_withdrawal.sql:130`）。"取消出金单"需要放开 `PENDING → FAILED`。`FAILED` 要求 `failure_reason` 非空，`resolved_by` 非空时还要求结案备注至少 5 个字符。
- **出金占用已经覆盖等待期。** `reservedByCurrency` 把 `PENDING / PROCESSING / NEEDS_REVIEW` 的出金单计入占用（`reserved.repository.ts:16`）。`ix_withdrawal_reserving` 只是普通部分索引，不是唯一索引，一张出金单等风控不会阻止同一客户的其他出金。
- **内部审批在前。** 手工入金审批通过后才落库并 `kick`，手工出金同理（`approveEntry` 在审批人事务里写出金单）。风控请求挂在审批之后。
- **进入 PROCESSING 的入口不止一个**（第 11 节）：匹配引擎、`rematch`、`retryCredit`（通过 `crediting.runOnce` 的 `reopen`）、`applyConfirm`。
- **入金到达 DONE 的路径不止一条：** 入账确认（`CONFIRMED`）、事件查询确认（`EVENT_QUERY`，也可能由卡住扫描走到）、`applyConfirm`（人工确认）。**出金到达 DONE 的路径：** 发送器、卡住扫描（`sweepOne`）、`resolveReview`（人工结案）。回执不能依赖逐条接线（第 7 节）。
- **入金 DONE 的凭据：** `stp.deposit_match` 每次尝试一行、只追加，但**每个入金最多一行 `MATCHED`**（`ux_match_txn_matched`），触发器 `check_done_has_match` 保证 DONE 的入金有这一行。它指向 `stp.rooroo_record`（`rooroo_deposit_id` 是 RooRooEx 的编号，`source` 记录确认来源）。**回执取这一行。**
- **出金 DONE 的凭据：** `withdrawal_transaction.rooroo_transaction_id`。`ck_done_has_id` 允许它为空（人工结案，`resolved_by` 非空）。所以回执里的 RooRooEx 编号**必须可空**。
- **现有审批机制（通道 B 的基础）。** `ApprovalsService.register(handler)`：每个请求类型注册一个处理器，`apply(tx, request, actor)` 与"批准"在同一事务里运行，`afterCommit` 在提交后运行。`iam.dict_request_type` 一个类型只有**一对**权限。`ck_request_four_eyes` 保证发起人不能批准自己的请求。**`iam.approval_policy` 有 `LOG_ONLY` 模式，此模式下一个人就能直接执行**，通道 B 不能依赖它（第 9.3 节）。`ck_request_target` 每次整体删除再重建，**最新完整定义在 `20261105000020_withdrawal.sql:236-250`，末尾是 `ELSE false`**，新迁移必须以这一版为底，down 里恢复它。同事务批准的写法已有先例：`stp.withdrawal_check_insert` 用 `a.decided_txid = txid_current()`。
- **现有基础设施可沿用：** `rooroo_connection` 式的单行配置加 `audit.require_event` 触发器、`@nestjs/schedule`、`AuditService`、`StatusService`。
- **现有 schema：** `raw`、`stp`、`customer`、`iam`、`audit`。`audit` 是已有的哈希链审计日志，**本设计不往里加任何对象**，只调用它现有的 `audit.require_event` 触发器和事件日志。新增的 schema 只有 **`risk`**。
- **数据库角色：** 应用只用一个非超级用户 `stp_user`，建在 `db/create-databases.sql`（角色是集群级的，所以风控方的登录角色也建在那里，授权语句放迁移里并用 `IF EXISTS (pg_roles)` 保护，没有该角色的环境也能迁移）。

## 3. 总体流程

```
入金：匹配成功 (PROCESSING, 有客户)         出金：内部审批通过, 写出金单 (PENDING)
        └──────────── 同一事务：risk.open ────────────┘
                              │
                     risk_review = SENT（创建即对风控方可见；expires_at = 创建时间 + 15 分钟）
                              │
          风控方读 v_open_review ──审核──▶ 插入 review_decision_inbox
                              │                           │ RiskInboxJob 约每 5 秒
                              │                           ▼
                              │         applyDecision：对单 → 核对内容 → 状态转换
                              │ RiskTimeoutJob            │
                              ▼                           ▼
                           TIMEOUT        APPROVED(来源 VENDOR) / REJECTED（只写 risk schema）
                              │
              通道 B：本地双人审批 RISK_OVERRIDE（发起人 + 不同的批准人；只对 TIMEOUT 开放）
                              └── TIMEOUT → APPROVED(来源 LOCAL_APPROVAL)
                              │
        stp 侧「应用风控决定」(RiskDecisionService：定时 + 决定后立即 kick)
          APPROVED → 入金：停在 PROCESSING 的直接放行；WC/RISK_TIMEOUT 的回到 PROCESSING
                     出金：领取查询的门槛放行
          REJECTED → 入金：WAITING_CONFIRM(RISK_REJECTED)   出金：保持 PENDING
          TIMEOUT  → 入金：WAITING_CONFIRM(RISK_TIMEOUT)    出金：保持 PENDING
                              │
                     RooRooEx 入账 / 扣款 → 入金 DONE / 出金 DONE
                              │
        RiskCompletionService（定时扫描 + DONE 后 kick）→ completion_report（回执）
                              │
          风控方读 v_completion_report ──确认──▶ 插入 completion_ack_inbox
                                                    │ RiskInboxJob
                                                    ▼
                                      回执状态：CONFIRMED / DISCREPANCY（只通知，不阻断）
```

**所有决定（含通道 B）只写 `risk` schema，不直接改入金或出金的状态。** 所有因风控结果而对 `stp` 的写入，都集中在 stp 侧的"应用风控决定"这一步，用现有的 `StatusService` 走状态机。

## 4. `risk` schema 与数据模型

新迁移 `20261120000029_risk_review.sql`。`risk` 内的表和视图**不引用** `stp`、`customer`（不加跨 schema 外键，对 `stp` 只保存主体的编号）。**唯一的例外**是通道 B 的放行触发器要读 `iam` 里的审批请求（第 4.1、9.3 节），通过 `iam` 提供的一个函数完成。应用代码里的 `RiskCompletionService` 会**只读** `stp` 来组装回执（第 7 节），这是应用层的读取，不是 schema 之间的依赖。

### 4.1 `risk.risk_review`

每个审核请求一行；同一主体可以有多行（被取代的旧审核保留）。

| 列 | 说明 |
| --- | --- |
| `review_id` | uuid（uuidv7），主键 |
| `request_no` | text，**唯一**；我们生成，风控方在结果里原样带回 |
| `deposit_txn_id` | uuid，入金的 `txn_id` |
| `withdrawal_id` | uuid，出金单的 `withdrawal_id`；与上一列**恰有一个非空**（CHECK）。用两列而不用"类型 + 文本"，因为 Postgres 里 `text = uuid` 会报错 |
| 指令列 | `direction`（`CREDIT`/`DEBIT`）、`customer_id`、`ledger_provider`、`ledger_cpty_org`、`ledger_cpty_account`、`currency`、`amount numeric`、`external_transaction_id` |
| `payload` | jsonb，风控方能看到的完整内容 |
| `payload_hash` | text，第 5 节的规范化哈希 |
| `status` | `SENT` / `APPROVED` / `REJECTED` / `TIMEOUT` / `SUPERSEDED`（创建即 `SENT`，没有"待发送"） |
| `previous_review_id` | 复审时指向被复审的那条 |
| `decided_at`、`expires_at` | `expires_at = created_at + 超时时长`（取自 `risk_policy`，创建时固化） |
| `decision_source` | `VENDOR` / `LOCAL_APPROVAL`，决定时写入 |
| `vendor_ref`、`decision_reason` | 风控方的编号和原因（原文）；`LOCAL_APPROVAL` 时 `decision_reason` 是发起人填的理由 |
| `approval_request_id` | `LOCAL_APPROVAL` 时指向 `iam.approval_request`（不加跨 schema 外键） |
| `created_at`、`created_by` | |

约束：

- **同一主体同时只允许一条"活跃"审核**：两个部分唯一索引，分别在 `deposit_txn_id` 和 `withdrawal_id` 上，条件都是 `WHERE status IN ('SENT','APPROVED')`。`REJECTED`、`TIMEOUT`、`SUPERSEDED` 不占位。
- **"决定性审核"只有一个定义：该主体最新的、状态不是 `SUPERSEDED` 的审核。** 第 8、10、13 节所说的"这笔单的审核"都指它。
- **状态转换由触发器限制：** `SENT → APPROVED | REJECTED | TIMEOUT | SUPERSEDED`；`TIMEOUT → APPROVED | REJECTED | SUPERSEDED`（`APPROVED` 对应迟到的风控批准或通道 B 的本地批准；`SUPERSEDED` 对应复审或指令变化）；`APPROVED → SUPERSEDED`。`REJECTED`、`SUPERSEDED` 是终态。**指令列和 `payload_hash` 创建后不可修改。**
- **`APPROVED` 的完整性（CHECK）：** `decided_at` 非空，且 `(decision_source = 'VENDOR' AND vendor_ref IS NOT NULL) OR (decision_source = 'LOCAL_APPROVAL' AND approval_request_id IS NOT NULL AND decision_reason 非空)`。`REJECTED` 的 `decision_source` 只能是 `VENDOR`（通道 B 不能拒绝，拒绝用"标记失败 / 取消"）。
- **通道 B 的放行触发器（硬约束，不依赖应用代码）：** 当一行被置为 `APPROVED` 且 `decision_source = 'LOCAL_APPROVAL'` 时，必须同时满足：
  1. 原状态是 `TIMEOUT`；
  2. 存在一个类型为 `RISK_OVERRIDE`、状态为 `APPROVED`、**`decided_txid = txid_current()`**（即在本事务里批准）的审批请求，其 `proposed_data` 里的 `review_id` 和 `payload_hash` 与本行一致（写法同 `withdrawal_check_insert`，**但不带它的 `approval_required()` 条件**，所以审批策略被配成 `LOG_ONLY` 也绕不过去）；
  3. 同一主体不存在**指令列相同、状态为 `REJECTED`** 的审核。

### 4.2 `risk.review_decision_inbox`

风控方的送审结果。**这张表同时是入站证据，没有单独的消息日志表。**

| 列 | 谁写 | 说明 |
| --- | --- | --- |
| `request_no`、`decision`（`APPROVED`/`REJECTED`）、`reason`、`vendor_ref`、`payload_hash`（回传）、`vendor_event_id` | 风控方 | 风控方的角色只有这几列的**列级** `INSERT` 权限 |
| `inbox_id`（identity）、`received_at`（默认 `now()`） | 数据库 | 风控方写不了，所以不能伪造接收时间 |
| `review_id`、`processing_state`（`PENDING`/`DONE`）、`result`、`processed_at` | 我们 | 处理后写回 |

- 唯一约束 `(request_no, vendor_event_id)`：重复插入由数据库直接拒绝。
- **风控方写入的列创建后不可修改**（触发器只允许更新我们写的那几列）；风控方没有 `UPDATE` 和 `DELETE` 权限。
- `result` 取值：`APPLIED` / `UNKNOWN_REQUEST` / `MISMATCH` / `CONFLICT` / `IGNORED_TERMINAL` / `IGNORED_AFTER_LOCAL` / `CHANNEL_DISABLED`。

### 4.3 `risk.risk_policy`

单行"控制参数"，放数据库而不是环境变量，因为这些参数会放宽或收紧控制，改动必须留审计。**带 `audit.require_event` 的 deferred 触发器**，和其他配置表一致。

| 列 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 风控方通道开关。**`false` 时 `v_open_review` 和 `v_completion_report` 不返回任何行，inbox 的新行记为 `CHANNEL_DISABLED` 不生效；审核照常创建并照常超时（fail-closed，不放行）。** 没有"关闭风控即放行"的开关 |
| `timeout_minutes_deposit`、`timeout_minutes_withdrawal` | 15、15 | 超过这个时间没有决定就置 `TIMEOUT` |
| `re_review_enabled` | `true` | 是否允许对被拒绝或超时的单子申请复审（开/关，不设次数上限） |
| `override_min_timeouts` | 1 | 通道 B 的开放条件：同一指令已超时的次数不少于这个值 |
| `completion_ack_overdue_minutes` | 60 | 回执发出后超过这个时间风控方还没确认，标记为"确认超期"（只提示） |

修改需要 `RISK_MANAGE`，只记审计，不要求双人。

### 4.4 `risk.completion_report` 与 `risk.completion_ack_inbox`

见第 7 节。

### 4.5 风控方能碰什么

对方的数据库登录角色（建在 `db/create-databases.sql`，如 `risk_vendor`，密码由调用方传入）只拿下面这几个对象的权限，**对 `risk` 里的其他所有表和对 `raw`、`stp`、`customer`、`iam`、`audit` 都没有任何权限**：

| 对象 | 权限 |
| --- | --- |
| 视图 `risk.v_open_review`（`security_barrier`） | `SELECT`。只含 `status = 'SENT'` 且未超时的行，列：`request_no`、`direction`、`payload`、`payload_hash`、`created_at`、`expires_at`、复审时的 `resubmission_of`。视图由属主创建，用属主权限去读 `risk_review`，所以对方不需要 `risk_review` 的权限 |
| 表 `risk.review_decision_inbox` | 列级 `INSERT`（只有第 4.2 节里"风控方写"的列） |
| 视图 `risk.v_inbox_result` | `SELECT`，对方看自己插入的行的处理结果 |
| 视图 `risk.v_completion_report`（`security_barrier`） | `SELECT`，第 7 节 |
| 表 `risk.completion_ack_inbox` | 列级 `INSERT` |
| 视图 `risk.v_completion_ack_result` | `SELECT` |

- 对方角色对 `risk` 有 `USAGE`（否则视图用不了），但在 `risk` 里**只做逐对象授权，绝不使用 `GRANT ... ON ALL TABLES IN SCHEMA risk`**，也不给它配 `ALTER DEFAULT PRIVILEGES`，以后新增的表默认碰不到。
- `REVOKE ALL ON DATABASE ... FROM PUBLIC` 再只对该角色 `GRANT CONNECT`；对 `public` schema 撤销 `CREATE`；`risk` 里的函数一律 `REVOKE EXECUTE ... FROM PUBLIC`（含 `ALTER DEFAULT PRIVILEGES IN SCHEMA risk REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`）。
- 该角色设 `statement_timeout`、`idle_in_transaction_session_timeout` 和 `CONNECTION LIMIT`。
- **运维侧（不在迁移里）：** `pg_hba.conf` 只开 `hostssl`、要求客户端证书、限定来源 IP。
- **权限测试（一定要有）：** 用 `has_table_privilege` / `has_column_privilege('risk_vendor', …)` 枚举 `risk` 里所有对象，和一份"允许清单"逐项比对：凡不在清单里而该角色有权限的就失败，清单里的权限少了也失败。这样以后有人误加授权，测试会失败。因为角色是集群级的，`create-databases.sql` 建好之后，测试库也能看到它，测试不需要它的密码，也不需要真的用它登录。
- **如实说明的前提：** 这不是"不走网络"，对方仍要通过 Postgres 协议连进来；省下的是对方的接口开发和我们的回调、签名代码。代价是第三方拿到一个数据库账号，鉴权是"账号加 TLS"，抗抵赖性比逐条签名弱。**无法消除的残余风险：**任何能登录这个库的账号都能读 `pg_catalog`，看到所有表名、列名和触发器函数的源码；同库方案接受这一点。以后要连目录也隐藏，退路是另建一个只含这几张表的独立交换库，本期不做。
- **对接要求：** 对方轮询 `v_open_review` 的间隔必须远小于 15 分钟（建议 1 到 2 分钟）。

### 4.6 字典

`risk.dict_risk_status`、`risk.dict_decision_source`、`risk.dict_inbox_result`，沿用现有字典表的写法。

## 5. 送审内容与 `payload_hash`

**送审内容（`payload`，入金）：** `request_no`、我们的 `txn_id`、渠道和 rail、`provider_txn_id`、付款方信息（解析出的账号字段）、币种、金额、链上哈希或银行流水号、到账时间；准备执行的指令：目标客户（客户号、`ledger_provider / cptyOrg / cptyAccount`）、方向、币种、金额。出金：出金单号、客户和 ledger、币种、金额、备注、`external_transaction_id`、录入人和审批人的编号。**复审时增加 `resubmission_of`（上一条的 `request_no`）和申请理由。** 付款方信息哪些字段可以给风控方看，对方协议和合规要求定下来之前，第一期先放"渠道已解析出的账号字段"，字段清单是独立配置，改它不改代码结构（待你提供，见第 15 节）。

**`payload_hash` 精确定义，避免批准被无故作废：**

1. 只对"指令字段"取哈希，字段固定为（版本 `v = 1`）：`v`、`direction`、`subjectType`、`subjectId`、`externalTransactionId`、`currency`、`amount`、`customerId`、`ledgerProvider`、`ledgerCptyOrg`、`ledgerCptyAccount`。
2. **`amount` 一律用去掉末尾零的十进制字符串**（用现有 `trimDecimal`/`normalizeDecimal`），**绝不经过浮点数**。
3. **不含**：时间戳、备注、`request_no`、`resubmission_of`、付款方展示信息、录入人。
4. 规范化：键按字典序排序、无空白、UTF-8 的 JSON；对其字节取 SHA-256，输出小写十六进制。
5. 版本号写入哈希内容；以后改字段列表就升 `v`。

**放行门槛不在 SQL 里算哈希。** 门槛直接比较 `risk_review` 的**指令列**与入金/出金单当前的对应列（第 10 节）。`payload_hash` 用在两处：要求风控方在结果里回传，证明"审核的就是这份内容"；通道 B 的发起和批准两个时点，证明"批准的还是当初申请的那份指令"。

## 6. 开审核、校验与超时

### 6.1 开审核：`RiskReviewService.open(tx, subject, options)`

在调用方的事务里执行：匹配引擎写完匹配结果、出金 `approveEntry` 写完出金单的同一个事务。要么匹配和审核记录一起提交，要么都不提交。**`open()` 自己负责三条规则，所有调用方（匹配引擎、`rematch`、`retryCredit`、自愈步骤、出金 `approveEntry`、复审）都直接继承：**

1. 若该主体已有**指令列相同**的审核（不论状态），**不自动再开**。同一指令一旦被 `REJECTED` 或 `TIMEOUT`，只有操作员显式的"申请复审"（向 `open()` 传 `resubmit` 标志，且 `risk_policy.re_review_enabled` 为真）才能再送审。
2. 若已有的审核**指令列不同**，旧的（`SENT`、`APPROVED`、`TIMEOUT` 都算）全部置 `SUPERSEDED`，再新开一条。
3. 每次新开之前先取代旧的（`REJECTED` 的保留原状，它不占活跃位），保证"同一主体只有一条活跃审核"的唯一索引不会被撞上。复审时旧的 `TIMEOUT` 置 `SUPERSEDED`，新行的 `previous_review_id` 指向它。

### 6.2 `RiskInboxJob` 与 `applyDecision`

`RiskInboxJob`（约 5 秒）用 `FOR UPDATE SKIP LOCKED` 读取两张 inbox 里 `processing_state = 'PENDING'` 的行。送审结果交给 `applyDecision`，回执确认交给第 7 节的 `applyAck`。`applyDecision` 的步骤：

1. `risk_policy.enabled` 为假 → 记 `CHANNEL_DISABLED`，不生效。
2. 用 `request_no` 精确匹配并**锁住** `risk_review` 行；查无此单 → `UNKNOWN_REQUEST`。
3. **核对内容：** 风控方回传的 `payload_hash` 必须与该行一致；不一致 → `MISMATCH`，**不生效**，审核保持原状（最终超时）。
4. **应用决定：**
   - `SENT` → `APPROVED` / `REJECTED`，写 `decided_at`、`decision_source = VENDOR`、`vendor_ref`、原因。
   - **审核已由通道 B 本地批准（`decision_source = LOCAL_APPROVAL`）：之后到的风控方结果，不论通过还是拒绝，一律不再接收**，记 `IGNORED_AFTER_LOCAL`，不改审核、不撤销批准、不告警，按本地结果执行。
   - 审核已由风控方决定，又收到相反的风控方结果 → **不覆盖**，记 `CONFLICT`，告警。
   - `TIMEOUT` → 视为迟到的决定（第 13 节）。
   - `SUPERSEDED` 或主体已是终态 → `IGNORED_TERMINAL`。
   - 若写入时仍撞上"同一主体只有一条活跃审核"的唯一索引，**捕获这个唯一冲突**，记 `CONFLICT`，**不要抛出去**，否则这一行会永远处理失败。
5. 把 `result`、`review_id`、`processed_at` 写回 inbox 行；提交后立即 `kick` stp 侧的"应用风控决定"。

### 6.3 `RiskTimeoutJob`

约每分钟一次，把 `expires_at` 已到、仍为 `SENT` 的审核置 `TIMEOUT`（只写 `risk`）。超时从创建时算起，所以一条对方始终没读到的审核同样会超时，不会永远挂着。

## 7. 入账完成回执（第二个方向的数据交换）

**要求：** 入账（上分）在 RooRooEx 完成之后，要把"已完成"的数据交给风控方，由风控方确认已入账。这份数据放在 `risk` 里，和风控方同步。

**我对"确认"的理解，请检查：回执是通知，不是门槛。** 入账完成时钱已经动了，单子已是终态；风控方的确认不会阻断任何东西，也不会回滚任何东西。风控方回"不一致"，只会在我们这里产生一个告警和控制台上的标记，由人去查。**风控方长期不确认，同样只标记"确认超期"，不影响单子。**

**范围：** 你说的是入账，表按方向无关来设计（和 `risk_review` 一样用两个 uuid 列），**出账完成同样生成回执**（我的决定，成本很小，见第 15 节）。

### 7.1 `risk.completion_report`

每个已完成的入金/出金一行，只追加（确认状态那几列除外）。

| 列 | 说明 |
| --- | --- |
| `report_id` | uuid，主键 |
| `review_id` | uuid，指向当时放行的审核（`risk` 内的外键） |
| `request_no` | text，唯一；**与审核的 `request_no` 相同**，风控方用同一个编号把"送审"和"回执"对上 |
| `deposit_txn_id` / `withdrawal_id` | 恰有一个非空，各自唯一（一个主体最多一份回执） |
| `direction`、`customer_id`、`ledger_provider`、`ledger_cpty_org`、`ledger_cpty_account`、`currency`、`amount`、`external_transaction_id` | 实际执行的指令，从 stp 读出的最终值 |
| `rooroo_transaction_id` | RooRooEx 的编号，**可空**（出金人工结案可能没有） |
| `confirm_source` | 怎么确认的：入金取 `rooroo_record.source`；出金取"出账应答 / 事件查询 / 人工结案"，随编号一起给风控方 |
| `completed_at` | 单子到达 DONE 的时间 |
| `report_payload`、`report_hash` | 发给风控方的内容和它的规范化哈希（规则同第 5 节：金额用去零十进制字符串，键排序，SHA-256） |
| `ack_state` | `PENDING` / `CONFIRMED` / `DISCREPANCY` |
| `acked_at`、`ack_note`、`created_at` | |

**入金的 RooRooEx 编号取哪一行：** `stp.deposit_match` 里这个入金唯一的 `MATCHED` 行（`ux_match_txn_matched`），经 `rooroo_record_id` 取 `stp.rooroo_record.rooroo_deposit_id` 和 `source`。不取别的尝试行，所以不会拿到旧编号。**出金：** 取 `withdrawal_transaction.rooroo_transaction_id`（可空）。

### 7.2 怎么生成：自愈扫描，不逐条接线

入金和出金到达 DONE 的路径有好几条（第 2 节），逐条在每条路径里插入回执，漏掉任何一条就会少一份回执。所以由 `RiskCompletionService` 定时扫描：

- 入金：`status = 'DONE'` 且存在 `APPROVED` 的审核、且还没有回执的行；出金同理（`withdrawal_transaction.status = 'DONE'`）。
- 用"每个主体唯一一份回执"的唯一索引保证幂等，重复扫描不会重复生成。
- 扫描每 30 秒一次，不在每条完成路径上接线 `kick`：那样会让 `stp` 和 `withdrawals` 反过来依赖风控模块（出现模块循环），而扫描本身已经覆盖所有完成路径，延迟最多约 30 秒（实施时的决定）。
- **没有风控审核的 DONE 单（风控上线之前就完成的）不生成回执。**
- **金额已经动了、但单子停在 WAITING_CONFIRM（例如入账已被 Integral 接受但还没拿到编号）的入金，不生成回执，等运营确认到 DONE 之后才生成。** 这是我的决定：未确认的事不报告完成。

### 7.3 风控方怎么读和怎么确认

- 视图 **`risk.v_completion_report`**（`security_barrier`，`risk_policy.enabled` 为假时不返回行）：返回 `ack_state = 'PENDING'` 的回执，列：`request_no`、`direction`、`currency`、`amount`、`external_transaction_id`、`rooroo_transaction_id`、`confirm_source`、`completed_at`、`report_hash`、`report_payload`。
- 风控方把确认插入 **`risk.completion_ack_inbox`**（列级 `INSERT`）：`request_no`、`ack`（`CONFIRMED` / `DISCREPANCY`）、`reason`、`report_hash`（回传）、`vendor_event_id`。我们写的列：`inbox_id`、`received_at`、`report_id`、`processing_state`、`result`（`APPLIED` / `UNKNOWN_REQUEST` / `MISMATCH` / `IGNORED_ALREADY_ACKED` / `CHANNEL_DISABLED`）、`processed_at`。唯一约束 `(request_no, vendor_event_id)`。
- 视图 `risk.v_completion_ack_result`：对方看自己插入的行的处理结果。
- `applyAck`：按 `request_no` 找回执，核对回传的 `report_hash`（不一致 → `MISMATCH`，不生效）；`ack_state` 从 `PENDING` 变成 `CONFIRMED` 或 `DISCREPANCY`，写 `acked_at`、`ack_note`；**已经确认过的回执再收到相反的确认 → `IGNORED_ALREADY_ACKED`，不覆盖**。`DISCREPANCY` 写一条告警和审计事件，控制台上标红。
- **确认超期：** `ack_state = 'PENDING'` 且 `created_at + completion_ack_overdue_minutes` 已过，查询时算出"确认超期"，控制台提示，不改状态。

## 8. stp 侧：应用风控决定

新增 `stp/risk-decision.service.ts`，由定时任务（间隔约 1 分钟）和每次决定之后的 `kick` 调用。**这是唯一一处因风控结果而写 `stp` 的代码。** 它同时是自愈机制。

- **确保有审核：** 对每个"`PROCESSING` 且已有客户、**没有任何指令一致的审核（不论状态）**"的入金，调用 `open` 补开一条；出金同理（`PENDING` 且没有任何指令一致审核的）。这样漏开、迁移前就在途的单子都会自动纳入，不需要一次性回填脚本，也不需要"豁免"。**"不论状态"是关键：** 指令一致的审核若已是 `REJECTED` 或 `TIMEOUT`，自动步骤**不得**再开新的，否则被拒的单子会被自动重新送审，等于绕过风控。重新送审只能由操作员显式的"申请复审"发起。
- **应用决定**（依据"决定性审核"，定义见第 4.1 节）：
  - 入金 `PROCESSING`，决定性审核为 `REJECTED` → `StatusService.transition(PROCESSING → WAITING_CONFIRM, reason RISK_REJECTED)`，备注带风控方的原因；为 `TIMEOUT` → `RISK_TIMEOUT`。
  - 入金 `WAITING_CONFIRM / RISK_TIMEOUT`，决定性审核已变为 `APPROVED`（迟到的风控批准，或通道 B 的本地批准），且指令列与入金当前一致 → `WAITING_CONFIRM → PROCESSING`，备注写明批准来源，随后 `kick` 入账。**通道 B 因此不需要任何新的 stp 侧逻辑。**
  - 入金 `PROCESSING`，决定性审核为 `APPROVED` → 只 `kick` 入账。
  - **出金：不改出金状态。** `REJECTED` / `TIMEOUT` 的出金单保持 `PENDING`；`APPROVED`（任一来源）→ `kick` 出账，领取查询的门槛放行。出金的后续动作都由人发起（第 11 节）。
- **幂等：** 按"主体当前状态 + 决定性审核的状态"判断，其余什么都不做。转换之后主体已不满足条件，再跑一次什么都不会发生，不需要在 `risk` 里写"已应用"标记。
- 每次状态转换都写审计事件（`RISK_DECISION_APPLIED`），actor 为系统用户。

## 9. 通道 B：本地双人审批（`RISK_OVERRIDE`）与放行规则

**9.1 开放条件（缺一不可，发起时检查，批准时再检查一次）：**

1. 决定性审核是 `TIMEOUT`（即已经无响应满 15 分钟）；
2. 该指令已超时的次数不少于 `risk_policy.override_min_timeouts`（默认 1）；
3. **同一主体没有指令相同、被风控方 `REJECTED` 过的审核（一律禁止，已决定）。** 没有这一条，会出现"拒绝 → 复审 → 超时 → 本地批准"的绕过；
4. 入金仍在 `WAITING_CONFIRM / RISK_TIMEOUT`，或出金仍是 `PENDING`，指令列没有变。

**9.2 流程：**

1. 发起人（持 `RISK_OVERRIDE_REQUEST`）在超时的入金/出金详情页点"本地审批放行"，填理由（必填），创建一个类型为 `RISK_OVERRIDE` 的审批请求。`proposed_data` 存 `review_id`、`payload_hash`、主体类型和编号、理由。**主体放在 `proposed_data` 里**，因为 `iam.approval_request` 没有出金单编号这一列。
2. 另一个人（持 `RISK_OVERRIDE_APPROVE`，且不是发起人）批准。处理器 `apply(tx, request, actor)` 在**批准人的事务里**重新核对：审核仍是 `TIMEOUT`、`payload_hash` 一致、主体仍处于预期状态、开放条件仍成立（发起和批准之间可能隔了很久）；通过后调用 `RiskReviewService.decideLocal(tx, ...)` 把审核置 `APPROVED`，`decision_source = LOCAL_APPROVAL`。
3. `afterCommit` 触发 `kick`，由第 8 节把入金带回 `PROCESSING` 或让出金的门槛放行。

**9.3 强制双人，不依赖审批策略：** `RISK_OVERRIDE` 的处理代码里**只有"提交审批请求"这一个分支**，不读 `iam.approval_policy`，没有"直接执行"的分支；数据库的放行触发器（第 4.1 节）再保证没有"本事务里批准的 `RISK_OVERRIDE` 请求"就写不进 `LOCAL_APPROVAL`。即使有人把这个类型的策略配成 `LOG_ONLY`，也不能一个人放行。

**9.4 先到先得：** 风控方先决定的，之后本地发起的请求在批准时重新核对会失败（审核已不是 `TIMEOUT`）；本地先批准的，之后到的风控方结果记 `IGNORED_AFTER_LOCAL`，**不再接收、不撤销**，按本地结果执行。

**9.5 迁移要做的事：** 向 `iam.dict_request_type` 增加 `RISK_OVERRIDE` 和它的一对权限（`RISK_OVERRIDE_REQUEST`、`RISK_OVERRIDE_APPROVE`）；重建 `ck_request_target`，以 `20261105000020_withdrawal.sql:236-250` 为底，增加 `WHEN 'RISK_OVERRIDE' THEN num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND before_data IS NULL AND proposed_data ?& ARRAY['review_id','payload_hash','subject','reason']`；down 迁移恢复原版；`iam` 里提供一个函数供放行触发器读审批请求。**默认只把批准权限授予 ADMIN，不授予 OPERATOR**（我的决定）。

## 10. 放行门槛

### 10.1 入金

`lockCreditCandidates` 的 `where` 增加（`crediting.repository.ts`）：

```sql
and exists (
  select 1 from risk.risk_review r
  where r.deposit_txn_id = d.txn_id
    and r.status = 'APPROVED'
    and r.direction = 'CREDIT'
    and r.customer_id = d.customer_id
    and r.currency = d.currency
    and r.amount = d.amount
    and r.external_transaction_id = d.provider_txn_id
    and (r.ledger_provider, r.ledger_cpty_org, r.ledger_cpty_account)
        is not distinct from
        (c.ledger_provider, c.ledger_cpty_org, c.ledger_cpty_account))
```

批准是对"这一条指令"的授权，不是对"一次尝试"的授权：入金因 Integral 拒绝而重试、或操作员选择"再次发送"（相同的外部交易号）时，指令没变，原批准仍然有效，**不需要重新审核**。客户被重新匹配、金额被修改、ledger 被改，列对不上，门槛自然挡住，并走重新开审核。**批准来自哪个通道，门槛不区分。**

### 10.2 出金

`claimPending` 的 `where` 同样增加对应的 `exists`（`direction = 'DEBIT'`，比较出金单的客户、ledger、币种、金额、`external_transaction_id`）。

### 10.3 排除"等风控"的单子被匹配引擎回收

`claimDeposits` 的 `where` 在 PROCESSING 分支增加：

```sql
and not exists (
  select 1 from risk.risk_review r
  where r.deposit_txn_id = txn_id
    and r.status <> 'SUPERSEDED')
```

**排除的是"只要还有未被取代的审核"，不只是 `SENT` 和 `APPROVED`。** 否则风控方已回传 `REJECTED`、单子却还停在 PROCESSING（应用步骤尚未运行）的那段时间里，它满足 `retry_count = 0` 且租约早已过期，会被匹配引擎回收并重新匹配，重新匹配又会开出新审核，**拒绝就被丢掉了，单子自动回去重新送审**。

## 11. 重新进入 PROCESSING 的路径，以及拒绝、超时之后的操作

**入金，每个会让它回到"PROCESSING、有客户"的入口，都要调用 `open`（规则在第 6.1 节）：**

| 入口 | 位置 | 处理 |
| --- | --- | --- |
| 匹配引擎首次匹配 | `match-engine.service.ts`（匹配成功、状态保持 PROCESSING 处） | 同事务 `open` |
| `rematch` | `resolve.service.ts:87` | 同事务 `open`；指令变了则旧审核 `SUPERSEDED` |
| `retryCredit`（Integral 拒绝后重试） | `crediting.service.ts` 的 `runOnce`，`reopen` 分支，`WAITING_CONFIRM → PROCESSING` 之后、`lockCreditCandidates` 之前 | 同事务 `open`：指令没变则沿用原批准直接放行；指令变了则新开审核，单子停在 PROCESSING 等风控 |
| `applyConfirm`（确认 Integral 已入账） | `resolve.service.ts:401` | **不需要**：不发钱，只记录；单子直接到 `DONE` |
| `editDeposit` | `resolve.service.ts:486` | 只在 `WAITING_CONFIRM` 下改金额；旧审核因指令列不再相等而失效，下一次进入 PROCESSING 时新开 |
| 申请复审 | 下 | 下 |

**停在风控原因上的入金可用的操作：**

| 原因 | 允许 | 不允许 |
| --- | --- | --- |
| `RISK_REJECTED` | **申请复审**（`re_review_enabled` 为真时）；标记失败（`markFailed`，填理由） | `rematch`、`retryCredit` |
| `RISK_TIMEOUT` | **申请复审**；**本地审批放行**（通道 B，满足第 9.1 节条件时）；标记失败 | `rematch`、`retryCredit` |

- **`rematch` 和 `retryCredit` 在两个 `RISK_*` 原因下一律拒绝**（`resolve.service` 里对应入口，包括现有的 `requireRooRooFailure`，要加这个检查）。否则操作员可以把被拒的入金改配给另一个客户去换一次批准，变成绕过风控。
- **申请复审**（持 `RISK_MANAGE`，理由必填）：**只对同一条指令**，不允许改客户或金额。动作：`WAITING_CONFIRM → PROCESSING`，旧的 `TIMEOUT` 审核置 `SUPERSEDED`（`REJECTED` 保留原状作为证据），`open(..., resubmit)` 新开一条，`previous_review_id` 指向旧的，内容带 `resubmission_of`。旧的 `TIMEOUT` 审核置 `SUPERSEDED` 是必须的：否则旧审核迟到的"通过"会把它改成 `APPROVED`，与新开的活跃审核一起违反唯一索引。
- `re_review_enabled` 为假时，两个 `RISK_*` 原因下只剩"标记失败"（`RISK_TIMEOUT` 下仍有本地审批放行）。

**出金：** 拒绝和超时后**保持 `PENDING`**（占用保持），这样复审、迟到批准和本地批准才有地方落脚。可用的操作：

- **申请复审**：`re_review_enabled` 为真时，新开一条审核；
- **本地审批放行**：仅 `TIMEOUT`，满足第 9.1 节条件；
- **取消出金单**：`PENDING → FAILED`（迁移里放开这一条转换，`failure_reason` 写取消原因，按现有约束填 `resolved_by` 和结案备注），占用随之释放。权限沿用 `WITHDRAWAL_RESOLVE`（我的决定）。

出金单长期停在 `PENDING` 会一直占用客户的可提金额，和现有的 `NEEDS_REVIEW` 一样靠人处理，所以列表要能按"等待风控 / 风控拒绝 / 风控超时"筛选。

## 12. 内部审批与出金占用

- **顺序：** 内部 maker-checker 审批在先，风控在后。入金：`MANUAL_ENTRY` 审批通过 → 落库 NEW → 匹配 → 匹配成功时开风控审核。出金：`WITHDRAWAL_ENTRY` 审批通过 → `approveEntry` 写出金单（PENDING）并在同一事务开风控审核。
- **出金占用：** 单子保持 `PENDING`，`reservedByCurrency` 已经把 `PENDING` 计入占用，取消（`FAILED`）后自动释放。**不要为此新增表或字段。**
- **迁移改动：** 在 `stp.withdrawal_guard` 里放开 `PENDING → FAILED`（只允许在 `failure_reason` 非空时），并同步状态历史的写入。

## 13. 超时、迟到与异常

- **超时：** 第 6.3 节。超时时长取自 `risk_policy`，目前入金和出金都是 15 分钟。
- **迟到的决定：** `TIMEOUT` 的审核收到风控方的 `APPROVED` 时：若入金仍处于 `WAITING_CONFIRM / RISK_TIMEOUT` 且指令列没有变（出金则仍是 `PENDING`），则审核置 `APPROVED`，由第 8 节带回 `PROCESSING` 或放行出金；若入金已被标记失败、出金已取消，则只记录（`IGNORED_TERMINAL`）。收到 `REJECTED` 同理，审核置 `REJECTED`，入金保持原状，不改写其原因，详情页显示"迟到拒绝"。已被复审取代（`SUPERSEDED`）的旧审核，迟到的结果只记录。
- **表内记录伪造、重复：** 风控方只有列级插入权限，写不进 `received_at` 和 `result`；`(request_no, vendor_event_id)` 唯一；`payload_hash` / `report_hash` 不符的不生效。
- **风控方不读、读得太慢：** 审核超时，单子停着，不放行；超时后可走通道 B。
- **`risk_policy.enabled = false`：** 风控方什么都看不到，审核照常超时，没有放行。
- **模拟风控方的安全：** `STP_RISK_MODE = mock | live`。`mock` 下由一个**只在开发环境启用的任务**读取 `v_open_review`，按 `STP_RISK_MOCK_SCENARIO`（通过、拒绝、不回、内容不符）往 inbox 插入结果，回执同理（确认、不一致、不回）。**它只写 inbox，从不直接改 `risk_review`**，所以真实的 `applyDecision` 照常被用到。**生产环境启动时必须拒绝 `mock`**（用现有配置里区分环境的方式，实现时确认），否则一次误配置就会让所有入金自动通过。

## 14. 配置、权限、控制台

**环境变量（`.env.example` 只写名字，不写值）：** `STP_RISK_MODE`、`STP_RISK_JOBS_ENABLED`（定时任务开关，默认同 `STP_MATCH_ENGINE_ENABLED` 的行为：测试里关闭）、`STP_RISK_MOCK_SCENARIO`。超时时长、复审开关、通道 B 条件、回执超期都在 `risk_policy`。

**权限：**

- `RISK_VIEW`：看审核状态、回执和 inbox。
- `RISK_MANAGE`：申请复审、修改 `risk_policy`。
- `RISK_OVERRIDE_REQUEST` / `RISK_OVERRIDE_APPROVE`：通道 B 的发起和批准（`RISK_OVERRIDE` 请求类型的那一对权限）。
- **没有任何一个权限能让一个人单独放行。**

**控制台（最小）：**

- 入金/出金详情增加"风控审核"区块：状态、`request_no`、决定来源（风控方 / 本地审批和请求号）、决定时间、`vendor_ref`、原因、复审链、**回执状态（待确认 / 已确认 / 不一致 / 确认超期）**。
- Waiting Confirm 的原因显示 `RISK_REJECTED` / `RISK_TIMEOUT`；按第 11 节的表显示"申请复审""本地审批放行"等按钮。
- 入金、出金列表增加"等待风控 / 风控拒绝 / 风控超时 / 回执不一致"的筛选。
- 审批队列里 `RISK_OVERRIDE` 请求显示被审核的单子、金额、客户、超时次数、发起人的理由。
- 其余页面本期不做。

**`WAITING_CONFIRM` 原因的改动：** `packages/shared/src/status.ts` 的 `WaitingConfirmReason`、`WAITING_CONFIRM_REASONS`、`REASON_LABEL`，以及 `stp.dict_wc_reason` 增加 `RISK_REJECTED`（风控拒绝）、`RISK_TIMEOUT`（风控超时）。

## 15. 实施顺序、已确定与待提供

**实施顺序**

1. 迁移：`risk` schema 全部对象，`iam` 请求类型和权限，`ck_request_target`（以 `20261105000020` 为底重建），`withdrawal_guard`，`dict_wc_reason`；`create-databases.sql` 建 `risk_vendor` 角色。
2. 共享：`status.ts` 的两个原因。
3. `open()`、两个放行门槛、匹配引擎回收排除。
4. `RiskInboxJob` 与 `applyDecision`。
5. `RiskTimeoutJob`。
6. stp 侧应用风控决定。
7. 回执：`RiskCompletionService`、`applyAck`。
8. 通道 B（`RISK_OVERRIDE` 处理器）。
9. 复审与取消出金单。
10. 控制台。

**测试从简**（保持现有的"只测要紧的"约定）：必测的是放行门槛本身（没有批准就领取不到）、通道 B 的触发器、匹配引擎回收排除、权限允许清单，以及迁移在开发库上 up/down 各跑一遍。控制台给手工测试步骤，不写测试。

**已确定（来自你 2026-11-20 的回答）**

- 超时 15 分钟；允许复审，由参数控制（默认开）；两条通道（风控方 + 本地双人审批）。
- 只走数据库表交换，同一个数据库，**只用 `risk` 一个 schema**，对方只拿 `risk` 里逐个授权的几个对象的权限。
- 被风控方拒绝过的指令，一律禁止本地放行。
- 本地批准之后才收到的风控方结果，不再接收，按本地结果执行。
- 入账完成后要发回执给风控方，由风控方确认；相关表放在 `risk`。

**我替你定的点（请检查）**

- 回执是通知，不是门槛：风控方的确认或不一致都不改单子的状态；长期不确认只标记"确认超期"（60 分钟，可配）。
- 出账完成同样生成回执（你只提了入账）。
- 停在 WAITING_CONFIRM（入账已被 Integral 接受但还没拿到编号）的入金，确认到 DONE 之后才生成回执。
- 没有风控审核的 DONE 单（风控上线前就完成的）不生成回执。
- 所有决定只写 `risk`，由 stp 侧"应用风控决定"改变入金状态。
- 出金被拒绝或超时后保持 `PENDING`，不自动失败。
- 不新增入金状态；风控状态只放在 `risk_review`。
- 超时默认不放行，从创建时算起。
- 批准是对"指令"的授权，不是对"尝试"的授权；批准没有额外有效期。
- 复审只对同一指令，`rematch` 在 `RISK_*` 下一律禁止。
- 通道 B 只对 `TIMEOUT` 开放；强制双人，触发器不依赖审批策略；批准权限默认只给 ADMIN。
- `risk_policy` 的修改只记审计，不要求双人。
- `risk` 的表和视图不引用 `stp`；回执由应用代码只读 `stp` 组装。
- 生产环境禁用 mock。

**实施时对本文的调整（已实现，记录在这里供评审）：**

- 回执扫描每 30 秒一次，没有逐路径 `kick`（第 7.2 节）。
- 控制台不把风控信息塞进入金/出金的响应，而是详情页另读 `GET /api/v1/risk/subjects/{deposit|withdrawal}/{id}`；列表只加 `riskState` 筛选。
- 给没有完整 RooRooEx ledger 的客户，匹配时不开审核（审核的 ledger 列不能为空），入账门槛对这类入金放行，由入账自己的"客户没有 RooRooEx 账户"拒绝逻辑处理；这种入金不会发出任何请求。
- 通道 B 的审批请求，把 `transaction_id`、`customer`、`amount`、`timed_out_times` 也放进 `proposed_data` 供审批人阅读，不参与校验。
- 风控方的数据库角色 `risk_vendor` 默认以 NOLOGIN 创建，设置 `STP_RISK_VENDOR_PASSWORD` 才可登录；授权由 `risk.grant_vendor_access(role)` 完成，可用 `pnpm db:risk-grants` 重复执行。
- "风控审核设置"页放在 Administration 下，只对 admin 角色可见（operator 在接口层仍持有 `RISK_VIEW` / `RISK_MANAGE`）。
- Access policy 页的 `RISK_OVERRIDE` 一行是通道 B 的开关：默认"始终可用"，可关闭（存为 `iam.approval_policy` 的 `LOG_ONLY`，不表示单人放行）；关闭后申请和批准都被拒绝（`OVERRIDE_NOT_ALLOWED`）。开启时仍强制双人。

**仍待你提供（不影响第一期开工）：** 发给风控方的字段清单（付款方信息哪些能发出去，涉及个人信息和合规）；回执里除上面这些之外，风控方还要什么字段。
