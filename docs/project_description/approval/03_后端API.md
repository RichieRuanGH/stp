# Approval 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie。所有写请求需带 `X-Requested-With` 头。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 队列权限 | 审批队列接口要求拥有以下任一权限：`USER_MANAGE`、`CUSTOMER_EDIT`、`CUSTOMER_APPROVE`、`DEPOSIT_RESOLVE`、`DEPOSIT_APPROVE` |
| 可见范围 | 自己提出的申请，加上自己有提出权限或批准权限的类型的申请 |
| 审批设置权限 | `SECURITY_POLICY_MANAGE` |
| 处理规则 | 不能处理自己提出的申请；批准、拒绝须有该类型的批准权限；只有提出人可以撤回；只能处理待审批的申请 |
| 事务 | 批准时，决定与业务变更在同一个事务内；任何一步被拒绝则整体回滚，申请保持待审批 |
| 分页 | `limit` 1–100（默认 50），`offset` ≥ 0 |
| 通用错误 | 400 `VALIDATION_FAILED`；401 未登录；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| GET `/approvals` | 队列权限 | 审批队列页列表与抽屉 | 申请列表 |
| GET `/approvals/counts` | 队列权限 | 菜单“Approvals”上的数量 | 等待我处理的数量 |
| GET `/approvals/required` | 队列权限 | 所有业务页表单 | 各类型是否为双人审批 |
| POST `/approvals/:requestId/approve` | 队列权限 + 批准权限 | 抽屉“批准并执行变更” | 批准并执行变更 |
| POST `/approvals/:requestId/reject` | 队列权限 + 批准权限 | 抽屉“拒绝” | 拒绝 |
| POST `/approvals/:requestId/cancel` | 队列权限 | 抽屉“撤回这条请求” | 提出人撤回 |
| GET `/approval-policy` | SECURITY_POLICY_MANAGE | Access policy 页 Approval Setting | 各类型当前模式 |
| PUT `/approval-policy/:requestType` | SECURITY_POLICY_MANAGE | Approval Setting 的切换按钮 | 修改某类型的模式 |
| GET `/security-policy` | SECURITY_POLICY_MANAGE | Access policy 页安全策略表单 | 读安全策略（含审批过期小时数） |
| PUT `/security-policy` | SECURITY_POLICY_MANAGE | 安全策略表单“保存” | 修改安全策略（含审批过期小时数） |

提交申请没有独立接口：各业务接口（客户、白名单、手工录入、待确认、用户）在对应类型为双人审批时，由服务端提交申请并返回 202。

## 3. 审批队列

### 3.1 GET /approvals

| 查询 | 规则 |
|---|---|
| status | PENDING / APPROVED / REJECTED / CANCELLED / EXPIRED |
| type | 审批类型 |
| mine | `true` 时只返回自己提出的 |
| limit、offset | 分页 |

排序：待审批在前，其次按提出时间倒序。响应 `{ rows: Approval[], total }`。

Approval：

| 字段 | 说明 |
|---|---|
| requestId、type、typeName、status | |
| target | 对象简述：客户名、条目名、入金交易号、目标用户名、角色名、申请里的用户名、手工录入的交易号，用 ` · ` 连接 |
| reason | 提出原因 |
| requestedBy、requestedAt | 提出人姓名、时间 |
| decidedBy、decidedAt、decisionNote | 处理人、时间、意见 |
| proposed | 拟写入的字段；嵌套内容保留为对象 |
| before | 修改前的值；新建类为 null |
| canDecide | 待审批、非本人提出、且当前用户有该类型批准权限 |
| canCancel | 待审批且是本人提出 |

`proposed`、`before` 中的账号、地址等敏感字段，对没有 `CUSTOMER_VIEW_FULL` 的用户打码。

### 3.2 GET /approvals/counts

响应 `{ pendingForMe }`：状态待审批、非本人提出、当前用户有该类型批准权限的数量。

### 3.3 GET /approvals/required

响应 `{ <类型>: true | false }`，true 表示该类型当前为双人审批。

### 3.4 POST /approvals/:requestId/approve

| 请求 | `note`（可选，≤ 1000） |
|---|---|
| 处理 | 见下方批准流程 |
| 响应 | `{ type }`；批准新建用户或重置密码时另含 `temporaryPassword`、`username`（一次性密码，只在此响应出现，`Cache-Control: no-store`） |

批准流程（同一事务）：
1. 锁定申请行；不是待审批返回 409 `REQUEST_ALREADY_DECIDED`。
2. 提出人 = 当前用户 → 403 `CANNOT_DECIDE_OWN_REQUEST`；没有批准权限 → 403 `PERMISSION_DENIED`。
3. 该类型没有批准处理 → 501 `NO_HANDLER`。
4. 申请改为 APPROVED（处理人、意见）；数据库写入处理时间和当前事务 ID；已过期的申请被数据库拒绝。
5. 写 `APPROVAL_APPROVED` 审计事件。
6. 执行该类型的批准处理（见第 5 节），业务表的数据库检查要求本事务内有匹配的已批准申请。
7. 提交；之后执行该类型的提交后处理（手工录入：触发匹配与入账；失败只记日志，不影响批准）。

| 错误 | 含义 |
|---|---|
| 404 `REQUEST_NOT_FOUND` | |
| 409 `REQUEST_ALREADY_DECIDED` | |
| 403 `CANNOT_DECIDE_OWN_REQUEST`、`PERMISSION_DENIED` | |
| 422 `BUSINESS_RULE_REFUSED` | 数据库拒绝了变更（例如申请已过期、业务规则不满足）；message 为数据库给出的原因，申请保持待审批 |

### 3.5 POST /approvals/:requestId/reject

| 请求 | `note`（必填，1–1000） |
|---|---|
| 处理 | 校验同批准的 1、2；申请改为 REJECTED；写 `APPROVAL_REJECTED` 审计事件；不执行任何变更 |
| 响应 | `{ ok: true }` |
| 错误 | 404；409 `REQUEST_ALREADY_DECIDED`；403 `CANNOT_DECIDE_OWN_REQUEST`、`PERMISSION_DENIED` |

### 3.6 POST /approvals/:requestId/cancel

| 处理 | 只有提出人、且申请待审批；申请改为 CANCELLED（处理人 = 提出人）；写 `APPROVAL_CANCELLED` 审计事件；不执行任何变更 |
|---|---|
| 响应 | `{ ok: true }` |
| 错误 | 404；409 `REQUEST_ALREADY_DECIDED`；403 `NOT_YOUR_REQUEST` |

## 4. 审批设置

### 4.1 GET /approval-policy

响应 `{ rows: [{ requestType, name, description, mode, locked, updatedAt }] }`，按类型顺序。`mode` 为 LOG_ONLY / DUAL_APPROVAL；`locked` 为 true 的类型（目前只有 `DEPOSIT_ASSIGN_CUSTOMER`）不能设为双人审批。`RISK_OVERRIDE` 可以切换：DUAL_APPROVAL 表示本地放行始终可用（默认），LOG_ONLY 表示已关闭，不表示可以单人放行；它始终是申请加另一人批准。

### 4.2 PUT /approval-policy/:requestType

| 请求 | `mode`：LOG_ONLY / DUAL_APPROVAL |
|---|---|
| 处理 | 同一事务内先写 `MAKER_CHECKER_SETTING_CHANGED` 审计事件（before、after 含模式），再更新设置行；模式未变则不写入。立即生效；已在等待中的申请不受影响 |
| 响应 | `{ ok: true }` |
| 错误 | 404 `REQUEST_TYPE_NOT_FOUND`；422 `NOT_AVAILABLE_YET`（locked 类型设为 DUAL_APPROVAL） |

### 4.3 /security-policy 中与审批相关的字段

| 字段 | 限制 |
|---|---|
| approvalExpiryHours | 整数 1–168，或 `null`（永不过期）；`PUT` 时可只带该字段 |

修改写 `RECORD_UPDATED` 审计事件。新提交的申请按当时的小时数计算 `expires_at`。

## 5. 审批类型与批准时的处理

| 类型 | 由哪个接口提交 | proposed_data | 批准时执行 |
|---|---|---|---|
| CUSTOMER_CREATE | POST `/customers`；POST `/customers/sync-from-rooroo` | customer_id、customer_name、ledger_provider、ledger_cpty_org、ledger_cpty_account、status = ACTIVE、note | 新建客户，写变更历史与审计；创建人记为提出人 |
| CUSTOMER_UPDATE | PATCH `/customers/:customerId`（只含“暂停 / 关闭”的请求除外） | 被修改的字段（customer_name、note、status、ledger_*）；before_data 为原值 | 修改客户；改为 CLOSED 时同事务停用其白名单 |
| WHITELIST_CREATE | POST `/whitelist`；POST `/whitelist/:entryId/assets`；POST `/deposits/:txnId/whitelist-sender` | entry_id、customer_id、entry_type、label、currency、status = ACTIVE、账户字段、note、shared_account_reason；每个资产一条申请 | 新建白名单条目，写变更历史与审计 |
| WHITELIST_UPDATE | PATCH `/whitelist/:entryId`（只含“停用”的请求除外） | label、note、status、shared_account_reason 中被修改的；before_data 为原值 | 修改条目 |
| DEPOSIT_ASSIGN_CUSTOMER | 无（固定 LOG_ONLY） | customer_id | 无处理，批准返回 501 `NO_HANDLER` |
| MANUAL_CONFIRM | POST `/deposits/:txnId/confirm-credited` | rooroo_deposit_id | 确认已入账：写人工查询记录、RooRoo 记录、MANUAL 配对，入金转 DONE |
| MANUAL_ENTRY | POST `/deposits/manual` | kind = DEPOSIT、event_id（幂等键）、payload（完整录入内容） | 保存原始报文、转换并写入入金（录入人为提出人）；提交后触发匹配与入账 |
| USER_CREATE | POST `/users` | user_id、username、display_name、email、user_type、status | 新建用户与登录凭据，生成一次性密码并在批准响应返回 |
| USER_REACTIVATE | POST `/users/:userId/reactivate` | status = ACTIVE | 重新启用用户 |
| ROLE_GRANT | POST `/users/:userId/roles` | role_id | 授予角色 |
| CREDENTIAL_RESET | POST `/users/:userId/reset-credential` | action = RESET_PASSWORD | 重置密码、生成一次性密码、结束该用户全部会话 |
| RISK_OVERRIDE | POST `/risk/subjects/:kind/:id/override-request` | review_id、payload_hash、subject{kind,id}、理由；另含供阅读的 transaction_id、customer、amount、timed_out_times | 在批准人的事务里重新核对放行条件，把超时的风控审核置为 APPROVED（来源 LOCAL_APPROVAL），写 `RISK_OVERRIDE_APPROVED` 审计；提交后触发应用风控决定。始终两人；审批设置为关闭时，申请和批准都返回 409 `OVERRIDE_NOT_ALLOWED` |

批准处理在批准人的事务内执行；业务行的“操作人 / 更新人”记为申请提出人，批准人记入变更历史的批准人列和审计事件。

## 6. 提交申请（服务端）

各业务服务在类型为双人审批时调用统一的提交逻辑：

1. 校验提出人有该类型的提出权限，否则 403 `PERMISSION_DENIED`。
2. 业务服务要求 `reason` 非空，否则 400 `REASON_REQUIRED`。
3. 插入状态 PENDING 的申请；数据库写入提出时间和过期时间。
4. 写 `APPROVAL_REQUESTED` 审计事件。
5. 同一对象已有待审批申请时，数据库唯一索引拒绝，返回 409 `REQUEST_ALREADY_PENDING`。
6. 业务接口返回 202 `{ requestId, status: "PENDING" }`（白名单新增、添加资产返回 `requestIds` 数组）。

## 7. 与其他接口的关系

| 接口 | 关系 |
|---|---|
| 客户、白名单、入金、用户的写接口 | 提交申请，返回 202；各自的文档说明 |
| GET `/users`、`/customers`、`/whitelist` | 批准后前端刷新这些列表 |
| 审计查询（后台） | 申请相关事件均带 `approval_request_id` |

## 8. 没有后台处理

当前没有定时任务：不会自动把过期申请标记为 EXPIRED，也不会通知批准人。过期的待审批申请仍显示为待审批，批准时被数据库拒绝。

## 9. 错误码

| code | HTTP | 场景 |
|---|---|---|
| REQUEST_NOT_FOUND | 404 | 申请不存在 |
| REQUEST_TYPE_NOT_FOUND | 404 | 审批类型不存在 |
| REQUEST_ALREADY_DECIDED | 409 | 申请已不是待审批 |
| REQUEST_ALREADY_PENDING | 409 | 同一对象已有待审批申请 |
| CANNOT_DECIDE_OWN_REQUEST | 403 | 处理自己提出的申请 |
| NOT_YOUR_REQUEST | 403 | 撤回别人的申请 |
| PERMISSION_DENIED | 403 | 没有提出或批准权限 |
| REASON_REQUIRED | 400 | 双人审批下未填原因 |
| NO_HANDLER | 501 | 该类型没有批准处理 |
| NOT_AVAILABLE_YET | 422 | 该类型不能设为双人审批 |
| BUSINESS_RULE_REFUSED | 422 | 数据库拒绝了变更，message 为原因 |
