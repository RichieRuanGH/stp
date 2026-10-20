# Deposit 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie。所有写请求需带 `X-Requested-With` 头。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 权限 | 读：`DEPOSIT_VIEW`；手工录入、取交易号：`DEPOSIT_MANUAL_ENTRY`；待确认处理：`DEPOSIT_RESOLVE` |
| 分页 | `limit` 1–100（默认 50），`offset` ≥ 0 |
| 未声明参数 | 一律 400，不忽略 |
| 状态变更 | 只经 `StatusService.transition`；请求带“当前状态”条件，入金已不在预期状态返回 409 `STATUS_CHANGED_MEANWHILE`，并说明实际状态 |
| 审批 | “Manual transaction”（`MANUAL_ENTRY`）、“Manual confirm”（`MANUAL_CONFIRM`）为 DUAL_APPROVAL 时，对应写操作只提交申请，返回 202，须带 `reason`，缺失返回 400 `REASON_REQUIRED` |
| 金额 | 响应中为字符串，至少 2 位小数；请求中同样用字符串 |
| 通用错误 | 400 `VALIDATION_FAILED`；401 未登录；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| POST `/deposits/manual` | MANUAL_ENTRY | 手工录入页“保存 / 提交审批” | 手工录入入金 |
| POST `/rooroo-ex/external-transaction-id` | MANUAL_ENTRY | 手工录入页“生成 ID”（EventID） | 向 RooRooEx 取新的外部交易号 |
| GET `/deposits` | VIEW | 入金交易页列表 | 入金列表 |
| GET `/deposits/counts` | VIEW | 入金流程条；待确认页原因标签数量 | 按状态、待确认原因计数 |
| GET `/deposits/waiting` | VIEW | 待确认页列表 | 待确认队列 |
| GET `/deposits/:txnId/history` | VIEW | 入金详情“处理历史” | 处理历史 |
| GET `/deposits/:txnId/resolution` | RESOLVE | 待确认处理抽屉 | 待确认原因与可处理内容 |
| POST `/deposits/:txnId/rematch` | RESOLVE | 抽屉“重试 / 以该客户重试” | 重新匹配客户 |
| GET `/deposits/:txnId/sender` | RESOLVE | 抽屉“把该付款方加入白名单” | 未匹配入金的发送方完整信息 |
| POST `/deposits/:txnId/whitelist-sender` | RESOLVE | 抽屉“确认加入白名单” | 把发送方加入客户白名单 |
| PATCH `/deposits/:txnId/details` | RESOLVE | 抽屉“资产与金额”表单 | 修改资产或金额 |
| POST `/deposits/:txnId/retry` | RESOLVE | 抽屉“重试 / 再次发送” | 重试 RooRooEx 入账 |
| POST `/deposits/:txnId/confirm-credited` | RESOLVE | 抽屉“确认已入账” | 确认 Integral 已入账 |
| POST `/deposits/:txnId/fail` | RESOLVE | 抽屉“标记失败” | 关闭入金，不入账 |

## 3. 手工录入

### 3.1 POST /deposits/manual

请求头：`Idempotency-Key`（可选，8–200 位字母、数字、点、冒号、短横线、下划线；成为原始报文的事件 ID）。

| 字段 | 必填 | 限制 |
|---|---|---|
| rail | 是 | FIAT / CRYPTO |
| transactionId | 是 | 1–64 位字母、数字、下划线、点、短横线 |
| currency | 是 | 1–50 |
| amount | 是 | 字符串，≤ 60；内容由 Adaptor 检查 |
| occurredAt | 是 | ISO 8601 |
| whitelistEntryId | 否 | UUID；给出则服务端填充发送方，此时不得再带发送方字段 |
| feeAmount | 否 | 字符串 ≤ 60 |
| reference | 否 | ≤ 500 |
| note | 否 | ≤ 1000 |
| reason | 审批模式必填 | ≤ 1000；不属于录入内容，不进原始报文 |
| FIAT：senderAccountName | 否 | ≤ 200 |
| FIAT：senderInstitutionCode、senderAccountNumber | 否 | ≤ 40、≤ 60；成对 |
| FIAT：receivingAccount | 否 | ≤ 200 |
| CRYPTO：network、txHash | 是 | ≤ 50、≤ 200 |
| CRYPTO：senderAddress、memoTag、receivingAddress | 否 | ≤ 200、≤ 100、≤ 200 |

处理：见《业务逻辑》第 5 节。

| 状态码 | 含义 |
|---|---|
| 201 | 已保存，返回入金（见 4.1）与 `rawMessageId` |
| 200 | 同一 `Idempotency-Key` 的重复提交，返回第一次的结果 |
| 202 | 审批模式：`{ requestId, status: "PENDING" }`，未保存 |
| 400 | 请求体不合法；`REASON_REQUIRED` |
| 403 | `CHANNEL_DISABLED` / `SOURCE_DISABLED`（手工录入被停用） |
| 409 | `DUPLICATE_TRANSACTION_ID`（手工录入不区分大小写）；`DUPLICATE_TX_HASH`（同网络同交易哈希） |
| 422 | `DEPOSIT_NOT_UNDERSTOOD`（内容被 Adaptor 或数据库拒绝，原始报文已保留为 PARSE_FAILED）；`IDEMPOTENCY_KEY_REUSED`；`WHITELIST_ENTRY_NOT_FOUND` / `NOT_USABLE` / `WRONG_KIND` |

### 3.2 POST /rooroo-ex/external-transaction-id

向 RooRooEx（Integral）申请一个新的外部交易号，使用已保存的连接，必要时先登录。不保存任何数据。响应 `{ id }`；连接未设置或 Integral 无答复返回 502 `EXTERNAL_ID_UNAVAILABLE`。

## 4. 列表与计数

### 4.1 入金（Deposit）响应字段

| 字段 | 说明 |
|---|---|
| txnId、providerTxnId | |
| receivedAt、occurredAt | ISO 时间 |
| channel、kind | 渠道；FIAT / CRYPTO |
| asset、grossAmount、fee | |
| senderDisplay | 户名；无户名时为地址后 4 位；否则 — |
| reference、network、txHashDisplay | 交易哈希只显示后 4 位 |
| enteredBy、note | 手工录入的录入人、备注 |
| customerName、customerId | 已匹配的客户 |
| rooRooTransactionId | RooRooEx 入账交易号，DONE 时有值 |
| status、waitingReason | |
| ageMinutes | 自接收起的分钟数 |

### 4.2 GET /deposits

| 查询 | 规则 |
|---|---|
| status | NEW / PROCESSING / WAITING_CONFIRM / DONE / FAILED |
| reason | 待确认原因 |
| search | ≤ 200；模糊匹配交易号、Reference、客户名称、付款户名；不匹配账号和完整地址 |
| channel、kind | 渠道；FIAT / CRYPTO |
| limit、offset | 分页 |

按接收时间倒序。响应 `{ rows: Deposit[], total }`。

### 4.3 GET /deposits/waiting

同 4.2，但状态固定 WAITING_CONFIRM，传入的 `status` 被忽略；按接收时间倒序。

### 4.4 GET /deposits/counts

无参数，不带筛选。响应 `{ NEW, PROCESSING, WAITING_CONFIRM, DONE, FAILED, byReason: { 原因: 数量 } }`。

### 4.5 GET /deposits/:txnId/history

按时间正序返回数组，每项：

| 字段 | 说明 |
|---|---|
| at | ISO 时间 |
| kind | STATUS（状态变化）、ROOROO（RooRooEx 调用）、APPROVAL（审批申请或决定） |
| from、to | STATUS：前后状态（首条 from 为空）；APPROVAL：to 为 REQUESTED / APPROVED / REJECTED / CANCELLED |
| reason | STATUS：待确认原因；APPROVAL：申请类型名称 |
| callResult、attempt | ROOROO：结果、第几次 |
| actor | 操作人姓名；系统操作为 System |
| note | 备注；ROOROO 为失败信息；APPROVAL 为申请原因或审批意见 |

APPROVAL 行包括：该入金的手工录入申请（按幂等键关联）、针对该入金的确认已入账等申请。不返回调用的请求与响应内容。入金不存在返回 404 `DEPOSIT_NOT_FOUND`。

## 5. 待确认处理

### 5.1 GET /deposits/:txnId/resolution

每次读取时重新计算。响应：

| 字段 | 说明 |
|---|---|
| txnId、status、reason、note | note 为最新状态历史备注 |
| customer | 入金已有客户时：customerId、name、status、ledgerProvider、ledgerCptyOrg、ledgerCptyAccount |
| candidates | 最近一次匹配看到的客户：customerId、name、status、hasAccount |
| failure | ROOROO_DEPOSIT_FAILED 时：kind（NOT_READY / NOT_SENT / REFUSED / UNKNOWN / CREDITED）、errorCode、message、externalTransactionId、attempts、problems（NO_ACCOUNT / NO_CURRENCY_MAP / BAD_AMOUNT） |

### 5.2 POST /deposits/:txnId/rematch

| 请求 | `customerId`（UUID，可选）：匹配到多个客户时指定其一 |
|---|---|
| 条件 | 入金必须在 WAITING_CONFIRM；只用于客户类原因 |
| 处理 | 同一事务内：转 PROCESSING → 重新匹配 → 记录匹配尝试 → 匹配成功则保持 PROCESSING 并写入客户，否则回到 WAITING_CONFIRM 并写新原因。指定 `customerId` 时只在候选客户内匹配，并把该选择记为操作人的 MANUAL 匹配尝试（写审计） |
| 后续 | 匹配成功后事务外立即触发入账（不等待） |
| 响应 | `{ txnId, result, status, reason }`；result 为 MATCHED / NO_MATCH / MULTIPLE_CUSTOMERS / CUSTOMER_SUSPENDED |
| 错误 | 404 `DEPOSIT_NOT_FOUND`；409 `STATUS_CHANGED_MEANWHILE`；422 `CUSTOMER_NOT_A_CANDIDATE` |

### 5.3 GET /deposits/:txnId/sender

仅限等待原因为 NO_CUSTOMER_MATCH 的入金（否则 422 `NOT_AN_UNMATCHED_DEPOSIT`）。返回发送方完整信息：`kind、currency、accountName、institutionCode、accountNumber、address、network、memoTag`；写一条 `SENSITIVE_VIEWED` 审计事件。

### 5.4 POST /deposits/:txnId/whitelist-sender

| 请求 | 白名单条目：`customerId`、`entryType`（须与入金类型一致：银行入金 FIAT_ACCOUNT，加密入金 CRYPTO_ADDRESS）、`label`、`currencies`、账户字段、`note`、`reason`（审批模式必填）、`sharedAccountReason` |
|---|---|
| 处理 | 调用白名单创建（见 Customers 文档）；返回第一个资产的条目 |
| 响应 | 200：`{ entryId }`；审批模式：`{ requestId }` |
| 错误 | 422 `WRONG_ENTRY_KIND`、`NOT_AN_UNMATCHED_DEPOSIT`；以及白名单创建的错误（`ACCOUNT_SHARED`、`DUPLICATE_WHITELIST_ENTRY` 等） |

### 5.5 PATCH /deposits/:txnId/details

| 字段 | 限制 |
|---|---|
| asset | 1–50，可选 |
| grossAmount | 大于 0 的小数字符串，可选 |
| note | 必填，1–1000；写入状态历史和审计 |

规则：只能用于 ROOROO_DEPOSIT_FAILED 且确认没有入账（NOT_READY、NOT_SENT、REFUSED）；两项都不改返回 400；响应 `{ asset, grossAmount }`。发送方不可修改。
错误：404；409 `STATUS_CHANGED_MEANWHILE`；422 `NOT_A_ROOROO_FAILURE`、`EDIT_NOT_ALLOWED`。

### 5.6 POST /deposits/:txnId/retry

| 请求 | `resend`（布尔，可选） |
|---|---|
| 条件 | 只用于 ROOROO_DEPOSIT_FAILED |
| 处理 | NOT_READY / NOT_SENT / REFUSED：直接重新入账。UNKNOWN：必须 `resend = true`，沿用同一外部交易号。同事务内由 WAITING_CONFIRM 转 PROCESSING 并领取，同步等待 RooRooEx 答复 |
| 响应 | `{ txnId, status, reason }`：入账后的最新状态 |
| 错误 | 404；409 `STATUS_CHANGED_MEANWHILE`、`OUTCOME_UNKNOWN`（UNKNOWN 未选 resend）；422 `NOT_A_ROOROO_FAILURE`、`ALREADY_CREDITED`（CREDITED 类型） |

### 5.7 POST /deposits/:txnId/confirm-credited

| 请求 | `rooRooTransactionId`（1–64 位字母、数字、点、下划线、短横线，必填）、`reason`（审批模式必填，≤ 1000） |
|---|---|
| 条件 | 只用于可能已入账的类型（UNKNOWN、CREDITED） |
| 处理 | 不向 RooRooEx 发送任何请求。同事务内：转 PROCESSING → 写操作人的查询调用记录（QUERY_DEPOSIT）→ 写 RooRoo 记录（MANUAL_QUERY）→ 写 MANUAL 配对（操作人为配对人）→ 转 DONE。需审批时只提交申请，批准时由批准人事务执行，提出人为配对人 |
| 响应 | 200：`{ txnId, status: "DONE" }`；202：`{ txnId, requestId, status: "PENDING" }`，入金仍在待确认 |
| 错误 | 404；409 `STATUS_CHANGED_MEANWHILE`、`ROOROO_ID_ALREADY_USED`；422 `NOT_A_ROOROO_FAILURE`、`NOTHING_TO_CONFIRM`（RooRooEx 未接受过入账）、`NO_ACCOUNT` |

### 5.8 POST /deposits/:txnId/fail

| 请求 | `reason`（必填，1–1000，去空格后非空） |
|---|---|
| 处理 | WAITING_CONFIRM → FAILED，原因写入状态历史备注；FAILED 为终态 |
| 响应 | `{ txnId, status: "FAILED" }` |
| 错误 | 404；409 `STATUS_CHANGED_MEANWHILE`；422 `CREDITED_CANNOT_FAIL`（RooRooEx 已接受入账） |

## 6. 后台处理（无前端交互）

| 处理 | 触发 | 功能 |
|---|---|---|
| 匹配引擎 | 每 5 分钟整点；手工录入或重新匹配后立即处理该笔 | 领取 NEW（每批最多 50）和过期的 PROCESSING（超过 15 分钟）；NEW → PROCESSING；按白名单匹配客户并写匹配尝试；匹配成功保持 PROCESSING，否则转 WAITING_CONFIRM；每个有处理的批次写 `MATCH_RUN` 审计事件 |
| 入账 | 紧接匹配之后；重试、再次发送时按单笔执行 | 处理已匹配的 PROCESSING 入金，每批最多 10；见《业务逻辑》第 8 节。开始前先把“已开始但无结果超过 15 分钟”的尝试转人工 |
| 白名单清扫、客户删除 | 见 Customers 文档 | 手工录入前清扫已关闭客户的白名单 |

匹配引擎与入账仅在 `MATCH_ENGINE_ENABLED` 打开时运行。

## 7. 与其他接口的关系

| 接口 | 关系 |
|---|---|
| GET `/approvals/required` | 手工录入页、待确认抽屉据此决定是否显示“原因”框与“提交审批”按钮（类型 `MANUAL_ENTRY`、`MANUAL_CONFIRM`） |
| POST `/approvals/:id/approve` | 批准 `MANUAL_ENTRY`：入库手工录入并触发处理；批准 `MANUAL_CONFIRM`：执行确认已入账 |
| GET `/whitelist`、`/whitelist/facets` | 手工录入页付款账户选择器 |
| GET `/customers`、PATCH `/customers/:id` | 待确认抽屉的客户下拉、修改客户 RooRooEx 账户 |
| GET / PUT `/rooroo-ex/connection` | RooRooEx 连接配置，入账与取交易号使用 |

## 8. 错误码

| code | HTTP | 场景 |
|---|---|---|
| VALIDATION_FAILED | 400 | 请求体或参数不合法 |
| REASON_REQUIRED | 400 | 审批模式未带 reason |
| CHANNEL_DISABLED / SOURCE_DISABLED | 403 | 渠道或来源被停用 |
| DEPOSIT_NOT_FOUND | 404 | |
| DUPLICATE_TRANSACTION_ID | 409 | 交易号重复 |
| DUPLICATE_TX_HASH | 409 | 同网络同交易哈希重复 |
| STATUS_CHANGED_MEANWHILE | 409 | 入金已不在预期状态 |
| OUTCOME_UNKNOWN | 409 | 入账结果未知，重试需选择再次发送 |
| ROOROO_ID_ALREADY_USED | 409 | RooRoo 交易号已被其他入金使用 |
| DEPOSIT_NOT_UNDERSTOOD | 422 | 录入内容无法转换 |
| IDEMPOTENCY_KEY_REUSED | 422 | 幂等键已用于不同内容 |
| NOT_A_ROOROO_FAILURE | 422 | 该入金不是 RooRoo 入账失败 |
| ALREADY_CREDITED | 422 | RooRooEx 已接受入账，应确认而非重试 |
| NOTHING_TO_CONFIRM | 422 | RooRooEx 未接受过入账，无可确认 |
| EDIT_NOT_ALLOWED | 422 | 可能已入账，不能改资产和金额 |
| CREDITED_CANNOT_FAIL | 422 | 已入账的入金不能标记失败 |
| CUSTOMER_NOT_A_CANDIDATE | 422 | 指定的客户不在候选客户内 |
| NOT_AN_UNMATCHED_DEPOSIT | 422 | 只有 NO_CUSTOMER_MATCH 的入金可加白名单 |
| WRONG_ENTRY_KIND | 422 | 白名单条目类型与入金类型不符 |
| EXTERNAL_ID_UNAVAILABLE | 502 | 取外部交易号失败 |
