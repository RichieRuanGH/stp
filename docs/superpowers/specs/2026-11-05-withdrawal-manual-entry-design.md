# 出金手工录入与 Transaction 导航分组：设计

日期：2026-11-05　状态：待评审

## 1. 目标与范围

**目标：** 运营在控制台手工录入一笔出金（下分）需求，系统调用 RooRooEx（Integral）的 `withdrawAmount` 从客户账户扣款，并把结果记在出金单上。录入前先实时刷新该客户在 RooRooEx 的余额，供运营参考。

**本期范围**

1. 导航：新增分组 **Transactions / 交易**，把现有 Deposit 下的页面和出金页面放进去（第 3 节）。
2. 出金手工录入页：样式和交互参照入金手工录入页（第 4 节）。录入前先实时刷新余额；可提金额要扣除该客户未完成的出金；同一客户同一时刻只允许一个人在录入（第 4.1、6.2 节）。
3. 后端：独立的 `withdrawals` 模块和独立的数据表，不与入金共用文件和表（第 5、6 节）。
4. 审批：出金单有自己的审批类型，沿用现有审批机制（第 7 节）。
5. 出金交易列表与详情，以及对 `NEEDS_REVIEW` 出金单的人工结案（确认已扣款或确认未扣款）。结案是占用的释放条件，所以在本期（第 6.6 节）。
6. 强制解锁：任何被卡住的录入锁都能由人手动解除（第 4.1、6.1 节）。

**不在本期（不要做，也不要预留）**

- 出金的外部流程：钱怎么真正打到客户的银行账户或链上地址。出金单不记录收款去向，只有备注字段。
- 对"需人工确认"的出金单的**重试**：不提供，永远不重发同一笔；结案之后如需再出，另录一笔新的。
- 出金审核队列页（审批队列页已经承担审批）、兑换、对账、报表。
- 付款方回查与 Monoova：已决定不做，文档里不要再提。

**反目标：** 任何情况下都不能因为重试、双击或进程重启，对同一笔出金向 RooRooEx 发出第二次扣款。宁可留给人工，也不盲目重发。

## 2. 现有代码的约束（已读过）

- `RooRooExClient.withdraw(request, hooks)` 已存在并有测试，返回 `CONFIRMED / APPLIED_UNCONFIRMED / REJECTED / UNKNOWN / NOT_SENT` 五种结果，和入金上分用的 `deposit` 同一套（`packages/rooroo-ex-client/src/client.ts`）。每次调用要带 TOTP，同一 30 秒不会重用，所以一次扣款最多可能等约 30 秒。
- 入金上分的做法是样板：`CreditingService` 在数据库事务之外调用，先占用（计数加一并提交），再在 `beforeSend` 钩子里提交"即将发送"，调用后写调用日志，再按结果落状态（`apps/api/src/modules/stp/crediting.service.ts`）。
- `stp.rooroo_call_log` 的 `txn_id` 外键指向 `stp.deposit_transaction`，`stp.rooroo_record` 要求 `amount > 0` 并通过 `call_id` 绑定入金调用。**出金不能复用这两张表。**
- `stp.ledger_balance` 的约束 `ck_ledger_balance_record` 规定：`source = 'REFRESH'` 当且仅当 `source_record_id` 为空；`WITHDRAWAL` 这个来源值是上一次迁移为本功能预留的，但目前会被要求带一个 `rooroo_record`。
- 现有余额刷新 `LedgerBalanceService.refreshAll()` 是对所有客户组织各调一次 `accountBalances(provider, cptyOrg)`。出金只需要刷新一个客户所在的组织，不应触发全量刷新。
- 手工录入审批：`iam.dict_request_type` 中 `MANUAL_ENTRY` 对应权限 `DEPOSIT_MANUAL_ENTRY` / `DEPOSIT_APPROVE`，一个请求类型只有一对权限，审批处理器也是一个类型注册一个（`ApprovalsService.register`）。原迁移的说明和 `manual-entry.service.ts` 的注释曾设想出金复用 `MANUAL_ENTRY`，用 `proposed_data.kind` 区分。本设计改为另建类型（第 5.5 节第 2 条说明理由）。
- 入金录入使用 `Idempotency-Key` 请求头，重复请求返回第一次的结果。出金沿用同样约定。
- 外部交易号规则：`EXTERNAL_TRANSACTION_ID`（1 到 64 位字母、数字、下划线、点、连字符），来自 `@stp/rooroo-ex-client`。入金页有"生成 ID"按钮，调用 `getNewExternalTxId`。

## 3. 导航

新建分组 `txn`（"Transactions" / "交易"），取代现有的 `dep` 和 `wd` 两个分组，内容如下，**路由路径保持不变**（避免破坏书签和已有测试），只有分组变化：

| 页面             | 路由                  | 说明                                                                |
| ---------------- | --------------------- | ------------------------------------------------------------------- |
| 入金手工录入     | `/deposits/manual`    | 原 Deposit 分组                                                     |
| 入金交易         | `/deposits`           | 原 Deposit 分组                                                     |
| 待确认           | `/deposits/waiting`   | 原 Deposit 分组                                                     |
| **出金手工录入** | `/withdrawals/manual` | 新页面（第 4 节）                                                   |
| 出金交易         | `/withdrawals`        | 从占位页改为真实的列表与详情页，含 `NEEDS_REVIEW` 结案（第 6.6 节） |

- 原 `wd-queue`（出金审核，占位页）：**我的取舍**——从导航删除。审批已由审批队列页承担，保留占位页会误导。如果你想保留，改回即可。
- 分组内排序：入金手工录入、入金交易、待确认、出金手工录入、出金交易。
- `packages/shared/src/nav.ts` 是导航的唯一来源，`nav.test.ts` 里写死了分组与页面数量，要同步更新。路由表由导航清单生成，新增真实页面要在 `router.tsx` 的 `PAGES` 里登记。

## 4. 出金手工录入页

参照 `apps/console/src/pages/manual/ManualEntryPage.tsx`（样式、`FormField`、`PageHead`、`ApprovalField`、`RequestSentNotice`、双语文案 `COPY`、保存后清空表单的 `emptyForm` 写法、"连接中断可放心再保存"的提示）。**代码放在新目录 `pages/withdrawals/`，不修改入金页。**

字段与行为：

1. **客户**（必填）：从客户列表选择，只列状态为 ACTIVE 且已有完整 RooRooEx 账户（provider、organisation、account 三项齐全）的客户。正在被别人录入出金的客户在列表里灰显，旁注"{姓名} 正在录入"，不可选（第 4.1 节）。
2. **选定客户即开始一次"录入会话"**：页面向服务端申请该客户的录入锁，并实时从 RooRooEx 刷新余额（第 6.1 节）。成功后显示该客户每个币种的四个数字：
   - RooRooEx 可用余额；
   - 未完成出金占用（第 6.5 节）；
   - **可提金额 = RooRooEx 可用余额 − 未完成出金占用**；
   - 刷新时间。

   失败的几种情形：
   - 申请锁被拒（有人正在录入）：提示"该客户正在由 {姓名} 录入出金，请稍后再试"，不进入表单。
   - **刷新失败（RooRooEx 不可达等）：不创建会话、不加锁，显示错误和"重试"按钮，不能录入。** 拿不到余额就一律不允许提交，这是你的决定；代价是 RooRooEx 不可达时无法录入出金。
   - 表单里的"重新刷新"按钮可手动再取一次。

3. **币种**（必填）：从该客户刚刷新出的币种中选择。
4. **金额**（必填）：普通小数字符串，规则同入金页的 `AMOUNT_PATTERN`，必须大于 0。若大于所选币种的**可提金额**，行内显示错误"超过可提金额 {可提金额}（RooRooEx 可用 {a}，未完成出金占用 {b}，刷新于 …）"，**保存按钮不可用，不允许提交**。该币种不在刷新结果里，视为可提金额为 0。服务端做同样的检查（第 6.2 节），页面的检查只是提前告知。
5. **外部交易号**（必填）：规则与入金页相同，含"EventID / Random"来源选择和"生成 ID"按钮。
6. **备注**（可选）：为什么要出这笔，最长 1000 字。
7. **理由**：仅当出金手工录入需要审批时出现（`ApprovalField`），给审批人看。
8. 提交前的确认步骤：入金页没有。出金是扣客户的钱，我的取舍是加一步：点击保存后弹出确认框，写明"将从 {客户} 扣除 {金额} {币种}"，确认后才提交。
9. 提交后的结果提示：
   - 已保存：显示出金单状态（处理中等），并链接到出金交易页。
   - 需要审批：显示"请求已提交"（`RequestSentNotice`）。
   - 交易号重复：显示"该交易号已录入过，本次未保存任何内容"。
   - 连接中断：显示"无法确认是否已保存，可以放心再保存一次"（同一个 `Idempotency-Key` 不会重复记录）。

页面访问权限：operator、admin。

### 4.1 录入锁的页面表现

- 页面持有锁期间显示"你正在为 {客户} 录入，锁将于 {时间} 到期"。
- 页面每 30 秒向服务端续约一次；离开页面、切换客户、保存成功、点取消时主动释放（离开页面用 `fetch` 的 `keepalive`，尽力而为，真正的兜底是锁自己到期）。
- 锁丢失（到期、被管理员清除）后，保存按钮不可用，提示"录入已超时，请重新选择客户"。表单内容保留，重新选择同一客户后可以继续填写。
- 客户选择器打开时，以及打开期间每 10 秒，读取"被别人锁定的客户"列表（第 6.1 节）刷新灰显状态。
- 同一个人在另一个浏览器窗口录入同一客户也算"别人"，同样被挡住，提示"该客户已在另一个窗口录入"。
- **解除锁定并接管**：选择器里被锁定的客户旁有"解除锁定并录入"按钮。点击后弹出确认框，写明"{姓名} 于 {时间} 开始录入，最近一次续约在 {N 秒} 前。解除后对方正在填写的内容将无法保存，并由你开始录入该客户"。确认后，**解除对方的锁和给你自己的页面加锁是一个原子操作**，不是先解锁、再让你重新选：中间没有空档，不会被第三个人抢走。成功后你的页面直接进入该客户的录入表单，并显示刷新后的余额。被解除的一方在下一次续约或保存时收到"录入已被 {姓名} 接管，请重新选择客户"。

## 5. 数据表

全部在 `stp` schema，沿用现有约定：`dict_*` 字典表代替 enum；业务实体用应用生成的 UUIDv7；日志类表用 `bigint GENERATED ALWAYS AS IDENTITY`；金额 `numeric(38,18)`，在 JSON 和 TypeScript 里始终是字符串；时间用 `timestamptz`。一个迁移文件，带 `migrate:down`。

### 5.1 `stp.dict_withdrawal_status`

出金单状态字典（`code`、`name`、`description`、`sort_order`）。

| code           | 含义                                                                         |
| -------------- | ---------------------------------------------------------------------------- |
| `PENDING`      | 已录入（已通过审批，如果需要），还没发给 RooRooEx                            |
| `PROCESSING`   | 正在向 RooRooEx 发送，已占用                                                 |
| `DONE`         | RooRooEx 已确认扣款                                                          |
| `FAILED`       | RooRooEx 明确拒绝，或没有发出；**没有扣款**                                  |
| `NEEDS_REVIEW` | 结果不明或已扣款但无法确认；**不会自动重发**，**继续占用资金**，直到人工结案 |

状态机：`PENDING → PROCESSING → DONE | FAILED | NEEDS_REVIEW`；`NEEDS_REVIEW → DONE | FAILED`，只能通过人工结案（第 6.6 节）。`DONE`、`FAILED` 是终态；触发器拒绝对终态的任何改动，也拒绝 `NEEDS_REVIEW` 变成除 `DONE`、`FAILED` 以外的状态，写法参照入金的 `stp.guard_final`。

### 5.2 `stp.withdrawal_transaction`

用途：一笔出金需求的当前状态与全部关键事实，是列表与详情页的来源。

| 列                                                                              | 说明                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `withdrawal_id uuid` PK                                                         | UUIDv7                                                                                                                                                                                                      |
| `external_transaction_id text`                                                  | 发给 RooRooEx 的外部交易号。唯一，**不区分大小写**（对 `lower(...)` 建唯一索引）。同时在应用层检查不与 `stp.deposit_transaction` 里已用的交易号相同，因为 RooRooEx 把入金和出金的交易号视为同一类一次性号码 |
| `idempotency_key text`                                                          | 唯一。双击或网络重试返回第一次的结果                                                                                                                                                                        |
| `customer_id uuid`                                                              | 外键 `customer.customer`                                                                                                                                                                                    |
| `ledger_provider / ledger_cpty_org / ledger_cpty_account`                       | 扣款时使用的 RooRooEx 账户，**录入时从客户复制并固定**，三项必须齐全                                                                                                                                        |
| `currency text`、`amount numeric(38,18)`                                        | 币种与扣款金额，`amount > 0`                                                                                                                                                                                |
| `note text`                                                                     | 运营备注（可空）                                                                                                                                                                                            |
| `status text`                                                                   | 外键 `dict_withdrawal_status`                                                                                                                                                                               |
| `failure_reason text`                                                           | `FAILED` 或 `NEEDS_REVIEW` 时必填，写给运营看的原因；其他状态必须为空                                                                                                                                       |
| `attempt_count smallint`                                                        | 占用次数；本期至多为 1                                                                                                                                                                                      |
| `rooroo_available numeric`、`reserved_amount numeric`、`checked_at timestamptz` | 录入时服务端检查用的三个数：RooRooEx 可用余额、当时的未完成出金占用、检查时间。**均非空**：拿不到余额就不会有出金单。由服务端写入，不接受请求体传入。作为证据                                               |
| `rooroo_transaction_id text`                                                    | RooRooEx 确认后返回的它自己的交易号。自动 `DONE` 时必填；人工结案为 `DONE` 时可空（由结案人备注）                                                                                                           |
| `resolved_by uuid`、`resolved_at timestamptz`、`resolution_note text`           | 人工结案的人、时间、说明。仅 `NEEDS_REVIEW` 结案后有值，且三项同有同无；`resolved_by` 必须是真人。说明必填，至少 5 个字符                                                                                   |
| `balance_after / available_after numeric`                                       | 扣款后 RooRooEx 返回的余额，可空                                                                                                                                                                            |
| `request_body jsonb`                                                            | 录入请求的原样内容（证据），写入后不可改                                                                                                                                                                    |
| `entered_by uuid`、`approval_request_id uuid`、`approved_by uuid`               | 录入人必须是真人（不是 SYSTEM 用户）；走审批时审批人不能是录入人；不需要审批时后两者为空。写法参照 `deposit_match` 上的 `ck_match_manual`                                                                   |
| `created_at`、`updated_at`                                                      | `updated_at` 用 `stp.touch_row()` 维护                                                                                                                                                                      |

约束：`ck_failure_reason` 保证 `failure_reason` 与状态一致；`request_body` 用触发器冻结；若出金手工录入需要审批（`iam.approval_required('WITHDRAWAL_ENTRY')`），则插入时必须存在本事务内批准的同类请求，写法参照迁移 `20261015000016_manual_entry_approval.sql` 中对 `MANUAL_ENTRY` 的守卫。

### 5.3 `stp.withdrawal_status_history`

用途：每一次状态变化一行，只追加（`stp.forbid_change()` 触发器），详情页的时间线和审计都用它。列：`history_id`、`withdrawal_id`、`from_status`（首行为空）、`to_status`、`changed_by`（用户 ID，自动动作用 SYSTEM 用户）、`reason`、`changed_at`。

### 5.4 `stp.withdrawal_rooroo_call`

用途：每一次向 RooRooEx 发出的扣款调用的完整记录，用于对账和事后查证。只追加。入金的同类表不能复用（第 2 节）。

列：`call_id`、`withdrawal_id`、`attempt_no`（`(withdrawal_id, attempt_no)` 唯一）、`endpoint`、`request_body jsonb`（**不含密码和 OTP**，客户端已去除）、`response_body jsonb`（无响应时为空）、`http_status`、`result`（引用现有 `stp.dict_call_result`：SUCCESS / RETRYABLE / FATAL）、`error_message`（`result = 'SUCCESS'` 当且仅当它为空）、`called_at`、`duration_ms`。

**不单独建"RooRooEx 记录"表。** 入金有 `rooroo_record` 是因为要把 RooRooEx 的记录与入金单配对；出金没有配对步骤，确认信息（RooRooEx 交易号、扣款后余额）直接放在 `withdrawal_transaction`，原始响应留在 `withdrawal_rooroo_call`。

### 5.5 `stp.withdrawal_entry_lock`

用途：保证同一个客户同一时刻只有一个人在录入出金，避免两个人各自看到同样的可提金额、各提一笔而合起来超额。一个客户最多一行。

| 列                                      | 说明                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `customer_id uuid` PK                   | 外键 `customer.customer`，主键保证一个客户一把锁                                               |
| `session_token uuid`                    | 录入会话令牌，由服务端生成，只有持有人知道。同一个人的另一个窗口拿不到同一个令牌，所以也算别人 |
| `held_by uuid`                          | 持有人的用户 ID，用于告诉别人"{姓名} 正在录入"                                                 |
| `acquired_at`、`renewed_at timestamptz` | 获得时间、最近续约时间                                                                         |
| `expires_at timestamptz`                | 租约到期时间 = 最近续约 + 2 分钟（页面每 30 秒续约）                                           |
| `hard_expires_at timestamptz`           | 绝对到期 = 获得时间 + 10 分钟，续约也不能超过。防止一个忘记关闭的页面无限期占着客户            |

逻辑：

- **申请**：`INSERT ... ON CONFLICT (customer_id) DO UPDATE ... WHERE`（现有行的 `expires_at` 或 `hard_expires_at` 已过期）。更新行数为 0 说明锁被别人持有，返回 409。已过期的行直接被覆盖，所以不需要清理任务。
- **续约、释放**：都要求 `session_token` 匹配；续约把 `expires_at` 设为 `least(now() + 2 分钟, hard_expires_at)`。
- **提交**：见第 6.2 节，在提交事务内 `SELECT ... FOR UPDATE` 该行，确认令牌匹配且未过期，写入出金单后在同一事务内删除该行。
- **接管（`takeOver`）**：一条语句把现有行的 `session_token`、`held_by`、`acquired_at`、`renewed_at`、`expires_at`、`hard_expires_at` 全部换成接管人的新值（`INSERT ... ON CONFLICT DO UPDATE`，不带"已过期"条件），并返回被换掉的旧持有人，用于审计和提示。原持有人的会话在下次续约或提交时发现令牌不匹配，得到 409 `ENTRY_LOCK_LOST`（响应里带接管人姓名）。因为是一条语句，没有"锁不存在"的空档。
- **仅解除**（`DELETE`）：直接删除该客户的锁行，不要求令牌，效果同上但不产生新持有人。
- 接管和解除**都会审计**（谁、对谁的锁、哪个客户、旧锁已持有多久），因为它们绕过了互斥。
- 其余获得、续约、释放属于临时数据，不审计、不保留历史，只写应用日志。
- 解锁只影响录入互斥，**不影响占用**：占用来自出金单和待批准请求（第 6.5 节），不来自锁。因此解锁不会让人超额提款。

### 5.6 对现有对象的小改动（同一个迁移）

1. `stp.ledger_balance`：把约束 `ck_ledger_balance_record` 改为 `(source = 'DEPOSIT') = (source_record_id IS NOT NULL)`，让 `WITHDRAWAL` 来源的余额不必带入金记录。这是我的取舍：出金确认后，用 RooRooEx 响应里的余额写入 `ledger_balance`（`source = 'WITHDRAWAL'`），迁移 `down` 要把约束改回去，并先删除 `WITHDRAWAL` 行。
2. `iam.dict_request_type`：另建而不复用 `MANUAL_ENTRY`，理由是出金与入金的权限、审批人和策略模式应能分别设置，出金风险更高。新增请求类型 `WITHDRAWAL_ENTRY`，权限为新增的 `WITHDRAWAL_ENTRY`（录入，同时可强制解锁）、`WITHDRAWAL_APPROVE`（批准）与 `WITHDRAWAL_RESOLVE`（对 `NEEDS_REVIEW` 结案），前两个授予与入金同样的角色（以现有入金权限的角色分配为准），`WITHDRAWAL_RESOLVE` 授予与 `WITHDRAWAL_APPROVE` 相同的角色。同时把 `MANUAL_ENTRY` 的说明改为"手工录入入金"，删去"withdrawals when they exist"。`iam.approval_policy` 为它插入一行，初始模式 `LOG_ONLY`（与入金一致，管理员在访问策略页切换）。
3. `iam.approval_request` 的内容检查约束加入 `WITHDRAWAL_ENTRY` 一支：`proposed_data` 必须含 `event_id`、`payload`，其余关联列全空（与 `MANUAL_ENTRY` 一支同形，只是不要求 `kind`）。
4. 审计事件类型新增出金相关事件（录入、发送给 RooRooEx、完成、失败、转人工），命名与入金同类事件对应。

## 6. 后端

新目录 `apps/api/src/modules/withdrawals/`，在 `app.module.ts` 登记。入金模块不改，只引用其已导出的公共能力（`ApprovalsService`、审计、`withTx`、RooRooEx 客户端令牌、`upsertLedgerBalance`）。

### 6.1 接口

| 接口                                                     | 作用                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/withdrawals/entry-sessions`                | 请求体 `{ customerId, takeOver?: boolean }`。开始录入会话：① 校验客户可出金；② 申请该客户的录入锁，被别人持有且 `takeOver` 不为真时返回 **409 `CUSTOMER_LOCKED`**（带持有人姓名、开始时间、最近续约时间）；`takeOver: true` 时原子地把锁换成当前会话（见第 5.5 节），并写审计；③ 实时从 RooRooEx 刷新余额；④ 计算未完成出金占用。成功 201，返回 `sessionToken`、`expiresAt`、`hardExpiresAt`，以及各币种的 `roorooAvailable`、`roorooBalance`、`reserved`、`withdrawable`、`asOf`。**刷新失败返回 503 `BALANCE_UNAVAILABLE`，并释放刚拿到的锁。** 需要 `WITHDRAWAL_ENTRY` |
| `POST /api/v1/withdrawals/entry-sessions/:token/renew`   | 续约，只延长租约，不调用 RooRooEx。令牌无效或已过期返回 409 `ENTRY_LOCK_LOST`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/v1/withdrawals/entry-sessions/:token/refresh` | 续约并重新刷新余额，返回同上的各币种数字。刷新失败返回 503 `BALANCE_UNAVAILABLE`，但**不释放**锁（会话仍有效，只是这次没刷新成功）                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DELETE /api/v1/withdrawals/entry-sessions/:token`       | 释放锁。令牌不存在也返回成功（幂等）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `DELETE /api/v1/withdrawals/entry-locks/:customerId`     | 只解除、不接管（供脚本和运维使用，控制台页面不放这个按钮）：解除该客户当前的录入锁，无论谁持有。需要 `WITHDRAWAL_ENTRY`。没有锁时返回成功（幂等）。写审计事件。响应不返回令牌                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /api/v1/withdrawals/entry-locks`                    | 当前被**别人**持有的锁：`customerId`、持有人姓名、开始时间。选择器据此灰显客户                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /api/v1/withdrawals/manual`                        | 手工录入。头 `Idempotency-Key` 与 `X-Entry-Session`（会话令牌）。无需审批：201，返回出金单；需要审批：202，返回请求 ID。重复请求返回第一次的结果。需要 `WITHDRAWAL_ENTRY`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/v1/withdrawals/:id/resolve`                   | 对 `NEEDS_REVIEW` 出金单结案（第 6.6 节）。请求体 `{ outcome: 'DEBITED' \| 'NOT_DEBITED', note }`。需要 `WITHDRAWAL_RESOLVE`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/v1/withdrawals`                                | 列表，分页，可按状态、客户、日期筛选。所有角色可看                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/v1/withdrawals/:id`                            | 详情，含状态历史与调用摘要（不含请求体原文里的敏感内容）。所有角色可看                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

请求体 `ManualWithdrawalDto`：`customerId`（UUID）、`transactionId`（`EXTERNAL_TRANSACTION_ID`）、`currency`、`amount`（字符串，最长 60）、`note`（可选，最长 1000）、`reason`（可选，最长 1000，仅给审批人，不进入存档的请求体）。可用余额不由请求体传入，由服务端自己刷新取得。与入金 DTO 同样的原则：DTO 只检查"是不是一个合法请求"，业务规则（金额大于 0、客户是否可出金）由服务层判断。

### 6.2 录入（`WithdrawalService.enter`）

1. 校验客户：状态 ACTIVE 且三项账户信息齐全，否则 422 并说明原因。
2. 校验会话：`X-Entry-Session` 令牌必须是这个客户的有效锁（匹配且未过期），否则 409 `ENTRY_LOCK_LOST`。
3. **先读未完成出金占用，再刷新 RooRooEx 余额**（顺序不能反，原因见第 6.5 节）。刷新失败返回 503 `BALANCE_UNAVAILABLE`，**不写出金单、不提交审批**，锁保持，运营可重试。
4. **可提金额检查**：`可提金额 = RooRooEx 可用余额 − 未完成出金占用`（同客户、同币种；刷新结果里没有该币种视为可用 0）。金额大于可提金额返回 422 `INSUFFICIENT_AVAILABLE_BALANCE`，响应里带三个数字和刷新时间，**不写出金单、不提交审批**，锁保持。等于可提金额可以通过。不信任页面传来的任何余额。
5. 检查外部交易号：先在出金表里查（大小写不敏感），再在入金表里查；任一已存在返回 409 `DUPLICATE_TRANSACTION_ID`（出金表里已有且 `Idempotency-Key` 相同则视为重复请求，返回第一次的结果）。
6. 若 `approvals.isRequired('WITHDRAWAL_ENTRY')`：要求 `reason`，提交审批请求（`proposed_data` 含 `event_id`、`payload`、第 3、4 步得到的三个数字），返回 202，**此时不写出金单**。批准时不重新做余额检查（批准可能在几小时后），发送时由 RooRooEx 最终决定，不够就是 `FAILED`。批准时在审批人的事务内写入（写法参照 `ManualEntryService.approveEntry`），录入人记为发起人，批准提交后触发处理。
7. 否则写入出金单（`PENDING`）、第一条状态历史、审计事件，提交后触发处理（不等待，写法参照 `DepositProcessor.kick`）。
8. 第 6 步或第 7 步的数据库事务内，先 `SELECT ... FOR UPDATE` 该客户的锁行并再次确认令牌有效，**写入的同一事务里删除锁行**。这样下一个获得锁的人一定能看到这笔新出金单（或审批请求）的占用。事务失败则锁保持不变。

### 6.3 发送（`WithdrawalProcessor` / `WithdrawalSendingService`）

在数据库事务之外进行，**照搬 `CreditingService` 的步骤**：

1. **占用**：把 `PENDING` 条件更新为 `PROCESSING`，`attempt_count` 加一并提交。更新行数为 0 说明别人已占用，直接退出。
2. 调用 `client.withdraw({ ledger, currency, amount, notes, ticket, externalTransactionId }, { beforeSend })`。`beforeSend` 内提交审计事件 "即将发送"。`ticket` 用客户端已有的 `integralTicket(withdrawalId)`。
3. 每次调用都写 `withdrawal_rooroo_call`。
4. 按结果落状态：

| 结果                  | 状态           | 原因文字                                                                                                                                           |
| --------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONFIRMED`           | `DONE`         | 记录 `rooroo_transaction_id`、`balance_after`、`available_after`；用响应里的余额写 `ledger_balance`（`source = 'WITHDRAWAL'`，`as_of` 取响应时间） |
| `REJECTED`            | `FAILED`       | RooRooEx 拒绝的原因；写明"未扣款"                                                                                                                  |
| `NOT_SENT`            | `FAILED`       | 未发出的原因；写明"未扣款"                                                                                                                         |
| `APPLIED_UNCONFIRMED` | `NEEDS_REVIEW` | 写明"RooRooEx 已接受但没有返回交易号，可能已扣款，请到 Integral 核实，核实后在出金交易页结案"                                                      |
| `UNKNOWN`             | `NEEDS_REVIEW` | 写明"结果未知，可能已扣款，请到 Integral 核实后在出金交易页结案，不要重新录入同一笔"                                                               |

5. **定时兜底任务**（与入金的上分任务同类，每 5 分钟）：
   - 找出 `PENDING` 且超过一分钟没被处理的单据（进程在提交与触发之间退出），交给处理器。这是安全的，因为 `PENDING` 一定没有发过。
   - 找出 `PROCESSING` 且超过租期（15 分钟，与入金一致）的单据，转为 `NEEDS_REVIEW`，原因写明"已开始发送但没有结果，请核实后再处理"。**绝不重发。**

### 6.4 刷新（`WithdrawalBalanceService`）

读取客户的 provider / organisation / account，调用 `client.accountBalances(provider, cptyOrg)`，过滤出该客户的 account，调用 `storeRefreshedBalances` 写入。同一客户同时多次刷新合并成一次请求（参照 `LedgerBalanceService` 的 `running` 做法，按客户 ID 分别合并）。有录入锁之后同一客户同时只会有一个会话，合并主要防止页面"重新刷新"被连点。

### 6.5 未完成出金占用

`占用(客户, 币种) = Σ amount`，求和范围：

1. `withdrawal_transaction` 中该客户、该币种、状态为 `PENDING`、`PROCESSING`、`NEEDS_REVIEW` 的出金单。你说的"processing 或 waiting confirm"，对应这里的 `PROCESSING`（含还没发出的 `PENDING`）和 `NEEDS_REVIEW`（出金这边相当于入金的"待确认"）。**`NEEDS_REVIEW` 一直占用，直到人工结案**（第 6.6 节）。
2. **已确认计入：** 该客户、该币种、状态为 `PENDING` 的 `WITHDRAWAL_ENTRY` 审批请求（已提交、还没批准的）。理由：开启审批后，请求在批准前不是出金单，如果不算进去，第二个人在锁释放后看到的可提金额还是旧的，两笔合起来会超额。请求被批准后变成出金单（算入第 1 项），被驳回则释放占用。读 `proposed_data` 里的客户 ID、币种、金额。

说明：

- `NEEDS_REVIEW` 的单据可能其实已经在 RooRooEx 扣了款（结果不明），那时 RooRooEx 的可用余额已经减过一次，这里再减一次是**偏保守**，只会少放行，不会多放行。可提金额因此可能暂时偏小，结案之后恢复：结案为"已扣款"时占用解除、RooRooEx 余额已反映；结案为"未扣款"时占用解除、余额不变。
- 先读占用、再刷新余额，是为了让误差也落在保守一侧：如果某笔单据恰好在两次读取之间完成，占用里仍算着它、RooRooEx 余额已经减过，等于多扣一次，偏小；反过来的顺序则可能偏大，造成超额放行。
- `DONE` 和 `FAILED` 不计入：`DONE` 已反映在 RooRooEx 余额里，`FAILED` 没有扣款。
- 占用的查询走 `(customer_id, currency)` 上、只含这三个状态的部分索引。

### 6.6 人工结案（`WithdrawalService.resolve`）

对象：状态为 `NEEDS_REVIEW` 的出金单。运营先到 Integral 核实这笔扣款是否真的发生（用外部交易号 `external_transaction_id` 或 ticket 查），再在出金交易详情页结案：

| 结案选择                    | 结果状态 | 含义                                                                                    |
| --------------------------- | -------- | --------------------------------------------------------------------------------------- |
| `DEBITED`（确认已扣款）     | `DONE`   | Integral 已扣款。占用解除                                                               |
| `NOT_DEBITED`（确认未扣款） | `FAILED` | Integral 没有扣款。占用解除，**这笔不会重发**；需要再出就另录一笔新的（新的外部交易号） |

- 说明必填（至少 5 个字符），比如写明在 Integral 里看到的交易号和时间。可选地填 RooRooEx 交易号，写入 `rooroo_transaction_id`。
- 在一个事务内条件更新（`WHERE status = 'NEEDS_REVIEW'`，更新行数为 0 返回 409 `ALREADY_RESOLVED`，防止两个人同时结案），写 `resolved_by / resolved_at / resolution_note`、一条状态历史、一个审计事件。
- 结案不调用 RooRooEx，不改 `ledger_balance`；下一次录入会话的实时刷新会取到最新余额。
- 结案**不走审批**，这是我的取舍：它不动钱，只记录核实结果；有审计可追溯。结案人不要求与录入人不同。

## 7. 审批

沿用现有机制，请求类型为 `WITHDRAWAL_ENTRY`（第 5.6 节）。初始策略 `LOG_ONLY`：只记录，不需要第二个人批准。**这意味着有 `WITHDRAWAL_ENTRY` 权限的人录入后会立刻扣客户的钱。** 建议上线前在访问策略页把它切到需要审批；这个默认值是我的取舍，与入金保持一致，你可以在评审时决定是否改成默认需要审批。

审批队列页要能显示出金类请求：请求摘要列出客户、币种、金额、备注，批准时调用出金服务的批准入口。具体改动由实施者核对审批页现有的 `kind` 展示逻辑。

## 8. 前端文件

- `packages/shared/src/withdrawal.ts`：状态码、双语名称与样式类，在 `index.ts` 导出。
- `apps/console/src/api/withdrawals.ts`：接口调用，同 `api/deposits.ts` 的写法。
- `apps/console/src/pages/withdrawals/`：`WithdrawalEntryPage.tsx`、`withdrawal-schema.ts`、`to-withdrawal-input.ts`，以及 `WithdrawalsPage.tsx`、`WithdrawalDetail.tsx`（列表与详情；详情里 `NEEDS_REVIEW` 的单据有"结案"操作）和 `ResolveWithdrawalForm.tsx`。
- `apps/console/src/app/router.tsx`：登记 `wd-manual`、`wd-tx` 两个页面。
- `apps/console/src/api/types.ts`：出金相关类型。

## 9. 测试

按"保持测试轻量"的要求：写好测试，把运行命令给出，**不替你运行**，前端给手工测试步骤。

- 单元：金额与交易号校验；结果到状态的映射（五种结果）；`ManualWithdrawalDto`。
- 集成（需要测试库）：录入成功并 `DONE`；`REJECTED` 落 `FAILED` 且不改余额；`UNKNOWN` 落 `NEEDS_REVIEW` 且重复触发不再调用客户端；同一 `Idempotency-Key` 重复提交只产生一笔；交易号与入金重复被拒；需要审批时批准前不写出金单；终态不可改；`PROCESSING` 超租期转 `NEEDS_REVIEW`。用 `mock-client` 作为 RooRooEx。另加：
  - 余额：金额大于可提金额被 422 拒绝且不写出金单；等于可提金额可以通过；刷新失败返回 503 且不写出金单；请求体里伪造的余额不被采信。
  - 占用：`PENDING`、`PROCESSING`、`NEEDS_REVIEW` 的出金单计入占用；`DONE`、`FAILED` 不计；其他客户、其他币种不计；有一笔 `PROCESSING` 时第二笔超出剩余可提金额被拒；待批准的审批请求计入占用，驳回后释放。
  - 结案：`NEEDS_REVIEW` 结案为已扣款得 `DONE`、未扣款得 `FAILED`，两种都释放占用；说明太短被拒；对非 `NEEDS_REVIEW` 单据结案被拒；两人同时结案只有一个成功；`NEEDS_REVIEW` 结案前持续计入占用；结案后不会重发。
  - 接管与解锁：接管后新会话立即持有锁，旧会话续约和提交得到 `ENTRY_LOCK_LOST` 且响应带接管人姓名；接管是原子的，并发的第三个人此时申请被 409 拒绝；接管写审计且不改变占用；刷新失败时接管人也不留下锁（旧持有人已被解除，这是接受的）；对没有锁的客户 `takeOver` 等同于普通申请；`DELETE` 解除后别人立即可以获得锁，没有锁时幂等。
  - 锁：第二个人申请同一客户被 409 拒绝，不同客户互不影响；同一个人换一个会话令牌也被拒；租约过期后别人可以获得；超过绝对到期后续约失败；用别人的令牌提交被 409 `ENTRY_LOCK_LOST`；保存成功后锁被删除；提交失败（422）时锁保留；并发申请同一客户只有一个成功；刷新失败时不留下锁。
- 前端手工步骤：选客户后看到四个数字（可用、占用、可提、刷新时间）；断开 RooRooEx 后选客户看到错误和重试按钮、不能录入；金额超过可提金额看到错误且保存按钮不可用；用两个浏览器分别登录，一个选中某客户后另一个看到该客户灰显且点不了；关掉第一个页面后约两分钟内另一个可以选；保存一笔后立刻再录同一客户，可提金额已扣掉刚保存的这笔；两个浏览器模拟锁卡住，在第二个浏览器点"解除锁定并录入"，第二个浏览器直接进入该客户的表单并看到余额，第一个浏览器保存时收到"录入已被 {姓名} 接管"；让一笔出金进入待核实（用模拟客户端返回 UNKNOWN），确认它一直占用，结案后释放；双击提交只产生一笔；导航里新分组的 5 个页面都能打开。

## 10. 我的取舍（评审时请看）

1. 出金单**不记录收款去向**，只有备注。你没有明确回答，我按"不记录"处理。
2. **可提金额 = RooRooEx 可用余额 − 未完成出金占用，超过不允许提交；拿不到余额一律不允许提交。** 这是你的决定（第 4、6.2、6.5 节）。
3. **录入锁：** 选中客户即加锁，保存、取消、切换、离开页面释放。租约 2 分钟（页面每 30 秒续约），绝对上限 10 分钟。这两个时长是我定的，可调。
4. **待批准的审批请求计入占用**（第 6.5 节）。这是你确认的。
5. **`NEEDS_REVIEW` 计入占用，直到人工结案。** 这是你确认的。因此结案操作必须在本期做，否则占用永远释放不了（第 6.6 节）。
6. 出金交易列表与详情在本期范围内：运营要看录入结果，也要在详情里对 `NEEDS_REVIEW` 结案。
7. 导航里删除占位的"出金审核"页。
8. 默认审批策略 `LOG_ONLY`，与入金一致（第 7 节）。
9. 外部交易号在应用层同时与入金交易号比对。
10. 修改 `ck_ledger_balance_record` 约束，让出金确认后的余额可以带来源 `WITHDRAWAL` 写入。
11. 人工结案的权限用新增的 `WITHDRAWAL_RESOLVE`，给与批准相同的角色；结案不走审批；结案人可以是录入人（第 6.6 节）。
12. 解除锁定与接管合为一个动作：点击后对方的锁被原子替换成你的（第 4.1、5.5 节），不会在中间被第三个人抢走。该动作用 `WITHDRAWAL_ENTRY` 权限，也就是任何能录入出金的人都能做。理由是被卡住的恰恰是运营，不应该非找管理员不可；它不会造成超额，因为提交时服务端仍要校验令牌和余额，且有审计。如果你想限定为管理员，改权限即可。
13. `Transactions` 分组里页面的路由路径不变。
14. 出金单另建审批类型 `WITHDRAWAL_ENTRY`，不复用原迁移曾设想的 `MANUAL_ENTRY` 加 `kind`（第 5.6 节）。
15. 出金页提交前加一步确认框，入金页没有。

## 11. 留给实施者

- 客户选择器用现有客户列表接口还是新增专用查询，核对 `CustomersPage` 与 `WhitelistPicker` 后决定。
- 各表的具体索引（出金列表按状态、客户、时间查询）。
- 审计事件的具体命名。
- 审批队列页上出金类请求的展示细节。
