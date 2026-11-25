# Zai 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie（webhook 入口除外）。所有写请求需带 `X-Requested-With` 头（webhook 入口除外）。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 权限 | 除 webhook 入口外，所有接口都需要 `CHANNEL_MANAGE`（仅 ADMIN 持有） |
| 凭证 | 调用 Zai 的接口只用启用的那条凭证；没有启用的凭证时返回 409 `ZAI_NOT_CONNECTED`（读列表的接口返回 `connected: false` 和空列表），**不会回退到环境变量** |
| 环境 | 用户相关接口只处理当前启用凭证所属的环境（PRODUCTION 或 PRELIVE）；属于另一个环境的关联不显示 |
| 凭证内容 | Client ID、Secret、Scope 加密保存，任何接口都不返回，连打码都没有；令牌从不返回 |
| Zai 出错 | Zai 不可达、认证失败、拒绝请求：502 `ZAI_UNREACHABLE` / `ZAI_AUTH_FAILED` / `ZAI_REQUEST_FAILED` |
| 未声明参数 | 一律 400，不忽略 |
| 通用错误 | 400 `VALIDATION_FAILED`；401 `NOT_SIGNED_IN`；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| GET `/zai/connection` | MANAGE | 无 | 当前使用的连接（来源、名称、环境、地址、webhook 密钥是否设置） |
| POST `/zai/connection/check` | MANAGE | 无 | 用当前凭证真实取一次令牌 |
| GET `/zai/credentials` | MANAGE | Zai 配置页列表 | 凭证列表和当前使用的来源 |
| POST `/zai/credentials` | MANAGE | Zai 配置页“添加凭证” | 添加凭证 |
| POST `/zai/credentials/:id/enable` | MANAGE | 行“启用” | 切换当前使用的凭证 |
| DELETE `/zai/credentials/:id` | MANAGE | 行“删除” | 删除凭证 |
| POST `/zai/credentials/:id/test` | MANAGE | 行“测试连接” | 测试某条凭证 |
| GET `/zai/users` | MANAGE | Zai 用户管理、Zai 账户配置页列表 | 当前环境的关联列表 |
| GET `/zai/users/customers` | MANAGE | 添加抽屉的客户选择器 | 还没有 Zai 用户的启用客户 |
| POST `/zai/users` | MANAGE | 添加抽屉“新建” | 为客户创建 Zai 用户 |
| POST `/zai/users/lookup` | MANAGE | 添加抽屉“关联已有”的“查询” | 关联前的预览，不写库 |
| POST `/zai/users/link` | MANAGE | 添加抽屉“关联到该客户” | 关联已有的 Zai 用户 |
| GET `/zai/users/:id` | MANAGE | 详情抽屉 | 实时从 Zai 读取，不写库 |
| POST `/zai/users/:id/refresh` | MANAGE | 行“刷新” | 保存 Zai 当前的状态、钱包、虚拟账户、BPAY |
| POST `/zai/users/:id/virtual-account` | MANAGE | Zai 账户配置页“创建虚拟账户” | 创建虚拟账户 |
| DELETE `/zai/users/:id` | MANAGE | 行“解除关联” | 解除关联 |
| GET `/zai-playground/operations` | MANAGE | 测试台接口清单 | 可发送的接口及字段 |
| POST `/zai-playground/run` | MANAGE | 测试台“发送” | 向 pre-live 发送清单里的一个接口 |
| POST `/webhooks/:channel` | 签名 | 无（Zai 调用） | webhook 入口，所有 webhook 渠道共用 |

路径里的 `:id`：凭证接口是 `credentialId`，用户接口是关联的 `linkId`（不是 Zai 用户 ID）。

## 3. 凭证与连接

### 3.1 凭证（Zai credentials）

| 接口 | 规则 |
|---|---|
| GET `/zai/credentials` | 响应 `{ credentials, inUse, secretKeyConfigured }`。`credentials`：当前使用的在前，其余按添加时间倒序；每项 `credentialId`、`name`、`environment`、`tokenUrl`、`coreApiUrl`、`platformApiUrl`、`enabled`、`enabledAt`、`enabledBy`、`createdAt`、`createdBy`。`inUse`：`source`（DATABASE / NONE）、`credentialId`、`name`、`environment`、`problem`（启用的凭证解密失败时的原因）。`secretKeyConfigured`：服务器是否有 `SECRET_BOX_KEY`，没有就无法添加 |
| POST `/zai/credentials` | 请求：`name`（1–100，不分大小写唯一）、`environment`（PRODUCTION / PRELIVE，只是标签）、`tokenUrl`、`coreApiUrl`、`platformApiUrl`（都是 https、末尾不带斜杠，必须由请求给出，没有默认）、`clientId`（≤ 400，去首尾空格）、`clientSecret`（≤ 400，原样不动）、`scope`（≤ 1000，去首尾空格）、`enable`（可选，默认 false；为 true 时同时停用当前使用的）。加密后保存，写审计 `RECORD_CREATED`、`SECRET_ROTATED`（启用时再加 `ZAI_CREDENTIAL_ENABLED`）。响应 201：新凭证。错误：409 `DUPLICATE_ZAI_CREDENTIAL_NAME`；503 `SECRET_KEY_NOT_CONFIGURED` |
| POST `/zai/credentials/:id/enable` | 在同一事务里停用当前的、启用这条，保证只有一条启用；下一次 Zai 调用生效；已在使用的那条再启用不变。审计 `ZAI_CREDENTIAL_ENABLED`。响应 200：列表。错误：404 `ZAI_CREDENTIAL_NOT_FOUND` |
| DELETE `/zai/credentials/:id` | 永久删除；已保存的凭证不能改，要更正就删除后重新添加。可以删除正在使用的那条（此后没有凭证，直到启用另一条）。审计 `RECORD_DELETED`（写明是否在用，不含密钥）。响应 200：整个列表。错误：404 `ZAI_CREDENTIAL_NOT_FOUND` |
| POST `/zai/credentials/:id/test` | 两项检查，不论是否在用：Zai 健康检查（认证服务器的 `GET /status`，不需要凭证）和令牌请求；服务不可达则跳过令牌请求。不改变任何东西。**永远 200**。响应：`ok`（两项都通过）、`reason`、`checkedAt`、`service`、`credentials`（各为 `{ ok, ran, reason }`，`ran: false` 表示被跳过）。审计 `ZAI_CALLED`。错误：404 `ZAI_CREDENTIAL_NOT_FOUND` |

### 3.2 连接（Zai connection）

| 接口 | 规则 |
|---|---|
| GET `/zai/connection` | 响应 `configured`、`source`（DATABASE / NONE）、`credentialName`、`environment`、`authUrl`、`coreApiUrl`、`platformApiUrl`、`webhookKeySet`（只返回是否设置）、`problem` |
| POST `/zai/connection/check` | 用当前启用的凭证真实调用令牌接口，证明 Client ID、Secret、Scope 正确。永远 200：`{ ok, reason, checkedAt }`，失败是 `ok: false` 加原因，令牌从不返回 |

## 4. 用户与入金账户

### 4.1 响应字段

关联（`ZaiLinkResponse`）：

| 字段 | 说明 |
|---|---|
| linkId、customerId、customerName | |
| environment | PRODUCTION / PRELIVE |
| zaiUserId、origin | origin：CREATED（本系统新建）/ LINKED（认领已有） |
| displayName | 来自 Zai 的姓名（仅用于列表显示） |
| verificationState、heldState | 最近一次读到的值 |
| canReceive、receiveBlockedReason | 是否可收款（只有 approved 且未冻结）；不可收款时的原因 |
| walletAccountId | 钱包编号 |
| virtualAccount | `{ id, status, bsb, accountNumber }`；用户未获批准时 bsb、accountNumber 为空 |
| bpay | `{ billerCode, crn }`；用户未获批准或还没读过时为空 |
| canCreateVirtualAccount | 可收款、有钱包但还没有虚拟账户 |
| stateRefreshedAt、createdAt、createdBy | |

### 4.2 GET /zai/users

响应 `{ connected, environment, credentialName, links }`。只含当前环境，按创建时间倒序，返回最近一次读到的值。没有启用的凭证时 `connected` 为 false、`links` 为空。BSB 和账号只对已批准且未冻结的用户返回。

### 4.3 GET /zai/users/customers

查询参数 `search`（≤ 100，匹配客户名称）。返回当前环境下还没有 Zai 用户的启用客户，最多 50 个：`{ customers: [{ customerId, customerName }] }`。

### 4.4 POST /zai/users

| 请求 | `customerId`（UUID，必填）；`email`（有效邮箱，≤ 254）；`firstName`、`lastName`（1–100）；`country`（可选，三位大写 ISO 代码，默认 AUS） |
|---|---|
| 处理 | 在 Zai 创建用户，ID 为 `stp-cust-<客户编号>`（重复调用会取回之前创建的用户）；读钱包、验证状态、冻结标志；写入关联（来源 CREATED）；虚拟账户不在这一步创建。审计 `RECORD_CREATED`、`ZAI_CALLED` |
| 响应 | 201：关联（`ZaiLinkResponse`） |
| 错误 | 404 `CUSTOMER_NOT_FOUND`；409 `ZAI_NOT_CONNECTED`、`CUSTOMER_ALREADY_LINKED`（该客户在当前环境已有 Zai 用户）、`CUSTOMER_NOT_ACTIVE`；502 Zai 错误 |

### 4.5 POST /zai/users/lookup

| 请求 | `customerId`（UUID）；`zaiUserId`（1–100 位字母、数字、`.` `_` `:` `-`） |
|---|---|
| 处理 | 读 Zai 用户、钱包（含余额）、虚拟账户，报告该用户或该客户是否已被关联。**不写库** |
| 响应 | 200：`user`（`id`、`name`、`email`、`verificationState`、`heldState`）、`wallets`（每项 `id`、`currency`、`balance`（单位是分）、`linked`、`linkedToCustomer`、`depositsReceived`（该钱包已收到的历史入金笔数）、`virtualAccount`）、`canReceive`、`receiveBlockedReason`、`alreadyLinkedTo`（该用户已属于哪个客户，有则不能关联）、`customerAlreadyLinked`（该客户已有 Zai 用户，则不能关联）、`virtualAccountsNote`（虚拟账户读不出来的原因，例如该功能没有开通） |
| 错误 | 404 `CUSTOMER_NOT_FOUND`、`ZAI_USER_NOT_FOUND`；409 `ZAI_NOT_CONNECTED`；502 Zai 错误 |

### 4.6 POST /zai/users/link

| 请求 | `customerId`、`zaiUserId`（同 4.5）；`walletAccountId`（可选，用户有多个钱包时必填） |
|---|---|
| 处理 | 认领已有的 Zai 用户（及其钱包，已有虚拟账户也一并记录），来源 LINKED。审计 `RECORD_CREATED`、`ZAI_CALLED` |
| 响应 | 201：关联 |
| 错误 | 404 `CUSTOMER_NOT_FOUND`、`ZAI_USER_NOT_FOUND`；409 `ZAI_NOT_CONNECTED`、`CUSTOMER_ALREADY_LINKED`、`CUSTOMER_NOT_ACTIVE`、`ZAI_USER_ALREADY_LINKED`（别的客户已持有这个 Zai 用户）、`ZAI_WALLET_ALREADY_LINKED`；422 `ZAI_WALLET_CHOICE_REQUIRED`（多个钱包没指定）、`ZAI_WALLET_NOT_OF_USER`；502 Zai 错误 |

### 4.7 GET /zai/users/:id

实时从 Zai 读取，**不写库**；要保存请用刷新。响应 `{ link, user, wallets, bpay, bpayNote, readAt }`：`user`、`wallets` 同 4.5；`bpay` 只对已批准且未冻结的用户返回；`bpayNote` 说明读不到的原因。错误：404 `ZAI_LINK_NOT_FOUND`；409 `ZAI_NOT_CONNECTED`；502 Zai 错误。

### 4.8 POST /zai/users/:id/refresh

保存 Zai 当前报告的验证状态、冻结标志、钱包、虚拟账户、BPAY，审计 `RECORD_UPDATED`、`ZAI_CALLED`。响应 200：关联。错误：404 `ZAI_LINK_NOT_FOUND`；409 `ZAI_NOT_CONNECTED`、`ZAI_ENVIRONMENT_MISMATCH`（该关联属于另一个环境）；502 Zai 错误。

### 4.9 POST /zai/users/:id/virtual-account

| 条件 | Zai 用户此刻（实时读取）是 `approved` 且未冻结，且有钱包 |
|---|---|
| 处理 | 在钱包下创建虚拟账户，账户名用客户名（最长 140 字符）。Zai 返回 202，状态 `pending_activation`，之后点刷新看到 `active`。钱包已有虚拟账户时，记录已有的那个。审计 `RECORD_UPDATED`、`ZAI_CALLED` |
| 响应 | 200：关联 |
| 错误 | 404 `ZAI_LINK_NOT_FOUND`；409 `ZAI_USER_NOT_APPROVED`（未批准或被冻结）、`ZAI_NO_WALLET`、`ZAI_NOT_CONNECTED`、`ZAI_ENVIRONMENT_MISMATCH`；502 Zai 错误 |

### 4.10 DELETE /zai/users/:id

只删除我们这边的关联行，Zai 上的用户、钱包、虚拟账户都不动。审计 `RECORD_DELETED`。响应 200：当前列表。错误：404 `ZAI_LINK_NOT_FOUND`。

## 5. 测试台

| 接口 | 规则 |
|---|---|
| GET `/zai-playground/operations` | 返回可发送的接口清单（22 个）及字段：每项 `id`、分组、中英文标题与说明、方法、主机（core / platform / npp-simulator）、路径、字段（`name`、位置 path / query / body、类型 text / integer / boolean / select、标签、是否必填、可选值、提示）、`changes`（是否会改动 Zai 数据）。`allowed` 只有当前启用的是 pre-live 凭证时才为 true |
| POST `/zai-playground/run` | 请求：`operationId`（清单里的接口编号）、`values`（字段名到所填值）。**只能发清单里的接口和字段**：服务端按清单构造请求，清单外的路径和字段不可能发出。Zai 的拒绝（4xx）作为 `ok: false` 的结果返回，不是错误。响应 200：发出的请求和 Zai 的状态与返回 |
| 错误 | 404 `PLAYGROUND_OPERATION_NOT_FOUND`；409 `ZAI_NOT_CONNECTED`、`PLAYGROUND_PRELIVE_ONLY`（当前凭证不是 pre-live）；422 `PLAYGROUND_FIELD_REQUIRED`、`PLAYGROUND_FIELD_INVALID`、`PLAYGROUND_UNKNOWN_FIELD`；502 `ZAI_UNREACHABLE`、`ZAI_AUTH_FAILED` |

测试台不保存任何数据。

## 6. Webhook 入口

### 6.1 POST /webhooks/:channel

由支付渠道调用，不是控制台；所有 webhook 渠道共用，Zai 为 `/webhooks/zai`。不要求会话，也不要求 `X-Requested-With`，凭据是渠道的签名（Zai 为 `Webhooks-signature` 请求头）。路由收的是原始请求体字节：签名和保存的都是原始字节。

处理顺序和转换规则见《业务逻辑》第 2 节。响应：

| 状态码 | 含义 |
|---|---|
| 200 | 已处理，或已经收到过（同一事件重复推送）；包括转换失败（PARSE_FAILED，已记入 `raw.adaptor_error`）和已被忽略（IGNORED）的报文；入金交易号或交易哈希已存在返回 200 `ALREADY_PROCESSED`，不保存 |
| 400 | `BODY_NOT_JSON`：请求体不是 JSON（签名先于 JSON 检查），不保存 |
| 401 | 签名错误、缺失、过期或请求头格式错误，不保存任何内容 |
| 403 | `CHANNEL_DISABLED`：渠道或来源被停用 |
| 404 | 没有这个渠道 |
| 503 | 该渠道没有配置签名密钥 |
| 500 | 其他错误：渠道会重试，事件 ID 保证重试安全 |

## 7. 与其他接口的关系

| 接口 | 关系 |
|---|---|
| GET `/customers` | 关联以客户为单位；新建 Zai 用户的客户选择器用本模块的 `GET /zai/users/customers` |
| GET `/deposits`、`/deposits/:txnId/history` 等 | Zai 入金进入 Deposit 模块（渠道 ZAI）；之后的匹配、入账、待确认处理见 Deposit 文档 |
| 无关联到匹配 | Zai 用户的关联目前不参与入金匹配；匹配引擎的改动另行评审 |

## 8. 后台处理（无前端交互）

本模块没有定时任务。Zai 用户的状态、钱包、虚拟账户不会自动更新（Zai 的 `users`、`virtual_accounts` webhook 本期不接），由运营点“刷新”读取。入金 webhook 到来后的匹配和入账由 Deposit 模块的匹配引擎处理。

## 9. 错误码

| code | HTTP | 场景 |
|---|---|---|
| VALIDATION_FAILED | 400 | 请求体或参数不合法 |
| BODY_NOT_JSON | 400 | webhook 请求体不是 JSON |
| CUSTOMER_NOT_FOUND | 404 | |
| ZAI_CREDENTIAL_NOT_FOUND | 404 | |
| ZAI_LINK_NOT_FOUND | 404 | |
| ZAI_USER_NOT_FOUND | 404 | Zai 上没有这个用户 |
| PLAYGROUND_OPERATION_NOT_FOUND | 404 | 测试台清单里没有这个接口 |
| DUPLICATE_ZAI_CREDENTIAL_NAME | 409 | 凭证名称已被使用（不分大小写） |
| ZAI_NOT_CONNECTED | 409 | 没有启用的凭证 |
| CUSTOMER_ALREADY_LINKED | 409 | 该客户在当前环境已有 Zai 用户 |
| CUSTOMER_NOT_ACTIVE | 409 | 客户不是启用状态 |
| ZAI_USER_ALREADY_LINKED | 409 | 别的客户已持有这个 Zai 用户 |
| ZAI_WALLET_ALREADY_LINKED | 409 | 这个钱包已属于别的客户 |
| ZAI_USER_NOT_APPROVED | 409 | 用户未获 Zai 批准，或被冻结 |
| ZAI_NO_WALLET | 409 | 关联还没有钱包 |
| ZAI_ENVIRONMENT_MISMATCH | 409 | 关联属于另一个环境 |
| PLAYGROUND_PRELIVE_ONLY | 409 | 当前启用的不是 pre-live 凭证 |
| ZAI_WALLET_CHOICE_REQUIRED | 422 | 用户有多个钱包，没有指定 |
| ZAI_WALLET_NOT_OF_USER | 422 | 指定的钱包不属于这个用户 |
| PLAYGROUND_FIELD_REQUIRED / PLAYGROUND_FIELD_INVALID / PLAYGROUND_UNKNOWN_FIELD | 422 | 测试台字段缺失、不合法、多余 |
| ZAI_UNREACHABLE / ZAI_AUTH_FAILED / ZAI_REQUEST_FAILED | 502 | Zai 不可达、认证失败、拒绝请求 |
| SECRET_KEY_NOT_CONFIGURED | 503 | 服务器没有 `SECRET_BOX_KEY`，无法保存凭证 |
