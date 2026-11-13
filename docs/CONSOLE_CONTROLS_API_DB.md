# 控制台页面 · 控件 · API · 数据库 完整对照

> 面向:前端、后端、测试、产品。回答一个问题:**「在这个页面点这个控件,会发生什么,后台读写哪些表的哪些列?」**
> 代码快照:2026-10-13。页面与控件取自 `apps/console/src`,接口取自 `apps/api/src`,表和列取自**运行中的数据库**(`stp_db`,迁移到 `20261012000005`),不是设计稿。
> 配套:[FRONTEND_API_DB_MAPPING.md](FRONTEND_API_DB_MAPPING.md)(按接口组织的字段对照)、
> [DATABASE_SCHEMA_FOR_ER.md](DATABASE_SCHEMA_FOR_ER.md)(数据库表与关系)、
> [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)(整体结构)、[openapi.yaml](openapi.yaml)(接口契约)。
>
> 与 FRONTEND_API_DB_MAPPING.md 的分工:那份**按接口**讲字段怎么映射;这份**按页面和控件**讲操作和后果。字段细节不重复,用「→ 映射文档 §x」指过去。

---

## 0. 怎么读

### 0.1 记号

| 记号     | 含义                                 |
| -------- | ------------------------------------ |
| **R**    | 读(SELECT)                           |
| **W**    | 写(INSERT / UPDATE)                  |
| 「本地」 | 只在浏览器里处理,不发请求            |
| 「禁用」 | 控件存在但被写死为 `disabled`,点不了 |
| ⚠️       | 与直觉或文案不一致的地方(汇总在 §10) |

### 0.2 每次写操作都带的两件事(以后不再逐条重复)

1. **审计**:写接口在同一个事务里调用 `AuditService.record`,插入 `audit.event_log`(哈希链:触发器 `trg_event_chain` 同时维护 `audit.chain_head`;表本身仅追加)。事务提交时延迟触发器检查「本事务内必须有对应审计行」,没有就整笔回滚。下文写作「审计 X」时,指的就是这一行。
2. **权限**:Controller 上的 `@RequirePermission(...)`。没有权限返回 403 `PERMISSION_DENIED`,同时写一条 `ACCESS_DENIED` 审计。前端只用权限决定**要不要显示按钮**,真正的拦截在后端。

### 0.3 路由与页面

| 路由                   | 页面                   | 需要登录 | 说明                        |
| ---------------------- | ---------------------- | -------- | --------------------------- |
| `/login`               | LoginPage              | 否       |                             |
| `/choose`              | ChoosePage             | 是       | 在 AppShell 之外,没有导航栏 |
| `/`                    | → 重定向到 `/deposits` | 是       |                             |
| `/deposits`            | DepositsPage           | 是       | 入金交易                    |
| `/deposits/manual`     | ManualEntryPage        | 是       | 手工录入                    |
| `/deposits/waiting`    | WaitingConfirmPage     | 是       | 待确认                      |
| `/customers`           | CustomersPage          | 是       | 客户                        |
| `/customers/whitelist` | WhitelistPage          | 是       | 白名单                      |
| `/customers/history-events` | HistoryEventsPage | 是       | 历史事件(Integral 的入金/出金事件) |
| `/admin/rooroo`        | RooRooConnectionPage   | 是       | RooRooEx 连接(仅 admin)     |
| `/zai/config`          | ZaiConfigPage          | 是       | Zai 配置(仅 admin)          |
| 其余 17 个导航项       | PlaceholderPage        | 是       | 只显示规划说明,无任何请求   |
| 其它路径               | NotFoundPage           | 是       |                             |

`RequireAuth` 只依据 `GET /auth/me` 的结果:没有会话就跳 `/login`,并记住来源路径(只接受站内单斜杠路径,防开放重定向)。它是**导航流程**,不是安全边界;安全由每个接口的会话和权限检查承担。

---

## 1. 全局外壳(AppShell:顶栏 + 导航栏)

### 1.1 顶栏 TopBar

| 控件                                              | 操作 | 前端行为                                                                                            | 请求 | 数据库 |
| ------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------- | ---- | ------ |
| ☰ 菜单按钮(窄屏)                                 | 点击 | 展开/收起导航栏                                                                                     | 无   | 无     |
| 面包屑                                            | —    | 由当前路径和导航清单推出                                                                            | 无   | 无     |
| 全局搜索框                                        | —    | **禁用**(提示「接入 API 后才可搜索」)                                                               | 无   | 无     |
| EN / 中文                                         | 点击 | 切换界面语言,存 `localStorage['stp-lang']`                                                          | 无   | 无     |
| ◐ 主题按钮                                        | 点击 | 在 跟随系统 → 浅色 → 深色 间循环,存浏览器                                                           | 无   | 无     |
| 用户标签「姓名 · 角色」(如 `Richie Ruan · Admin`) | —    | **只显示**当前登录用户的显示名和角色(取自会话 `user.displayName` 与 `roles`),**不可点击、不可切换** | 无   | 无     |

用户标签显示的是真实登录身份:姓名来自 `GET /auth/me` 的 `user.displayName`,角色来自 `roles`(多个角色取最高:ADMIN > OPERATOR > VIEWER)。导航栏显示哪些菜单项(`NAV[].roles`)也由这个角色决定;这只是**显示**,真正的权限由后端每个接口的会话与权限检查承担。原型里的 operator/admin 切换已删除。

### 1.2 导航栏 NavRail

| 控件             | 操作 | 前端行为                                                                | 请求 | 数据库 |
| ---------------- | ---- | ----------------------------------------------------------------------- | ---- | ------ |
| 分组标题(可折叠) | 点击 | 折叠/展开,存 `localStorage['stp-nav-collapsed']`;含当前页的分组强制展开 | 无   | 无     |
| 导航项           | 点击 | 路由跳转;`scope = res` 的项带「规划中」标签                             | 无   | 无     |

### 1.3 会话的后台行为(每个请求都发生)

| 事件                             | 数据库                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 任何带会话的请求                 | **W** `iam.session.last_seen_at`(空闲超时从这里算)                                                                                              |
| 超出空闲/绝对时限,或用户已被停用 | **W** `iam.session.ended_at`、`end_reason` = `IDLE_TIMEOUT` / `ABSOLUTE_TIMEOUT` / `USER_DISABLED`;返回 401;前端收到 401 后清掉会话并回到登录页 |

顶栏右侧有**「退出登录」按钮**:调 `POST /auth/logout`(写 `iam.session.ended_at`、`end_reason='LOGOUT'`、审计 `LOGOUT`、清 cookie),随后清空前端查询缓存并回到登录页。

---

## 2. 登录页 `/login`

| 控件         | 操作 | 前端校验                                                  | 请求                                             | 后端读写 |
| ------------ | ---- | --------------------------------------------------------- | ------------------------------------------------ | -------- |
| 用户名输入   | 输入 | 必填;去首尾空格                                           | —                                                | —        |
| 密码输入     | 输入 | 必填;**不去空格**(两个不同密码不能打开同一账户)           | —                                                | —        |
| 「登录」按钮 | 提交 | 通过后发请求;请求期间禁用                                 | `POST /api/v1/auth/login` `{username, password}` | 见 2.1   |
| 失败提示框   | —    | 显示服务端 `message`(错密码与无此用户**措辞相同**,故意的) | —                                                | —        |
| EN / 中文    | 点击 | 同顶栏                                                    | 无                                               | 无       |

登录成功后跳转到 `state.from`(被 RequireAuth 弹回来时带的路径),否则 `/choose`。

### 2.1 `POST /api/v1/auth/login`

| 步骤   | 表                                      | 操作                                                                                                                                  |
| ------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 查用户 | `iam.user_account`                      | **R** `username`、`status`(须 ACTIVE)、`user_type`(须 HUMAN)                                                                          |
| 查凭据 | `iam.local_credential`                  | **R** `password_hash`(Argon2id + pepper)、`failed_attempts`、`locked_until`                                                           |
| 读策略 | `iam.security_policy`                   | **R** 单行:最大失败次数、锁定时长、单会话、空闲/绝对超时                                                                              |
| 成功   | `iam.session`                           | **W** 新行(`token_hash` = token 的 SHA-256、`client_ip`、`user_agent`、`absolute_expires_at`);单会话策略下把该用户旧会话置 `REPLACED` |
| 成功   | `iam.local_credential`                  | **W** `failed_attempts = 0`                                                                                                           |
| 成功   | `iam.user_role` + `iam.role_permission` | **R** 算出权限列表                                                                                                                    |
| 成功   | `audit.event_log`                       | 审计 `LOGIN_SUCCEEDED`                                                                                                                |
| 失败   | `iam.local_credential`                  | **W** `failed_attempts + 1`;达到上限则写 `locked_until`                                                                               |
| 失败   | `audit.event_log`                       | 审计 `LOGIN_FAILED`(原因在 `detail`)                                                                                                  |

token 只在 `Set-Cookie`(httpOnly、sameSite=strict),**不在响应体**。→ 响应字段见映射文档 §2。

⚠️ 页面底部蓝框写着「第一阶段:本页尚未校验凭据。输入任意用户名即可进入」——**这句话已经过时**,现在会真实校验。见 §10。

---

## 3. 系统选择页 `/choose`

| 控件                | 操作 | 结果                                                                                                 | 请求 | 数据库 |
| ------------------- | ---- | ---------------------------------------------------------------------------------------------------- | ---- | ------ |
| 「STP Console」卡片 | 点击 | 路由跳到 `/deposits`                                                                                 | 无   | 无     |
| 「Balance Ops」卡片 | 点击 | 整页跳转到老系统 `http://localhost:3001/balance-ops.html`(常量 `LEGACY_SYSTEM_URL`),老系统要另行登录 | 无   | 无     |
| EN / 中文           | 点击 | 同顶栏                                                                                               | 无   | 无     |

---

## 4. 手工录入 `/deposits/manual`

权限:`DEPOSIT_MANUAL_ENTRY`。一个页面,一个提交按钮,一个事务。

### 4.1 控件 → 请求体 → 列

「请求体」是 `POST /api/v1/deposits/manual` 的字段;「列」是最终落到哪。法币与加密互斥:**只发当前类型的字段**,另一类的输入框不渲染、值不发送。

| 控件(`id`)                                              | 适用 | 前端校验                                                                                                                                                                                                                                                                                                                                                 | 请求体字段                                                                                                   | 数据库落点                                                                                                                                |
| ------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 渠道(只读文本 MANUAL)                                   | 两者 | —                                                                                                                                                                                                                                                                                                                                                        | 不发送                                                                                                       | `deposit_transaction.channel_code = 'MANUAL'`;`raw_message.source_address = 'CONSOLE'`                                                    |
| 入金类型(Fiat / Crypto 分段按钮)                        | 两者 | —                                                                                                                                                                                                                                                                                                                                                        | `rail`                                                                                                       | `deposit_transaction.rail`;同时决定显示哪组字段                                                                                           |
| 交易号 `transactionId`                                  | 两者 | 必填、去空格;**字母、数字、`_` `.` `-`,1–64 位**                                                                                                                                                                                                                                                                                                         | `transactionId`                                                                                              | `provider_txn_id`。**去重键**(MANUAL 上大小写无关唯一,`ux_txn_manual_txn_id_ci`),同时是入账时发给 Integral 的 **`externalTransactionId`** |
| 来源单选(交易号旁:**EventID** / **Random**)             | 两者 | 默认 EventID;只有名字,不做格式说明                                                                                                                                                                                                                                                                                                                       | 不发送                                                                                                       | 只决定下面按钮怎么生成                                                                                                                    |
| 「生成 ID」按钮(交易号旁)                               | 两者 | 点击:**EventID** → `POST /api/v1/rooroo-ex/external-transaction-id`(权限 `DEPOSIT_MANUAL_ENTRY`;服务端用已保存的连接调 Integral `getNewExternalTxId`,没有令牌时先登录,消耗一个 OTP;**不写任何表**);**Random** → 浏览器本地生成 `RooRoo_STP_` + 12 位大写十六进制,不发请求。结果填入交易号框(替换已有内容)。RooRooEx 取不到时显示原因并建议改用随机或手填 | 不发送                                                                                                       | 不落库;只有录入保存后才成为 `provider_txn_id`                                                                                             |
| 资产或币种 `asset`                                      | 两者 | 必填、原样保存。**可直接输入,也可从下拉(datalist)选择**:候选来自 `GET /customers/ledger-assets`(各客户账本 `stp.ledger_balance` 里已有的币种去重,**不带客户信息**),并按上面选的入金类型筛选(法币只列 ISO 4217 货币,加密列其余)。候选只是建议,不做校验                                                                                                    |
| 总金额 `grossAmount`                                    | 两者 | 普通小数、>0、≤18 位小数、整数部分 ≤20 位;**拒绝** `1e3` `1,000` `+1` `.5`                                                                                                                                                                                                                                                                               | `amount`(字符串)                                                                                             | `amount numeric(38,18)`,CHECK `> 0`                                                                                                       |
| 手续费 `fee`                                            | 两者 | 可空;非空则同金额规则                                                                                                                                                                                                                                                                                                                                    | `feeAmount`(空则不发)                                                                                        | `fee_amount`,CHECK `>= 0`。**只记录,不扣减**                                                                                              |
| 到账时间 `occurredAt`                                   | 两者 | 必填;不得晚于现在 5 分钟以上;默认当前时间                                                                                                                                                                                                                                                                                                                | `occurredAt`(本地时间转 ISO)                                                                                 | `occurred_at`。是对账单上的到账时间,不是录入时间                                                                                          |
| 付款账户 `sender-entry`(下拉,**从白名单选择,不再手输**) | 两者 | 必选;分成两块:**「筛选条件(可选)」**(虚线灰底面板:搜索框 + 客户 / 币种 / 机构号或网络三个带小标题的过滤下拉,只缩小范围)和**「选择付款账户」**(带强调色边框的大号下拉,真正决定账户)。下拉里是**启用**的白名单条目(法币只列银行账户,加密只列加密地址),每项显示:名称 · 客户 · 机构号/网络 + **遮蔽**的账号/地址 · 币种。选中后只保留条目 id                 |
| ↳ 搜索框                                                | 两者 | 模糊搜索条目名称、客户名、户名;**不搜账号/地址本身**(遮蔽规则),防抖 250 ms                                                                                                                                                                                                                                                                               | `GET /whitelist?search=…`                                                                                    | `label` / `customer_name` / `account_name` `ILIKE`                                                                                        |
| ↳ 下拉过滤:客户 / 币种 / 机构号(法币)或网络(加密)       | 两者 | 选项都是库里**实际存在**的值                                                                                                                                                                                                                                                                                                                             | `GET /whitelist?customerId=&currency=&institutionCode=&network=`;选项来自 `GET /whitelist/facets?entryType=` | `customer_id`、`lower(currency)`、`institution_code`、`network` 精确匹配;只统计启用条目                                                   |
| ↳ 数量提示                                              | 两者 | 「n / 总数 条」;超过 50 条提示缩小范围                                                                                                                                                                                                                                                                                                                   | —                                                                                                            | 列表默认最多 50 条                                                                                                                        |
| 交易哈希 `txHash`(加密)                                 | 加密 | 必填                                                                                                                                                                                                                                                                                                                                                     | `txHash`                                                                                                     | `tx_hash`                                                                                                                                 |
| 我方收款账户 `receivingAccount`                         | 两者 | 可空                                                                                                                                                                                                                                                                                                                                                     | 法币 `receivingAccount`;加密 `receivingAddress`                                                              | `receiving_account` / `receiving_address`(`ck_txn_rail_fields` 保证二选一)                                                                |
| 备注 `note`                                             | 两者 | 可空,≤1000                                                                                                                                                                                                                                                                                                                                               | `note`                                                                                                       | **不在入金表**,写 `stp.status_history.note`(`NULL → NEW` 那一行)                                                                          |

### 4.2 「保存入金」按钮

| 阶段         | 说明                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 点击前       | 前端校验(zod);不通过则在字段下显示双语提示,不发请求                                                                                                         |
| 发请求       | `POST /api/v1/deposits/manual`,头 `Idempotency-Key`:**内容不变则重试复用同一个 key,内容一改就换新 key**;`X-Requested-With` 自动加。请求期间按钮禁用(防双击) |
| 成功 201/200 | 绿框「已录入入金:<交易号链接> …5 分钟内匹配客户」,**清空整个表单**(含账号字段,防止下一笔沿用上一笔的账号);链接指向 `/deposits?q=<交易号>`                   |
| 失败         | 见 4.4                                                                                                                                                      |

### 4.3 一次保存写哪些表(同一个事务,顺序如下)

| #   | 表                                  | 操作          | 内容                                                                                                                                                                                                                                     |
| --- | ----------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `stp.channel`、`stp.channel_source` | **R**         | 渠道与来源必须是 ACTIVE,否则 403 `CHANNEL_DISABLED` / `SOURCE_DISABLED`                                                                                                                                                                  |
| 2   | `raw.raw_message`                   | **W**         | `channel_code=MANUAL`、`source_address=CONSOLE`、`event_id`(= Idempotency-Key)、`payload_text`/`payload`(请求体原文)、`entered_by`(**取自会话**,不取自请求体)、`adaptor_result=RECEIVED`。同 key 且内容相同 → 直接返回已存的入金(不再写) |
| 3   | `stp.deposit_transaction`           | **W**         | 上表各列;`status='NEW'`、`provider_status='COMPLETED'`、`adaptor_version='manual-3'`。**在 savepoint 里写**:数据库拒绝某个值只回滚这一步                                                                                                 |
| 4   | `stp.status_history`                | **W**         | `from_status NULL → to_status NEW`,`changed_by` = 录入人,`note` = 备注                                                                                                                                                                   |
| 5   | `raw.raw_message`                   | **W**         | `adaptor_result` → `CONVERTED`,写 `processed_at`(延迟触发器反向保证:CONVERTED ⟺ 有对应入金)                                                                                                                                              |
| 6   | `audit.event_log`                   | **W**         | `DEPOSIT_MANUAL_ENTERED`(指向原始报文,由触发器 `trg_audit_manual_raw` 写)+ `RECORD_CREATED`(指向入金)                                                                                                                                    |
| —   | `raw.adaptor_error`                 | **W(仅失败)** | 第 3 步被数据库拒绝(如机构号格式不对)时:报文标 `PARSE_FAILED`、写一行 `adaptor_error`(开发可读原因),**提交**——于是「有人录错了」这件事被保留;接口返回 422                                                                                |

交易号重复(409)时整个事务回滚,**什么都不存**。

### 4.4 失败时的页面表现

| HTTP | `code`                                                       | 页面表现                                                                          |
| ---- | ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 409  | `DUPLICATE_TRANSACTION_ID`                                   | 交易号下方红字「该交易号已录入过,本次未保存任何内容」                             |
| 409  | `DUPLICATE_TX_HASH`                                          | 交易哈希下方红字「该交易哈希已录入过」                                            |
| 422  | `DEPOSIT_NOT_UNDERSTOOD`                                     | 琥珀框显示服务端原话(会点名字段),**保留表单**以便改一个字段重提                   |
| 403  | `CHANNEL_DISABLED` / `SOURCE_DISABLED` / `PERMISSION_DENIED` | 琥珀框显示服务端原话                                                              |
| 0    | `API_UNREACHABLE`                                            | 琥珀框「连接中断,无法确认是否已保存;可以放心再保存一次」。幂等键保留,所以重试安全 |

### 4.5 保存之后(无页面,后台自动)

保存后**立刻**在后台处理,不再等 5 分钟的定时任务:接口先返回(状态 `NEW`),随后同一进程里**匹配 → 上分**。匹配引擎的 5 分钟定时任务仍在,作为兜底。结果在「入金交易」页查看(DONE,或待确认及原因)。→ 见 §9。

---

### 4.6 手工交易的二次审批(`MANUAL_ENTRY`)

「审批设置」里有一项 **Manual transaction**,对所有手工提交的交易生效(现在是入金,将来手工出金同用,靠 `proposed_data.kind` 区分)。默认只记日志,行为与以前相同。

设为双人审批后:

- 页面在「保存」按钮上方出现提示和「原因」框,按钮变为「提交审批」。`reason` 随请求发送,**不是录入内容的一部分**(不进原始报文,也不参与幂等比较)。
- `POST /deposits/manual` 先按保存时同样的规则检查录入内容(不合格直接 422,不会把必然失败的申请交给批准人),通过后返回 202 `{requestId, status:"PENDING"}`,**什么都不入库**。
- `iam.approval_request`:`request_type = MANUAL_ENTRY`,`proposed_data = {kind:'DEPOSIT', event_id, payload}`;`event_id` 就是将用的幂等键(同一键的待审批申请只能有一条,`ux_request_pending_manual_entry`)。提出权限 `DEPOSIT_MANUAL_ENTRY`,批准权限 `DEPOSIT_APPROVE`,不能自己批准自己。
- 批准时在批准人的同一个事务里,按 4.3 的顺序入库,**录入人(`entered_by`)、状态历史和审计事件的操作人都是提出人**;批准人在 `APPROVAL_APPROVED` 审计事件里。事务提交后才触发匹配和入账。入库失败(例如交易号重复)时申请保持待审批,页面显示原因。
- 数据库兜底:`raw.require_manual_entry_approval`(`trg_raw_manual_approval`)——设为双人审批时,手工原始报文只能在批准它的事务里写入(同一提出人、同一 `event_id`)。

### 4.7 手工录入前的检查

保存(或提交审批)之前,系统先把「客户已关闭/已删除但白名单仍启用」的条目自动停用(`CustomerCleanupService.sweepEntries`),所以付款账户下拉里不会出现已不存在的客户的账户。

## 5. 入金交易 `/deposits`

权限:`DEPOSIT_VIEW`。

### 5.1 控件

| 控件                                                                                 | 操作          | 前端行为                                                                                              | 请求                      | 数据库读取                                                                                                                                        |
| ------------------------------------------------------------------------------------ | ------------- | ----------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **阶段流水线**(All / NEW / PROCESSING / WAITING_CONFIRM / DONE / FAILED 节点,带数字) | 点击节点      | 写 URL `?stage=`,清掉 `reason`;列表重新请求                                                           | `GET /deposits?status=…`  | `stp.deposit_transaction.status = ?`                                                                                                              |
| 流水线数字                                                                           | 页面打开/刷新 | 取自计数接口                                                                                          | `GET /deposits/counts`    | `SELECT status, wc_reason, count(*) FROM stp.deposit_transaction GROUP BY 1,2`                                                                    |
| **待确认原因小标签**(流水线下方,5 种)                                                | 点击          | 写 `?reason=`,同时把 `stage` 设为 WAITING_CONFIRM                                                     | `GET /deposits?reason=…`  | `wc_reason = ?`                                                                                                                                   |
| 搜索框                                                                               | 输入          | 写 `?q=`,每次按键都重新请求(无防抖)                                                                   | `GET /deposits?search=…`  | `ILIKE` 匹配 `provider_txn_id`、`reference`、`customer.customer_name`、`sender_account_name` 任一(`% _ \` 已转义)。**账号与完整地址刻意不可搜索** |
| 渠道下拉(MANUAL / BCB Group / CApay / Fireblocks)                                    | 选择          | 写 `?channel=`                                                                                        | `GET /deposits?channel=…` | `channel_code = ?`。⚠️ 后三项目前没有数据,选了必为空                                                                                              |
| 类型下拉(All / Fiat / Crypto)                                                        | 选择          | 写 `?kind=`                                                                                           | `GET /deposits?kind=…`    | `rail = ?`                                                                                                                                        |
| 「今天 ▾」「导出 CSV」                                                               | —             | **禁用**                                                                                              | —                         | —                                                                                                                                                 |
| 表格行                                                                               | 点击          | 打开右侧详情抽屉(**用这一行已有的数据,不再请求**)                                                     | 无                        | 无                                                                                                                                                |
| 「上一页 / 下一页」                                                                  | —             | **可用**:每页 50 行,请求带 `limit=50&offset=`;改动任何筛选条件自动回到第 1 页;页脚显示 `起–止 / 总数` | `GET …?limit=50&offset=`  | 同列表查询加 `LIMIT/OFFSET`                                                                                                                       |
| 页脚「n / total 条」                                                                 | —             | `n` = 当前显示行数,`total` = 满足条件的总数                                                           | —                         | `count(*)`(同一组过滤条件)                                                                                                                        |

筛选条件全部在 URL 里,所以过滤后的视图可以直接发链接。

### 5.2 表格列 ← 列表接口字段

查询:`stp.deposit_transaction d` ⋈ `raw.raw_message m`(取 `received_at`)⟕ `customer.customer c`(客户名)⟕ `iam.user_account u`(录入人)。排序 `m.received_at` 倒序。**每页 50 行,可翻页**。

| 列       | 取值                                                                                                                                                                             | 备注                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 接收时间 | `m.received_at`                                                                                                                                                                  |                                                               |
| 交易号   | `d.provider_txn_id`                                                                                                                                                              | 给操作员看的号,不是内部 UUID                                  |
| 渠道     | `d.channel_code` + `d.rail`                                                                                                                                                      |                                                               |
| 资产     | `d.currency`                                                                                                                                                                     | 原样                                                          |
| 金额     | `d.amount`                                                                                                                                                                       | 字符串;去多余尾随 0,至少两位小数;**前端不做任何数值转换**     |
| 付款方   | `sender_account_name`,没有则 `sender_address`(只显示 `****` + 后 4 位),都没有则 `—`;下面一行小字:`reference` 或 `network`                                                        | ⚠️ 法币入金若没填付款户名,这里显示 `—`,账号不会显示在任何位置 |
| 客户     | `c.customer_name`,未匹配显示「未匹配」                                                                                                                                           |                                                               |
| 状态     | `d.status`;下面小字 `d.wc_reason`;**DONE 时再加一行小字「RooRoo 交易号」= Integral 应答的 `transactionId`**(`stp.deposit_match` MATCHED → `stp.rooroo_record.rooroo_deposit_id`) |                                                               |
| 时长     | 现在 − `m.received_at`(分钟)                                                                                                                                                     |                                                               |

字段逐项来源 → 映射文档 §4.2。

### 5.3 详情抽屉 DepositDetail

| 区块 / 控件                  | 内容                                                                                                                                                                                                            | 请求                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 顶部黄框(仅 WAITING_CONFIRM) | 原因 +「在待确认中处理」按钮 → 路由跳 `/deposits/waiting`(**不带筛选**,要在待确认页自己找这一行)                                                                                                                | 无                             |
| 「入金」区                   | 渠道、接收时间、付款方、(法币:Reference / 加密:网络 + 交易哈希后 4 位)、资产、总金额、录入人(仅手工录入)、备注(有值时)                                                                                          | 无                             |
| 「客户匹配」区               | 客户名 + 客户 id;DONE 时多一行「RooRoo 交易号」(Integral 的 `transactionId`);未匹配则显示「未匹配 / 未找到白名单记录」                                                                                          | 无                             |
| 「处理历史」区               | **时间线**(旧→新):每次状态变化(`A → B`、待确认原因、操作人、备注)和每次对 RooRooEx 的调用(第几次、已入账/未入账/无可用答复、它说了什么)。系统操作显示为 "System"。**不显示调用的请求体/应答体**(可能含账户信息) | `GET /deposits/:txnId/history` |
| 「原始报文」区               | 说明文字 +「在原始报文中打开」按钮(**禁用**)                                                                                                                                                                    | 无                             |
| 关闭(✕ / 点遮罩)             | 关闭抽屉                                                                                                                                                                                                        | 无                             |

详情抽屉**是只读的**,在这里不能对入金做任何操作。

---

## 6. 待确认 `/deposits/waiting`

权限:读 `DEPOSIT_VIEW`;操作 `DEPOSIT_RESOLVE`。没有 `DEPOSIT_RESOLVE` 的人点开行,只会看到「你可以查看此队列但无法操作」。

### 6.1 列表与筛选

请求 `GET /api/v1/deposits/waiting?reason=&search=&channel=&limit=50&offset=`(状态固定 `WAITING_CONFIRM`,按接收时间**倒序**)。原因页签、搜索、渠道都交给接口过滤,可翻页;页签上的数字取自 `GET /deposits/counts` 的 `byReason`(整个队列,不是当前页)。

| 控件                         | 操作 | 行为                                                  |
| ---------------------------- | ---- | ----------------------------------------------------- |
| 原因页签(All + 5 种,带数字)  | 点击 | 请求带 `reason=`;数字 = 整个队列里该原因的笔数        |
| 页签下说明框(选了具体原因后) | —    | 显示该原因的「为什么停下」和「如何处理」(写死的文案)  |
| 搜索框                       | 输入 | 请求带 `search=`(交易号、reference、客户名、付款户名) |
| 渠道下拉                     | 选择 | 请求带 `channel=`                                     |
| 「导出 CSV」                 | —    | **禁用**                                              |
| 表格行                       | 点击 | 打开处理抽屉(ResolvePanel);同一时刻只开一行           |

**5 种原因**(2026-10-15 起;`ROOROO_CONFIRM_FAILED` 与 `CONFIRM_MISMATCH` 已删除——Integral 的入账是一次调用,应答就是确认,不返回可比对的金额,没有单独的确认环节):

| `wc_reason`             | 产生者                                                                            | 抽屉里能做的                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `NO_CUSTOMER_MATCH`     | 匹配引擎/重试:白名单里没有这个付款账号                                            | 读取付款方信息 → 可编辑 → 选客户 → 核对 → **再确认**才加入白名单;然后自行决定是否重试;标记失败 |
| `CUSTOMER_SUSPENDED`    | 同上:只命中一个客户但其状态非 ACTIVE,或客户没有 RooRooEx 账户                     | 候选客户必须**变回启用且有 RooRooEx 账户**,「重试」才可点击(可「重新检查」);标记失败           |
| `MULTIPLE_CUSTOMERS`    | 同上:多个客户命中(当前 schema 下一个账号至多一条活跃条目,实际不会出现,保留作防御) | 下拉选择客户(非启用或无账户的不可选)→ 以该客户重试;标记失败                                    |
| `ROOROO_DEPOSIT_FAILED` | 入账服务:Integral 没有入账。按 Integral 留下的结果分 5 种,见下表                  | 见下表;标记失败                                                                                |
| `OTHER`                 | 其它(代码里没有任何地方产生,保留)                                                 | 只有标记失败                                                                                   |

`ROOROO_DEPOSIT_FAILED` 的 5 种情形(`GET /deposits/:txnId/resolution` 的 `failure.kind`,由调用日志和客户/资产/金额的当前状态**实时判断**,不靠解析备注文字):

| `failure.kind` | 含义                                                                      | 抽屉里                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOT_READY`    | 发送前被拦下:客户没有 RooRooEx 账户 / 资产没有币种映射 / 金额不是合法小数 | 列出问题;对应显示**客户账户编辑**(provider / 客户组织 / 法人实体)和/或**资产与金额编辑**;修改后「重试」                                                                                             |
| `NOT_SENT`     | 登录或连接失败,没发出去,钱没动                                            | 直接「重试」                                                                                                                                                                                        |
| `REFUSED`      | Integral 回了错误(显示 `errorCode`),钱没动                                | 显示错误代码;`Invalid.TradingParty` → 提示修正客户账户;其它代码 → 账户和资产/金额都可改;修改后「重试」                                                                                              |
| `UNKNOWN`      | 无应答、5xx 或进程中途停止,**可能已入账**                                 | **不提供普通「重试」**。两条路:① 「我在 Integral 找到了」→ 填 RooRoo 交易号 → 「确认已入账」→ 直接 DONE;② 「没有找到」→「再次发送」(同一外部交易号,若其实已入账会被 Integral 当重复拒绝,不会入两次) |
| `CREDITED`     | Integral 接受了但没返回交易号                                             | **不能再发送**,只能填 RooRoo 交易号「确认已入账」                                                                                                                                                   |

Integral 返回的外部交易号 = 入金自己的交易号(`provider_txn_id`),抽屉里显示出来供到 Integral 查找。现阶段**不自动查询** Integral(没有 `accountEvents` 权限),查证由人工完成。

### 6.2 处理抽屉 ResolvePanel

抽屉打开时请求 `GET /deposits/:txnId/resolution`(需要 `DEPOSIT_RESOLVE`),按原因显示:

| 控件                        | 显示条件                                                              | 操作                                                                                                                                                                                                                                                                                                                                                                        | 请求                                                                                                      |
| --------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 「把该付款方加入白名单」    | `NO_CUSTOMER_MATCH`                                                   | 两步:① 进入时读取付款方信息(`GET /deposits/:txnId/sender`,需要 `CUSTOMER_VIEW_FULL`,写 `SENSITIVE_VIEWED` 审计,不缓存),填入**可编辑**字段(法币:户名、机构号、账号、币种;加密:地址、网络、Memo/Tag、币种),再选客户、填名称,点「核对」;② 弹出确认框列出将加入的内容,点「确认加入白名单」才保存(需要 `CUSTOMER_EDIT`)。**确认之前不保存任何东西**;加入之后是否「重试」另行决定 | `GET /deposits/:txnId/sender`;`POST /deposits/:txnId/whitelist-sender`(请求体 = 操作人确认后的白名单条目) |
| 候选客户列表 + 「重新检查」 | `CUSTOMER_SUSPENDED`                                                  | 显示最近一次匹配看到的客户**当前**状态、有无 RooRooEx 账户(可用的打 ✓)。**没有任何候选客户处于启用且有账户时,「重试」置灰**;处理完客户后点「重新检查」(或切回此页)刷新状态                                                                                                                                                                                                  | `GET /deposits/:txnId/resolution`                                                                         |
| 客户下拉 +「以该客户重试」  | `MULTIPLE_CUSTOMERS`                                                  | 选候选客户 → 以其重试;记为**人工匹配**(`method=MANUAL`,`matched_by` = 操作人)                                                                                                                                                                                                                                                                                               | `POST /deposits/:txnId/rematch` `{ customerId }`                                                          |
| 「重试」                    | NO_CUSTOMER_MATCH / CUSTOMER_SUSPENDED;NOT_READY / NOT_SENT / REFUSED | 重新匹配(客户类)或重新入账(RooRoo 类)。**同步等待结果**;成功 → 关闭抽屉并提示;仍失败 → 抽屉保持打开,显示新原因                                                                                                                                                                                                                                                              | `POST /deposits/:txnId/rematch` 或 `POST /deposits/:txnId/retry`                                          |
| 客户 RooRooEx 账户编辑      | NOT_READY(无账户)、REFUSED                                            | 改 provider / 客户组织 / 法人实体,只发改动的字段;**已有入过账的入金则拒绝**(`customer_ledger_in_use`)                                                                                                                                                                                                                                                                       | `PATCH /customers/:customerId`(`CUSTOMER_EDIT`)                                                           |
| 资产与金额编辑              | NOT_READY(币种/金额问题)、REFUSED                                     | 改资产、金额,**必须写修改原因**;写入历史和审计(前后值)。已可能入账的不能改                                                                                                                                                                                                                                                                                                  | `PATCH /deposits/:txnId/details`                                                                          |
| 「确认已入账」              | UNKNOWN、CREDITED                                                     | 填 RooRoo 交易号 → DONE。写 `QUERY_DEPOSIT` 调用记录(证据)、`rooroo_record`(来源 `MANUAL_QUERY`)、`deposit_match`(MANUAL)                                                                                                                                                                                                                                                   | `POST /deposits/:txnId/confirm-credited`                                                                  |
| 「再次发送」                | UNKNOWN                                                               | 用同一外部交易号再发一次                                                                                                                                                                                                                                                                                                                                                    | `POST /deposits/:txnId/retry` `{ resend: true }`                                                          |
| 「标记为失败」              | 所有原因                                                              | 点击 → 展开 MarkFailedForm,填原因                                                                                                                                                                                                                                                                                                                                           | `POST /deposits/:txnId/fail` `{reason}`                                                                   |
| 红框「操作失败:…」          | 请求出错                                                              | 显示服务端 `message` + `requestId`                                                                                                                                                                                                                                                                                                                                          | —                                                                                                         |

**发送端的人工修改不碰付款方**:入金的付款账户在数据库里是只读的(`trg_txn_sender_frozen`,它是「谁付的款」的证据)。付款方认错时的办法是改白名单,而不是改入金。

操作成功后,页面使 `waiting-confirm`、`deposit-counts`、`resolution` 查询失效并重新请求。

### 6.3 `POST /deposits/:txnId/rematch`(一个事务;带 `customerId` 时为人工指定)

| #   | 表                                                                                  | 操作  | 内容                                                                                                                                                        |
| --- | ----------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `stp.deposit_transaction`                                                           | **W** | `WAITING_CONFIRM → PROCESSING`,`WHERE status='WAITING_CONFIRM'` 作竞态保护(别人先改了 → 409 `STATUS_CHANGED_MEANWHILE`);同时写 `claimed_at`、清 `wc_reason` |
| 1   | `stp.status_history`                                                                | **W** | 一行 `WAITING_CONFIRM → PROCESSING`,`changed_by` = 当前操作人                                                                                               |
| 2   | `stp.deposit_transaction` ⋈ `customer.whitelist_entry`(ACTIVE)⋈ `customer.customer` | **R** | **按列相等**匹配:法币 `(sender_institution_code, sender_account_number)`;加密 `(network, sender_address, memo_tag)`                                         |
| 3   | `stp.customer_match_attempt`                                                        | **W** | 一行结论:`result` ∈ MATCHED / NO_MATCH / MULTIPLE_CUSTOMERS / CUSTOMER_SUSPENDED;`method='AUTO'`;`matched_by` = SYSTEM 用户(CHECK 要求)                     |
| 3   | `stp.customer_match_candidate`                                                      | **W** | 命中的每个白名单条目一行                                                                                                                                    |
| 4a  | `stp.deposit_transaction`                                                           | **W** | 命中:回填 `customer_id`、`whitelist_entry_id`,状态**保持 PROCESSING**(已匹配 ≠ 已入账)                                                                      |
| 4b  | `stp.deposit_transaction` + `status_history`                                        | **W** | 未命中:清空上述三列;`PROCESSING → WAITING_CONFIRM` 并写**新的** `wc_reason`;历史行                                                                          |
| —   | `audit.event_log`                                                                   | **W** | `DEPOSIT_STATUS_SET`(每次状态流转一条)                                                                                                                      |

返回 `{ txnId, result, status, reason }`。

### 6.4 `POST /deposits/:txnId/fail`

| #   | 表                        | 操作  | 内容                                                                                              |
| --- | ------------------------- | ----- | ------------------------------------------------------------------------------------------------- |
| 1   | `stp.rooroo_call_log`     | **R** | 若该入金已有成功的 `CREATE_DEPOSIT` 调用(= 钱已到客户账本)→ 422 `CREDITED_CANNOT_FAIL`,什么都不改 |
| 2   | `stp.deposit_transaction` | **W** | `WAITING_CONFIRM → FAILED`(**终态**,之后 `trg_txn_guard_final` 拒绝任何修改)                      |
| 2   | `stp.status_history`      | **W** | 一行,`note` = 原因                                                                                |
| —   | `audit.event_log`         | **W** | `DEPOSIT_STATUS_SET`                                                                              |

---

## 7. 客户 `/customers`

权限:读 `CUSTOMER_VIEW`;写 `CUSTOMER_EDIT`。

> **客户在 RooRooEx 上由三个字段定位,`customer_id` 是它在本系统里唯一的键。**
>
> - `provider`:提供交易所服务的机构,即**我方**,对所有客户都相同(新建时自动填入我们登录 Integral 的组织);
> - `cptyOrg`:**客户方的组织名称**,一个组织下可以有多个法人实体;
> - `cptyAccount`:**客户的法人实体(Legal Entity)**,持有不同资产的最细级别,**所有上分、下分都必须指定到这个账户**。
>   因此本系统里**一个客户 = 一个法人实体**;同一组织的几个法人实体就是几个客户(共用 `cptyOrg`)。三项合起来唯一(`ux_customer_ledger`),不再有 `rooroo_user_id` 这个拼接字符串。

### 7.1 列表

| 控件                                         | 操作               | 前端行为                                                                                                              | 请求                               | 数据库读取                                                                                                                                     |
| -------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态页签(全部 / 启用 / 暂停 / 已关闭,带数字) | 点击               | 重新请求列表(**不是**本地过滤)                                                                                        | `GET /customers?status=…`          | `customer.status = ?`                                                                                                                          |
| 页签数字                                     | 页面打开、搜索变化 | 随搜索词变化,不随页签变化                                                                                             | `GET /customers/counts?search=…`   | `SELECT status, count(*) FROM customer.customer GROUP BY status`(带同样的搜索条件)                                                             |
| 搜索框                                       | 输入               | 每次按键重新请求                                                                                                      | `GET /customers?search=…`          | `customer_name`、`ledger_cpty_org`、`ledger_cpty_account` 任一 `ILIKE`                                                                         |
| **「同步 RooRoo 客户」**                     | 点击               | 请求期间禁用、显示「同步中…」;完成后顶部提示新建数 / 已存在数,以及未能创建的账户和读取失败的组织,并刷新列表与页签数字 | `POST /customers/sync-from-rooroo` | 读 `customer.customer`(按三项账户查重);写 `customer.customer` + `customer.change_log` + 审计(新客户)、`stp.ledger_balance`(`REFRESH`)。见 §9.4 |
| **「刷新余额」**                             | 点击               | 请求期间禁用、显示「刷新中…」;完成后顶部提示账户数/币种数及失败的组织,并重新请求列表                                  | `POST /customers/refresh-balances` | 读 `customer.customer`(有账户、未关闭);写 `stp.ledger_balance`(`source=REFRESH`)。见 §9.3                                                      |
| 「新建客户」                                 | 点击               | 打开右侧抽屉(新建模式)                                                                                                | 无                                 | 无                                                                                                                                             |
| 「导出 CSV」                                 | —                  | **禁用**                                                                                                              | —                                  | —                                                                                                                                              |
| 表格行                                       | 点击               | 打开右侧抽屉(修改模式)                                                                                                | 无                                 | 无                                                                                                                                             |
| 「上一页 / 下一页」                          | —                  | **可用**:每页 50 行,请求带 `limit=50&offset=`;改动任何筛选条件自动回到第 1 页;页脚显示 `起–止 / 总数`                 | `GET …?limit=50&offset=`           | 同列表查询加 `LIMIT/OFFSET`                                                                                                                    |

**默认打开「启用」页签**(已关闭的客户不挤占工作列表,点「全部」或「已关闭」可见)。列:客户(名称 + 客户 id)← `customer_name`、`customer_id`;**每个有账户的客户,名称下有「RooRooEx 余额 (n)」折叠按钮(▸/▾,点它不会打开修改抽屉),展开后是一张小表:币种 / 类型(法币或加密货币)/ 余额 / 可用 / 更新时间 ← `stp.ledger_balance`(每币种一行,原样字符串,不求和;没读过显示「尚未读取」)。类型由币种代码判断:ISO 4217 货币为法币,其余为加密货币(系统没有资产清单,这是规则不是数据)**;尚未读取显示「尚未读取」)**;客户组织(下面小字是 Provider)← `ledger_cpty_org`、`ledger_provider`;法人实体(账户)← `ledger_cpty_account`;状态 ← `status`。**没有 RooRooEx 账户的老客户**在「客户组织」列显示「尚无 RooRooEx 账户」。**白名单 / 近 30 天入金 / 最近入金 / 最近修改 四列目前永远显示「–」**(没有对应数据来源)。排序 `created_at` 倒序,默认前 50 行。

**余额表里的币种代码是链接**(客户有 RooRooEx 账户时),点击跳到「历史事件」页,按该客户的三个定位字段精确筛选该账户、该币种的事件,见 §8G。

**暂停(SUSPENDED)与关闭(CLOSED)在后台的区别**(按代码和数据库核实):

| 方面              | 暂停                                                                    | 关闭                                                                                   |
| ----------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 匹配入金          | 与关闭**完全相同**:匹配到该客户时进「待确认 · 客户已暂停或关闭」,不入账 | 同左                                                                                   |
| 变更日志          | 记为 `DISABLE`                                                          | 同左(也是 `DISABLE`)                                                                   |
| 能否关闭          | —                                                                       | **有入金状态不是 DONE / FAILED 时拒绝**(409 `CUSTOMER_HAS_OPEN_DEPOSITS`);暂停不受限制 |
| 余额刷新          | 照常刷新                                                                | **跳过**(不再向 Integral 查它的余额)                                                   |
| 同步 RooRoo 客户  | 按三项账户查重,已有则跳过                                               | 同左(已关闭的也算已有,不会重复创建)                                                    |
| 白名单条目        | 不受影响,仍是启用                                                       | 不受影响,仍是启用(不会自动停用)                                                        |
| 选择器 / 默认视图 | 白名单「添加」只列启用客户;客户页默认只看启用页签                       | 同左                                                                                   |
| 能否恢复          | 可以,改回启用                                                           | 可以,「重新开启」改回启用(数据库没有任何规则禁止)                                      |
| 含义              | 临时挂起,预期会恢复                                                     | "不再是客户,仅为历史保留"(`customer.dict_customer_status` 的说明)                      |

**状态按钮(客户抽屉底部「状态」区,需要 `CUSTOMER_EDIT`,点击后要再确认一次):**

| 当前状态 | 可用按钮            | 请求                                | 规则                                                                                                                                                                       |
| -------- | ------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 启用     | 暂停客户 / 关闭客户 | `PATCH /customers/:id` `{ status }` | **关闭**时,只要该客户有任何入金状态**不是 DONE 或 FAILED**(NEW / PROCESSING / WAITING_CONFIRM),接口返回 `409 CUSTOMER_HAS_OPEN_DEPOSITS`,页面显示原因,不关闭。暂停不受此限 |
| 暂停     | 重新启用 / 关闭客户 | 同上                                | 同上                                                                                                                                                                       |
| 已关闭   | 重新开启客户        | 同上                                | —                                                                                                                                                                          |

写 `customer.change_log`(`DISABLE` / `ENABLE`)和审计 `RECORD_UPDATED`,与其他客户修改相同。

### 7.2 客户抽屉 CustomerForm

| 控件(`id`)                                      | 新建                                                                              | 修改  | 前端校验                    | 请求体字段          | 数据库列                            |
| ----------------------------------------------- | --------------------------------------------------------------------------------- | ----- | --------------------------- | ------------------- | ----------------------------------- |
| 客户 ID(只读文本)                               | —                                                                                 | 显示  | —                           | —                   | `customer_id`(系统生成 UUID,不可改) |
| 客户名称 `name`                                 | 必填                                                                              | 可改  | 必填、去空格;后端 1–200     | `name`              | `customer_name`                     |
| Provider(我方机构)`ledgerProvider`              | 必填;**新建时自动填入我们登录 Integral 的组织**(`GET /customers/ledger-defaults`) | 可改* | `^[A-Za-z0-9_.-]{1,64}$`    | `ledgerProvider`    | `ledger_provider`                   |
| 客户组织(cptyOrg)`ledgerCptyOrg`                | 必填                                                                              | 可改* | 同上                        | `ledgerCptyOrg`     | `ledger_cpty_org`                   |
| 法人实体 / 账户(cptyAccount)`ledgerCptyAccount` | 必填                                                                              | 可改* | 同上                        | `ledgerCptyAccount` | `ledger_cpty_account`               |
| 备注 `note`                                     | 可选                                                                              | 可改  | 去空格,空 → null;后端 ≤1000 | `note`              | `note`                              |
| 「保存」                                        | 提交                                                                              | 提交  | —                           | 见下                | 见 7.3                              |
| 黄框「立即生效,并以你的名义记入审计日志」       | —                                                                                 | —     | —                           | —                   | —                                   |

\* 三项一旦有入金匹配到该客户就**不能再改**(数据库触发器 `trg_customer_ledger_frozen`,接口返回 409 `LEDGER_IN_USE`);抽屉里有提示。三项合起来唯一:另一个客户已用同一账户时返回 409 `DUPLICATE_LEDGER`。表单对三项分别说明含义(Provider = 我方;cptyOrg = 客户方组织,下面可以有多个法人实体;cptyAccount = 最细级别,上下分都指向它)。

⚠️ **客户状态(启用 / 暂停 / 已关闭)在抽屉里没有控件。** API 的 `PATCH` 接受 `status`,但页面不提供入口,所以现在无法从控制台暂停或关闭客户。

### 7.3 「保存」写哪些表

**新建**(`POST /customers`,请求体 = 上表字段)

| 表                    | 操作  | 内容                                                                                                                                                                                      |
| --------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customer.customer`   | **W** | 新行:`customer_id`(服务端生成)、`customer_name`、三段账本(`ledger_provider` / `ledger_cpty_org` / `ledger_cpty_account`)、`status='ACTIVE'`、`note`、`created_by`/`updated_by` = 当前用户 |
| `customer.change_log` | **W** | `operation='CREATE'`,`before_data` 为空(CHECK),`after_data` = 新行                                                                                                                        |
| `audit.event_log`     | **W** | `RECORD_CREATED`                                                                                                                                                                          |

**修改**(`PATCH /customers/:customerId`)

- 前端先用 `customerDiff` 算出**变了的字段**,只发这些;一个都没变就**不发请求**(后端也拒绝空 patch:400)。
- 账本三段是一个整体:只改其中一段时,另两段取库里原值。

| 表                    | 操作           | 内容                                                                                                     |
| --------------------- | -------------- | -------------------------------------------------------------------------------------------------------- |
| `customer.customer`   | **R** 再 **W** | 先读旧值(给变更日志),再更新;`updated_at` 由触发器 `trg_customer_touch` 维护                              |
| `customer.change_log` | **W**          | `operation` = UPDATE(状态没变)/ DISABLE(变为非 ACTIVE)/ ENABLE(变回 ACTIVE);`before_data` + `after_data` |
| `audit.event_log`     | **W**          | `RECORD_UPDATED`(含前后值)                                                                               |

失败:同一账户已有另一个客户 → 409 `DUPLICATE_LEDGER`;入金已匹配该客户后改账户 → 409 `LEDGER_IN_USE`(抽屉保持打开并显示原话 + requestId);无此客户 → 404。保存成功后列表和计数都重新请求,抽屉关闭。

> 「三项合起来唯一」的含义:两个客户不能指向同一个 RooRooEx 账户——否则入账会进同一个账户,对不上人。

---

## 8. 白名单 `/customers/whitelist`

权限:读 `CUSTOMER_VIEW`;写 `CUSTOMER_EDIT`。**白名单是客户匹配的唯一依据**:新增的活跃条目保存即生效,下一次匹配(重新匹配或 5 分钟定时)就会用到。

### 8.1 列表

| 控件                                 | 操作                         | 前端行为                                                                                              | 请求                                                                      | 数据库读取                                                                                                                             |
| ------------------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 类型页签(全部 / 银行账户 / 加密地址) | 点击                         | 写 `?tab=`,重新请求                                                                                   | `GET /whitelist?entryType=…`(bank→`FIAT_ACCOUNT`,crypto→`CRYPTO_ADDRESS`) | `e.entry_type = ?`                                                                                                                     |
| 页签数字                             | 打开、搜索/客户/状态筛选变化 | 一个计数接口                                                                                          | `GET /whitelist/counts?customerId=&status=&search=`                       | `SELECT entry_type, count(*) … WHERE status/customer/search … GROUP BY entry_type`(**带状态条件**,页面默认「启用」,数字与下面的行一致) |
| 搜索框                               | 输入                         | 重新请求                                                                                              | `GET /whitelist?search=`                                                  | `ILIKE` 匹配 `label`、`customer_name`、`account_name`。**账号/地址不可搜索**(这正是遮蔽要拒绝回答的问题)                               |
| 状态下拉(全部 / 启用 / 已停用)       | 选择                         | 重新请求                                                                                              | `GET /whitelist?status=`                                                  | `e.status = ?`                                                                                                                         |
| 客户下拉                             | 选择                         | 重新请求                                                                                              | `GET /whitelist?customerId=`                                              | `e.customer_id = ?`                                                                                                                    |
| (客户下拉的选项来源)                 | 页面打开                     | 取客户列表                                                                                            | `GET /customers`(默认前 50 个)                                            | `customer.customer`                                                                                                                    |
| 「新增条目」                         | 点击                         | 打开抽屉(新建模式)                                                                                    | 无                                                                        | 无                                                                                                                                     |
| 「导出 CSV」                         | —                            | **禁用**                                                                                              | —                                                                         | —                                                                                                                                      |
| 表格行                               | 点击                         | 打开抽屉(修改模式)                                                                                    | 无                                                                        | 无                                                                                                                                     |
| 「上一页 / 下一页」                  | —                            | **可用**:每页 50 行,请求带 `limit=50&offset=`;改动任何筛选条件自动回到第 1 页;页脚显示 `起–止 / 总数` | `GET …?limit=50&offset=`                                                  | 同列表查询加 `LIMIT/OFFSET`                                                                                                            |

列表默认**遮蔽**:`accountNumber` 只显示 `****` + 后 4 位;`address`、`memoTag` 同;`institutionCode`、`accountName`、`network` 不遮蔽。**控制台没有「查看完整信息」入口**(API 的 `?full=true` 需要 `CUSTOMER_VIEW_FULL` 并写 `SENSITIVE_VIEWED` 审计,但页面不用它)。排序 `created_at` 倒序,默认前 50 行。

列:名称 ← `label`;客户 ← `customer.customer_name`;类型 ← `entry_type`;币种 ← `currency`;账户或地址 ← 银行:`institution_code`(徽标)+ `account_number`(遮蔽);加密:`address`(遮蔽)+ `network`;状态 ← `status`。

**状态按钮(白名单抽屉底部「状态」区,需要 `CUSTOMER_EDIT`,点击后要再确认一次):** 启用的条目显示「停用条目」,已停用的显示「启用条目」;请求 `PATCH /whitelist/:id` `{ status }`。重新启用时,如果已有另一条**启用**条目使用同一账户,数据库唯一索引拒绝,页面显示原因。停用后该条目不再用于识别付款方。

### 8.2 白名单抽屉 WhitelistForm

| 控件(`id`)                     | 新建     | 修改                    | 前端校验                                                                                                                                     | 请求体字段                                               | 数据库列                                                    |
| ------------------------------ | -------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- |
| 条目类型(银行 / 加密 分段按钮) | 可选     | **显示为冻结文本**      | —                                                                                                                                            | `entryType`(BANK→`FIAT_ACCOUNT`,CRYPTO→`CRYPTO_ADDRESS`) | `entry_type`(`trg_whitelist_type_frozen`:插入后不可改)      |
| 客户 `customerId`              | 必选     | 显示                    | 必选(下拉,**不是文本框**,避免手输 UUID 把账号挂错人;**新建时只列「启用」的客户**,已关闭、暂停的不出现。修改时该条目原来的客户仍保留在列表里) | `customerId`                                             | `customer_id`                                               |
| 标签 `label`                   | 必填     | 可改                    | 必填                                                                                                                                         | `label`                                                  | `label`                                                     |
| 币种 `currency`                | 必填     | ⚠️ 可编辑但**不会保存** | 必填;原样保存                                                                                                                                | `currency`                                               | `currency`(**不参与匹配**)                                  |
| 机构号 `af-institution`        | 银行必填 | **冻结文本**            | 去非字母数字后 3–11 位                                                                                                                       | `institutionCode`                                        | `institution_code`(触发器 `trg_whitelist_normalise` 归一化) |
| 账号 `af-account`              | 银行必填 | **冻结文本**            | 去非字母数字后 4–34 位                                                                                                                       | `accountNumber`                                          | `account_number`(同上)                                      |
| 地址 `address`                 | 加密必填 | ⚠️ 可编辑但**不会保存** | 必填                                                                                                                                         | `address`                                                | `address`(EVM 转小写;不得含空白)                            |
| 网络 `network`                 | 加密必填 | ⚠️ 同上                 | 必填                                                                                                                                         | `network`                                                | `network`(转大写)                                           |
| Tag `tag`                      | 加密可选 | ⚠️ 同上                 | 空 → null                                                                                                                                    | `memoTag`                                                | `memo_tag`                                                  |
| 备注 `wl-note`                 | 可选     | 可改                    | 空 → null                                                                                                                                    | `note`                                                   | `note`                                                      |
| 「保存」                       | 提交     | 提交                    | —                                                                                                                                            | —                                                        | 见 8.3                                                      |

控制台**不收集** `account_name`(户名)和 `reference` 两列(API 接受 `accountName`,页面没有该输入),所以通过控制台建的条目这两列恒为 NULL。

⚠️ **控制台没有停用/启用白名单条目的控件。** 抽屉里的冻结提示写着「如需变更,请停用该条目并新增一条」,但页面上无处点「停用」。API 的 `PATCH` 支持 `status`,页面不提供入口。见 §10。

### 8.3 「保存」写哪些表

**新建**(`POST /whitelist`)

| 表                         | 操作  | 内容                                                                                                                                                                                         |
| -------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customer.whitelist_entry` | **W** | 新行,`status='ACTIVE'`;触发器 `trg_whitelist_normalise` 归一化机构号/账号(或网络/地址);CHECK 双向保证银行条目没有地址类列、加密条目没有账号类列(`ck_whitelist_fiat` / `ck_whitelist_crypto`) |
| `customer.whitelist_entry` | **R** | 写完**立即读回**,因为触发器改写了值;返回给创建者的是**未遮蔽**的数据(他刚提交了它),列表则默认遮蔽                                                                                            |
| `customer.change_log`      | **W** | `operation='CREATE'`,`entry_id` + `customer_id`                                                                                                                                              |
| `audit.event_log`          | **W** | `RECORD_CREATED`(账号列由 `AuditService` 遮蔽后再写,审计日志读者很多)                                                                                                                        |

后端另有一道检查:银行条目带了地址类字段、或加密条目带了账号类字段 → 400 并点名字段。

**修改**(`PATCH /whitelist/:entryId`)

- 前端只发 `label`、`note` 里**变了的**;一个都没变 → 不发请求。
- 后端 DTO 只接受 `label`、`note`、`status`;其它字段 400。

| 表                         | 操作           | 内容                      |
| -------------------------- | -------------- | ------------------------- |
| `customer.whitelist_entry` | **R** 再 **W** | 读旧值再更新              |
| `customer.change_log`      | **W**          | UPDATE / DISABLE / ENABLE |
| `audit.event_log`          | **W**          | `RECORD_UPDATED`          |

失败:同一账号已有活跃条目 → 409 `DUPLICATE_WHITELIST_ENTRY`(`ux_whitelist_fiat_active` / `ux_whitelist_crypto_active`)。抽屉保持打开并显示原话。

---

## 8A. RooRooEx 连接 `/admin/rooroo`

权限:`CHANNEL_MANAGE`(读和写都需要;内置只有 ADMIN)。没有权限的人打开只看到一句提示。导航栏中只有 admin 视角可见。

这一页维护**用 Integral 登录并上分的 broker 账号**。账号、密码和验证器(OTP)密钥不在环境变量里,而在数据库一行里(`stp.rooroo_connection`),两个密钥**加密保存**,保存后**任何时候都不再显示**。

### 要提供的信息

| 信息          | 说明                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 地址 Base URL | UAT:`https://uat.fxinside.net/fxi`。只能 https,末尾不带斜杠                                                             |
| 登录组织      | broker 用户登录所属的组织(例如 `INTDIGI11`)                                                                             |
| 用户名        | broker 用户                                                                                                             |
| 密码          | 该用户的登录密码。只在输入或修改时可见                                                                                  |
| 验证器密钥    | 设置验证器 App 时显示的 base32 密钥(二维码下方的文字)。没有它无法生成 Integral 要求的一次性验证码。只在输入或修改时可见 |
| 启用          | 默认关。关闭、或从未保存时,上分在发送前停止,入金进待确认(「未发送」,可安全重试)                                         |

服务器另需环境变量 `SECRET_BOX_KEY`(`pnpm secret:key` 生成)和 `ROOROO_EX_MODE=http`;`mock` 模式下保存的连接不会被使用,页面会提示。

### 控件

| 控件                                  | 操作                                                                                                                              | 请求                                                                                                                                          | 后端读写                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面打开                              | 加载                                                                                                                              | `GET /api/v1/rooroo-ex/connection`(`Cache-Control: no-store`)                                                                                 | **R** `stp.rooroo_connection` ⟕ `iam.user_account`(最近保存人)。返回的只有:是否已设置、各字段、两个密钥「是否已设置 + 最近修改时间」、服务器模式、是否有密钥。**不含密码和验证器密钥,连掩码都没有**                                                                                                                                                                                                             |
| 黄框(mock 模式 / 无 `SECRET_BOX_KEY`) | —                                                                                                                                 | —                                                                                                                                             | 来自上面的答复                                                                                                                                                                                                                                                                                                                                                                                                  |
| 状态框(未设置 / 已停用 / 已启用)      | —                                                                                                                                 | —                                                                                                                                             | 来自上面的答复                                                                                                                                                                                                                                                                                                                                                                                                  |
| 地址、登录组织、用户名                | 输入                                                                                                                              | —                                                                                                                                             | 保存时写 `base_url`、`login_org`、`username`                                                                                                                                                                                                                                                                                                                                                                    |
| 密码                                  | 已设置时显示「已设置 · 最近修改 …」和「修改」;**点「修改」或尚未设置时才出现输入框**(`type=password`,`autocomplete=new-password`) | —                                                                                                                                             | 不预填、不缓存                                                                                                                                                                                                                                                                                                                                                                                                  |
| 「显示我输入的内容」                  | 点击                                                                                                                              | —                                                                                                                                             | 只切换你刚输入的文字是否可见;取消、保存后输入框清空并收起                                                                                                                                                                                                                                                                                                                                                       |
| 密码「取消」                          | 点击                                                                                                                              | —                                                                                                                                             | 清空输入,回到「已设置」                                                                                                                                                                                                                                                                                                                                                                                         |
| 验证器密钥                            | 同密码;前端校验为 base32、≥16 位                                                                                                  | —                                                                                                                                             | 同上                                                                                                                                                                                                                                                                                                                                                                                                            |
| 启用开关                              | 勾选                                                                                                                              | —                                                                                                                                             | 保存时写 `enabled`                                                                                                                                                                                                                                                                                                                                                                                              |
| 「测试登录」                          | 点击(未保存过时禁用)                                                                                                              | `POST /api/v1/rooroo-ex/connection/test-login`                                                                                                | 用**已保存**的账号真实登录 Integral(用户名 + 密码,再用保存的验证器密钥算出 OTP),不动钱,消耗一个 OTP。**R** `stp.rooroo_connection`(解密只在内存里);成功则 **W** `stp.rooroo_session`(新令牌加密后覆盖);**W** `audit.event_log` `ROOROO_CALLED`(只含是否成功、过期时间或失败原因)。答复只有 `ok / reason / expiresAt / checkedAt`,**没有令牌**。页面显示「已登录,令牌有效至 …,已加密保存」或 Integral 给出的原因 |
| 「保存」                              | 提交                                                                                                                              | `PUT /api/v1/rooroo-ex/connection` `{baseUrl, loginOrg, username, enabled, password?, totpSecret?}`(**只有这次输入过的密钥才会出现在请求里**) | 见下                                                                                                                                                                                                                                                                                                                                                                                                            |
| 红框「保存失败」                      | 请求出错                                                                                                                          | 显示服务端 `message` + `requestId`                                                                                                            | —                                                                                                                                                                                                                                                                                                                                                                                                               |
| 提示「RooRooEx 连接已保存」           | 保存成功                                                                                                                          | —                                                                                                                                             | 表单用服务器返回的内容重置,密钥输入框清空                                                                                                                                                                                                                                                                                                                                                                       |

### `PUT` 写哪些表(一个事务)

| #   | 表                      | 操作                | 内容                                                                                                                                                                                                          |
| --- | ----------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `stp.rooroo_connection` | **R**(`FOR UPDATE`) | 读旧行。第一次保存必须同时带密码和验证器密钥,否则 400                                                                                                                                                         |
| 2   | `stp.rooroo_connection` | **W**               | 插入或覆盖唯一一行(`connection_id = 1`)。输入过的密钥用 `SECRET_BOX_KEY` 做 AES-256-GCM 加密后写入 `password_enc` / `totp_secret_enc`,并更新对应的 `*_changed_at`;没输入的保持原密文。`updated_by` = 当前用户 |
| 3   | `audit.event_log`       | **W**               | `RECORD_CREATED` 或 `RECORD_UPDATED`(前后值只含地址/组织/用户名/启用,以及两个密钥的「已设置」标记和日期,**不含密文**);改过密钥时另加 `SECRET_ROTATED`,`detail` 只写改了哪个                                   |

失败:无 `SECRET_BOX_KEY` → 503 `SECRET_KEY_NOT_CONFIGURED`;验证器密钥不是 base32 → 400;缺字段 → 400。

### 会话令牌(登录后拿到的 auth token)

登录 Integral 要花一个 OTP,令牌有效数小时(UAT 为 10 小时)。令牌加密后存在 `stp.rooroo_session`(只有一行),重启和多实例都复用,临近过期前 5 分钟才重新登录。令牌与「地址 + 登录组织 + 用户名 + 两个密钥最近修改时间」绑定,改了凭据就作废;只切换启用开关不会。任何接口都不返回令牌。

### 保存之后

下一次上分才用到新连接(每次转账都重新读),无需重启。密钥读出明文只发生在向 Integral 登录的那一刻;若 `SECRET_BOX_KEY` 丢了或换了,旧密文打不开,上分以「未发送」停止,需要在这页重新输入。

---

## 8H. Zai 配置 `/zai/config`

权限:`CHANNEL_MANAGE`(读和写都需要;内置只有 ADMIN)。导航:Zai 管理 → Zai 配置(仅 admin 可见)。没有权限的人打开只看到一句提示。

这一页维护**系统调用 Zai API 所用的凭证**。凭证是一个**列表**:只添加,不替换;同一时间**只能启用一条**,用「启用」按钮切换。凭证存在数据库 `stp.zai_credential`,三项认证凭证(Client ID、Client Secret、Scope)**加密保存**,保存后**任何时候都不再显示**。做法与 RooRooEx 连接页相同(`SECRET_BOX_KEY` 做 AES-256-GCM)。**地址的默认值绑在「环境」选项上**:选 Pre-live 或 Production,抽屉里自动填入该环境的 Token Endpoint、核心 API、平台 API;地址不同可以直接改,**改过的地址切换环境时不会被覆盖**。服务端和数据库不预设任何地址,存的永远是提交时的明确值。

### 要提供的信息(添加时)

| 字段 | 说明 | 存储 |
| --- | --- | --- |
| 名称 | 列表里区分各条凭证,不分大小写唯一 | 明文 |
| 环境 | `Pre-live` / `Production`。在页面上选它会**自动填入该环境的三个默认地址**(见下),但存进库的只是这个标记加你提交的地址,服务端不据它推导任何地址 | 明文 |
| Token Endpoint | 用凭证换令牌的地址,https、末尾不带斜杠。**默认值随环境**(见下) | 明文 |
| 核心 API 地址 | 用户、钱包账户、item、交易的接口,https、末尾不带斜杠。**默认值随环境** | 明文 |
| 平台 API 地址 | 虚拟账户、PayID、webhook 的接口,https、末尾不带斜杠。**默认值随环境** | 明文 |
| Client ID、Client Secret、Scope | Zai 的认证凭证 | **加密**(`v1:` 密文)。Client Secret 原样保存;Client ID 和 Scope 会去掉首尾空格 |
| 立即启用 | 勾选则加入后马上启用,并停用当前使用的那条;默认不勾 | — |

> 两个 API 地址不在最初列出的字段里,是后加的:客户端调用 Zai 必须知道核心 API 和平台 API 在哪。现在它们和 Token Endpoint 一样有随环境的默认值,不用手填,地址不同时再改。

### 控件

| 控件 | 操作 | 请求 | 数据库 |
| --- | --- | --- | --- |
| 页面打开 | 加载 | `GET /zai/credentials` | **R** `stp.zai_credential`;当前使用的是哪条 |
| 黄框(无 `SECRET_BOX_KEY`) | — | 来自上面的答复 | 无法添加凭证 |
| 状态框 | — | 来自上面的答复 | 只有两种,都很短:**有启用的凭证**:「当前使用:名称(环境)」;**没有可用的凭证**:「未有有效凭证开启,请确认检查。」(一条都没启用,或启用的那条无法解密时,下面再用小字写原因)。**不会**回退到服务器环境变量(`STP_ZAI_*` 不再被应用读取) |
| 表格 | — | — | 当前使用的排最前,其余新的在前。列:名称、环境(Production 橙色)、Token Endpoint、核心 API、平台 API、状态(当前使用 + 启用时间)、添加(时间 + 添加人)、操作(测试连接 / 启用 / 删除)。**表格宽度不超过窗口**:名称和三个地址过长时用「…」截断(宽度随窗口,地址各约占窗口宽度的 13%),完整内容在鼠标悬停的提示里,不再需要横向滚动条 |
| 「添加凭证」 | 点击 | 打开右侧抽屉 | 无 |
| 抽屉里的「显示我输入的内容」 | 点击 | — | 只切换 Client Secret 输入框是否可见 |
| 抽屉里的「添加凭证」 | 提交 | `POST /zai/credentials` | 见下 |
| 「测试连接」(每行) | 点击 | `POST /zai/credentials/:id/test` | 用**这条**凭证测试到 Zai 的连接,**不论它是否在使用**,不动任何数据。两项检查,分别显示:① **Zai 服务**:`GET <Token Endpoint 的域名>/status`(认证服务主机上的健康检查,不需要令牌,要求返回 `{"status":"healthy"}`);② **凭证**:向 Token Endpoint 取一次令牌,证明 Client ID、Secret、Scope 可用。如果服务根本连不上,② 跳过(不去等第二个超时)。审计 `ZAI_CALLED`。答复没有令牌。结果出现在右侧卡片,两行各写「正常」或原因 |
| 「启用」(每行,没在使用的才有) | 点击,再确认一次 | `POST /zai/credentials/:id/enable` | 见下 |
| 表格行 | 点击 / 选中后回车 | 打开右侧**详情抽屉,只读,没有任何操作按钮**;显示这条凭证的全部信息:名称、环境、状态(当前使用或否,启用时间和启用人)、Token Endpoint、核心 API、平台 API(完整,不截断)、「Client ID、Client Secret、Scope:已加密保存,任何地方都不会显示」、添加时间和添加人、凭证 ID。抽屉打开期间这条凭证被删除,抽屉随之关闭。行里的按钮(测试连接 / 启用 / 删除)只做自己的事,不会打开抽屉 | 无 | 无 |
| **「删除」**(每行) | 点击,再确认一次 | `DELETE /zai/credentials/:id` | 见「删除写哪些表」。当前使用的那条也能删,确认框里会写明:删除后在启用另一条之前无法连接 Zai |

### 三个地址分别是什么,该填哪个

添加凭证的抽屉里,**选环境就自动填入下表该环境的三个默认地址**(每个地址字段下面的说明也随环境变化,写出默认值和依据);如果你已经改过某个地址(或清空了),切换环境时只替换仍然是上一个环境默认值的那些字段,**你改过的保持不变**。依据是 Zai 的开发者文档(2026-11-13 查阅):

| 字段 | 作用 | Pre-live 填 | Production 填 | 依据 |
| --- | --- | --- | --- | --- |
| Token Endpoint(认证服务) | 发令牌:用 Client ID、Secret、Scope 换 access token。这台主机上的 `GET /status` 是健康检查,「测试连接」用它 | `https://au-0000.sandbox.auth.assemblypay.com/tokens` | `https://au-0000.auth.assemblypay.com/tokens` | Zai 的 Token 文档列出两台认证服务器;`/tokens` 路径文档只给了 Pre-live 的,**Production 的路径是按它推出来的**,界面上提示在 Zai Dashboard 确认 |
| 核心 API | 用户、钱包账户、item、交易、银行账户、直接扣款授权、手续费、BPAY 详情等传统业务接口 | `https://test.api.promisepay.com` | `https://secure.api.promisepay.com` | Zai 的 Environments 文档,两个地址都是官方明确写的 |
| 平台 API | 较新的接口:虚拟账户、PayID、补充数据(付款方信息)、Webhooks 管理(`/webhooks`、`/webhooks/secret_key`) | `https://sandbox.au-0000.api.assemblypay.com` | `https://au-0000.api.assemblypay.com` | Pre-live 已实际调用确认;**Production 的不在 Zai 的 Environments 页面**,来自公开的 API 目录,界面上提示使用前向 Zai 确认 |

三台用同一个令牌:先到认证服务主机换令牌,再带着它调核心 API 或平台 API。Pre-live 和 Production 的凭证与数据完全独立,所以一条凭证只配一个环境的地址。

### 添加写哪些表(一个事务)

| # | 表 | 操作 | 内容 |
| --- | --- | --- | --- |
| 1 | `stp.zai_credential` | **W** | 插入一行,`enabled = false`。三项凭证用 `SECRET_BOX_KEY` 加密后写入 `client_id_enc` / `client_secret_enc` / `scope_enc`(CHECK 保证是 `v1:` 密文形状,明文写不进去) |
| 2 | `audit.event_log` | **W** | `RECORD_CREATED`(只含名称、环境、三个地址、`credentialsSet: true`)+ `SECRET_ROTATED`(`detail` 只写改了哪三项) |
| 3 | (勾了「立即启用」) | **W** | 同「启用」的第 1、2 步 |

失败:无 `SECRET_BOX_KEY` → 503 `SECRET_KEY_NOT_CONFIGURED`;名称重复(不分大小写)→ 409 `DUPLICATE_ZAI_CREDENTIAL_NAME`;地址不是 https 或末尾带斜杠、环境不是两个值之一、缺字段、多余字段 → 400。失败时抽屉保持打开,输入的内容还在。

### 启用写哪些表(一个事务)

| # | 表 | 操作 | 内容 |
| --- | --- | --- | --- |
| 1 | `stp.zai_credential` | **R**(`FOR UPDATE`,锁住全部行) | 两个人同时切换时排队;找不到 → 404 `ZAI_CREDENTIAL_NOT_FOUND`;已经是启用的 → 什么也不做(也不写审计) |
| 2 | `stp.zai_credential` | **W** | 先把正在使用的那条 `enabled = false`,再把这条 `enabled = true`,写 `enabled_at`、`enabled_by`。部分唯一索引 `ux_zai_credential_one_enabled` 保证数据库层面也最多一条 |
| 3 | `audit.event_log` | **W** | `ZAI_CREDENTIAL_ENABLED`:`detail` 是这条的名称、环境,以及被换下的那条(`replaced`);不含任何凭证 |

**下一次 Zai 调用就用新凭证**,无需重启:`ZaiClientSource` 每次调用都查「现在启用的是哪条」,只有启用的变了才重新建客户端。**没有启用的凭证时没有客户端,Zai 无法连接**——不再回退到环境变量。

### 删除写哪些表(一个事务)

| # | 表 | 操作 | 内容 |
| --- | --- | --- | --- |
| 1 | `stp.zai_credential` | **R**(`FOR UPDATE`) + **W**(`DELETE`) | 锁住这一行再删除;不存在 → 404 `ZAI_CREDENTIAL_NOT_FOUND`;两个人同时删同一条:一个成功、另一个 404 |
| 2 | `audit.event_log` | **W** | `RECORD_DELETED`:`before_data` 是被删凭证的名称、环境、三个地址和 `credentialsSet: true`,`detail.wasInUse` 说明它是否是当前使用的那条;**不含任何凭证**。删除没有审计事件时,延迟触发器会让整笔回滚 |

答复:删除之后的整个列表。删除当前使用的那条后,状态框显示「未有有效凭证开启,请确认检查」,`ZaiClientSource` 没有客户端,Zai 无法连接。

### 凭证写入之后

- **不能修改,只能删除**:凭证读不回来,所以没法编辑;**写错就删除后重新添加**。数据库触发器拒绝改动除启用标记以外的任何列,也拒绝清空(TRUNCATE);删除必须有审计事件(见下)。删除后同名可以再次使用。
- 接口永远不返回 Client ID、Client Secret 和 Scope,连掩码都没有;审计里也没有。
- 这页只管**调用 Zai 的凭证**,应用**只**使用这里启用的那条。**webhook 签名密钥不在这里**,仍然来自环境变量 `STP_ZAI_WEBHOOK_SECRET`,页面不显示它的状态。
- 页面上的提示(添加成功、已切换、测试通过或失败、操作出错)是右侧滑入、约 3 秒淡出的卡片;状态框和无密钥的黄框是一直显示的状态,不会消失。

---

## 8B. 用户 `/admin/users`

权限:`USER_MANAGE`(导航里仅管理员可见)。

**新建用户、重新启用、授予角色、重置密码(Password Reset)这四项是否需要第二位管理员审批,由「访问策略」页决定。2026-10-15 起按所有者的决定全部设为「只记日志」:立即生效,以操作人的名义记审计,不再有审批。** 下表的「需审批」是指策略切回「双人审批」时的行为(此时只提出申请,页面提示「目前还没有任何变更」,并要求填写原因)。只记日志时,原因可选;**新建用户和重置密码的一次性密码直接显示给操作人**(只显示一次),不再由批准人看到。

| 控件                                           | 操作                 | 立即生效?                                                                                     | 请求                                     | 数据库                                                                                                                                                                                                            |
| ---------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 列表(用户 / 角色 / 状态 / 最近登录 / 待审批数) | 搜索、状态筛选、翻页 | —                                                                                             | `GET /users`                             | `iam.user_account`(只列 HUMAN)⟕ `local_credential`(`must_change_password`)⟕ `user_role`/`role` ⟕ `session`(最近登录)⟕ `approval_request`(待审批数)                                                                |
| 「新建用户」(邮箱即用户名、姓名、原因)         | 提交                 | **需审批** `USER_CREATE`                                                                      | `POST /users` → 202 `{requestId}`        | 写 `iam.approval_request`(PENDING)。`proposed_data` 只含 `iam.user_account` 的真实列(`user_id`、`user_type`、`username`、`display_name`、`email`、`status`;其中 `username` = `email`,统一小写),因为数据库逐键比对 |
| 资料:姓名、邮箱                                | 保存                 | 立即                                                                                          | `PATCH /users/:id`                       | 写 `iam.user_account`;审计 `RECORD_UPDATED`(前后值)                                                                                                                                                               |
| 角色:「收回」                                  | 二次确认             | 立即(不能收回自己的;启用的管理员不得少于 2 位)                                                | `DELETE /users/:id/roles/:roleId`        | 删 `iam.user_role`;审计 `ROLE_REVOKED`;延迟触发器 `trg_user_role_admin_left`                                                                                                                                      |
| 角色:「申请授予角色」(选角色 + 原因)           | 提交                 | **需审批** `ROLE_GRANT`                                                                       | `POST /users/:id/roles` → 202            | 写 `approval_request`                                                                                                                                                                                             |
| 「停用用户」(原因可选)                         | 二次确认             | 立即,且该用户所有会话结束(`trg_user_disable_sessions`);不能停用自己;启用的管理员不得少于 2 位 | `POST /users/:id/disable`                | 改 `user_account.status`;审计 `RECORD_DISABLED`                                                                                                                                                                   |
| 「申请重新启用」(已停用的用户)                 | 提交                 | **需审批** `USER_REACTIVATE`                                                                  | `POST /users/:id/reactivate` → 202       | 写 `approval_request`                                                                                                                                                                                             |
| 「申请重置密码」                               | 提交                 | **需审批** `CREDENTIAL_RESET`                                                                 | `POST /users/:id/reset-credential` → 202 | 写 `approval_request`                                                                                                                                                                                             |
| 「强制下线」                                   | 二次确认             | 立即                                                                                          | `POST /users/:id/end-sessions`           | 改 `iam.session`(`ended_at`、`end_reason='REVOKED'`、`ended_by`);审计 `SESSION_ENDED`                                                                                                                             |

**新用户怎么拿到密码**:申请里**没有密码**。第二位管理员批准时,系统生成 16 位一次性密码(同样满足上面的密码规则,去掉了易混淆字符),只存哈希,`must_change_password = true`,并在批准的答复里**只显示这一次**,由批准人私下告知该用户。用户首次登录必须改密码(见 §8F)。重置密码同理,并结束该用户所有会话。

## 8C. 角色与权限 `/admin/roles`

权限:读 `ROLE_MANAGE` 或 `USER_MANAGE`;改 `ROLE_MANAGE`。**立即生效并记审计,不需审批**(设计:「角色权限修改只记日志」)。

| 控件                                     | 请求                                                 | 规则                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 角色列表(名称、代码、权限、人数)         | `GET /roles`、`GET /permissions`                     | 权限由系统固定(15 个,按分组),不能新增                                                                        |
| 「新建角色」(代码、名称、说明、勾选权限) | `POST /roles`                                        | 代码 `^[A-Z][A-Z0-9_]{1,31}$`,创建后不能改                                                                   |
| 编辑角色(名称、说明、勾选权限)           | `PATCH /roles/:id`(`permissions` = 修改后的完整集合) | 内置角色**不能改名**;内置管理员角色**不能减少权限**(触发器 `protect_admin_permissions`),界面上已有的勾选置灰 |
| 「删除角色」                             | `DELETE /roles/:id`                                  | 仅自定义角色且无人持有;内置角色不能删                                                                        |

审计:`RECORD_CREATED` / `RECORD_UPDATED`(对象 `iam.role`、`iam.role_permission`,含增减了哪些权限)/ `RECORD_DELETED`。

## 8D. 访问策略 `/admin/access-policy`

权限:`SECURITY_POLICY_MANAGE`。立即生效、记审计。

**登录规则**(`GET/PUT /security-policy`,只发改动的字段):空闲超时 5–120 分钟;会话最长 60–1440 分钟(必须大于空闲超时);每人只允许一个会话;锁定前失败次数 3–10;锁定时长 5–1440 分钟;密码最短长度 **10–20**(数据库约束,默认 14)。**密码规则(固定)**:长度 10–20 位且不低于此最短长度,必须同时包含大写字母、小写字母和特殊字符(非字母、数字、空格的字符);审批请求过期小时数 1–168(留空 = 永不过期)。范围由数据库 CHECK 约束保证。IP 白名单目前只显示开关状态,在数据库里维护。

**审批设置 Approval Setting**(`GET /approval-policy`、`PUT /approval-policy/:requestType`):

| 请求类型                                                                                       | 默认     | 可切换?                                               |
| ---------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------- |
| `USER_CREATE`、`USER_REACTIVATE`、`ROLE_GRANT`、`CREDENTIAL_RESET`                             | 双人审批 | **固定**,不能改成只记日志(这是产生下一位管理员的途径) |
| `CUSTOMER_CREATE`、`CUSTOMER_UPDATE`、`WHITELIST_CREATE`、`WHITELIST_UPDATE`、`MANUAL_CONFIRM` | 只记日志 | 可切换,二次确认;**切换前请先做一次验证**(见下)        |
| `DEPOSIT_ASSIGN_CUSTOMER`                                                                      | 只记日志 | **暂不可切换**(选择客户的人工匹配尚未做审批流)        |

切换写审计 `MAKER_CHECKER_SETTING_CHANGED`(数据库要求同一事务里有这条事件)。已在等待的请求不受影响。

## 8E. 审批队列 `/approvals`

权限:任一提出或审批权限(`USER_MANAGE` / `CUSTOMER_EDIT` / `CUSTOMER_APPROVE` / `DEPOSIT_RESOLVE` / `DEPOSIT_APPROVE`)。菜单上「审批队列」旁的数字 = 等待**你**审批的请求数(每分钟刷新)。

| 控件                         | 说明                                                                                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 列表                         | 待审批排前;可按状态筛选、「只看我提出的」;翻页。你看到的是你提出的,以及你能提出或审批的类型。`proposed` 里的账号、地址对没有 `CUSTOMER_VIEW_FULL` 的人是遮蔽的       |
| 详情抽屉                     | 对象、提出人与时间、原因、变更前(若有)、拟变更内容;已处理的显示结果、处理人与意见                                                                                    |
| 「批准并执行变更」(意见可选) | 需要该类型的审批权限,**且不能是提出人**。批准与变更在**同一个事务**里完成;数据库拒绝变更时请求仍是待审批,页面显示原因。新用户/重置密码会在页面顶部显示**一次性密码** |
| 「拒绝」(必须写意见)         | 不做任何变更                                                                                                                                                         |
| 「撤回这条请求」             | 仅提出人,仅待审批时                                                                                                                                                  |

**批准 = 变更本身**。各类型的处理(`ApprovalHandler`)由拥有该数据的模块注册:用户类在 `iam`,客户/白名单在 `customers`,手工确认在 `stp`。数据库的硬规则(`iam.require_approved`):变更必须在**同一事务**里由「已批准、且决定于本事务」的请求支撑,且拟变更的每个键都要与最终的行一致;客户/白名单行的 `updated_by` 必须是请求的**提出人**(所以批准后写入的行记在提出人名下,审计事件记批准人并引用请求)。

### 客户、白名单、手工确认切到「双人审批」后

| 动作                                                       | 变化                                                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新建客户 / 新建白名单条目                                  | 返回 202 `{requestId}`,页面提示「请求已发出,目前还没有任何变更」;表单多一个「原因」。白名单的拟变更内容用数据库同样的函数先规范化(账号、网络、地址),否则与最终行对不上 |
| 修改客户 / 白名单(名称、账户、备注)、**重新启用/重新开启** | 同上,按钮改为「提交审批」;状态按钮的确认框多一个原因输入                                                                                                               |
| **暂停 / 关闭 / 停用**                                     | **仍然立即生效**(数据库设计:可疑的客户或账户要能马上停掉)                                                                                                              |
| 入金「确认已入账」(手工确认)                               | 返回 202,入金仍在待确认;批准后才变 Done,配对记为 MANUAL,`matched_by` = 提出人,并带请求与批准人                                                                         |
| 待确认里「把付款方加入白名单」                             | 同新建白名单条目                                                                                                                                                       |
| 同步 RooRoo 客户                                           | 新客户进入审批,结果里单列「待审批」数量,不会取到余额                                                                                                                   |

## 8F. 修改密码 `/change-password`

任何人用一次性密码(新建用户或重置密码后)登录,**`must_change_password` 为真时,除了「查看自己」「退出」「修改密码」,API 其它接口一律 403 `PASSWORD_CHANGE_REQUIRED`**,控制台会把所有页面重定向到这里。`POST /auth/change-password`:要当前密码;新密码须符合密码规则(10–20 位、不低于安全策略的最短长度、含大写字母、小写字母和特殊字符;不满足时 400 `PASSWORD_TOO_WEAK`,并说明缺什么),且不能与当前相同。前端在提交前就按规则提示。成功后清除标记并进入系统。数据库要求「自己改密码」时同一事务里先有 `PASSWORD_CHANGED` 审计事件(`iam.require_credential_approval`),服务按此顺序写。

## 8G. 历史事件 `/customers/history-events`

权限:`CUSTOMER_VIEW`(所有角色)。导航:客户 → 历史事件(图标:时钟)。

这一页显示 **Integral 上记录的、我方客户账户的入金(Deposit)与出金(Withdraw)事件**。列表读**本系统自己的表** `stp.history_event`,不是实时读 Integral;只有「更新」和页面打开时的检查才会向 Integral 发只读请求(`accountEvents`,见 §9.5)。

### 页面结构

- **右上角**(从左到右):`更新 ▾`(拆分按钮)、`导出 CSV`、`TZ [UTC] [AU]`(带边框的时区开关)。
- **搜索区,两行**:第一行:客户组织、法人实体、External transaction ID、币种(多选);第二行:起始日期、截止日期、`应用`、`清除全部`,最右边是说明文字「N shown · Last refreshed: …」。
- **表格 8 列**:Transaction ID、Type、Customer org、Legal entity、Currency、Amount、User、Source。点击一行,右侧打开抽屉看全部信息。
- **右侧卡片**:所有「做完了什么 / 出了什么错」的提示都是右上角滑入、约 3 秒后淡出的卡片(见下)。

### 控件

| 控件 | 操作 | 前端行为 | 请求 | 数据库 |
| --- | --- | --- | --- | --- |
| 页面打开 | 加载 | 先读地址栏里的条件(见「地址栏」),立即读列表;同时发一次「过期才更新」检查,后台进行,不挡页面 | `GET /history-events?…`、`GET /history-events/currencies`、`POST /history-events/refresh-if-stale` | **R** `stp.history_event`。检查:**R** `stp.history_event_sync_state`、`stp.history_event_backfill`、`customer.customer`;需要时执行 §9.5 |
| 客户组织、法人实体、External transaction ID | 输入 | 只改「待应用」条件,**不搜索**。三者都是「包含」、不分大小写;`%`、`_` 当普通字符 | 无 | 无 |
| 币种(多选) | 勾选 | 同上。选项是表里出现过的币种(去重、排序);什么都不选 = 全部;选 1–3 个显示代码,超过 3 个显示「N 种币种」,菜单底部「清除选择」 | `GET /history-events/currencies` | **R** `SELECT DISTINCT currency FROM stp.history_event` |
| 起始日期、截止日期 | 选择 | 同上。含当天,**按所选时区的整天**算;截止早于起始时「应用」变灰并出现红色提示 | 无 | 无 |
| **应用**(或在任意输入框按回车) | 点击 / 回车 | 把待应用条件变成已应用:请求列表、回到第 1 页、更新地址栏。条件和上次完全一样时,重新读取一次 | `GET /history-events?cptyOrg&cptyLe&externalTransactionId&provider&exact&currency&fromDate&toDate&tz&limit=50&offset=` | **R** `stp.history_event`(`ILIKE … ESCAPE`;币种 `IN (…)`;日期 `created_date >= (日期 AT TIME ZONE tz)`) |
| **清除全部** | 点击 | 清空所有条件(包括从客户页带来的「精确账户」),地址栏回到干净,重新读列表和币种。**只读本地表,不向 Integral 请求** | 同上 | **R** |
| **更新**(按钮主体) | 点击 | 普通更新:读今天起的事件。期间整个按钮变灰;结果出现在右侧卡片 | `POST /history-events/refresh` | 见 §9.5 |
| **更新的小箭头 ▾** | 点击 | 弹出菜单:「更新」(读今天起的事件)、「全量更新」(每个账户从头重新读全部历史,可能较久)。选一项**立即执行**;点菜单外或按 Esc 关闭。全量更新期间有「正在读取全部历史」的进行中卡片 | `POST /history-events/refresh`,全量时请求体 `{"full": true}` | 见 §9.5 |
| 导出 CSV | 点击 | 用**已应用的条件**和所选时区下载文件 `history-events-<日期>.csv` | `GET /history-events/export?…` | **R** `stp.history_event`。最多 50 000 行,超出 422 `EXPORT_TOO_LARGE` |
| **TZ [UTC] [AU]** | 点击 | 只在浏览器里(记在 `localStorage` 的 `stp.history-events.tz`,默认 UTC),立即生效:抽屉里的时间、说明文字里的刷新时间、日期标签「(UTC)/(AU)」随之变化,**日期筛选的「一天」也按所选时区算**,导出的 CSV 时区也跟着变。AU = `Australia/Sydney`(AEST / AEDT) | 列表和导出请求带 `tz` | 日期条件在数据库里按该时区转换 |
| 表格行 | 点击 / 选中后回车 | 打开右侧抽屉;当前行高亮 | 无 | 无 |
| 「上一页 / 下一页」 | 点击 | 每页 50 行,`limit=50&offset=`;改动已应用的条件、时区自动回到第 1 页 | 同列表 | `LIMIT/OFFSET` |
| 说明文字 | — | 「N shown · Last refreshed: 2026-11-12 17:34:24 AEDT」:本页行数 + 上次**成功**同步的时间(`stp.history_event_sync_state.last_success_at`),按所选时区;放不下时缩成省略号,悬停看全文 | 随列表返回 `lastRefreshedAt` | **R** `stp.history_event_sync_state` |

### 地址栏

页面把「已应用的条件」同步到地址栏,所以**刷新页面还是同一个搜索**,把地址发给别人也是同一个搜索;「清除全部」会清空地址栏。

| 参数 | 含义 |
| --- | --- |
| `cptyOrg`、`cptyLe` | 客户组织、法人实体;`exact=true` 时为**精确相等**,否则为「包含」 |
| `externalTransactionId` | 包含,不分大小写 |
| `provider` | 账户的 provider,精确相等 |
| `exact` | `true`:`cptyOrg`、`cptyLe` 精确匹配 |
| `currency` | 一个或多个币种,逗号分隔(`ETH,USD`) |
| `fromDate`、`toDate` | `yyyy-MM-dd`,含当天,按所选时区 |

页面打开时读一次地址栏;之后地址栏**跟着已应用的条件走**(`replace`,不填满「后退」)。条件改动只有点「应用」才会进地址栏。

### 从客户页跳转(§7.1)

客户页展开的余额表里,**每个币种代码是链接**(悬停提示「查看历史事件」)。点击跳到本页,地址形如 `/customers/history-events?provider=…&cptyOrg=…&cptyLe=…&currency=…&exact=true`,按客户的**三个定位字段精确匹配**该账户、该币种——不是「包含」,否则 `ROOROO` 会带出 `ROOROO-2`。页面右上角出现一张卡片「账户 provider / 组织 / 法人实体 · 仅显示这一个账户」,带「清除筛选」按钮;卡片消失后筛选仍有效。在客户组织或法人实体输入框里打字会退出精确模式,按「包含」搜索。没有 RooRooEx 账户的客户,币种不是链接。

### 表格列 ← 列表接口字段

| 列 | 字段(`HistoryEventResponse`) | 表列(`stp.history_event`) |
| --- | --- | --- |
| Transaction ID | `transactionId` | `transaction_id`(Integral 的事件 ID,主键) |
| Type | `eventType`(入金 / 出金) | `event_type` |
| Customer org | `cptyOrg` | `ledger_cpty_org` |
| Legal entity | `cptyLe` | `ledger_cpty_account` |
| Currency | `currency` | `currency` |
| Amount | `amount`(Integral 的符号:出金为负;字符串,至少两位小数) | `amount` |
| User | `user` | `integral_user` |
| Source | `sourceStp`:`STP`(本系统发起)/ `External`(其他方式) | `source_stp` |

### 详情抽屉(点击一行)

标题是交易 ID(等宽),下面是 Source 标记。显示全部 14 项:Transaction ID、Type、Source、Customer org、Legal entity、Currency、Amount、**Balance(经纪商视角:客户入金让它更负,与客户页的余额符号相反)**、External transaction ID、Ticket、Notes(保留换行)、User、Created(所选时区)、Refreshed(所选时区)。没有值的显示 `–`。抽屉打开时切换时区,时间立即跟着变。

### 右侧卡片(`SideNotice`)

| 卡片 | 何时出现 | 样式 |
| --- | --- | --- |
| 「已从 Integral 读取:N 个账户 · N 条事件 · N 条新增 · N 个账户已载入全部历史 · 已刷新余额的账户 N」 | 点「更新」完成后(失败的账户每个单独一行) | 普通;有失败账户时左边框为橙色 |
| 「更新失败」/「导出失败」+ 原因(和请求编号) | 请求出错 | 红色边框 |
| 「正在向 Integral 检查新事件…」、「正在读取每个账户的全部历史…」 | 页面打开的检查 / 全量更新进行中 | 一直显示,没有关闭按钮,完成后消失 |
| 「账户 … · 仅显示这一个账户」+「清除筛选」 | 从客户页跳转进来 | 普通 |
| 页面打开的检查结果 | **只在有新事件、首次全量读取或有失败账户时**才弹出 | 同上 |

行为:从右侧滑入,多张卡片在右上角纵向堆叠,不挤动页面;**3 秒内鼠标没碰、焦点不在卡片里就淡出消失**;鼠标放在卡片上或焦点在卡片内就等着,移开后重新计 3 秒;点 × 立即关闭。系统设置「减少动画」时不做滑入淡出。**没做成卡片的两处**:「截止日期早于起始日期」的红色提示(说明「应用」为什么灰着),和列表加载失败的提示(带「重试」)。

### CSV 格式

列顺序与页面一致、共 14 列:Transaction ID、Type、Customer org、Legal entity、Currency、Amount、Balance、External transaction ID、Ticket、Notes、User、`Created (<时区>)`、Source(`STP` / `External`)、`Refreshed (<时区>)`。UTF-8 带 BOM(Excel 能正确显示中文备注),行以 CRLF 结尾;时间用带偏移的 ISO 8601(`2026-07-20T15:51:53+10:00` 或 `…Z`);金额原样不求和;含逗号、引号、换行的单元格加引号;**自由文本(Transaction ID、组织、法人实体、External ID、Ticket、Notes、User)以 `= + - @` 或制表符 / 回车开头时前面补一个 `'`**,避免被表格当成公式(金额和时间不处理,负数仍是数字)。

---

## 9. 后台自动流程(没有页面,但决定了页面上看到什么)

### 9.1 匹配引擎 `MatchEngineJob`(每 5 分钟,`0 */5 * * * *`)

```text
NEW ──claim(FOR UPDATE SKIP LOCKED, 每批 50,租约 claimed_at)──▶ PROCESSING
        │  每笔入金在自己的事务里:
        │   1. R  deposit_transaction ⋈ whitelist_entry(ACTIVE) ⋈ customer   (列相等)
        │   2. W  customer_match_attempt + customer_match_candidate
        │   3a. 命中: W deposit_transaction.customer_id / whitelist_entry_id   → 保持 PROCESSING
        │   3b. 未命中: W status → WAITING_CONFIRM + wc_reason, status_history, audit
        ▼
引擎跑完后立即执行入账(CreditingService)
```

### 9.2 入账 `CreditingService`(匹配成功的 PROCESSING 入金)

| 步骤                                                           | 表                        | 操作                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 调 RooRooEx(`deposit`;数据库事务之外,**事务里不做第三方调用**) | —                         | 用 `txn_id` 作为我方引用                                                                                                                                                                                    |
| 记录每次调用                                                   | `stp.rooroo_call_log`     | **W**(`CREATE_DEPOSIT`:一次入账调用的请求体/响应体/HTTP 状态/结果/耗时;Integral 的入账是一次调用,应答即确认,不再有单独的 `CONFIRM_DEPOSIT`)。**先单独提交**,再做后续,避免后续失败连带丢掉「钱已发出」的证据 |
| 记录 RooRooEx 记录                                             | `stp.rooroo_record`       | **W**(`rooroo_deposit_id` 全局唯一)                                                                                                                                                                         |
| 更新本地余额                                                   | `stp.ledger_balance`      | **W**(`source=DEPOSIT`;按账本 × 币种覆盖为应答里的 `balance` / `available`;较旧的应答不覆盖较新的)                                                                                                          |
| 配对                                                           | `stp.deposit_match`       | **W**(`match_method='AUTO'`,`MATCHED` 行由触发器校验金额/币种/用户一致)                                                                                                                                     |
| 成功                                                           | `stp.deposit_transaction` | **W** `PROCESSING → DONE`(延迟触发器要求存在一致的 MATCHED 记录)                                                                                                                                            |
| 失败                                                           | `stp.deposit_transaction` | **W** `PROCESSING → WAITING_CONFIRM`,原因 `ROOROO_DEPOSIT_FAILED`                                                                                                                                           |
| 状态不明(超时等)                                               | —                         | **绝不重发**,先查再决定;卡住的交给操作员                                                                                                                                                                    |

当前 RooRooEx 客户端默认是 **mock 模式**(`ROOROO_EX_*` 配置),真实 Integral 联调尚未做。

---

### 9.3 刷新余额 `LedgerBalanceService.refreshAll`(客户页按钮触发)

| 步骤               | 表 / 外部                                                                         | 操作                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 找出要查的账户     | `customer.customer`                                                               | **R**:三项账户都有、状态不是 `CLOSED` 的客户,按(provider, cptyOrg)归并                                                                     |
| 每个客户组织调一次 | Integral `GET /fxiapi/account/v1/cptyOrgAccountCcyBalances?providerOrg=&cptyOrg=` | 只读;失败的组织记入 `failures`,其余继续                                                                                                    |
| 保存               | `stp.ledger_balance`                                                              | **W**:只保存我们持有的账户,每币种一行,`source=REFRESH`、`source_record_id` 为空、`as_of` = 调用时间;比库里更新的数字(如刚入账的)不会被覆盖 |

同时进行的两次刷新共用一次运行。这一步**不写调用日志**:`rooroo_call_log` 以入金(`txn_id`)为键,刷新不属于任何一笔入金。

### 9.4 同步 RooRoo 客户 `RooRooCustomerSyncService.syncAll`(客户页按钮触发)

| 步骤               | 表 / 外部                                                     | 操作                                                         |
| ------------------ | ------------------------------------------------------------- | ------------------------------------------------------------ |
| 取我方 provider    | `stp.rooroo_connection`                                       | **R** `login_org`;未设置连接则 502                           |
| 列出客户组织       | Integral `GET /fxiapi/account/v1/counterparties/balances`     | 只读;只用 `customerOrg` 名称                                 |
| 每个组织取法人实体 | Integral `GET /fxiapi/account/v1/cptyOrgAccountCcyBalances`   | 只读;得到 provider / cptyOrg / cptyAccount 与各币种余额      |
| 查重               | `customer.customer`                                           | **R** 按 (provider, cptyOrg, cptyAccount);有(任何状态)则跳过 |
| 新建客户           | `customer.customer`、`customer.change_log`、`audit.event_log` | **W** 同一事务(与控制台新建相同)                             |
| 保存余额           | `stp.ledger_balance`                                          | **W** `source=REFRESH`                                       |

不写 `rooroo_call_log`(它以入金为键)。已存在的客户不更新余额,要更新用「刷新余额」。

### 9.5 同步历史事件 `HistoryEventSyncService.refreshFrom`(更新按钮、页面打开、夜间任务共用)

| 步骤 | 表 / 外部 | 操作 |
| --- | --- | --- |
| 找出要读的账户 | `customer.customer` | **R**:三项账户都有、状态不是 `CLOSED` / `DELETED` 的客户,每个账户一次(一个账户只会有一个客户) |
| 哪些账户还没有历史 | `stp.history_event_backfill` | **R**:已经全量读过的账户 |
| 逐个账户读(顺序执行) | Integral `GET /fxiapi/account/v1/accountEvents?providerOrg=&cptyOrg=&cptyLe=[&fromDate=]` | 只读。**不带币种**(一次返回所有币种;2026-11-12 在 UAT 验证,API 指南说必填是错的)。账户**从没读过**、或这次是「全量更新」:不带 `fromDate`,读全部历史;否则 `fromDate` = 这次要求的起始日期。每页 1000 条,最多 100 页,超出算失败。**一个账户失败只记入 `failures`,继续读下一个** |
| 保存事件 | `stp.history_event` | **W** 按 `transaction_id` upsert:新事件插入;已有的只更新 `refreshed_at` 和 `source_stp`。`source_stp` = 事件的 `externalTransactionId` 等于某笔入金的 `provider_txn_id` 或某笔出金的 `external_transaction_id`(**只看这一个 ID**,不看事件类型、`transactionId`、`ticket`)。**不写 Integral 给的 `balance` 到余额表**(它是经纪商视角,符号相反) |
| 标记已全量 | `stp.history_event_backfill` | **W** 与上一步**同一个事务**:全量读成功才记 `backfilled_at` 和条数;失败记 `error`(账户下次同步再读全量,但**不会**让页面打开时每次都去请求 Integral)。成功会覆盖记录;一次失败的全量**不会抹掉**之前成功的记录 |
| 刷新余额 | Integral `cptyOrgAccountCcyBalances` → `stp.ledger_balance` | 只对**这次有新事件的账户**刷新一次(`LedgerBalanceService.refreshFor`),`source=REFRESH`。失败只计数,不让同步失败 |
| 记录这次同步 | `stp.history_event_sync_state` | **W** 单行:尝试时间、成功时间(只有「不是所有账户都失败」才更新)、触发来源(`PAGE_OPEN` / `UPDATE_BUTTON` / `NIGHTLY`)、起始日期、账户数、事件数、新增数、失败数、第一条失败原因 |

规则:

- **成功** = 不是所有账户都失败(没有账户也算成功)。只有所有账户都失败,「更新」接口才返回 502 `HISTORY_REFRESH_FAILED`;否则返回 200,失败的账户列在结果里。
- **页面打开时才更新**(`refresh-if-stale`):最近一次**成功**同步超过 60 分钟(或从没成功过),**或有账户从来没尝试过全量读取**;并且上次尝试如果失败,要过 5 分钟才再试。尝试过但失败的账户不算「在等」,所以读不了的测试客户不会让每次打开页面都去请求 Integral。「更新」按钮总是执行。
- **同一时间只跑一次**:有人在跑时,新请求共用这一次;但新请求要的比正在跑的更多(起始日期更早,或要「全量」而正在跑的不是)时,等它结束后单独再跑一次。
- 「全量更新」`{"full": true}`:所有账户都从头读,不管有没有读过。

### 9.6 夜间补读 `HistoryEventJob`(每天 03:00 服务器时间,`0 0 3 * * *`)

读**今天往前 3 天(UTC 日期)**起的事件,补上当天刷新漏掉的。和 `MatchEngineJob` 一样受 `STP_MATCH_ENGINE_ENABLED` 控制,不会并发,出错只记日志不抛出。同步记录里触发来源为 `NIGHTLY`。

### 9.7 结果不明的入金 / 出金:先查 Integral 的事件 `TransferEventLookup`

入金(`CreditingService`)或出金(`WithdrawalSenderService`)发出后**没收到答复**,或一次发送**开始了但没结束**(进程中断,由清理任务发现),系统先到 Integral 查这笔交易:

| 步骤 | 说明 |
| --- | --- |
| 查询 | `accountEvents`,该账户、该币种,起始日期 = 发送那天(UTC)的**前一天**;读到的事件**全部存进** `stp.history_event`。**在数据库事务之外进行** |
| 找 | 只按 `externalTransactionId` 找(入金 = `provider_txn_id`,出金 = `external_transaction_id`) |
| 核对 | 找到后还要核对:入金必须是 Deposit,出金必须是 Withdraw;币种和金额一致(出金的事件金额是订单金额的**负数**)。只找到 ID 不算数 |
| 入金:一致 | 记为 `DONE`:`rooroo_call_log` 写一行 `QUERY_DEPOSIT`;`rooroo_record` 来源 `EVENT_QUERY`,`rooroo_deposit_id` = 事件的 `transactionId`;`deposit_match` 自动 `MATCHED`;状态 PROCESSING → DONE。**不用事件里的余额**,改为刷新该账户的余额 |
| 出金:一致 | 记为 `DONE`,`rooroo_transaction_id` = 事件 ID,不写余额(审计里 `via: EVENT_QUERY`),再刷新该账户余额 |
| 找到但不一致 / 没找到 / 查询失败 | 入金进「待确认」(`ROOROO_DEPOSIT_FAILED`)、出金进 `NEEDS_REVIEW`,备注写明是哪一种(不一致的原因、「事件里没有这个外部交易 ID」、「事件没读成」)。**无论哪种都不重发** |

清理任务(入金 `sweepStuck`、出金 `sweepStuck`)也走同一套:先选出卡住的单据(一个短事务),在事务之外查 Integral,再逐单在自己的事务里结算(入金要重新锁定确认它仍是 PROCESSING)。运维人员手动的「再发送」不变。

## 10. 写作过程中发现的问题与缺口

> 这些是对照代码和数据库后发现的,**不是设计意图**。按对用户影响排序。每条都有对应位置,可直接转成工单。

| #   | 问题                                                                                                                           | 位置                                                                     | 影响                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| 1   | ~~所有列表只显示前 50 行,翻页按钮永远禁用~~ **已处理**:入金、待确认、客户、白名单都支持翻页                                    | `Pager.tsx`、`use-paging.ts`                                             | —                                                                                                             |
| 2   | ~~没有停用/启用白名单、暂停/关闭客户的控件~~ **已处理**:客户抽屉和白名单抽屉里有「状态」区(见 §7、§8)                          | `StatusActions.tsx`                                                      | —                                                                                                             |
| 3   | ~~没有退出登录按钮~~ **已处理**:顶栏「退出登录」                                                                               | `TopBar.tsx`                                                             | —                                                                                                             |
| 4   | 登录页文案「本页尚未校验凭据」已过时                                                                                           | `LoginPage.tsx` COPY.notice                                              | 误导                                                                                                          |
| 5   | ~~顶栏头像是原型遗留~~ **已处理**:顶栏现在只显示真实登录用户和角色,切换功能已删除                                              | `TopBar.tsx`、`role-state`                                               | —                                                                                                             |
| 6   | 白名单**修改**抽屉里币种、加密的地址/网络/Tag 仍是可编辑输入,但保存时被丢弃                                                    | `WhitelistForm.tsx`(`frozen` 只替换了银行账号)                           | 用户改了没效果,也没提示。应与银行账号一样显示为冻结文本                                                       |
| 7   | 法币入金没填「付款户名」时,列表/详情的「付款方」显示 `—`,账号在控制台任何位置都看不到                                          | `deposit-response.ts` `senderDisplay`                                    | 操作员无法在页面上核对付款账号。可考虑回退显示 `机构号 + ****账号后4位`                                       |
| 8   | 待确认抽屉对 4 种 RooRoo 类原因写着「重试功能将随入账步骤提供,尚未开发」——入账已存在,但**重试/手工确认的操作员动作**确实还没做 | `ResolvePanel.tsx`、`resolve.service.ts` 注释(「nothing credits」已过时) | 文案过时;功能仍缺:这 4 种原因目前只能标记失败(且已入账的会被 `CREDITED_CANNOT_FAIL` 拒绝)→ 实际上**卡住无解** |
| 9   | 入金详情「处理历史」「在原始报文中打开」是占位;没有读 `status_history` / `raw_message` / `adaptor_error` 的接口                | `DepositDetail.tsx`                                                      | 无法在页面追溯一笔入金或处理 `PARSE_FAILED` 的录入                                                            |
| 10  | 客户表格 4 列(白名单 / 近 30 天入金 / 最近入金 / 最近修改)恒为「–」                                                            | `CustomersPage.tsx`                                                      | 占位                                                                                                          |
| 11  | 渠道下拉里 BCB Group / CApay / Fireblocks 没有数据                                                                             | `DepositsPage` `WaitingConfirmPage`                                      | 选了必为空                                                                                                    |
| 12  | 入金详情里「在待确认中处理」跳转不带筛选                                                                                       | `DepositDetail.tsx`                                                      | 需在待确认页手动找这一行                                                                                      |
| 13  | 多个「导出 CSV」「今天」按钮为禁用占位                                                                                         | 各页                                                                     | —                                                                                                             |

---

## 11. 反向索引:一张表被哪些操作读写

| 表                                                                                | 写(W)                                    | 读(R)                                                  |
| --------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------ |
| `raw.raw_message`                                                                 | 手工录入                                 | —                                                      |
| `raw.adaptor_error`                                                               | 手工录入(仅失败时)                       | —                                                      |
| `stp.deposit_transaction`                                                         | 手工录入;重新匹配;标记失败;匹配引擎;入账 | 入金交易列表/计数;待确认列表;重新匹配;入账             |
| `stp.status_history`                                                              | 手工录入(NULL→NEW);任何状态流转          | 入金交易列表(取备注)                                   |
| `stp.customer_match_attempt` / `_candidate`                                       | 重新匹配;匹配引擎                        | —                                                      |
| `stp.rooroo_call_log` / `rooroo_record` / `deposit_match`                         | 入账                                     | 标记失败(检查是否已入账)                               |
| `stp.channel` / `channel_source`                                                  | —                                        | 手工录入(检查是否启用)                                 |
| `customer.customer`                                                               | 客户新建/修改                            | 客户列表/计数;入金列表(取客户名);白名单列表(联接);匹配 |
| `customer.whitelist_entry`                                                        | 白名单新建/修改                          | 白名单列表/计数;重新匹配;匹配引擎                      |
| `customer.change_log`                                                             | 客户新建/修改;白名单新建/修改            | —                                                      |
| `iam.session`                                                                     | 登录;每个请求(`last_seen_at`);超时/退出  | 每个请求                                               |
| `iam.local_credential`                                                            | 登录(失败计数)                           | 登录                                                   |
| `iam.user_account` / `role` / `user_role` / `role_permission` / `security_policy` | —                                        | 登录;入金列表(取录入人姓名)                            |
| `audit.event_log` / `chain_head`                                                  | 几乎每个写操作 + 登录 + 越权尝试         | —                                                      |

`stp.zai_credential`:Zai 配置页读写(添加、启用),`ZaiClientSource` 读(每次调用 Zai 前取启用的那条)。

`stp.rooroo_connection`、`stp.rooroo_session`:RooRooEx 连接页读写(登录测试写会话)。`stp.ledger_balance`:入账服务写(`DEPOSIT`)、客户页「刷新余额」写(`REFRESH`);客户列表读取并显示。**出金(`withdraw`)客户端已有但没有任何流程调用它,所以 `WITHDRAWAL` 来源目前不会产生**——出金流程建好后,用同一个 upsert 写入即可。

`stp.history_event`:同步(§9.5)、结果不明核对(§9.7)写;「历史事件」页读(列表、币种、导出)。`stp.history_event_sync_state`:同步写;页面打开的检查和列表的「上次刷新」读。`stp.history_event_backfill`:同步写(§9.5);页面打开的检查读。`stp.rooroo_call_log` 的 `QUERY_DEPOSIT` 行和 `stp.rooroo_record` 的 `EVENT_QUERY` 来源:入金结果不明核对(§9.7)写。

没有任何页面写过的表:`iam.approval_*`、`iam.ip_allowlist`、`iam.secret_registry`、`iam.sso_*`、`audit.chain_anchor`(表已就位,无接口无页面)。

> 四个用户管理类型的变更逻辑只有一份(`UserChanges`):「立即生效」和「批准后生效」调用同一段代码,所以两种模式下结果一致。自己不能重置自己的登录(请用修改密码)。命令行 `pnpm policy:set-approval <类型[,类型]> <LOG_ONLY|DUAL_APPROVAL> --as <用户>` 与该页面做同样的事。
