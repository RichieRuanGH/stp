# Customers 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie。所有写请求需带 `X-Requested-With` 头。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 权限 | 读：`CUSTOMER_VIEW`；写：`CUSTOMER_EDIT` |
| 审批 | 写操作按审批类型当前模式处理。LOG_ONLY：立即执行，返回 200 / 201 及结果。DUAL_APPROVAL：不执行，返回 202 `{ requestId, status: "PENDING" }`，须带 `reason`，缺失返回 400 `REASON_REQUIRED` |
| 事务 | 每次写入在同一事务内写数据行、`customer.change_log`、审计事件；缺一则整体回滚 |
| 分页 | `limit` 1–100（默认 50），`offset` ≥ 0 |
| 通用错误 | 400 `VALIDATION_FAILED`；401 未登录；403 `PERMISSION_DENIED` |
| 审批通过 | 审批队列批准时，由批准人事务执行相同的写入逻辑；操作人记为申请提出人，批准人记入变更历史与审计 |

## 2. 客户 `/customers`

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| GET `/customers` | VIEW | 客户页列表；白名单页客户筛选与新增表单客户下拉；手工录入付款账户选择器客户筛选；待确认抽屉客户下拉 | 客户列表 |
| GET `/customers/counts` | VIEW | 客户页状态标签数量 | 各状态数量 |
| GET `/customers/ledger-defaults` | VIEW | 新建客户表单 Provider 预填 | 我方机构 |
| POST `/customers/sync-from-rooroo` | EDIT | “同步 RooRoo 客户”按钮 | 从 RooRooEx 同步客户 |
| POST `/customers/refresh-balances` | EDIT | “刷新余额”按钮 | 从 RooRooEx 刷新余额 |
| POST `/customers` | EDIT | 新建客户抽屉“保存 / 提交审批” | 新建客户 |
| PATCH `/customers/:customerId` | EDIT | 修改抽屉“保存 / 提交审批”；状态操作区 | 修改客户、变更状态 |
| GET `/customers/ledger-assets` | VIEW | 无 | 返回所有账本余额中出现过的币种（去重排序） |

### 2.1 GET /customers

| 项 | 内容 |
|---|---|
| 查询 | `search`（≤ 200，模糊匹配名称、cptyOrg、cptyAccount）、`status`（ACTIVE / SUSPENDED / CLOSED / DELETED）、`limit`、`offset` |
| 规则 | 不带 `status` 时排除 DELETED；按创建时间倒序；每行附带该账户的余额 |
| 响应 | `{ rows: Customer[], total }` |

Customer：

| 字段 | 说明 |
|---|---|
| customerId、name、note | |
| ledgerProvider、ledgerCptyOrg、ledgerCptyAccount | 可为空 |
| status | ACTIVE / SUSPENDED / CLOSED / DELETED |
| balances | `[{ currency, balance, available, asOf, source }]`，金额为字符串；source 为 DEPOSIT / WITHDRAWAL / REFRESH；按币种排序；无账户或未读取时为空 |
| createdAt、updatedAt | ISO 时间 |

### 2.2 GET /customers/counts

| 项 | 内容 |
|---|---|
| 查询 | `search` |
| 响应 | `{ ACTIVE, SUSPENDED, CLOSED, DELETED }` |
| 规则 | 只按搜索词统计，不接受 `status` |

### 2.3 GET /customers/ledger-defaults

响应 `{ provider }`；RooRooEx 连接尚未设置时为 null。

### 2.4 POST /customers/sync-from-rooroo

| 项 | 内容 |
|---|---|
| 流程 | 读取 RooRooEx 全部客户组织 → 逐个组织读取其下法人实体与余额 → 对 provider + cptyOrg + cptyAccount 不存在的账户新建客户（启用，名称取法人实体名）并保存余额 |
| 已存在 | 任何状态的已有客户一律跳过，不修改 |
| 新建方式 | 与手工新建相同，写变更历史与审计；`CUSTOMER_CREATE` 为 DUAL_APPROVAL 时改为提交审批 |
| 容错 | 某组织读取失败记入 `failures`，其余继续；名称不被接受的账户记入 `skipped` |
| 响应 | `{ organisations, accounts, created, requested, existing, balances, skipped[{cptyOrg,cptyAccount,reason}], failures[{cptyOrg,reason}] }` |
| 错误 | 502 `ROOROO_SYNC_FAILED`：无可用 RooRooEx 连接或无法列出客户 |
| 对外 | 仅读取 RooRooEx，不发送任何资金操作 |

### 2.5 POST /customers/refresh-balances

| 项 | 内容 |
|---|---|
| 流程 | 对我方客户所属的每个客户组织调用一次 RooRooEx 余额接口，用返回值整体替换我方账户的已存余额 |
| 范围 | 不查询已关闭、已删除的客户；组织下不属于我方的账户忽略 |
| 容错 | 某组织失败记入 `failures`，其余继续；全部失败返回 502 `BALANCE_REFRESH_FAILED` |
| 响应 | `{ organisations, accounts, balances, failures[{cptyOrg,reason}] }` |

### 2.6 POST /customers

| 字段 | 必填 | 限制 |
|---|---|---|
| name | 是 | 1–200 |
| ledgerProvider、ledgerCptyOrg、ledgerCptyAccount | 是 | 各 `^[A-Za-z0-9_.-]{1,64}$` |
| note | 否 | ≤ 1000 |
| reason | 审批模式必填 | ≤ 1000 |

| 项 | 内容 |
|---|---|
| 结果 | 201 返回 Customer（状态 ACTIVE）；审批模式 202 |
| 错误 | 409 `DUPLICATE_LEDGER` |
| 审批类型 | `CUSTOMER_CREATE` |

### 2.7 PATCH /customers/:customerId

| 字段 | 限制 |
|---|---|
| name | 1–200 |
| ledgerProvider、ledgerCptyOrg、ledgerCptyAccount | 同创建；只改其中部分时用已有值补全，已有值为空时三项必须同时提供 |
| note | ≤ 1000 |
| status | ACTIVE / SUSPENDED / CLOSED（不能设为 DELETED） |
| reason | 审批模式必填 |

| 规则 | 内容 |
|---|---|
| 空修改 | 所有字段都未提供，返回 400 `VALIDATION_FAILED` |
| 免审批 | 请求只含 `status` 且不是 ACTIVE（暂停、关闭）：立即生效 |
| 审批 | 其余修改（含重新启用 ACTIVE）在 `CUSTOMER_UPDATE` 为 DUAL_APPROVAL 时返回 202 |
| 变更历史操作类型 | 状态变为非 ACTIVE 记 DISABLE；变回 ACTIVE 记 ENABLE；其余 UPDATE |
| 关闭 | 客户仍有非 DONE / FAILED 的入金时返回 409 `CUSTOMER_HAS_OPEN_DEPOSITS`；关闭成功时同一事务内停用其全部启用的白名单条目（每条各写变更历史与审计） |
| 账本不可改 | 已有入金匹配到该客户后修改三个 ledger 字段返回 409 `LEDGER_IN_USE` |
| 错误 | 404 `CUSTOMER_NOT_FOUND`；409 `DUPLICATE_LEDGER` |
| 审批类型 | `CUSTOMER_UPDATE` |
| 响应 | 200 返回 Customer |

## 3. 白名单 `/whitelist`

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| GET `/whitelist` | VIEW | 白名单页列表；手工录入付款账户选择器 | 条目列表 |
| GET `/whitelist/counts` | VIEW | 白名单页类型标签数量 | 按类型计数 |
| GET `/whitelist/facets` | VIEW | 手工录入付款账户选择器的币种 / 网络 / 机构代码筛选 | 筛选可选值 |
| POST `/whitelist/check-account` | EDIT | 白名单页新增条目提交前自动调用 | 查询账户被哪些其他客户使用 |
| POST `/whitelist` | EDIT | 新增条目抽屉“保存 / 提交审批” | 新增条目（可多资产） |
| GET `/whitelist/:entryId/assets` | VIEW | 修改抽屉“该账户的资产”区 | 该客户同一账户的全部资产条目 |
| POST `/whitelist/:entryId/assets` | EDIT | 修改抽屉“添加资产” | 为已有账户添加资产 |
| PATCH `/whitelist/:entryId` | EDIT | 修改抽屉保存；“停用 / 启用条目”；资产区“移除” | 修改名称、备注、状态 |

### 3.1 WhitelistEntry 响应字段

| 字段 | 说明 |
|---|---|
| entryId、customerId、customerName | |
| entryType | FIAT_ACCOUNT / CRYPTO_ADDRESS |
| label、currency、note | |
| accountName、institutionCode、accountNumber | 银行条目；账号完整返回，不打码 |
| address、network、memoTag | 加密条目；完整返回 |
| sharedAccountReason | 共用账户的原因，非共用为 null |
| status | ACTIVE / DISABLED |
| createdAt、updatedAt | |

### 3.2 GET /whitelist

| 查询 | 规则 |
|---|---|
| customerId、entryType、status | 精确筛选 |
| search | ≤ 200；模糊匹配名称、客户名称、户名；不匹配账号和地址 |
| currency | 精确，不区分大小写 |
| network、institutionCode | 精确，自动转大写 |
| limit、offset | 分页 |

按创建时间倒序，响应 `{ rows: WhitelistEntry[], total }`。读取不写审计事件。

### 3.3 GET /whitelist/counts

查询 `customerId`、`status`、`search`（不接受 `entryType`）。响应 `{ FIAT_ACCOUNT, CRYPTO_ADDRESS }`。

### 3.4 GET /whitelist/facets

查询 `entryType`。响应 `{ currencies[], networks[], institutionCodes[] }`，取自启用条目的去重值。

### 3.5 POST /whitelist/check-account

| 请求 | `customerId`；`entryType`；银行：`institutionCode`、`accountNumber`；加密：`address`、`network`、`memoTag` |
|---|---|
| 处理 | 先用数据库规范化函数规范化账户，再查找其他客户（不含 `customerId`）的启用条目 |
| 响应 | `{ customers: [{ customerId, customerName, customerStatus, label }] }`，每个客户一行，空数组表示无人使用 |
| 错误 | 账户格式不合法返回 422（数据库校验信息） |

### 3.6 POST /whitelist

| 字段 | 必填 | 限制 |
|---|---|---|
| customerId | 是 | UUID |
| entryType | 是 | FIAT_ACCOUNT / CRYPTO_ADDRESS |
| label | 是 | 1–200 |
| currencies | 是 | 字符串数组，1–30 项，每项 1–50；去首尾空格，按不区分大小写去重 |
| note | 否 | ≤ 1000 |
| 银行 | institutionCode（≤ 40）、accountNumber（≤ 60）必填；accountName ≤ 200 可选 | 不得带加密字段 |
| 加密 | address（≤ 200）、network（≤ 50）必填；memoTag ≤ 100 可选 | 不得带银行字段 |
| sharedAccountReason | 账户被其他客户使用时必填 | ≤ 1000 |
| reason | 审批模式必填 | ≤ 1000 |

处理：
1. 校验类型与字段互斥。
2. 规范化账户并查找其他客户的启用条目；有且未带 `sharedAccountReason` 返回 409 `ACCOUNT_SHARED`，message 列出这些客户。
3. LOG_ONLY：同一事务内为每个资产插入一条启用条目，写变更历史与审计；条目带 `shared_account_reason`；共用时再写 `WHITELIST_ACCOUNT_SHARED` 审计事件。
4. DUAL_APPROVAL（`WHITELIST_CREATE`）：为每个资产提交一条审批申请，`proposed_data` 含规范化后的整行值及 `shared_account_reason`。

响应：201 `{ entries: WhitelistEntry[], requestIds: [] }`；审批模式 202 `{ entries: [], requestIds: string[] }`。
错误：409 `ACCOUNT_SHARED`；409 `DUPLICATE_WHITELIST_ENTRY`（同客户同账户同资产已有启用条目）；422 账户格式错误。任一资产失败则全部回滚。

### 3.7 GET /whitelist/:entryId/assets

返回与该条目同一客户、同一账户的全部条目（启用与停用），按币种排序。404 `WHITELIST_ENTRY_NOT_FOUND`。

### 3.8 POST /whitelist/:entryId/assets

| 请求 | `currencies`（同 3.6）、`reason`、`sharedAccountReason` |
|---|---|
| 处理 | 以该条目的客户、类型、名称、备注、账户信息为模板，走 3.6 的创建逻辑；该条目本身带共用原因且请求未给出时沿用 |
| 响应 / 错误 | 同 3.6；404 `WHITELIST_ENTRY_NOT_FOUND` |

### 3.9 PATCH /whitelist/:entryId

| 字段 | 限制 |
|---|---|
| label | 1–200 |
| note | ≤ 1000 |
| status | ACTIVE / DISABLED |
| sharedAccountReason | 重新启用且账户被其他客户使用时必填 |
| reason | 审批模式必填 |

| 规则 | 内容 |
|---|---|
| 不可改 | 类型、账户信息、客户、币种 |
| 空修改 | 返回 400 `VALIDATION_FAILED` |
| 免审批 | 请求只含 `status = DISABLED`：立即生效 |
| 审批 | 其余修改（含启用）在 `WHITELIST_UPDATE` 为 DUAL_APPROVAL 时返回 202 |
| 重新启用 | 先查其他客户是否使用同一账户；有且无 `sharedAccountReason` 返回 409 `ACCOUNT_SHARED`；有则原因写入条目并写 `WHITELIST_ACCOUNT_SHARED` 审计 |
| 客户已关闭 / 已删除 | 数据库拒绝启用 |
| 错误 | 404 `WHITELIST_ENTRY_NOT_FOUND`；409 `DUPLICATE_WHITELIST_ENTRY` |
| 响应 | 200 返回 WhitelistEntry |

## 4. 与本模块交互的其他接口

| 方法 路径 | 权限 | 前端 | 与本模块的关系 |
|---|---|---|---|
| GET `/approvals/required` | 审批队列相关权限 | 客户页、白名单页、手工录入页各表单 | 返回各审批类型是否为 DUAL_APPROVAL，用于决定是否显示“原因”框与“提交审批”按钮 |
| POST `/approvals/:id/approve`、`/reject` | 对应类型的批准权限 | 审批队列页 | 批准 `CUSTOMER_CREATE` / `CUSTOMER_UPDATE` / `WHITELIST_CREATE` / `WHITELIST_UPDATE`：在批准人事务内执行与直接操作相同的写入 |
| GET `/security-policy`、PUT `/security-policy` | `SECURITY_POLICY_MANAGE` | Access policy 页 | 字段 `closedCustomerRetentionDays`（1–3650）决定已关闭客户保留天数 |
| GET `/approval-policy`、PUT `/approval-policy/:requestType` | `SECURITY_POLICY_MANAGE` | Access policy 页 Approval Setting | 设置 4 类审批模式 |
| GET `/deposits/:txnId/sender` | `DEPOSIT_RESOLVE` | 待确认抽屉“加入白名单” | 返回未匹配入金发送方的完整账户信息 |
| POST `/deposits/:txnId/whitelist-sender` | `DEPOSIT_RESOLVE` | 待确认抽屉“确认加入白名单” | 仅限等待原因为 NO_CUSTOMER_MATCH 的入金，且条目类型须与入金类型一致；调用 3.6 创建条目（资产为入金币种）；响应 `{ entryId }` 或 `{ requestId }` |
| POST `/deposits/manual` | `DEPOSIT_MANUAL_ENTRY` | 手工录入页 | 请求带 `whitelistEntryId` 时，服务端用该条目的账户信息填充发送方；条目须启用且类型与入金类型一致 |

## 5. 后台处理（无前端交互）

| 处理 | 触发 | 功能 |
|---|---|---|
| 白名单清扫 | 每 5 分钟；每次手工录入提交前 | 停用所有“客户为已关闭 / 已删除但条目仍启用”的条目，操作人为 SYSTEM，写变更历史与审计 |
| 已关闭客户删除 | 每小时 | 把状态为 CLOSED 且最后修改时间早于“保留天数”的客户改为 DELETED，同时停用其白名单条目；逐个客户单独事务，操作人为 SYSTEM |
| 入金客户匹配 | 匹配引擎（每 5 分钟及手工录入后立即） | 读取启用的白名单条目：账户相同即候选；多个客户 → 待确认（MULTIPLE_CUSTOMERS）；客户非启用或无 RooRooEx 账户 → 待确认（CUSTOMER_SUSPENDED）；同客户多条目优先选币种相同者 |
| 余额更新 | 入金入账成功后 | 以 RooRooEx 返回值写入 `ledger_balance`（source = DEPOSIT） |

清扫与删除仅在匹配引擎开关 `MATCH_ENGINE_ENABLED` 打开时运行。

## 6. 错误码

| code | HTTP | 场景 |
|---|---|---|
| VALIDATION_FAILED | 400 | 字段不合法、空修改、类型字段混用 |
| REASON_REQUIRED | 400 | 审批模式未带 reason |
| PERMISSION_DENIED | 403 | 无权限 |
| CUSTOMER_NOT_FOUND / WHITELIST_ENTRY_NOT_FOUND | 404 | |
| DUPLICATE_LEDGER | 409 | 三个 ledger 字段已被其他客户使用 |
| LEDGER_IN_USE | 409 | 已有入金匹配到该客户，ledger 字段不可改 |
| CUSTOMER_HAS_OPEN_DEPOSITS | 409 | 关闭客户时存在非 DONE / FAILED 入金 |
| ACCOUNT_SHARED | 409 | 账户已被其他客户使用，需提供 sharedAccountReason |
| DUPLICATE_WHITELIST_ENTRY | 409 | 同客户同账户同资产已有启用条目 |
| ROOROO_SYNC_FAILED / BALANCE_REFRESH_FAILED | 502 | RooRooEx 同步 / 刷新失败 |
