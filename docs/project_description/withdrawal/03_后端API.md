# Withdrawal 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie。所有写请求需带 `X-Requested-With` 头。错误统一返回 `{ code, message, requestId }`，部分错误还带 `details`（锁的持有人姓名、三个余额数字等，供页面提示）。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 权限 | 录入、录入会话与锁：`WITHDRAWAL_ENTRY`；结案、取消：`WITHDRAWAL_RESOLVE`；列表、详情：任何已登录角色；批准：`WITHDRAWAL_APPROVE`（在审批队列接口里使用） |
| 分页 | `limit` 1–100（默认 50），`offset` ≥ 0 |
| 未声明参数 | 一律 400，不忽略 |
| 金额 | 响应中为字符串；请求中同样用字符串，不用数字 |
| 审批 | 审批类型 `WITHDRAWAL_ENTRY`（审批设置里的 Manual withdrawal）为 DUAL_APPROVAL 时，手工录入只提交申请，返回 202，须带 `reason`，缺失返回 400 `REASON_REQUIRED` |
| 缓存 | 会话、锁、列表和详情响应带 `Cache-Control: no-store` |
| 通用错误 | 400 `VALIDATION_FAILED`；401 `NOT_SIGNED_IN`；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| POST `/withdrawals/entry-sessions` | ENTRY | 手工录入页选定客户 | 申请客户的录入锁并读 RooRooEx 实时余额 |
| POST `/withdrawals/entry-sessions/:token/renew` | ENTRY | 手工录入页每 30 秒 | 续约录入锁（不调用 RooRooEx） |
| POST `/withdrawals/entry-sessions/:token/refresh` | ENTRY | 手工录入页“刷新余额” | 续约并重读余额 |
| DELETE `/withdrawals/entry-sessions/:token` | ENTRY | 切换客户、离开页面、保存成功 | 释放录入锁 |
| GET `/withdrawals/entry-locks` | ENTRY | 客户选择器每 10 秒 | 哪些客户有人在录入 |
| DELETE `/withdrawals/entry-locks/:customerId` | ENTRY | 无 | 清除某客户的锁（不论谁持有） |
| POST `/withdrawals/manual` | ENTRY | 手工录入页“保存 / 提交审批” | 手工录入出金 |
| GET `/withdrawals` | 已登录 | 出金交易页列表 | 出金列表 |
| GET `/withdrawals/:id` | 已登录 | 出金详情抽屉 | 出金单、历史、RooRooEx 调用摘要 |
| POST `/withdrawals/:id/resolve` | RESOLVE | 详情抽屉“结案” | 对结果未知的出金人工结案 |
| POST `/withdrawals/:id/cancel` | RESOLVE | 详情抽屉风控面板“取消” | 取消被风控拒绝或超时的 PENDING 出金单 |

`POST /rooroo-ex/external-transaction-id`（手工录入页“生成 ID”）见 Deposit 模块文档。

## 3. 录入会话与锁

### 3.1 POST /withdrawals/entry-sessions

| 请求 | `customerId`（UUID，必填）；`takeOver`（布尔，可选，仅在操作人确认要打断别人时由页面设置） |
|---|---|
| 条件 | 客户 ACTIVE 且有完整 RooRooEx 账户 |
| 处理 | 申请锁：被别人持有时 409 `CUSTOMER_LOCKED`，`details.heldByName` 是持有人；`takeOver: true` 时原子替换对方的锁并写审计。随后读 RooRooEx 余额（先读占用再读余额）；读不到则释放锁并返回 503 |
| 响应 | 201：`{ sessionToken, expiresAt, hardExpiresAt, figures }`；`figures` 每币种一项：`currency`、`roorooBalance`、`roorooAvailable`、`reserved`、`withdrawable`、`asOf`。只列客户持有的币种 |
| 错误 | 404 `CUSTOMER_NOT_FOUND`；409 `CUSTOMER_LOCKED`；422 `CUSTOMER_NOT_ACTIVE` / `CUSTOMER_HAS_NO_ACCOUNT`；503 `BALANCE_UNAVAILABLE` |

### 3.2 续约与刷新

- `POST .../:token/renew`：租期延长 2 分钟，不超过硬上限（10 分钟）；响应 `{ expiresAt, hardExpiresAt }`；锁已过期或被接管返回 409 `ENTRY_LOCK_LOST`。
- `POST .../:token/refresh`：续约并重读余额，响应同 3.1；读不到返回 503 `BALANCE_UNAVAILABLE`，但保留锁。

### 3.3 释放与解除

- `DELETE .../entry-sessions/:token`：204；重复调用安全，未知令牌不报错。
- `GET /withdrawals/entry-locks`：只列有效的锁，含持有人姓名；响应 `{ locks: [{ customerId, heldByName, acquiredAt, renewedAt }] }`；查询参数 `exceptSession`（调用者自己的令牌）用于不把自己的锁算作别人的。
- `DELETE /withdrawals/entry-locks/:customerId`：204；清除卡死的锁，写审计；持有人在下次续约或保存时收到 409 `ENTRY_LOCK_LOST`；不影响占用金额；重复调用安全。

## 4. 手工录入

### 4.1 POST /withdrawals/manual

请求头：`Idempotency-Key`（必填，8–200 位字母、数字、下划线、点、冒号、短横线）；`X-Entry-Session`（必填，UUID，来自 3.1）。

| 字段 | 必填 | 限制 |
|---|---|---|
| customerId | 是 | UUID；须与录入会话的客户和持锁人一致，否则 409 `ENTRY_LOCK_LOST` |
| transactionId | 是 | 1–64 位字母、数字、下划线、点、短横线 |
| currency | 是 | 1–50；须是客户持有的币种 |
| amount | 是 | 字符串，≤ 60；大于 0 |
| note | 否 | ≤ 1000 |
| reason | 审批模式必填 | ≤ 1000；给批准人看，不随出金单保存 |

没有余额字段：服务端用自己读到的数字检查。

处理：见《业务逻辑》第 3、4 节。

| 状态码 | 含义 |
|---|---|
| 201 | 已保存，返回 `{ withdrawal }`（见 5.1），状态 PENDING；发送在保存之后进行 |
| 200 | 同一 `Idempotency-Key` 的重复提交，返回第一次的结果 |
| 202 | 审批模式：`{ requestId, status: "PENDING" }`，未保存出金单；重复提交返回同一申请 |
| 400 | 请求体不合法；`IDEMPOTENCY_KEY_REQUIRED`；`ENTRY_SESSION_REQUIRED`；`REASON_REQUIRED`（审批模式未带 reason） |
| 409 | `ENTRY_LOCK_LOST`；`DUPLICATE_TRANSACTION_ID`（同时与出金单和入金单比较，不分大小写）；`IDEMPOTENCY_KEY_REUSED`（同键不同内容） |
| 422 | `INSUFFICIENT_AVAILABLE_BALANCE`（`details` 含可用、占用、可提金额）；`INVALID_AMOUNT`；`CUSTOMER_NOT_ACTIVE`；`CUSTOMER_HAS_NO_ACCOUNT` |
| 503 | `BALANCE_UNAVAILABLE` |

## 5. 列表与详情

### 5.1 出金（Withdrawal）响应字段

| 字段 | 说明 |
|---|---|
| withdrawalId、externalTransactionId | |
| customerId、customerName | |
| currency、amount、note | |
| status | PENDING / PROCESSING / DONE / FAILED / NEEDS_REVIEW |
| failureReason | FAILED、NEEDS_REVIEW 时的原因，其他为空 |
| roorooTransactionId | RooRooEx 确认后的交易号 |
| balanceAfter、availableAfter | 扣款后的余额 |
| roorooAvailableAtEntry、reservedAtEntry、checkedAt | 录入时看到的 RooRooEx 可用余额、占用及读取时间 |
| enteredByName、createdAt、updatedAt | |
| resolvedByName、resolvedAt、resolutionNote | 人工结案信息 |

### 5.2 GET /withdrawals

| 查询 | 规则 |
|---|---|
| status | PENDING / PROCESSING / DONE / FAILED / NEEDS_REVIEW |
| customerId | UUID |
| riskState | WAITING（风控审核待答复）/ REJECTED / TIMEOUT（以最新未被取代的审核为准）/ ACK_DISCREPANCY（风控方对完成回执报了不一致） |
| search | ≤ 200；包含匹配，不区分大小写，匹配交易号或客户名称；`%` 和 `_` 按普通字符处理 |
| limit、offset | 分页 |

按创建时间倒序。响应 `{ rows: Withdrawal[], total }`。

### 5.3 GET /withdrawals/:id

响应 `{ withdrawal, history, calls }`：

| 字段 | 说明 |
|---|---|
| withdrawal | 见 5.1 |
| history | 状态历史，每项 `fromStatus`、`toStatus`、`changedByName`、`reason`、`changedAt`；首条 fromStatus 为空 |
| calls | RooRooEx 调用摘要，每项 `attemptNo`、`result`（SUCCESS / RETRYABLE / FATAL）、`httpStatus`、`errorMessage`、`durationMs`、`calledAt`；不返回请求和响应内容 |

出金单不存在返回 404 `WITHDRAWAL_NOT_FOUND`。

## 6. 结案与取消

### 6.1 POST /withdrawals/:id/resolve

| 请求 | `outcome`（`DEBITED` / `NOT_DEBITED`，必填）；`note`（必填，至少 5 个字符，≤ 1000）；`roorooTransactionId`（可选，Integral 自己的交易号） |
|---|---|
| 条件 | 出金单必须是 NEEDS_REVIEW |
| 处理 | DEBITED → DONE，NOT_DEBITED → FAILED；释放占用；不再发送；不调用 RooRooEx；不走审批；写审计 `WITHDRAWAL_RESOLVED` |
| 响应 | 200：更新后的出金单 |
| 错误 | 404 `WITHDRAWAL_NOT_FOUND`；409 `ALREADY_RESOLVED`（已结案，或不在待核实状态）；422 `NOTE_TOO_SHORT` |

### 6.2 POST /withdrawals/:id/cancel

| 请求 | `reason`（必填，至少 5 个字符，≤ 1000） |
|---|---|
| 条件 | 出金单必须是 PENDING，且风控审核已拒绝或超时（审核仍在等待或已批准时不能取消） |
| 处理 | PENDING → FAILED，释放占用；没有发送过，也不会再发送；写审计 `WITHDRAWAL_CANCELLED` |
| 响应 | 200，无内容 |
| 错误 | 400 `REASON_REQUIRED`（原因少于 5 个字符）；404 `WITHDRAWAL_NOT_FOUND`；409 `CANCEL_NOT_ALLOWED`（不是 PENDING，或风控审核没有拦下它） |

## 7. 与其他接口的关系

| 接口 | 关系 |
|---|---|
| GET `/approvals/required` | 手工录入页据此决定是否显示“理由”框和“提交审批”按钮（类型 `WITHDRAWAL_ENTRY`） |
| POST `/approvals/:id/approve` | 批准 `WITHDRAWAL_ENTRY`：在批准人事务内以录入人名义写入出金单；申请内容不完整时 422 `REQUEST_NOT_SUPPORTED` |
| GET `/customers` | 手工录入页客户选择器 |
| POST `/rooroo-ex/external-transaction-id` | 手工录入页“生成 ID”（EventID） |
| GET `/risk/subjects/withdrawal/:id` 等 | 详情抽屉风控面板：审核状态、复审、本地放行申请（见 risk 模块） |
| GET / PUT `/rooroo-ex/connection` | RooRooEx 连接配置，读余额与扣款使用 |

## 8. 后台处理（无前端交互）

| 处理 | 触发 | 功能 |
|---|---|---|
| 出金发送 | 保存（或批准）提交后立即处理该笔；定时任务每 5 分钟整点 | 领取已放行的 PENDING 出金（每批最多 10 笔；定时任务补发超过 60 秒仍是 PENDING 的）并向 RooRooEx 扣款，按答复转 DONE、FAILED、NEEDS_REVIEW；见《业务逻辑》第 6 节 |
| 过期尝试清扫 | 与出金发送同一个定时任务，先于领取执行 | 把 PROCESSING 超过 15 分钟没有结果的出金单，按外部交易号读取 Integral 事件核对，转 DONE 或 NEEDS_REVIEW；绝不重发 |

两项处理仅在 `MATCH_ENGINE_ENABLED` 打开时运行（与匹配引擎同一个开关）；测试环境关闭。

## 9. 错误码

| code | HTTP | 场景 |
|---|---|---|
| VALIDATION_FAILED | 400 | 请求体或参数不合法 |
| IDEMPOTENCY_KEY_REQUIRED | 400 | 保存出金未带合规的 `Idempotency-Key` |
| ENTRY_SESSION_REQUIRED | 400 | 保存出金未带 `X-Entry-Session` |
| REASON_REQUIRED | 400 | 审批模式未带 reason；取消出金时原因少于 5 个字符 |
| CUSTOMER_NOT_FOUND | 404 | |
| WITHDRAWAL_NOT_FOUND | 404 | |
| CUSTOMER_LOCKED | 409 | 另一位操作员正在为该客户录入 |
| ENTRY_LOCK_LOST | 409 | 录入锁已过期或被接管 |
| DUPLICATE_TRANSACTION_ID | 409 | 交易号已被出金单或入金单使用 |
| IDEMPOTENCY_KEY_REUSED | 409 | 幂等键已用于不同内容 |
| ALREADY_RESOLVED | 409 | 出金单已结案，或不在待核实状态 |
| CANCEL_NOT_ALLOWED | 409 | 不是 PENDING，或风控审核没有拦下它 |
| INSUFFICIENT_AVAILABLE_BALANCE | 422 | 金额超过可提金额 |
| INVALID_AMOUNT | 422 | 金额不是大于 0 的小数 |
| CUSTOMER_NOT_ACTIVE | 422 | 客户不是启用状态 |
| CUSTOMER_HAS_NO_ACCOUNT | 422 | 客户没有完整的 RooRooEx 账户 |
| NOTE_TOO_SHORT | 422 | 结案说明少于 5 个字符 |
| REQUEST_NOT_SUPPORTED | 422 | 审批申请内容不完整，无法保存 |
| BALANCE_UNAVAILABLE | 503 | 无法从 RooRooEx 读取余额 |
