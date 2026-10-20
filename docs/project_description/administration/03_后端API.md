# Administration 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie（名称由 `SESSION_COOKIE_NAME` 配置，默认 `stp_session`）。所有写请求需带 `X-Requested-With` 头，否则 403 `CSRF_HEADER_MISSING`。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 会话 | 令牌为 32 字节随机数，Cookie 为 HttpOnly、SameSite=Strict（生产环境 Secure）；数据库只存令牌的 SHA-256 |
| 会话有效期 | 每个已登录请求刷新最近活动时间；超过空闲时间或最长时长，或用户被停用，会话结束，返回 401 `NOT_SIGNED_IN` |
| 一次性密码 | 会话的用户处于“必须修改密码”时，除 `me`、`logout`、`change-password` 外所有接口返回 403 `PASSWORD_CHANGE_REQUIRED` |
| 权限 | 接口表“权限”列；无权限返回 403 `PERMISSION_DENIED`，并写 `ACCESS_DENIED` 审计事件 |
| 审批 | 用户新建、重新启用、授予角色、重置密码按对应类型的模式处理：LOG_ONLY 立即执行（200）；DUAL_APPROVAL 返回 202 `{ requestId, status: "PENDING" }`，须带 `reason` |
| 事务 | 每次写入在同一事务内写数据与审计事件 |
| 分页 | `limit` 1–100（默认 50），`offset` ≥ 0 |
| 通用错误 | 400 `VALIDATION_FAILED`；401 `NOT_SIGNED_IN`；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| POST `/auth/login` | 公开 | 登录页“登录” | 登录 |
| POST `/auth/logout` | 已登录 | 顶栏“退出登录”；修改密码页“退出登录” | 退出 |
| GET `/auth/me` | 已登录 | 页面加载时；用于恢复登录状态、菜单与权限 | 当前会话信息 |
| POST `/auth/change-password` | 已登录 | 修改密码页 | 修改自己的密码 |
| GET `/users` | USER_MANAGE | 用户页列表 | 用户列表 |
| POST `/users` | USER_MANAGE | 新建用户抽屉 | 新建用户 |
| PATCH `/users/:userId` | USER_MANAGE | 用户详情“资料”保存 | 修改姓名 |
| POST `/users/:userId/disable` | USER_MANAGE | 用户详情“停用用户” | 停用 |
| POST `/users/:userId/reactivate` | USER_MANAGE | 用户详情“重新启用” | 重新启用 |
| POST `/users/:userId/roles` | USER_MANAGE | 用户详情“授予角色” | 授予角色 |
| DELETE `/users/:userId/roles/:roleId` | USER_MANAGE | 用户详情角色“收回” | 收回角色 |
| POST `/users/:userId/reset-credential` | USER_MANAGE | 用户详情“重置密码” | 重置密码 |
| POST `/users/:userId/end-sessions` | USER_MANAGE | 用户详情“强制下线” | 结束其全部会话 |
| GET `/permissions` | ROLE_MANAGE 或 USER_MANAGE | 角色页权限复选框 | 权限清单 |
| GET `/roles` | ROLE_MANAGE 或 USER_MANAGE | 角色页列表；用户页角色下拉 | 角色列表 |
| POST `/roles` | ROLE_MANAGE | 新建角色抽屉 | 新建角色 |
| PATCH `/roles/:roleId` | ROLE_MANAGE | 修改角色抽屉 | 修改角色 |
| DELETE `/roles/:roleId` | ROLE_MANAGE | 修改角色抽屉“删除角色” | 删除角色 |
| GET `/security-policy` | SECURITY_POLICY_MANAGE | 访问策略页 | 读安全策略 |
| PUT `/security-policy` | SECURITY_POLICY_MANAGE | 访问策略页“保存登录规则” | 修改安全策略 |
| GET `/rooroo-ex/connection` | CHANNEL_MANAGE | RooRooEx 连接页 | 读连接配置 |
| PUT `/rooroo-ex/connection` | CHANNEL_MANAGE | 连接页“保存” | 保存连接配置 |
| POST `/rooroo-ex/connection/test-login` | CHANNEL_MANAGE | 连接页“测试登录” | 测试登录 Integral |

审批设置的接口（`/approval-policy`）见《Approval》文档。

## 3. 认证

### 3.1 POST /auth/login

| 请求 | `username`（1–100，不区分大小写）、`password`（1–400） |
|---|---|
| 响应 | 会话信息（见 3.3），同时设置会话 Cookie；令牌不在响应体中 |
| 失败 | 一律 401 `SIGN_IN_FAILED`，无法区分用户不存在、密码错误、账号停用、账号锁定 |

处理：
1. 按小写用户名查找 HUMAN 用户；不存在也执行一次密码校验，避免耗时差异。
2. 账号被锁定（`locked_until` 未到）或状态非启用：失败。
3. 密码错误：失败次数 +1；达到“锁定前允许的失败次数”则锁定“锁定时长”分钟；写 `LOGIN_FAILED`（锁定时另写 `ACCOUNT_LOCKED`）审计事件。
4. 密码正确：清零失败次数与锁定；“每人只允许一个会话”时结束该用户其他会话（原因 REPLACED）；创建会话（绝对过期 = 现在 + 最长时长）；写 `LOGIN_SUCCEEDED`。
5. 密码用 argon2id + 服务端 pepper 校验。

### 3.2 POST /auth/logout

结束当前会话（原因 LOGOUT），清除 Cookie，写 `LOGOUT` 事件。响应 `{ ok: true }`。

### 3.3 GET /auth/me

响应：

| 字段 | 说明 |
|---|---|
| user | `{ userId, username, displayName }` |
| permissions | 当前用户所有角色的权限并集 |
| roles | 角色代码列表 |
| mustChangePassword | 是否处于一次性密码状态 |

没有有效会话返回 401（页面据此显示登录页）。

### 3.4 POST /auth/change-password

| 请求 | `currentPassword`（1–400）、`newPassword`（1–400） |
|---|---|
| 规则 | 当前密码正确；新密码 10–20 位且不低于策略最短长度，含大写、小写、特殊字符；不能与当前相同 |
| 处理 | 更新密码哈希，清除“必须修改密码”，写 `PASSWORD_CHANGED` |
| 响应 | `{ ok: true }` |
| 错误 | 400 `CURRENT_PASSWORD_WRONG`、`PASSWORD_TOO_WEAK`（message 说明缺少什么）、`PASSWORD_UNCHANGED` |

## 4. 用户

### 4.1 GET /users

| 查询 | 规则 |
|---|---|
| search | ≤ 200；模糊匹配用户名、姓名、邮箱，不区分大小写 |
| status | ACTIVE / DISABLED |
| limit、offset | 分页 |

只返回真人，不含 SYSTEM 用户。响应 `{ rows, total }`，每行：

| 字段 | 说明 |
|---|---|
| userId、username、displayName、email、status | |
| roles | `[{ roleId, code, name }]` |
| mustChangePassword | 是否在使用一次性密码 |
| lastSignIn | 最近一次登录成功时间，没有为 null |
| pendingRequests | 该用户的待审批申请数 |
| createdAt | |

### 4.2 POST /users

| 字段 | 必填 | 限制 |
|---|---|---|
| email | 是 | 合法邮箱，≤ 254；去空格转小写，同时作为用户名 |
| displayName | 是 | 1–200 |
| reason | 审批模式必填 | ≤ 1000 |

| 处理 | LOG_ONLY：创建用户（HUMAN、启用）和本地凭据（生成 16 位一次性密码，`must_change_password = true`），写审计；响应含 `userId`、`username`、`temporaryPassword`（只此一次，`Cache-Control: no-store`）。DUAL_APPROVAL：提交 `USER_CREATE` 申请，202；批准时由批准人得到一次性密码 |
|---|---|
| 错误 | 409 `DUPLICATE_USERNAME`（用户名或邮箱已存在，含已有同邮箱的待审批申请）；400 `REASON_REQUIRED` |

### 4.3 PATCH /users/:userId

请求 `displayName`（1–200）。立即生效，审计含修改前后。邮箱、用户名不可改。404 `USER_NOT_FOUND`。

### 4.4 POST /users/:userId/disable

请求 `reason`（可选，≤ 1000）。立即停用，并结束其全部会话（原因 USER_DISABLED）。不能停用自己（422 `CANNOT_DISABLE_SELF`）；会使启用的 ADMIN 少于 2 位时被数据库拒绝（422 `BUSINESS_RULE_REFUSED`）。始终不走审批。

### 4.5 POST /users/:userId/reactivate

请求 `reason`（审批模式必填）。用户必须是已停用，否则 409 `NOT_DISABLED`。LOG_ONLY：立即启用；DUAL_APPROVAL：提交 `USER_REACTIVATE` 申请（202）。

### 4.6 POST /users/:userId/roles

请求 `roleId`（UUID）、`reason`。已拥有该角色 409 `ROLE_ALREADY_HELD`。LOG_ONLY：立即授予；DUAL_APPROVAL：提交 `ROLE_GRANT` 申请（202）。

### 4.7 DELETE /users/:userId/roles/:roleId

立即收回，不走审批。不能收回自己的角色（422 `CANNOT_CHANGE_OWN_ROLES`）；会使启用的 ADMIN 少于 2 位时被拒绝；没有该角色 404 `ROLE_NOT_HELD`。

### 4.8 POST /users/:userId/reset-credential

请求 `reason`（审批模式必填）。LOG_ONLY：立即生成新的一次性密码、设为必须修改、结束该用户全部会话，响应含 `temporaryPassword`（只此一次）；DUAL_APPROVAL：提交 `CREDENTIAL_RESET` 申请（202），批准时执行并返回一次性密码。

### 4.9 POST /users/:userId/end-sessions

立即结束该用户全部未结束的会话（原因 REVOKED，记录操作人）；响应 `{ ended: 数量 }`。404 `USER_NOT_FOUND`。

用户类响应（4.2、4.5、4.6、4.8）：200 返回已做的结果（`userId`、`username`、`role`、`temporaryPassword` 视操作而定）；202 返回 `{ requestId, status: "PENDING" }`。

## 5. 角色与权限

### 5.1 GET /permissions

响应 `{ rows: [{ code, group, name, description }] }`，按固定顺序。

### 5.2 GET /roles

响应 `{ rows: [{ roleId, code, name, description, builtin, permissions[], users }] }`，按角色代码排序；`users` 为拥有该角色的人数。

### 5.3 POST /roles

| 字段 | 限制 |
|---|---|
| roleCode | 2–32 位大写字母、数字、下划线，字母开头 |
| name | 1–100 |
| description | 1–500 |
| permissions | 权限代码数组，不重复，须都存在 |

立即生效并写审计，响应新角色 ID（201）。错误：409 `DUPLICATE_ROLE`；400 `UNKNOWN_PERMISSION`。

### 5.4 PATCH /roles/:roleId

可传 `name`、`description`、`permissions`（修改后的完整集合）；都不传返回 400。内置角色不能改名（422 `BUILTIN_ROLE`）；ADMIN 角色不能减少权限（数据库拒绝）。下一次请求起生效。404 `ROLE_NOT_FOUND`。

### 5.5 DELETE /roles/:roleId

内置角色不能删除（422 `BUILTIN_ROLE`）；仍有用户拥有时 409 `ROLE_IN_USE`；404 `ROLE_NOT_FOUND`。

## 6. 安全策略

### 6.1 GET /security-policy

响应：

| 字段 | 说明 |
|---|---|
| idleTimeoutMin、absoluteTimeoutMin、singleSession | 会话规则 |
| maxFailedLogins、lockoutMin、passwordMinLength | 登录与密码规则 |
| approvalExpiryHours | 审批过期小时数，null 永不过期 |
| closedCustomerRetentionDays | 已关闭客户保留天数 |
| ipAllowlistEnabled | 是否启用 IP 白名单（只读，接口不可改） |
| updatedAt | |

### 6.2 PUT /security-policy

只提交有变动的字段，都不传返回 400。

| 字段 | 限制 |
|---|---|
| idleTimeoutMin | 整数 5–120 |
| absoluteTimeoutMin | 整数 60–1440，须大于空闲时间 |
| singleSession | 布尔 |
| maxFailedLogins | 整数 3–10 |
| lockoutMin | 整数 5–1440 |
| passwordMinLength | 整数 10–20 |
| approvalExpiryHours | 整数 1–168，或 `null` |
| closedCustomerRetentionDays | 整数 1–3650 |

立即生效，写 `RECORD_UPDATED` 审计（含修改前后）；数据库约束不满足返回 422。新值只影响之后的会话与操作：已有会话沿用创建时的绝对过期时间。

## 7. RooRooEx 连接

### 7.1 GET /rooroo-ex/connection

响应：

| 字段 | 说明 |
|---|---|
| configured | 是否已设置 |
| baseUrl、loginOrg、username | 连接信息，未设置为 null |
| passwordSet、passwordChangedAt | 密码是否已设置及最近修改时间；密码本身从不返回 |
| totpSecretSet、totpSecretChangedAt | 验证器密钥同上 |
| enabled | 是否启用 |
| updatedAt、updatedBy | 最近保存时间与操作人 |
| mode | 服务器模式：`mock`（不发送任何请求）或 `http` |
| secretKeyConfigured | 服务器是否配置了 `SECRET_BOX_KEY` |

### 7.2 PUT /rooroo-ex/connection

| 字段 | 必填 | 限制 |
|---|---|---|
| baseUrl | 是 | `https://` 开头，末尾不带 `/` |
| loginOrg | 是 | 1–100 |
| username | 是 | 1–100 |
| password | 首次保存必填 | 1–400；不传表示保持原密码 |
| totpSecret | 首次保存必填 | base32（A–Z、2–7）至少 16 位，1–200；不传表示保持原密钥 |
| enabled | 是 | 布尔 |

处理：
1. 服务器没有 `SECRET_BOX_KEY` 返回 503 `SECRET_KEY_NOT_CONFIGURED`。
2. 密码、验证器密钥用 AES-256-GCM 加密后保存（格式 `v1:…`），只在传入时更新对应的“最近修改时间”。
3. 同一事务内写 `RECORD_CREATED` 或 `RECORD_UPDATED` 审计事件（只含“是否已设置”，不含密文）；密码或密钥有变更时另写 `SECRET_ROTATED`（列出变更项）。
4. 响应同 7.1。

连接配置变化后，之前保存的登录令牌（按连接配置摘要匹配）不再使用，下次调用重新登录。

### 7.3 POST /rooroo-ex/connection/test-login

用已保存的账号真实登录 Integral：用户名、密码，再用验证器密钥算出的一次性验证码。不涉及资金；与服务器模式、连接是否启用无关。

| 响应 | `{ ok, reason, expiresAt, checkedAt }`；失败也返回 200，`ok = false` 并带原因；响应不含令牌、密码、验证码 |
|---|---|
| 副作用 | 成功时用新令牌（加密）替换已保存的会话令牌，后续调用复用；消耗一次验证码；密码错误计为 Integral 一次失败登录；写 `ROOROO_CALLED` 审计事件 |

## 8. 其他模块如何使用本模块

| 使用方 | 内容 |
|---|---|
| 会话守卫 | 每个请求校验会话、一次性密码状态、`X-Requested-With`、接口权限 |
| 入账、取外部交易号 | 读取已启用的 RooRooEx 连接，必要时登录并复用令牌（见《Deposit》） |
| 审批 | 用户类申请的批准处理（见《Approval》） |
| 匹配引擎、清理任务 | 以 SYSTEM 用户记录审计与变更历史，该用户不能登录 |

## 9. 未提供的接口

| 功能 | 现状 |
|---|---|
| IP 白名单维护 | 无接口，应用不检查来源地址 |
| SSO 登录与身份绑定 | 无接口 |
| 密钥登记的增删改 | 无接口 |
| 审计日志查询 | 无接口 |

## 10. 错误码

| code | HTTP | 场景 |
|---|---|---|
| SIGN_IN_FAILED | 401 | 登录失败（不区分原因） |
| NOT_SIGNED_IN | 401 | 没有有效会话 |
| PASSWORD_CHANGE_REQUIRED | 403 | 处于一次性密码状态，须先修改密码 |
| CSRF_HEADER_MISSING | 403 | 写请求缺 `X-Requested-With` |
| PERMISSION_DENIED | 403 | 无权限 |
| CURRENT_PASSWORD_WRONG | 400 | 当前密码错误 |
| PASSWORD_TOO_WEAK | 400 | 新密码不满足规则 |
| PASSWORD_UNCHANGED | 400 | 新密码与当前相同 |
| REASON_REQUIRED | 400 | 审批模式未带原因 |
| UNKNOWN_PERMISSION | 400 | 权限代码不存在 |
| USER_NOT_FOUND / ROLE_NOT_FOUND / ROLE_NOT_HELD | 404 | |
| DUPLICATE_USERNAME | 409 | 用户名或邮箱已存在 |
| DUPLICATE_ROLE | 409 | 角色代码已存在 |
| ROLE_ALREADY_HELD | 409 | 用户已拥有该角色 |
| ROLE_IN_USE | 409 | 仍有用户拥有该角色 |
| NOT_DISABLED | 409 | 用户不是已停用状态 |
| REQUEST_ALREADY_PENDING | 409 | 同一对象已有待审批申请 |
| CANNOT_DISABLE_SELF | 422 | 停用自己 |
| CANNOT_CHANGE_OWN_ROLES | 422 | 收回自己的角色 |
| BUILTIN_ROLE | 422 | 对内置角色的改名或删除 |
| BUSINESS_RULE_REFUSED | 422 | 数据库规则拒绝（如启用的 ADMIN 不足 2 位、ADMIN 减少权限），message 为原因 |
| SECRET_KEY_NOT_CONFIGURED | 503 | 服务器没有配置 `SECRET_BOX_KEY` |
