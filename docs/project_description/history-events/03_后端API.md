# History Events 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie。所有写请求需带 `X-Requested-With` 头。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 权限 | 全部接口需要 `CUSTOMER_VIEW`（所有角色持有），包括会向 Integral 发只读请求的 `refresh` 和 `refresh-if-stale` |
| 数据来源 | 列表、币种、导出都读本系统的 `stp.history_event`，**不读 Integral**；只有两个更新接口会向 Integral 发只读请求 |
| 分页 | 列表 `limit` 1–100（默认 50），`offset` ≥ 0；导出不分页 |
| 时间 | 响应里的时间都是 UTC 时刻；日期筛选的“一天”按 `tz`（`UTC` 或 `Australia/Sydney`，默认 `UTC`）算 |
| 金额 | 响应中为字符串，至少两位小数 |
| 未声明参数 | 一律 400，不忽略 |
| 通用错误 | 400 `VALIDATION_FAILED`；401 `NOT_SIGNED_IN`；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| GET `/history-events` | VIEW | 历史事件页列表 | 事件列表，最新在前 |
| GET `/history-events/currencies` | VIEW | 币种多选 | 本地表里出现过的币种 |
| GET `/history-events/export` | VIEW | “导出 CSV” | 按同样的筛选导出 CSV |
| POST `/history-events/refresh` | VIEW | “更新”“全量更新” | 向 Integral 读取并保存事件 |
| POST `/history-events/refresh-if-stale` | VIEW | 页面打开时 | 过期才更新 |

## 3. 筛选与列表

### 3.1 筛选参数（列表和导出相同）

| 查询 | 规则 |
|---|---|
| cptyOrg、cptyLe | ≤ 200；包含匹配，不分大小写；`exact=true` 时精确相等。`%` 和 `_` 按普通字符处理 |
| externalTransactionId | ≤ 200；包含匹配，不分大小写 |
| provider | ≤ 200；账户的 provider，精确相等 |
| exact | 布尔，默认 false；为 true 时 cptyOrg、cptyLe 精确匹配 |
| currency | ≤ 500；一个或多个币种，逗号分隔（`USD,ETH`）；不传为全部币种 |
| fromDate、toDate | `yyyy-MM-dd`，含当天，按 `tz` 的整天 |
| tz | `UTC` 或 `Australia/Sydney`，默认 `UTC` |

### 3.2 事件（HistoryEvent）响应字段

| 字段 | 说明 |
|---|---|
| transactionId | Integral 的事件 ID（主键） |
| eventType | Deposit / Withdraw |
| externalTransactionId | 把事件和我们的交易对上的 ID |
| ticket、notes | |
| user | 在 Integral 上做这笔事件的用户 |
| createdDate | UTC 时刻 |
| amount | Integral 的符号：出金为负 |
| balance | 经纪商视角：客户入金让它更负；与客户页的余额符号相反 |
| currency | |
| cptyOrg、cptyLe | 账户的 organisation 和 account |
| sourceStp | 外部交易 ID 是本系统某笔入金或出金的 ID 时为 true |
| refreshedAt | 最近一次从 Integral 读到的时间 |

### 3.3 GET /history-events

按创建时间倒序。响应 `{ events, total, lastRefreshedAt }`：`total` 是筛选后的总数；`lastRefreshedAt` 是最近一次成功同步完成的时间（UTC），从没成功过为空。

### 3.4 GET /history-events/currencies

无参数。响应 `{ currencies: string[] }`：本地表里出现过的币种，去重、排序。

### 3.5 GET /history-events/export

同 3.1 的筛选，不分页。响应是 CSV 文件（`text/csv`）：

| 项 | 规则 |
|---|---|
| 内容 | 14 列，时间按 `tz` 写成带偏移的 ISO 8601，表头标明时区 |
| 编码 | UTF-8 带 BOM，行以 CRLF 结尾 |
| 公式注入 | 自由文本以 `=` `+` `-` `@` 或制表符、回车开头时前面补一个 `'` |
| 上限 | 最多 50 000 行，超出返回 422 `EXPORT_TOO_LARGE` |

## 4. 更新

### 4.1 POST /history-events/refresh

| 请求 | 可无请求体；`{ "full": true }` 为全量更新 |
|---|---|
| 处理 | 向 Integral 要每个客户账户从今天（UTC）起的事件，一个账户一次调用，保存新的；从没读过的账户从最开头读；`full: true` 时所有账户都从头读（可能较久）。对有新事件的账户随后刷新一次余额。**总是执行**，不管上次同步是什么时候 |
| 响应 | 200：`{ refreshed: true, summary }` |
| `summary` | `ledgers`（账户数）、`events`（Integral 报告的事件数，新旧都算）、`inserted`（第一次保存的）、`backfilled`（这次第一次读完全部历史的账户数）、`failures`（失败的账户：`cptyOrg`、`cptyAccount`、`reason`）、`balanceRefresh`（`{ ledgers, failures }`） |
| 失败 | 一个账户失败只列在 `failures`，其余照常同步；只有所有账户都失败，或没有可用的 RooRooEx 连接时，返回 502 `HISTORY_REFRESH_FAILED` |

### 4.2 POST /history-events/refresh-if-stale

| 项 | 规则 |
|---|---|
| 条件 | 最近一次成功同步超过 60 分钟（或从没成功过），或有账户从来没尝试过全量读取，才执行与 `refresh` 相同的更新；上次尝试失败的话，要过 5 分钟才再试 |
| 响应 | 200：`{ refreshed, lastRefreshedAt, summary? }`。`refreshed` 为 false 表示上次成功同步够新，没有向 Integral 发任何请求；为 true 时带 `summary`。读失败从来不是错误：`refreshed` 为 true，失败列在 `summary.failures` |

两个更新接口共用同一个同步服务：同一时间只跑一次，有人在跑时新请求排在后面；新请求要得更多（起始日期更早，或要全量而正在跑的不是）时，等它结束后单独再跑一次。

## 5. 与其他接口的关系

| 接口 | 关系 |
|---|---|
| GET `/customers` | 客户页展开的余额表里，每个币种代码链接到历史事件页，带 `provider`、`cptyOrg`、`cptyLe`、`currency`、`exact=true` 精确查看该账户该币种 |
| POST `/customers/refresh-balances` 等 | 余额刷新与本模块共用 `LedgerBalanceService`；本模块只对有新事件的账户刷新 |
| GET / PUT `/rooroo-ex/connection` | 读事件使用已启用的连接 |

## 6. 后台处理（无前端交互）

| 处理 | 触发 | 功能 |
|---|---|---|
| 夜间补读（HistoryEventJob） | 每天 03:00（服务器时间） | 从 3 天前（UTC 日期）起读所有账户的事件，补上当天刷新漏掉的；触发来源 NIGHTLY；受 `MATCH_ENGINE_ENABLED` 控制（测试环境关闭），不并发，出错只记日志 |
| 结果不明的入金和出金核对（TransferEventLookup） | 入金、出金发送后没有答复，或一次发送开始了但没结束被清理任务发现 | 按外部交易 ID 到 Integral 的事件里查，核对类型、币种、金额；一致则结案为 DONE，其他情况交给人，从不重发。读到的事件都存进本表。见 01 文档第 3 节 |

## 7. 错误码

| code | HTTP | 场景 |
|---|---|---|
| VALIDATION_FAILED | 400 | 查询参数或请求体不合法（例如日期格式、`tz` 不在允许的两个值里） |
| EXPORT_TOO_LARGE | 422 | 筛选后超过 50 000 条，不能导出 |
| HISTORY_REFRESH_FAILED | 502 | 没有可用的 RooRooEx 连接，或对 Integral 的每次调用都失败 |
