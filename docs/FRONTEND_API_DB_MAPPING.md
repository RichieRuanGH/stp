# 前端页面 ↔ API ↔ 数据库字段 对照

> 面向:要改某个页面、接口或表字段,需要知道「这个值从哪来、到哪去」的工程师。
> 代码快照:2026-10-13(客户账本与单一账号标识已更新)。按页面/控件查阅见 [CONSOLE_CONTROLS_API_DB.md](CONSOLE_CONTROLS_API_DB.md)。
> 原快照:2026-10-09。所有字段名、路径、权限都取自当前代码与真实数据库,不是设计稿。
> 配套文档:[PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)(整体结构、表、模块);
> [openapi.json](openapi.json)(同一组接口的 OpenAPI 文档,从代码自动生成;开发环境下也可在
> 运行中的 API 打开 `/api/docs`)。

---

## 0. 怎么读这份文档

### 一次调用经过的层

```text
页面组件 (pages/*)
  └─ 调用 api/*.ts 里的函数              ← 控制台的「唯一数据边界」:camelCase、控制台自己的叫法
       └─ http.ts 的 api.get/post/patch   ← 统一加 cookie、X-Requested-With、错误转换
            └─ HTTP  /api/v1/...
                 └─ Controller + DTO       ← 校验请求形状;未声明的字段直接 400
                      └─ Service            ← 业务规则、事务(withTx)、审计
                           └─ Repository / 数据库函数 / 触发器
                                └─ schema.table.column   ← snake_case
```

每个功能下面都按这个顺序给出对照表。**「控制台字段」与「API 字段」不一定同名**,两者在 `apps/console/src/api/*.ts` 里互相翻译,这是唯一做翻译的地方。

### 所有调用都遵守的约定

| 约定     | 位置                                | 说明                                                                              |
| -------- | ----------------------------------- | --------------------------------------------------------------------------------- |
| 会话     | `http.ts` `credentials: 'include'`  | 会话是 httpOnly cookie(默认名 `stp_session`),前端读不到,只随请求发出              |
| CSRF     | `http.ts` 自动加 `X-Requested-With` | 所有非 GET 请求必须带,否则 403 `CSRF_HEADER_MISSING`(登录接口也一样)              |
| 错误体   | 恒为 `{ code, message, requestId }` | 前端抛出 `ApiError`,**页面只按 `code` 分支,不按文字**                             |
| 断网     | `http.ts`                           | fetch 失败统一成 `code = API_UNREACHABLE`,`status = 0`                            |
| 会话过期 | `http.ts` `onUnauthorized`          | 任何接口返回 401 时通知 `auth-state` 退回登录页(`/auth/me` 与 `/auth/login` 除外) |
| 金额     | 全链路                              | JSON 中是**字符串**,数据库是 `numeric(38,18)`;前端 ESLint 禁止转成 number         |
| 命名     | API 边界                            | 数据库 snake_case → API/控制台 camelCase,`api/` 之外看不到 snake_case             |
| 分页     | 列表接口                            | `limit`(1–100,默认 50)、`offset`(默认 0);未声明的查询参数一律 400                 |
| 追踪     | 响应头 `x-request-id`               | 同一个 id 写进日志和 `audit.event_log.request_id`                                 |

---

## 1. 页面 → API 速查

| 页面 / 组件                            | 控制台函数(`api/*.ts`)                                                                                                                            | HTTP                                                            | 所需权限                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------- |
| 登录页 `LoginPage`                     | `signIn`                                                                                                                                          | `POST /api/v1/auth/login`                                       | 公开                                |
| 全局 `auth-state`                      | `currentSession`                                                                                                                                  | `GET /api/v1/auth/me`                                           | 需会话                              |
| 顶栏退出 `auth-state`                  | `signOut`                                                                                                                                         | `POST /api/v1/auth/logout`                                      | 需会话                              |
| 手工录入 `ManualEntryPage`             | `createManualDeposit`                                                                                                                             | `POST /api/v1/deposits/manual`                                  | `DEPOSIT_MANUAL_ENTRY`              |
| 入金交易 `DepositsPage`                | `listDeposits`                                                                                                                                    | `GET /api/v1/deposits`                                          | `DEPOSIT_VIEW`                      |
| 入金交易(阶段计数)                     | `depositCounts`                                                                                                                                   | `GET /api/v1/deposits/counts`                                   | `DEPOSIT_VIEW`                      |
| 入金详情抽屉 `DepositDetail`           | 无(用列表行数据)                                                                                                                                  | —                                                               | —                                   |
| 待确认 `WaitingConfirmPage`            | `listWaitingConfirm`                                                                                                                              | `GET /api/v1/deposits/waiting`                                  | `DEPOSIT_VIEW`                      |
| 待确认处理 `ResolvePanel`              | `rematchDeposit`                                                                                                                                  | `POST /api/v1/deposits/:txnId/rematch`                          | `DEPOSIT_RESOLVE`                   |
| 待确认处理 `ResolvePanel`              | `markDepositFailed`                                                                                                                               | `POST /api/v1/deposits/:txnId/fail`                             | `DEPOSIT_RESOLVE`                   |
| 待确认处理 `ResolvePanel`              | `getResolution` / `retryDepositCredit` / `confirmDepositCredited` / `editWaitingDeposit` / `whitelistDepositSender`                               | 见 §5.4                                                         | `DEPOSIT_RESOLVE`                   |
| 入金详情 `DepositDetail`(处理历史)     | `getDepositHistory`                                                                                                                               | `GET /api/v1/deposits/:txnId/history`                           | `DEPOSIT_VIEW`                      |
| 客户 `CustomersPage`                   | `listCustomers` / `customerCounts`                                                                                                                | `GET /api/v1/customers`、`/counts`                              | `CUSTOMER_VIEW`                     |
| 客户 `CustomersPage`                   | `createCustomer` / `updateCustomer`                                                                                                               | `POST /api/v1/customers`、`PATCH /:customerId`                  | `CUSTOMER_EDIT`                     |
| 客户 `CustomersPage`(同步 RooRoo 客户) | `syncCustomersFromRooRoo`                                                                                                                         | `POST /api/v1/customers/sync-from-rooroo`                       | `CUSTOMER_EDIT`                     |
| 客户 `CustomersPage`(刷新余额)         | `refreshCustomerBalances`                                                                                                                         | `POST /api/v1/customers/refresh-balances`                       | `CUSTOMER_EDIT`                     |
| 用户 `UsersPage`                       | `listUsers` / `createUser` / `updateUser` / `disableUser` / `reactivateUser` / `grantRole` / `revokeRole` / `resetCredential` / `endUserSessions` | `/api/v1/users…`(见 CONSOLE_CONTROLS §8B)                       | `USER_MANAGE`                       |
| 角色 `RolesPage`                       | `listRoles` / `listPermissions` / `createRole` / `updateRole` / `deleteRole`                                                                      | `/api/v1/roles…`、`/api/v1/permissions`(§8C)                    | `ROLE_MANAGE`(读也可 `USER_MANAGE`) |
| 访问策略 `AccessPolicyPage`            | `getSecurityPolicy` / `updateSecurityPolicy` / `listApprovalPolicy` / `setApprovalMode`                                                           | `/api/v1/security-policy`、`/api/v1/approval-policy…`(§8D)      | `SECURITY_POLICY_MANAGE`            |
| 审批队列 `ApprovalsPage`               | `listApprovals` / `approvalCounts` / `approvalsRequired` / `approveRequest` / `rejectRequest` / `cancelRequest`                                   | `/api/v1/approvals…`(§8E)                                       | 任一提出/审批权限                   |
| 修改密码 `ChangePasswordPage`          | `changePassword`                                                                                                                                  | `POST /api/v1/auth/change-password`(§8F)                        | 登录即可                            |
| 白名单 `WhitelistPage`                 | `listWhitelist` / `whitelistCounts`                                                                                                               | `GET /api/v1/whitelist`、`/counts`                              | `CUSTOMER_VIEW`                     |
| 白名单 `WhitelistPage`                 | `listCustomers`(选客户用)                                                                                                                         | `GET /api/v1/customers`                                         | `CUSTOMER_VIEW`                     |
| RooRooEx 连接 `RooRooConnectionPage`   | `getRooRooConnection` / `saveRooRooConnection` / `testRooRooLogin`                                                                                | `GET` / `PUT /api/v1/rooroo-ex/connection`、`POST …/test-login` | `CHANNEL_MANAGE`                    |
| 白名单 `WhitelistPage`                 | `createWhitelistEntry` / `updateWhitelistEntry`                                                                                                   | `POST /api/v1/whitelist`、`PATCH /:entryId`                     | `CUSTOMER_EDIT`                     |
| 系统选择 `ChoosePage`、17 个占位页     | 无                                                                                                                                                | —                                                               | —                                   |

---

## 2. 登录与会话

### `POST /api/v1/auth/login`

| 请求字段   | 校验       | 用于                                                            |
| ---------- | ---------- | --------------------------------------------------------------- |
| `username` | 1–100 字符 | 查 `iam.user_account.username`                                  |
| `password` | 1–400 字符 | 与 `iam.local_credential.password_hash` 比对(Argon2id + pepper) |

**读**:`iam.user_account`(状态须 ACTIVE、类型须 HUMAN)、`iam.local_credential`(`password_hash`、`failed_attempts`、`locked_until`)、`iam.security_policy`(超时、失败次数上限、锁定时长、是否单会话)、`iam.user_role` + `iam.role_permission`(算权限)。

**写**:

- 成功:`iam.session` 新行(`token_hash` = token 的 SHA-256、`client_ip`、`user_agent`、`absolute_expires_at`);单会话策略下把该用户其它会话标记为 `REPLACED`;`iam.local_credential.failed_attempts` 清零;审计 `LOGIN_SUCCEEDED`。
- 失败:`failed_attempts + 1`,达到上限则写 `locked_until`;审计 `LOGIN_FAILED`(原因写在 `detail` 中,如账号已锁定)。

**响应** → 控制台 `Session`:

| 响应字段           | 来源                                                        |
| ------------------ | ----------------------------------------------------------- |
| `user.userId`      | `iam.user_account.user_id`                                  |
| `user.username`    | `iam.user_account.username`                                 |
| `user.displayName` | `iam.user_account.display_name`                             |
| `permissions[]`    | 该用户所有角色的 `iam.role_permission.permission_code` 去重 |

token **只在 `Set-Cookie` 里**,不在响应体。

### `GET /api/v1/auth/me`

返回同样的 `{ user, permissions, roles }`(`roles` 是 `iam.role.role_code`,如 `ADMIN`;控制台顶栏显示角色、导航按它决定显示哪些菜单)。每次带会话的请求都会刷新 `iam.session.last_seen_at`(空闲超时从这里算);超出空闲或绝对时限时,会话被标记为 `IDLE_TIMEOUT` / `ABSOLUTE_TIMEOUT`;用户已被停用时标记为 `USER_DISABLED`。三种情况都返回 401。

### `POST /api/v1/auth/logout`

写 `iam.session.ended_at`、`end_reason = 'LOGOUT'`,审计 `LOGOUT`,清除 cookie。

---

## 3. 手工录入 `POST /api/v1/deposits/manual`

这是字段走得最长的一条链:**表单 → 控制台输入对象 → 请求体 → 统一报文 → 入金表列**。

### 3.1 请求头

| 头                 | 来源                                                                         | 落库                       |
| ------------------ | ---------------------------------------------------------------------------- | -------------------------- |
| `Idempotency-Key`  | 控制台按「本次请求内容」生成:内容不变则重试复用同一个 key,内容一改就换新 key | `raw.raw_message.event_id` |
| `X-Requested-With` | `http.ts` 自动                                                               | —                          |

### 3.2 字段对照(公共)

| 表单字段(`id`)                  | 控制台 `ManualDepositInput`  | 请求体                                             | `UnifiedDepositMessage` | `stp.deposit_transaction` 列                                                                                                             |
| ------------------------------- | ---------------------------- | -------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 入金类型(分段按钮)              | `kind`                       | `rail`                                             | `rail`                  | `rail`                                                                                                                                   |
| 交易号 `transactionId`          | `transactionId`              | `transactionId`                                    | `providerTxnId`         | `provider_txn_id`。**同时是入账时发给 Integral 的 `externalTransactionId`**,所以只允许字母、数字、`_` `.` `-`,1–64 位(前端和 API 都校验) |
| 资产或币种 `asset`              | `asset`                      | `currency`                                         | `currency`              | `currency`                                                                                                                               |
| 总金额 `grossAmount`            | `grossAmount`                | `amount`                                           | `amount`                | `amount`                                                                                                                                 |
| 手续费 `fee`                    | `fee`                        | `feeAmount`(空则不发)                              | `feeAmount`             | `fee_amount`                                                                                                                             |
| 到账时间 `occurredAt`           | `occurredAt`(本地时间转 ISO) | `occurredAt`                                       | `occurredAt`            | `occurred_at`                                                                                                                            |
| 我方收款账户 `receivingAccount` | `receivingAccount`           | 法币:`receivingAccount`<br>加密:`receivingAddress` | 同左                    | `receiving_account` / `receiving_address`                                                                                                |
| 备注 `note`                     | `note`                       | `note`                                             | `note`                  | **不在本表**,写入 `stp.status_history.note`(NULL → NEW 那一行)                                                                           |
| (渠道,固定显示 MANUAL)          | `channel`                    | **不发送**,服务端固定                              | —                       | `channel_code = 'MANUAL'`                                                                                                                |
| —                               | —                            | —                                                  | 适配器固定 `COMPLETED`  | `provider_status`                                                                                                                        |
| —                               | —                            | —                                                  | —                       | `adaptor_version = 'manual-3'`                                                                                                           |

### 3.3 付款账户:从白名单选,不再手输

控制台的付款账户是下拉选择:选中白名单条目后只发送 `whitelistEntryId`。**API 按该条目补全发送方字段**——法币补 `senderInstitutionCode` + `senderAccountNumber`(条目有户名且请求没给 `senderAccountName` 时补户名),加密补 `network` + `senderAddress` + `memoTag`——所以浏览器从不持有完整账号。

| 请求字段            | 说明                                                                                   | 入金表列                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `whitelistEntryId`  | 白名单条目 id(UUID)。条目必须**启用**且种类与入金一致(法币 ↔ 银行账户,加密 ↔ 加密地址) | 补全出的 `sender_institution_code` / `sender_account_number` / `sender_account_name` 或 `network` / `sender_address` / `memo_tag` |
| `senderAccountName` | 法币,可选;不填则用条目的户名                                                           | `sender_account_name`                                                                                                             |
| `reference`         | 法币,可选                                                                              | `reference`                                                                                                                       |
| `txHash`            | 加密,必填                                                                              | `tx_hash`                                                                                                                         |

与 `whitelistEntryId` **二选一**:同时给出 `senderInstitutionCode` / `senderAccountNumber` / `senderAddress` / `memoTag` 返回 400。仍支持不带 `whitelistEntryId`、直接给账号字段的老写法(API 不变),但控制台不再提供手输。保存的原始报文是**实际生效的请求**:条目 id 加上补全出的账号,重复请求按它比较。

错误:`422 WHITELIST_ENTRY_NOT_FOUND`(无此条目)、`422 WHITELIST_ENTRY_NOT_USABLE`(条目已停用)、`422 WHITELIST_ENTRY_WRONG_KIND`(种类不符)。

### 3.4 选择器用到的白名单查询

`GET /api/v1/whitelist`(权限 `CUSTOMER_VIEW`,账号仍是遮蔽的)新增三个精确过滤:`currency`(忽略大小写)、`network`、`institutionCode`;`search` 仍只模糊匹配名称、客户名、户名,**不匹配账号/地址**。`GET /api/v1/whitelist/facets?entryType=` 返回启用条目的 `{ currencies, networks, institutionCodes }`,供过滤下拉使用,不含任何账号或地址。

### 3.5 一次录入在同一个事务里写哪些表

| 表                        | 写入内容                                                                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `raw.raw_message`         | `channel_code = MANUAL`、`source_address = CONSOLE`、`event_id`(幂等键或 UUIDv7)、`payload_text` / `payload`(校验后的请求体)、`entered_by`(会话里的用户,**不取自请求体**)、`received_at`、`adaptor_result`(`CONVERTED` 或 `PARSE_FAILED`) |
| `stp.deposit_transaction` | 上表各列;`status = NEW`                                                                                                                                                                                                                   |
| `stp.status_history`      | `NULL → NEW`,`changed_by` = 录入人,`note` = 表单备注                                                                                                                                                                                      |
| `audit.event_log`         | `DEPOSIT_MANUAL_ENTERED`(指向原始报文)+ `RECORD_CREATED`(指向入金)                                                                                                                                                                        |
| `raw.adaptor_error`       | **仅失败时**:原因(开发可读的原文)                                                                                                                                                                                                         |

### 3.6 响应与页面行为

| HTTP | `code`                                                       | 页面表现                                              | 数据库结果                                |
| ---- | ------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------- |
| 201  | —                                                            | 「已录入入金:<交易号链接>,5 分钟内匹配客户」,清空表单 | 全部写入                                  |
| 200  | —                                                            | 同上(同一个 key 的重放)                               | 无新写入                                  |
| 409  | `DUPLICATE_TRANSACTION_ID`                                   | 交易号下方提示「已录入过」                            | **什么都不存**                            |
| 409  | `DUPLICATE_TX_HASH`                                          | 交易哈希下方提示「已录入过」                          | 什么都不存                                |
| 422  | `DEPOSIT_NOT_UNDERSTOOD`                                     | 显示服务端给出的原因,保留表单                         | 原始报文 `PARSE_FAILED` + `adaptor_error` |
| 422  | `IDEMPOTENCY_KEY_REUSED`                                     | (控制台不会触发)                                      | 无                                        |
| 403  | `CHANNEL_DISABLED` / `SOURCE_DISABLED` / `PERMISSION_DENIED` | 显示服务端文字                                        | 什么都不存                                |
| 0    | `API_UNREACHABLE`                                            | 「无法确认是否已保存,可以放心再保存一次」;幂等键保留  | 不确定,重试安全                           |

成功响应体 = 下一节的 `Deposit` 对象 + `rawMessageId`。

### 3.7 `POST /api/v1/rooroo-ex/external-transaction-id`(交易号旁的「生成 ID」)

权限 `DEPOSIT_MANUAL_ENTRY`,无请求体,`Cache-Control: no-store`。服务端用已保存的 RooRooEx 连接调用 Integral 的 `getNewExternalTxId`(没有会话令牌时先登录,消耗一个 OTP),把结果原样返回;**不写任何表**。`mock` 模式下返回一个替身 ID。

| 答复                          | 含义                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------- |
| `200 { id }`                  | Integral 生成的新外部交易号,填入交易号框                                      |
| `502 EXTERNAL_ID_UNAVAILABLE` | 没有可用的 RooRooEx 连接,或 Integral 没给出 ID;页面显示原因并建议改用随机生成 |

前端另有「随机」方式:浏览器本地生成 `RooRoo_STP_` + 12 位大写十六进制,不发请求。两种方式都只是往交易号框里填值;真正保存时仍走 `POST /deposits/manual`,重复的交易号照旧返回 409 `DUPLICATE_TRANSACTION_ID`。

---

## 4. 入金交易列表与详情

### 4.1 `GET /api/v1/deposits`:查询参数

| 页面 URL 参数 | 控制台 `DepositQuery`  | API 参数  | SQL 条件                                                                                         |
| ------------- | ---------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `stage`       | `status`(`all` = 不传) | `status`  | `d.status = ?`                                                                                   |
| `reason`      | `reason`               | `reason`  | `d.wc_reason = ?`                                                                                |
| `q`           | `search`               | `search`  | `ILIKE` 匹配 `d.provider_txn_id`、`d.reference`、`c.customer_name`、`d.sender_account_name` 之一 |
| `channel`     | `channel`              | `channel` | `d.channel_code = ?`                                                                             |
| `kind`        | `kind`                 | `kind`    | `d.rail = ?`                                                                                     |

排序:`raw.raw_message.received_at` 倒序。搜索词中的 `% _ \` 会被转义。**账号与完整地址刻意不可搜索。**

### 4.2 `Deposit` 对象每个字段的来源

查询为 `stp.deposit_transaction d` 连接 `raw.raw_message m`、`customer.customer c`(左连)、`iam.user_account u`(左连,录入人)。

| `Deposit` 字段        | 数据库来源                                                                                  | 处理                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `txnId`               | `d.txn_id`                                                                                  | —                                                                                                               |
| `providerTxnId`       | `d.provider_txn_id`                                                                         | 列表「交易号」列显示它,不显示内部 id                                                                            |
| `receivedAt`          | `m.received_at`                                                                             | ISO                                                                                                             |
| `occurredAt`          | `d.occurred_at`                                                                             | ISO                                                                                                             |
| `channel`             | `d.channel_code`                                                                            | —                                                                                                               |
| `kind`                | `d.rail`                                                                                    | —                                                                                                               |
| `asset`               | `d.currency`                                                                                | 原样                                                                                                            |
| `grossAmount`         | `d.amount`                                                                                  | 去掉多余的尾随 0,至少保留两位小数,仍是字符串                                                                    |
| `fee`                 | `d.fee_amount`                                                                              | 同上,可空                                                                                                       |
| `senderDisplay`       | `d.sender_account_name`,没有则 `d.sender_address`                                           | 地址只显示 `****` + 后 4 位;都没有则 `—`                                                                        |
| `reference`           | `d.reference`                                                                               | —                                                                                                               |
| `network`             | `d.network`                                                                                 | —                                                                                                               |
| `txHashDisplay`       | `d.tx_hash`                                                                                 | 只显示 `****` + 后 4 位;法币为 null                                                                             |
| `enteredBy`           | `u.display_name`(`m.entered_by` → 用户)                                                     | webhook 入金为 null                                                                                             |
| `note`                | 子查询:`stp.status_history.note`(`from_status IS NULL` 那一行)                              | —                                                                                                               |
| `customerName`        | `c.customer_name`                                                                           | 未匹配为 null                                                                                                   |
| `customerId`          | `d.customer_id`                                                                             | —                                                                                                               |
| `rooRooTransactionId` | 子查询:`stp.deposit_match`(`match_status='MATCHED'`)→ `stp.rooroo_record.rooroo_deposit_id` | Integral 入账应答里的 `transactionId`;**入账前为 null**。列表只在 `status = DONE` 时显示,详情「客户匹配」区同样 |
| `status`              | `d.status`                                                                                  | —                                                                                                               |
| `waitingReason`       | `d.wc_reason`                                                                               | —                                                                                                               |
| `ageMinutes`          | 现在 − `m.received_at`                                                                      | 分钟,最小 0                                                                                                     |

**入金表里不出现在 API 里的列**:`raw_message_id`、`provider_status`、`adaptor_version`、`sender_institution_code` / `sender_account_number`(完整账号;API 只给遮蔽后的 `senderDisplay`)、`memo_tag`、`receiving_account`、`receiving_address`、`whitelist_entry_id`、`claimed_at`、`retry_count`、`next_retry_at`、`created_at`、`updated_at`、`row_version`。

### 4.3 `GET /api/v1/deposits/counts`

返回 `{ NEW, PROCESSING, WAITING_CONFIRM, DONE, FAILED, byReason: { <wc_reason>: n } }`,来自
`SELECT status, wc_reason, count(*) FROM stp.deposit_transaction GROUP BY status, wc_reason`。驱动页面顶部的阶段流水线。

### 4.4 详情抽屉 `DepositDetail`

**不调用接口**,直接使用列表里那一行的 `Deposit` 对象。显示:渠道、接收时间、付款方、Reference(法币)/ 网络 + 交易哈希(加密)、资产、总金额、录入人与备注(有值时)、客户。

---

## 5. 待确认

### 5.1 `GET /api/v1/deposits/waiting`

与 4.1 / 4.2 相同的查询和字段,区别只有两点:状态固定为 `WAITING_CONFIRM`;按 `m.received_at` **倒序**(最新的在最前,与入金交易页一致)。控制台目前只传 `reason`。

### 5.2 `POST /api/v1/deposits/:txnId/rematch`(重新匹配)

请求体可选 `{ customerId }`:多个客户命中时由操作人指定其一(必须是候选之一,否则 422 `CUSTOMER_NOT_A_CANDIDATE`),此时 `customer_match_attempt` 记为 `method='MANUAL'`、`matched_by` = 操作人,并写审计 `RECORD_CREATED`(`stp.customer_match_attempt`)。匹配成功后立即开始入账(与手工录入一样,受 `MATCH_ENGINE_ENABLED` 控制)。**仅当入金处于 `WAITING_CONFIRM` 时有效**,否则返回 409 `STATUS_CHANGED_MEANWHILE`。

| 步骤      | 读 / 写                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------- |
| 1         | `stp.deposit_transaction.status`:`WAITING_CONFIRM → PROCESSING`;`stp.status_history` 一行;审计 `DEPOSIT_STATUS_SET`   |
| 2         | 读 `stp.deposit_transaction` 的付款账号列,与 `customer.whitelist_entry`(ACTIVE)按列相等 join,再 ⋈ `customer.customer` |
| 3         | 写 `stp.customer_match_attempt`(结论)+ `stp.customer_match_candidate`(命中的每个条目)                                 |
| 4a 命中   | 回填 `customer_id`、`whitelist_entry_id`;状态保持 `PROCESSING`                                                        |
| 4b 未命中 | 清空上述三列;`PROCESSING → WAITING_CONFIRM` 并写入新的 `wc_reason`;历史 + 审计                                        |

响应 → 控制台 `RematchOutcome`:`{ txnId, result, status, reason }`,其中 `result` ∈ `MATCHED / NO_MATCH / MULTIPLE_CUSTOMERS / CUSTOMER_SUSPENDED`。整个过程在**一个事务**里,`changed_by` 是当前操作人。

### 5.3 `POST /api/v1/deposits/:txnId/fail`(标记失败)

| 请求字段 | 校验                   | 落库                      |
| -------- | ---------------------- | ------------------------- |
| `reason` | 去首尾空格后 1–1000 字 | `stp.status_history.note` |

写 `status: WAITING_CONFIRM → FAILED`(终态,之后数据库拒绝任何修改)+ 历史 + 审计 `DEPOSIT_STATUS_SET`。响应 `{ txnId, status: 'FAILED' }`。

### 5.4 待确认的其它操作(2026-10-15)

均需 `DEPOSIT_RESOLVE`,且仅当入金处于 `WAITING_CONFIRM`。

| 请求                                                               | 用途                           | 要点                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /deposits/:txnId/resolution`                                  | 判断它在等什么、能做什么       | 返回 `{ reason, note, customer, candidates[], failure }`;`failure.kind` ∈ NOT_READY / NOT_SENT / REFUSED / UNKNOWN / CREDITED,由 `rooroo_call_log` 和客户/资产/金额**实时**判断;REFUSED 带 Integral 的 `errorCode`;NOT_READY 带 `problems[]`(NO_ACCOUNT / NO_CURRENCY_MAP / BAD_AMOUNT)                                                                                                                                  |
| `POST /deposits/:txnId/retry` `{ resend? }`                        | RooRoo 失败后重新入账          | 同步等待 Integral。NOT_READY / NOT_SENT / REFUSED 直接发送;UNKNOWN 不带 `resend` 返回 409 `OUTCOME_UNKNOWN`,带 `resend:true` 用**同一外部交易号**再发;CREDITED 返回 422 `ALREADY_CREDITED`。把 `WAITING_CONFIRM → PROCESSING` 与领取入账**放在同一事务**里,避免被定时任务重新打回待确认。返回 `{ txnId, status, reason }`                                                                                                |
| `POST /deposits/:txnId/confirm-credited` `{ rooRooTransactionId }` | 操作人在 Integral 查到已入账   | 仅 UNKNOWN / CREDITED。一个事务:`WAITING_CONFIRM → PROCESSING`,写 `rooroo_call_log`(`QUERY_DEPOSIT`,SUCCESS,`requested_by` = 操作人,作为证据)、`rooroo_record`(来源 `MANUAL_QUERY`,币种/金额取入金本身)、`deposit_match`(MANUAL,`matched_by` = 操作人),`PROCESSING → DONE`;审计 `RECORD_CREATED`(`stp.deposit_match`)。同一 RooRoo 交易号已被别的入金用过 → 409 `ROOROO_ID_ALREADY_USED`。不更新本地余额(用「刷新余额」) |
| `PATCH /deposits/:txnId/details` `{ asset?, grossAmount?, note }`  | 更正资产或金额                 | 仅 NOT_READY / NOT_SENT / REFUSED(可能已入账的 422 `EDIT_NOT_ALLOWED`)。`note` 必填;写一行 `status_history`(`WAITING_CONFIRM → WAITING_CONFIRM`,备注含前后值)和审计 `RECORD_UPDATED`(前后值)。**付款方不可改**(`trg_txn_sender_frozen`)                                                                                                                                                                                  |
| `GET /deposits/:txnId/sender`                                      | 读取无法匹配的付款方(完整)     | 仅 `NO_CUSTOMER_MATCH`;需要 `DEPOSIT_RESOLVE` 和 `CUSTOMER_VIEW_FULL`;写 `SENSITIVE_VIEWED` 审计;`Cache-Control: no-store`;只读,不保存任何东西                                                                                                                                                                                                                                                                           |
| `POST /deposits/:txnId/whitelist-sender`                           | 把操作人确认过的条目加入白名单 | 请求体 = 白名单条目(`CreateWhitelistEntryDto`,操作人可改过);仅 `NO_CUSTOMER_MATCH`,条目类型须与入金的法币/加密一致(否则 422 `WRONG_ENTRY_KIND`);还需 `CUSTOMER_EDIT`;经 `WhitelistService.create`,与手工新建同样写 `change_log` 和审计                                                                                                                                                                                   |
| `GET /deposits/:txnId/history`                                     | 入金详情的时间线               | `DEPOSIT_VIEW`。`status_history` + `rooroo_call_log` 合并、按时间升序;操作人取显示名,SYSTEM 显示为 `System`;**不返回调用的请求体/应答体**                                                                                                                                                                                                                                                                                |

客户 RooRooEx 账户的修正沿用 `PATCH /customers/:id`。为此 2026-10-15 起账户只在**真正入过账**(存在 MATCHED 的入金配对)后冻结,不再是「有入金指向客户」就冻结。

---

## 6. 客户

### 6.1 `GET /api/v1/customers` 与 `/counts`

| 控制台                         | API 参数 | SQL                                                                    |
| ------------------------------ | -------- | ---------------------------------------------------------------------- |
| 搜索框 `search`                | `search` | `customer_name`、`ledger_cpty_org`、`ledger_cpty_account` 任一 `ILIKE` |
| 状态页签 `status`(`''` = 全部) | `status` | `status = ?`                                                           |

排序 `created_at` 倒序。`/counts` 只接受 `search`,返回 `{ ACTIVE, SUSPENDED, CLOSED }`(页签本身就是状态筛选,所以计数不按状态过滤)。

### 6.2 `Customer` 字段 ↔ `customer.customer` 列

**`customerId` 是客户在本系统里唯一的键。** 在 RooRooEx(Integral)上,客户由三个字段定位,三项合起来唯一(`ux_customer_ledger`),不再有 `rooroo_user_id`:

| 字段                                | 含义                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `ledgerProvider` = `provider`       | 提供交易所服务的机构,即**我方**,对所有客户都相同(新建时由 `GET /customers/ledger-defaults` 给出我们登录 Integral 的组织) |
| `ledgerCptyOrg` = `cptyOrg`         | **客户方的组织名称**,一个组织下可以有多个法人实体                                                                        |
| `ledgerCptyAccount` = `cptyAccount` | **客户的法人实体(Legal Entity)**,持有不同资产的最细级别;**所有上分、下分都必须指定到这个账户**                           |

所以本系统里一个客户 = 一个法人实体;同一组织的多个法人实体是多个客户,共用 `cptyOrg`。

| 控制台 / API 字段         | 列                                              | 新建                            | 修改                                                              |
| ------------------------- | ----------------------------------------------- | ------------------------------- | ----------------------------------------------------------------- |
| `customerId`              | `customer_id`                                   | 服务端生成                      | —                                                                 |
| `name`                    | `customer_name`                                 | 必填,1–200                      | 可改                                                              |
| `ledgerProvider`          | `ledger_provider`                               | **必填**,`[A-Za-z0-9_.-]{1,64}` | 可改*                                                             |
| `ledgerCptyOrg`           | `ledger_cpty_org`                               | **必填**,同上                   | 可改*                                                             |
| `ledgerCptyAccount`       | `ledger_cpty_account`                           | **必填**,同上                   | 可改*                                                             |
| `balances[]`              | `stp.ledger_balance`(按三列账户匹配,按币种排序) | —(只读)                         | —(只读)                                                           |
| `status`                  | `status`                                        | 固定 `ACTIVE`                   | API 可改:`ACTIVE` / `SUSPENDED` / `CLOSED`;**控制台没有这个控件** |
| `note`                    | `note`                                          | 可选,≤ 1000                     | 可改                                                              |
| `createdAt` / `updatedAt` | `created_at` / `updated_at`                     | API 返回,控制台类型未使用       | —                                                                 |
| —                         | `created_by` / `updated_by`                     | 当前操作人                      | 当前操作人                                                        |

三项要么全有要么全无(`ck_customer_ledger_complete`);只有「RooRooEx 账户出现之前创建的老客户」三项为空,它们能看、不能入账,编辑时要三项一起补。\* 只改其中一项时,另两项取库里原值;**一旦有入金匹配到该客户就不能再改**(触发器 `trg_customer_ledger_frozen`,409 `LEDGER_IN_USE`)。

`balances[]` 每项:`currency`、`balance`、`available`(都是字符串,客户视角,正数 = 客户持有;`available` = `balance` 扣除冻结)、`asOf`(Integral 报告它的时间)、`source`(`DEPOSIT` / `WITHDRAWAL` / `REFRESH`)。入账成功或刷新过之前为空数组。它是 **Integral 在 `asOf` 时说的数字**,期间别的转账会让它变化,所以可能过时。

### `POST /api/v1/customers/refresh-balances`

权限 `CUSTOMER_EDIT`。对我方客户所属的**每个客户组织调用一次** Integral `cptyOrgAccountCcyBalances`(只读,不动钱;没有会话令牌时先登录,会用掉一个 OTP),只保存**我们持有的账户**的各币种余额(`stp.ledger_balance`,`source = REFRESH`),同组织下不是我们的账户忽略;已关闭的客户不查。返回 `{ organisations, accounts, balances, failures[] }`;某个组织失败列在 `failures`,其余照常刷新;**全部失败**才返回 `502 BALANCE_REFRESH_FAILED`。

> 没有用「Get All Customers Balance」(`counterparties/balances`):它按组织汇总、没有法人实体(`customerAccount` 为 null),符号是 broker 视角(客户存款为负数),区分不出我们的账户;「Get All Customers Balance (V1)」`allCptyOrgAccountCcyBalances` 文档标明已不再使用。

### `POST /api/v1/customers/sync-from-rooroo`

权限 `CUSTOMER_EDIT`。**独立的同步功能**(`RooRooCustomerSyncService.syncAll`),页面按钮之外,以后的定时任务或脚本也直接调它:

1. `GET /fxiapi/account/v1/counterparties/balances`(Get All Customers Balance)→ 取 `currencyBalances[].customerOrg`,得到客户组织列表;
2. 对每个组织 `GET /fxiapi/account/v1/cptyOrgAccountCcyBalances?providerOrg=<我方>&cptyOrg=<组织>` → 取每个法人实体的 `provider`、`cptyOrg`、`cptyAccount` 及各币种余额;
3. 按这三项检查 `customer.customer`:**已有(任何状态)则跳过,不改动**;没有则经 `CustomersService.create` 新建(`ACTIVE`,名称 = 法人实体名,与组织名不同时为 `组织 / 法人实体`,备注"Created by the RooRooEx customer sync."),并保存其各币种余额(`stp.ledger_balance`,`source=REFRESH`)。

返回 `{ organisations, accounts, created, existing, balances, skipped[], failures[] }`。名称里有系统不接受的字符(`[A-Za-z0-9_.-]{1,64}` 之外)的账户列在 `skipped`;某个组织读取失败列在 `failures`,其余照常同步;无法列出客户或连接未设置返回 `502 ROOROO_SYNC_FAILED`。每个新客户和手工新建的一样有 `change_log` 和审计事件。只读调用 Integral,不动钱。

### 列表翻页

入金、待确认、客户、白名单四个列表都带 `limit`(控制台固定 50,接口上限 100)和 `offset`;返回 `{ rows, total }`,`total` 是满足筛选条件的总数。待确认页的原因页签、搜索、渠道都由接口过滤,页签上的数字取自 `GET /deposits/counts` 的 `byReason`(整个队列,不是当前页)。

### 客户关闭规则

`PATCH /customers/:id` 把状态改为 `CLOSED` 时,若该客户有入金状态不是 `DONE` / `FAILED`,返回 `409 CUSTOMER_HAS_OPEN_DEPOSITS`。

### `GET /api/v1/customers/ledger-assets`

权限 `CUSTOMER_VIEW`。返回 `{ assets: string[] }`:`stp.ledger_balance` 里所有账本的币种**去重、排序**,不带任何客户信息。手工录入的「资产或币种」输入框用它做候选(按入金类型在前端筛法币 / 加密);只是建议,录入的值不受它限制。

### `GET /api/v1/customers/ledger-defaults`

权限 `CUSTOMER_VIEW`。返回 `{ provider }`:RooRooEx 连接页保存的登录组织(`stp.rooroo_connection.login_org`,不是密钥),即我方在 RooRooEx 上的 `provider`;尚未设置连接时为 null。新建客户表单用它预填 Provider。

修改用 `PATCH`,**只发送改动过的字段**(控制台 `customerDiff` 计算);空的 patch 返回 400。

### 6.3 写入了什么

| 动作                   | `customer.change_log.operation` | 审计             |
| ---------------------- | ------------------------------- | ---------------- |
| 新建                   | `CREATE`(`before_data` 为空)    | `RECORD_CREATED` |
| 改名称、账户三项、备注 | `UPDATE`                        | `RECORD_UPDATED` |
| 状态改为非 `ACTIVE`    | `DISABLE`                       | `RECORD_UPDATED` |
| 状态改回 `ACTIVE`      | `ENABLE`                        | `RECORD_UPDATED` |

`change_log` 与审计和业务行在同一个事务里,缺一样提交就会失败。同一账户已有另一个客户时返回 409 `DUPLICATE_LEDGER`。

---

## 7. 白名单

### 7.1 三方命名对照

| 控制台                                                                           | API                           | 数据库 `customer.whitelist_entry`                                                 |
| -------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------- |
| `entryType: 'BANK'`                                                              | `entryType: 'FIAT_ACCOUNT'`   | `entry_type = 'FIAT_ACCOUNT'`                                                     |
| `entryType: 'CRYPTO'`                                                            | `entryType: 'CRYPTO_ADDRESS'` | `entry_type = 'CRYPTO_ADDRESS'`                                                   |
| `institutionCode`                                                                | `institutionCode`             | `institution_code`(归一化后)                                                      |
| `accountNumber`                                                                  | `accountNumber`               | `account_number`(归一化后)                                                        |
| `tag`                                                                            | `memoTag`                     | `memo_tag`                                                                        |
| `label` / `currency` / `accountName` / `address` / `network` / `note` / `status` | 同名                          | `label` / `currency` / `account_name` / `address` / `network` / `note` / `status` |

翻译只发生在 `apps/console/src/api/whitelist.ts` 里。

### 7.2 `GET /api/v1/whitelist` 与 `/counts`

| API 参数     | SQL                                                                                     |
| ------------ | --------------------------------------------------------------------------------------- |
| `customerId` | `e.customer_id = ?`                                                                     |
| `entryType`  | `e.entry_type = ?`                                                                      |
| `status`     | `e.status = ?`                                                                          |
| `search`     | `ILIKE` 匹配 `e.label`、`c.customer_name`、`e.account_name`                             |
| `full=true`  | 需要 `CUSTOMER_VIEW_FULL`;返回未遮蔽数据,并写一条 `SENSITIVE_VIEWED` 审计(每个请求一条) |

排序 `e.created_at` 倒序。`/counts` 接受 `customerId`、`search`,返回 `{ FIAT_ACCOUNT, CRYPTO_ADDRESS }`,控制台翻译成 `{ BANK, CRYPTO }`。

**遮蔽规则(默认,`full` 不为 true 时)**:

| 字段                                        | 默认返回                                |
| ------------------------------------------- | --------------------------------------- |
| `accountNumber`                             | `****` + 后 4 位(4 位及以下则为 `****`) |
| `address`                                   | 同上                                    |
| `memoTag`                                   | 同上                                    |
| `institutionCode`、`accountName`、`network` | **不遮蔽**(机构号是公开的银行标识)      |

### 7.3 `POST /api/v1/whitelist`:请求字段 → 列

| 请求字段          | 法币           | 加密             | 列                 | 落库前数据库做了什么                    |
| ----------------- | -------------- | ---------------- | ------------------ | --------------------------------------- |
| `customerId`      | 必填           | 必填             | `customer_id`      | —                                       |
| `entryType`       | `FIAT_ACCOUNT` | `CRYPTO_ADDRESS` | `entry_type`       | 插入后冻结                              |
| `label`           | 必填           | 必填             | `label`            | —                                       |
| `currency`        | 必填           | 必填             | `currency`         | 原样,**不参与匹配**                     |
| `note`            | 可选           | 可选             | `note`             | —                                       |
| `accountName`     | 可选           | ✗                | `account_name`     | —                                       |
| `institutionCode` | 必填           | ✗                | `institution_code` | 去掉非字母数字、转大写;3–11 位,否则拒绝 |
| `accountNumber`   | 必填           | ✗                | `account_number`   | 去掉非字母数字、转大写;4–34 位,否则拒绝 |
| `address`         | ✗              | 必填             | `address`          | 去空格;EVM 地址转小写                   |
| `network`         | ✗              | 必填             | `network`          | 去空格、转大写                          |
| `memoTag`         | ✗              | 可选             | `memo_tag`         | 空串转 NULL                             |
| —                 | —              | —                | `status`           | 固定 `ACTIVE`                           |

发送另一类的字段会被拒(DTO 400;数据库 `ck_whitelist_fiat` / `ck_whitelist_crypto` 双向拦截)。服务端写完后**重新读回**再返回,因为触发器改写了机构号和账号。创建响应里的账号是**未遮蔽**的(调用者刚提交了它);列表默认遮蔽。

### 7.4 `PATCH /api/v1/whitelist/:entryId`

**只能改** `label`、`note`、`status`(`ACTIVE` / `DISABLED`)。类型、机构号、账号、网络、地址一律不可改:要换账户,就是新建一条、再停用旧的。

变更日志与审计规则同 6.3。

新建一条、或重新启用一条与其它活跃条目同账户(法币:机构号+账号相同;加密:网络+地址+memo 相同,命中 `ux_whitelist_fiat_active` / `ux_whitelist_crypto_active`)的记录时,返回 409 `DUPLICATE_WHITELIST_ENTRY`:同一个账户在任何时刻只能属于一个活跃条目。

---

## 8. 错误码速查

| `code`                                             | HTTP | 出现在                     | 含义                               |
| -------------------------------------------------- | ---- | -------------------------- | ---------------------------------- |
| `NOT_SIGNED_IN`                                    | 401  | 所有需会话的接口           | 没有会话或会话已过期               |
| `CSRF_HEADER_MISSING`                              | 403  | 所有写接口                 | 缺 `X-Requested-With`              |
| `PERMISSION_DENIED`                                | 403  | 所有带权限的接口           | 缺权限;同时写 `ACCESS_DENIED` 审计 |
| `VALIDATION_FAILED`                                | 400  | 所有接口                   | 请求形状不对、未声明字段、空 patch |
| `DUPLICATE_TRANSACTION_ID`                         | 409  | 手工录入                   | 交易号已存在(MANUAL 忽略大小写)    |
| `DUPLICATE_TX_HASH`                                | 409  | 手工录入                   | 同网络同哈希已存在                 |
| `DEPOSIT_NOT_UNDERSTOOD`                           | 422  | 手工录入                   | 内容有误,失败记录已保留            |
| `EXTERNAL_ID_UNAVAILABLE`                          | 502  | 生成 ID                    | RooRooEx 无法提供新的交易号        |
| `IDEMPOTENCY_KEY_REUSED`                           | 422  | 手工录入                   | 同一个 key 换了内容                |
| `CHANNEL_DISABLED` / `SOURCE_DISABLED`             | 403  | 手工录入(及将来的 webhook) | 渠道或来源已停用                   |
| `STATUS_CHANGED_MEANWHILE`                         | 409  | 重新匹配、标记失败         | 入金状态已被别人改了               |
| `DEPOSIT_NOT_FOUND`                                | 404  | 重新匹配、标记失败         | 无此入金                           |
| `DUPLICATE_LEDGER`                                 | 409  | 客户                       | 另一个客户已使用同一 RooRooEx 账户 |
| `LEDGER_IN_USE`                                    | 409  | 客户修改                   | 已有入金匹配到该客户,账户不能再改  |
| `DUPLICATE_WHITELIST_ENTRY`                        | 409  | 白名单                     | 同一账户已有活跃条目               |
| `CUSTOMER_NOT_FOUND` / `WHITELIST_ENTRY_NOT_FOUND` | 404  | 客户 / 白名单修改          | 无此记录                           |
| `BUSINESS_RULE_REFUSED`                            | 422  | 任何写接口                 | 数据库约束或触发器拒绝             |
| `API_UNREACHABLE`                                  | 0    | 控制台                     | 网络层失败(前端生成)               |
| `INTERNAL_ERROR`                                   | 500  | 任何接口                   | 未预期错误,凭 `requestId` 查日志   |

---

## 8A. RooRooEx 连接 `/api/v1/rooroo-ex/connection`

权限 `CHANNEL_MANAGE`,读写相同;两个接口都带 `Cache-Control: no-store`。**密码和验证器密钥永远不在任何答复里**,连掩码都没有。

### `GET`

→ 控制台 `RooRooConnection`(`api/rooroo.ts`):

| 字段                                        | 来源                                                            | 说明                                     |
| ------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------- |
| `configured`                                | 是否存在 `stp.rooroo_connection` 行                             | 未保存过为 false,其余字段为 null / false |
| `baseUrl` / `loginOrg` / `username`         | `base_url` / `login_org` / `username`                           |                                          |
| `passwordSet` / `totpSecretSet`             | 有行即 true                                                     | **只有是否已设置**,没有值                |
| `passwordChangedAt` / `totpSecretChangedAt` | `password_changed_at` / `totp_changed_at`                       |                                          |
| `enabled`                                   | `enabled`                                                       |                                          |
| `updatedAt` / `updatedBy`                   | `updated_at` / `iam.user_account.display_name`(经 `updated_by`) |                                          |
| `mode`                                      | 配置 `ROOROO_EX_MODE`                                           | `mock` 时保存的连接不会被使用            |
| `secretKeyConfigured`                       | 配置 `SECRET_BOX_KEY` 是否可用                                  | false 时无法保存                         |

### `PUT`

| 请求字段     | 校验                      | 落库                                                                                      |
| ------------ | ------------------------- | ----------------------------------------------------------------------------------------- |
| `baseUrl`    | `https://…`,末尾无斜杠    | `base_url`                                                                                |
| `loginOrg`   | 1–100                     | `login_org`                                                                               |
| `username`   | 1–100                     | `username`                                                                                |
| `enabled`    | 布尔,必填                 | `enabled`                                                                                 |
| `password`   | 可省略;1–400;**不去空格** | 省略 = 保留原密文;给出 = AES-256-GCM 加密后写 `password_enc`,并更新 `password_changed_at` |
| `totpSecret` | 可省略;base32、≥16 位     | 同上,写 `totp_secret_enc` / `totp_changed_at`                                             |

第一次保存必须同时给 `password` 和 `totpSecret`(400)。一个事务内:读旧行(锁)→ 写 `stp.rooroo_connection` → 审计 `RECORD_CREATED` / `RECORD_UPDATED`(不含密文)→ 改过密钥时再加 `SECRET_ROTATED`。错误:`503 SECRET_KEY_NOT_CONFIGURED`(服务器没有 `SECRET_BOX_KEY`)。

---

### `POST /api/v1/rooroo-ex/connection/test-login`

权限 `CHANNEL_MANAGE`,无请求体,`Cache-Control: no-store`。用已保存的连接真实登录 Integral(用户名 + 密码 → OTP),不动钱,消耗一个 OTP;与服务器模式、连接是否启用无关。

| 答复字段    | 含义                                                       |
| ----------- | ---------------------------------------------------------- |
| `ok`        | 是否登录成功。失败仍是 HTTP 200,`ok = false`               |
| `reason`    | 失败原因,含 Integral 的 `status` / `errorCode`;成功为 null |
| `expiresAt` | 新会话令牌的过期时间;失败为 null                           |
| `checkedAt` | 检查时间                                                   |

**答复里没有令牌、密码和验证码。** 成功时用新令牌覆盖 `stp.rooroo_session`(加密);审计 `ROOROO_CALLED`。

---

## 8B. 历史事件 `/api/v1/history-events`

权限都是 `CUSTOMER_VIEW`(所有角色)。列表读本系统自己的表 `stp.history_event`,**不实时读 Integral**;只有 `refresh` 和 `refresh-if-stale` 会向 Integral 发只读请求。页面与控件见 [CONSOLE_CONTROLS_API_DB.md §8G](CONSOLE_CONTROLS_API_DB.md),后台流程见其 §9.5–9.7。

### `GET /history-events` 与 `/export`

→ 控制台 `listHistoryEvents`(`api/history-events.ts`)。导出接受**同样的筛选**、没有分页。

| 请求参数 | 条件(`stp.history_event`) | 说明 |
| --- | --- | --- |
| `cptyOrg` | `ledger_cpty_org ILIKE '%…%' ESCAPE '\'`;`exact=true` 时 `= …` | 包含,不分大小写;`%`、`_`、`\` 当普通字符 |
| `cptyLe` | `ledger_cpty_account`,同上 | 同上 |
| `externalTransactionId` | `external_transaction_id ILIKE '%…%' ESCAPE '\'` | 包含,不分大小写;没有外部 ID 的事件填了它就不出现 |
| `provider` | `ledger_provider = …` | 精确 |
| `exact` | — | `true` 让 `cptyOrg`、`cptyLe` 精确相等。客户页的币种链接用它 |
| `currency` | `currency IN (…)` | **一个或多个,逗号分隔**(`ETH,USD`,空格和重复无害,最多 50 个);不传 = 全部 |
| `fromDate`、`toDate` | `created_date >= (fromDate AT TIME ZONE tz)`、`created_date < ((toDate+1) AT TIME ZONE tz)` | `yyyy-MM-dd`,含当天,**是 `tz` 里的一天**;不是真实日期或 `toDate < fromDate` → 400 |
| `tz` | — | `UTC`(默认)或 `Australia/Sydney`;其他值 400。导出时还决定 CSV 里时间的写法 |
| `limit`、`offset` | `LIMIT / OFFSET` | `limit` 1–100,默认 50;导出没有 |

答复(列表):`{ events, total, lastRefreshedAt }`。`lastRefreshedAt` 是 `stp.history_event_sync_state.last_success_at`(UTC,从没成功过为 null)。

| 字段(`HistoryEventResponse`) | 来源 | 说明 |
| --- | --- | --- |
| `transactionId` | `transaction_id` | Integral 的事件 ID |
| `eventType` | `event_type` | `Deposit` / `Withdraw` |
| `externalTransactionId` | `external_transaction_id` | 与本系统交易关联的唯一依据 |
| `ticket`、`notes`、`user` | `ticket`、`notes`、`integral_user` | 可空 |
| `createdDate` | `created_date` | UTC 时刻(ISO 字符串),控制台按所选时区显示 |
| `amount` | `amount` | 字符串,至少两位小数;Integral 的符号(出金为负) |
| `balance` | `balance` | 字符串;**经纪商视角**,与 `customer` 页的余额符号相反 |
| `currency` | `currency` | |
| `cptyOrg`、`cptyLe` | `ledger_cpty_org`、`ledger_cpty_account` | 读取时查询的账户 |
| `sourceStp` | `source_stp` | `true` = 外部交易 ID 是本系统入金或出金的 ID |
| `refreshedAt` | `refreshed_at` | UTC,这条事件最近一次从 Integral 读到的时间 |

### `GET /history-events/currencies`

`{ currencies: string[] }`:`SELECT DISTINCT currency FROM stp.history_event ORDER BY currency`。

### `GET /history-events/export`

`text/csv; charset=utf-8`,`Content-Disposition: attachment; filename="history-events-<UTC 日期>.csv"`,`Cache-Control: no-store`。14 列(见 CONSOLE_CONTROLS_API_DB.md §8G「CSV 格式」)。超过 50 000 行 → 422 `EXPORT_TOO_LARGE`。

### `POST /history-events/refresh`

请求体可选:`{ "full": true }`(别的字段或非布尔值 → 400)。不带 = 普通更新:每个账户从今天(UTC)起读,从没读过全部历史的账户读全部;`full: true` = **所有**账户从头读全部历史。答复 `{ refreshed: true, summary }`:

| `summary` 字段 | 含义 |
| --- | --- |
| `ledgers` | 读了多少个账户(每个一次调用,所有币种) |
| `events` | Integral 返回的事件数(新的和已有的) |
| `inserted` | 新存入的事件数 |
| `backfilled` | 这次第一次(或被要求)全量读取并成功的账户数 |
| `failures[]` | `{ cptyOrg, cptyAccount, reason }`:读不了的账户和原因。**不影响其他账户** |
| `balanceRefresh` | `{ ledgers, failures }`:有新事件的账户刷新余额的结果 |

只有**所有账户都失败**才返回 502 `HISTORY_REFRESH_FAILED`;否则 200。每次执行都写 `stp.history_event_sync_state`(触发来源 `UPDATE_BUTTON`)。

### `POST /history-events/refresh-if-stale`

页面打开时调用。答复 `{ refreshed, lastRefreshedAt, summary? }`:最近一次**成功**同步超过 60 分钟(或从没成功过),**或有账户从没尝试过全量读取**,并且上次尝试若失败已过 5 分钟 → 同步(`refreshed: true` 并带 `summary`);否则什么也不做(`refreshed: false`)。读取失败不会变成错误:失败在 `summary.failures` 里。

### 写入了什么

| 表 | 谁写 | 内容 |
| --- | --- | --- |
| `stp.history_event` | `refresh`、`refresh-if-stale`、夜间任务、结果不明核对 | upsert 事件;已有的只更新 `refreshed_at` 和 `source_stp` |
| `stp.history_event_backfill` | 同上(全量读取时) | 与事件同一事务;失败记 `error` |
| `stp.history_event_sync_state` | 同上(每次同步) | 单行:最近一次尝试 / 成功、触发来源、起始日期、各项计数、第一条失败原因 |
| `stp.ledger_balance` | 同上(有新事件的账户) | `source=REFRESH`,从 Integral 的余额接口来,**不用事件里的 `balance`** |

## 8C. Zai 凭证 `/api/v1/zai/credentials`

权限都是 `CHANNEL_MANAGE`,四个接口都带 `Cache-Control: no-store`。**Client ID、Client Secret、Scope 永远不在任何答复里**,连掩码都没有。页面与控件见 [CONSOLE_CONTROLS_API_DB.md §8H](CONSOLE_CONTROLS_API_DB.md)。

### `GET /zai/credentials`

→ 控制台 `ZaiCredentialList`(`api/zai.ts`):`{ credentials, inUse, secretKeyConfigured }`。

| 字段(`ZaiCredential`) | 来源(`stp.zai_credential`) | 说明 |
| --- | --- | --- |
| `credentialId` | `credential_id` | |
| `name` | `name` | |
| `environment` | `environment` | `PRODUCTION` / `PRELIVE`,**只是标记** |
| `tokenUrl`、`coreApiUrl`、`platformApiUrl` | `token_url`、`core_api_url`、`platform_api_url` | 地址,明文。页面按所选环境预填默认值,可改;接口要求明确传入,不替你补 |
| `enabled` | `enabled` | 最多一条为 true |
| `enabledAt` / `enabledBy` | `enabled_at` / `iam.user_account.display_name`(经 `enabled_by`) | 最近一次被启用 |
| `createdAt` / `createdBy` | `created_at` / `iam.user_account.display_name`(经 `created_by`) | |

排序:启用的在前,其余新的在前。

| 字段(`inUse`) | 含义 |
| --- | --- |
| `source` | `DATABASE`(启用的那条)或 `NONE`(没有启用的,Zai 无法连接;**不回退到环境变量**) |
| `credentialId`、`name`、`environment` | 数据库里启用的那条;其他来源为 null |
| `problem` | 启用的那条无法解密(密钥丢了或换了)时的原因,否则 null |

`secretKeyConfigured`:服务器有没有可用的 `SECRET_BOX_KEY`;false 时无法添加。

### `POST /zai/credentials`

请求体(多余字段 400):

| 字段 | 条件 | 写入列 |
| --- | --- | --- |
| `name` | 1–100,去首尾空格,不分大小写唯一 → 409 `DUPLICATE_ZAI_CREDENTIAL_NAME` | `name` |
| `environment` | `PRODUCTION` 或 `PRELIVE` | `environment` |
| `tokenUrl`、`coreApiUrl`、`platformApiUrl` | `https://…`,末尾无斜杠(接口和数据库都检查) | `token_url`、`core_api_url`、`platform_api_url` |
| `clientId` | 1–400,去首尾空格 | `client_id_enc`(**加密**) |
| `clientSecret` | 1–400,**原样保存** | `client_secret_enc`(**加密**) |
| `scope` | 1–1000,去首尾空格 | `scope_enc`(**加密**) |
| `enable` | 可选,true 则同时启用 | 见「启用」 |

答复 201:一条 `ZaiCredential`。没有 `SECRET_BOX_KEY` → 503 `SECRET_KEY_NOT_CONFIGURED`。写 `stp.zai_credential`(`enabled = false`),审计 `RECORD_CREATED` + `SECRET_ROTATED`,同一个事务。

### `POST /zai/credentials/:id/enable`

无请求体。答复 200:同 `GET` 的整个列表(页面直接用它刷新)。`:id` 不是 UUID → 400;不存在 → 404 `ZAI_CREDENTIAL_NOT_FOUND`。锁住全部行,原来启用的停用、这条启用,写 `enabled_at` / `enabled_by`,审计 `ZAI_CREDENTIAL_ENABLED`(`detail`:名称、环境、被换下的那条)。已经启用的 → 什么也不写。

### `DELETE /zai/credentials/:id`

无请求体。答复 200:删除之后的整个列表(同 `GET`)。`:id` 不是 UUID → 400;不存在(或已被删除)→ 404 `ZAI_CREDENTIAL_NOT_FOUND`。锁住这一行后删除,审计 `RECORD_DELETED`(`before_data` 是名称、环境、三个地址、`credentialsSet`,`detail.wasInUse` 表示是否是当前使用的那条,不含凭证)。**当前使用的那条也可以删**:之后 `inUse.source` 为 `NONE`,Zai 无法连接,直到启用另一条。已存的凭证不能修改,这是更正凭证的方式:删除,再添加。

### `POST /zai/credentials/:id/test`

无请求体。**总是 200**,答复 `{ ok, reason, checkedAt, service, credentials }`:

| 字段 | 含义 |
| --- | --- |
| `service` | Zai 服务的健康检查:`GET <tokenUrl 的域名>/status`(认证服务主机,不需要令牌),要求 `{"status":"healthy"}`。`{ ok, ran, reason }` |
| `credentials` | 用这条凭证向 `tokenUrl` 取一次令牌,证明 Client ID、Secret、Scope。服务根本连不上(无应答)时跳过:`ran: false` |
| `ok` | 两项都通过才为 true |
| `reason` | 失败时一行说明各失败项;**没有令牌和任何凭证** |

**不论这条凭证是否在使用**。审计 `ZAI_CALLED`(`detail` 含两项各自的结果和原因,不含凭证)。不存在 → 404。

### `GET /zai/connection`

这个接口**页面不再使用**(页面只用 `GET /zai/credentials`),保留供以后调用。完整答复:`{ configured, source, credentialName, environment, authUrl, coreApiUrl, platformApiUrl, webhookKeySet, problem }`:当前使用的那条连接的来源(`DATABASE` 或 `NONE`)和地址,以及 webhook 签名密钥**是否**已设置(来自环境变量 `STP_ZAI_WEBHOOK_SECRET`,不是这页管理的)。

### 写入了什么

| 表 | 谁写 | 内容 |
| --- | --- | --- |
| `stp.zai_credential` | 添加、启用、删除 | 添加:插入一行;启用:只改 `enabled`、`enabled_at`、`enabled_by`;删除:删掉这一行。其余列写入后不可改(触发器):写错就删除后重新添加 |
| `audit.event_log` | 添加、启用、删除、测试 | `RECORD_CREATED`、`SECRET_ROTATED`、`ZAI_CREDENTIAL_ENABLED`、`RECORD_DELETED`、`ZAI_CALLED`;**都不含凭证** |

## 9. 尚未接通的部分

| 位置                          | 现状                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| 白名单「查看完整信息」        | API 支持 `full=true`,控制台没有入口                                                   |
| 入金详情「处理历史」          | 显示「接入 API 后可见」:没有读取 `stp.status_history` 的接口                          |
| 入金详情「在原始报文中打开」  | 链接到占位页;原始报文与适配器错误没有任何接口                                         |
| 失败的录入记录                | `raw.raw_message`(PARSE_FAILED)与 `raw.adaptor_error` 有数据,控制台看不到、也处理不了 |
| 入金单条查询                  | 没有 `GET /deposits/:id`,详情复用列表行                                               |
| 交易哈希完整显示              | 只返回后 4 位;显示完整哈希需要另行决定权限与审计                                      |
| 用户 / 角色 / 安全策略 / 审批 | 表已就位,无接口、无页面                                                               |

---

## 附:用户、角色、策略与审批(2026-10-15)

详细的控件、规则和写入见 `CONSOLE_CONTROLS_API_DB.md` §8B–§8F。要点:

- `GET /auth/me` 与登录响应多一个 `mustChangePassword`;为真时除 `me` / `logout` / `change-password` 外都 403。
- 会改变客户、白名单、手工确认的接口,在对应审批类型为「双人审批」时返回 **202 `{ requestId, status: 'PENDING' }`** 而不是资源本身(`POST /customers`、`PATCH /customers/:id`、`POST /whitelist`、`PATCH /whitelist/:id`、`POST /deposits/:id/confirm-credited`、`POST /deposits/:id/whitelist-sender`),请求体可带 `reason`(需要审批时必填,否则 400 `REASON_REQUIRED`)。`GET /approvals/required` 告诉前端哪些类型现在需要审批,表单据此显示「原因」。
- `POST /customers/sync-from-rooroo` 的结果多一个 `requested`(待审批的新客户数)。
- 新用户 / 重置密码的一次性密码**只出现在 `POST /approvals/:id/approve` 的答复里**,不在任何请求、列表或日志中。

**密码规则(2026-10-15)**:长度 10–20 位(下限取安全策略 `password_min_length`,可设 10–20,默认 14;上限 20 固定),且必须同时包含大写字母、小写字母和特殊字符。定义在 `packages/shared/src/password.ts`,API(`POST /auth/change-password`,400 `PASSWORD_TOO_WEAK`)、控制台修改密码页和 `pnpm user:create-admin` 共用。迁移 `20261015000013` 把约束从 12–128 改为 10–20。一次性密码也满足该规则。

**用户类变更的两种结果(2026-10-15)**:`POST /users`、`POST /users/:id/reactivate`、`POST /users/:id/roles`、`POST /users/:id/reset-credential` 在对应类型为「双人审批」时返回 202 `{ requestId, status: "PENDING" }`;为「只记日志」(现在)时返回 200 和已做的结果,新建用户和重置密码带 `temporaryPassword`(只此一次,`Cache-Control: no-store`)。`reason` 在需要审批时必填,否则可选。
