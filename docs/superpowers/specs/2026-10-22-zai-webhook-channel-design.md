# Zai webhook 渠道与渠道连接器框架：设计

日期：2026-10-22　状态：待评审

## 1. 目标与范围

**目标：** 接入 Zai（原 Assembly）的入金 webhook。新数据源进来后都经过 Adaptor 封装成统一入金结构；原始报文原样保留并带 ID；同一事件重发不会重复处理。

**本期范围（第一批）**

1. 共用 webhook 管线：`@Webhook()` 路由类型、原始字节、统一响应策略。
2. 渠道连接器框架：验签、事件 ID、Adaptor 合成一个对象；公共小工具。
3. Zai 连接器（`zai-1`）。
4. 迁移：`ZAI` 渠道、rail、来源数据。
5. 开发辅助脚本：用 Zai pre-live 凭据取令牌、设置签名密钥、创建 webhook（第 8 节）。

**不在本期**

- 渠道凭据入库（加密）和 Administration → Channels 管理页面（第二批，见第 9 节）。
- 用 Zai 补充数据 API 回查付款方：本期不做。2026-10-22 实测该接口在 pre-live 对 NPP 入金可用，后续单独设计。

## 2. 现有代码的约束（已读过）

- `IntakeService.receive(tx, input, actor)`：存原始报文 → 按 `(source_address, event_id)` 去重 → `adaptor.convert` → `writeDeposit`，同一事务，重复返回 `DUPLICATE`。
- `ChannelAdaptor.convert` 必须：不抛异常、纯函数、不建匹配键、不改值。
- `deposit_transaction.raw_message_id` 唯一：一条原始报文对应一笔入金。
- 现有 `@Public()` 仍要求 `X-Requested-With`（`session.guard.ts` 的 CSRF 检查在公开路由判断之前）。webhook 必须有独立的豁免。
- `RawModule` 里 `CHANNEL_ADAPTORS` 是 Adaptor 列表；验签不存在。

## 3. 架构

```
请求（Zai 服务器）
  │
  ① WebhookController   POST /api/v1/webhooks/:channel   （@Webhook：免会话、免 CSRF 头）
  │     取原始字节 rawBody、接收时刻 receivedAt
  │
  ② ChannelConnectorRegistry.get(channel)  →  ChannelConnector
  │     · authenticate(rawBody, headers, now)     是不是它发的
  │     · eventId(payload, rawBody)               这条处理过没有
  │     · adaptor.convert(payload, context)       它说了什么（纯函数）
  │
  ③ IntakeService.receive(...)   存原始报文、去重、转换、写入入金（已有，不改）
  │
  ④ UnifiedDepositMessage → deposit_transaction (NEW) → 匹配引擎 → 入账（不知道渠道是谁）
```

渠道之间的差异（鉴权、事件 ID、状态词、金额单位、有没有付款方）全部在第②层。新增渠道 = 新目录（连接器）+ 注册一行 + 迁移加渠道/rail/来源数据。

## 4. 渠道连接器

```ts
export interface ChannelConnector {
  readonly channelCode: string; // 必须是 stp.channel 里的一行
  /** raw.raw_message.source_address：已在 stp.channel_source 注册 */
  readonly sourceAddress: string;
  readonly adaptor: ChannelAdaptor; // 已有接口，不变
  authenticate(req: WebhookRequest): AuthResult; // 不抛异常
  eventId(payload: unknown, rawBody: Buffer): string; // 不抛异常
}

export type AuthResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'NOT_CONFIGURED' | 'BAD_SIGNATURE' | 'STALE' | 'MALFORMED';
    };

export interface WebhookRequest {
  readonly rawBody: Buffer;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly receivedAt: Date;
}
```

- 注册表：`CHANNEL_CONNECTORS` 多提供者列表，`IntakeService` 与 `WebhookController` 都按渠道代码查同一个对象。**取代**原来单独的 `CHANNEL_ADAPTORS`：注册了 Adaptor 却没有验签在类型上就不可能。
- `MANUAL` 也包成连接器：`authenticate` 恒为 `{ ok: true }` 且不对外开放路由（它不走 webhook 端点），`sourceAddress` 为 `CONSOLE`。保持 `IntakeService` 只认连接器一种东西。
- `IntakeService.check(...)` 与 `receive(...)` 改为从注册表取 `connector.adaptor`，行为不变。

### 4.1 密钥来源

连接器不直接读环境变量，而是依赖 `WebhookSecretProvider`：

```ts
export interface WebhookSecretProvider {
  /** 当前可接受的签名密钥，当前密钥在前；轮换期间可有两个。 */
  secretsFor(channelCode: string): readonly string[];
}
```

第一批实现 `EnvWebhookSecretProvider`，读 `STP_ZAI_WEBHOOK_SECRET`（至少 32 个 ASCII 字节）；返回空数组表示 `NOT_CONFIGURED`。第二批换成"加密入库、当前/上一个密钥"的实现，连接器代码不变。

## 5. 共用 webhook 管线

`POST /api/v1/webhooks/:channel`，`:channel` 为小写渠道代码（`zai`）。

1. `configureApp`（`main.ts`）：为 `/api/v1/webhooks/` 路径注册 `raw` 请求体解析器（不论内容类型），先于 Nest 默认的 JSON 解析器；`@Webhook()` 装饰器同时标记公开并**跳过 CSRF 头检查**（`SessionGuard` 增加判断，仅此一处豁免）。
2. 取连接器；未知渠道 404。
3. `authenticate`（先于渠道状态检查，伪造的请求不会触发数据库查询）：
   - `NOT_CONFIGURED` → 503（让对方稍后重试）。
   - 其他失败 → 401。**不保存任何内容**（伪造的报文不进证据表）；记录一条应用日志（渠道、原因、请求 ID，不含请求体与签名）。
4. 渠道在 `stp.channel` 中不是 `ACTIVE`，或来源不是 `ACTIVE` → 403 `CHANNEL_DISABLED`。
5. 解析 JSON；不合法 → 400，不保存。
6. 一个事务内调用 `IntakeService.receive`：`channelCode`、`sourceAddress`、`eventId`、`receivedAt`（请求到达时刻，不是事务开始时刻）、`payloadText`（原始字节的 UTF-8 文本，不重新序列化）、`payload`；操作者为 SYSTEM 用户。
7. 响应：

| 结果                                         | HTTP | 说明                                                         |
| -------------------------------------------- | ---- | ------------------------------------------------------------ |
| CONVERTED / DUPLICATE / IGNORED              | 200  | `{ outcome, rawMessageId }`                                  |
| PARSE_FAILED                                 | 200  | 重发也不会变好；已记入 `raw.adaptor_error`，由运营人员处理   |
| 入金交易号重复（`DUPLICATE_TRANSACTION_ID`） | 200  | 视为已处理；整笔不保存（`CLAUDE.md` 的既有规则）并写应用日志 |
| 其他数据库/内部错误                          | 500  | 让对方重试；重试安全，因为有事件 ID 去重                     |

## 6. Zai 连接器（`zai-1`）

来源：Zai Webhooks 指南与 Verify Webhook Signatures（见第 12 节）。

### 6.1 验签 `authenticate`

- 请求头 `Webhooks-signature: t=<unix 秒>,v=<签名>`；以 `,` 分隔、`=` 切分；可有多个 `v`，任一匹配即通过。
- 签名内容 = `t + "." + 原始请求体`；`HMAC-SHA256(密钥, 内容)`，base64url 编码，**不带填充**。
- 用 `crypto.timingSafeEqual` 恒定时间比较（长度不同先判不等，不抛异常）。
- 时间戳与 `receivedAt` 相差超过容差 → `STALE`。容差默认 300 秒，`STP_WEBHOOK_TOLERANCE_SECONDS` 可配（文档未给具体值）。
- 依次尝试 `secretsFor('ZAI')` 中的每个密钥。

### 6.2 事件 ID `eventId`

- 有 `transactions.id` 与 `transactions.state`：`<id>:<state>`。
- 否则（例如创建 webhook 时的 `{ message: 'Zai callback test' }`）：`sha256:<原始字节的 SHA-256 十六进制>`。
- Zai 没有事件 ID，重试最长 24 小时且不保证顺序。同一状态的重复推送得到同一事件 ID，被 `uq_raw_message_source_event` 拦住；`(channel_code, provider_txn_id)` 唯一约束是第二道防线。

### 6.3 Adaptor `convert`

- 只有 `transactions` 对象且 `type = deposit`、`state = successful` → 转换。其他状态/类型/对象（`virtual_accounts`、`pay_ids`、测试报文等）→ `IGNORED`（保存原始报文）。
- 必需字段缺失或类型不对 → `PARSE_FAILED`，错误信息只写字段名与类型，不引用金额以外的敏感值。

| 统一字段                                    | 来源                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| rail                                        | 固定 `FIAT`                                                                                |
| providerTxnId                               | `transactions.id`                                                                          |
| currency                                    | `transactions.currency`（原样）                                                            |
| amount                                      | `transactions.amount`：**最小单位整数**换算为小数字符串（AUD：2 位小数，`100` → `"1.00"`） |
| feeAmount                                   | `null`                                                                                     |
| providerStatus                              | `transactions.state`                                                                       |
| occurredAt                                  | `transactions.created_at`                                                                  |
| senderAccountName                           | `payin_details.debtor_name`（有则取）                                                      |
| senderInstitutionCode / senderAccountNumber | `payin_details.debtor_bsb` / `debtor_account`，必须成对，否则两者都为 `null`               |
| reference                                   | `payin_details.remittance_information`                                                     |
| receivingAccount                            | `transactions.account_id`                                                                  |
| 其余（CRYPTO 字段、note）                   | `null`                                                                                     |

- 币种小数位表只登记 AUD；未登记币种 → `PARSE_FAILED`（不猜）。
- `payin_details` 为 null 的路径（虚拟账户 BSB+账号的 NPP、Direct Credit、BPAY）没有付款方信息：付款方字段为 `null`，入金进入待确认（`NO_CUSTOMER_MATCH`）。
- 契约第 4 条"不改值"的例外：最小单位到小数的换算是格式转换，不是改值，在 `channel-adaptor.ts` 的契约注释中写明。
- 金额用字符串做整数运算（不经过浮点数）。

## 7. 公共小工具

放在 `apps/api/src/modules/raw/adaptors/support/`，纯函数，各自有单元测试：

- `minorUnitsToDecimal(amount: unknown, currency: string)`：返回 `string | null`；整数检查、负数/零检查、币种小数位表。
- `asRecord`、`readString`、`readInteger`、`readPath`：安全读取，类型不符返回 `null`，不抛异常。
- `required(fields)`：收集缺失字段，生成统一的 `PARSE_FAILED` 文本。
- `bothOrNeither(a, b)`：成对字段检查（机构代码与账号）。

`ManualAdaptor` 中已有的同类小函数（`asRecord`、`trimmed`、`optional`、`toDate`）迁到这里并复用，不改变其行为。

## 8. Zai pre-live 联调

**凭据放置：** 仓库根目录 `.env`（已在 `.gitignore`）。变量名：

| 变量                                                          | 用途                                                                          | 使用者     |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| `STP_ZAI_CLIENT_ID`、`STP_ZAI_CLIENT_SECRET`、`STP_ZAI_SCOPE` | 取令牌                                                                        | 仅开发脚本 |
| `STP_ZAI_AUTH_URL`                                            | 默认 `https://au-0000.sandbox.auth.assemblypay.com/tokens`                    | 仅开发脚本 |
| `STP_ZAI_WEBHOOKS_API_URL`                                    | 默认 `https://sandbox.au-0000.api.assemblypay.com`；只有 webhook 相关接口用它 | 仅开发脚本 |
| `STP_ZAI_API_URL`                                             | 核心 API，`https://test.api.promisepay.com`；联调脚本不使用                   | 手工调用   |
| `STP_ZAI_WEBHOOK_SECRET`                                      | webhook 签名密钥（≥32 字节 ASCII）                                            | API        |

凭据值不进聊天、不进日志、不进仓库。

**开发脚本** `pnpm zai:prelive-setup`（`apps/api/src/scripts/`，不属于生产代码）：

1. `POST <AUTH_URL>`，`{ grant_type: 'client_credentials', client_id, client_secret, scope }` → `access_token`（JWT，约 1 小时）。
2. `POST <API_URL>/webhooks/secret_key`，`{ secret_key: STP_ZAI_WEBHOOK_SECRET }`。
3. `POST <API_URL>/webhooks`，`{ url: <公网地址>/api/v1/webhooks/zai, object_type: 'transactions', enabled: true }`。Zai 创建时会向该地址发一条 `{ message: 'Zai callback test' }`，**端点必须返回成功才会创建**。
4. 只输出步骤结果与状态码，不输出令牌、密钥、凭据。
5. 默认只做 `--dry-run`：打印将要发送的请求（隐藏凭据）；加 `--apply` 才真正发送。

**前提与步骤**

- 本机 API 要有 Zai 能访问的公网 HTTPS 地址（隧道工具，如 cloudflared 或 ngrok）。
- 一个 Zai 用户和钱包账户，并为其创建虚拟账户（需要 Zai 为你的平台开通 Virtual Accounts）。Zai 另有 `Verify User (Prelive Only)` 接口可把用户置为已验证。
- 模拟 NPP 入金：`POST https://int-npp-master.platforms.prelive.assemblypayments.com/npp/receive-request`，`{ amount: <分>, vaId: <BSB+虚拟账号>, payId?, remittanceInformation? }`。
- 预期：收到 `transactions` webhook → 验签通过 → 入金 NEW（金额换算正确，付款方为空 → 待确认）。再重发同一条，应得到 `DUPLICATE` 且只有一笔入金。

**联调要确认的点（文档里没有或不一致）**

1. 创建 webhook 时的测试报文是否带签名；若不带，是否需要放行（不放行则创建会失败）。
2. 文档中有两套创建 webhook 的接口：Webhooks API 的 `POST /webhooks`（有 `secret_key` 接口），旧版 `POST /callbacks`（有 `authorization_token`）。以 `Webhooks-signature` 所属的 Webhooks API 为准，联调时确认。
3. Direct Credit 在 pre-live 没有文档化的模拟方式，可能无法本地复现。
4. 捕获到的真实报文去掉敏感值后存为 `zai-1` 的测试夹具（fixture），替换设计阶段按文档写的样例。

## 9. 第二批（本期之后）

- 表：渠道凭据，密钥用 `SECRET_BOX_KEY` 加密；当前与上一个密钥，上一个带有效截止时间（默认 24 小时，对应 Zai 最长重试 24 小时）。
- 接口与页面：Administration → Channels，权限 `CHANNEL_MANAGE`：渠道启停、回调 URL、密钥状态（已设置、版本、修改人、指纹）、设置/轮换（随机生成，只显示一次）。新增相关审计事件类型。修改密钥暂定不走双人审批，只记审计。
- 换 `WebhookSecretProvider` 的实现即可，连接器代码不变。

## 10. 迁移（`20261022000019_zai_channel.sql`）

```sql
INSERT INTO stp.channel (channel_code, channel_name, status) VALUES ('ZAI', 'Zai', 'ACTIVE');
INSERT INTO stp.channel_rail (channel_code, rail) VALUES ('ZAI', 'FIAT');
INSERT INTO stp.channel_source (channel_code, source_address, status, note)
VALUES ('ZAI', 'ZAI_WEBHOOK', 'ACTIVE', 'Zai webhook, authenticated by signature (Zai publishes no source IPs)');
```

附带 `-- migrate:down` 删除上述三行。`shared` 包新增 `ZAI_CHANNEL` 常量。渠道的默认状态由评审决定（见第 13 节第 2 条）。

## 11. 测试

按"保持测试轻量"的要求：写好测试，运行命令给出，不替你运行。

- 单元：Zai 验签（正确、篡改请求体、过期、多个 `v`、缺头、密钥未配置）、事件 ID、`ZaiAdaptor`（文档示例报文：NPP+PayID、虚拟账户路径、DE、BPAY、非成功状态、测试报文、缺字段）、公共小工具。
- 集成：webhook 端点——正常接收、同一报文重发只产生一条入金与一条原始报文、签名错误不存储、停用渠道、被忽略的状态。

## 12. 参考

- Zai Webhooks 指南：https://developer.hellozai.com/docs/webhooks
- Verify Webhook Signatures：https://developer.hellozai.com/docs/verify-webhook-signatures
- Webhooks API 规范（`/webhooks`、`/webhooks/secret_key`）：https://api.swaggerhub.com/apis/AssemblyPlatforms/WAPI/1.0.4/swagger.yaml
- Token：https://developer.hellozai.com/reference/token.md
- Virtual Accounts（含 pre-live NPP 模拟）：https://developer.hellozai.com/docs/virtual-accounts

## 13. 待评审决定

1. 签名容差默认 300 秒是否合适（Zai 文档未给值）。
2. 创建渠道时的默认状态：建议 `ACTIVE`；也可先 `DISABLED`，联调通过后再启用，避免密钥未配置时对外暴露。
