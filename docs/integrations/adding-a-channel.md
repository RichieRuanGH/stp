# 新增入金渠道（推送型 webhook）

适用于**对方主动向我们推送入金通知**的渠道（Zai 就是这样接入的）。下游（撮合、入账、入金列表、待确认、审计、去重）不认识渠道，**一律不用改**。

## 先确认这个渠道能不能这样接

| 条件                             | 现状                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------- |
| 对方推送，请求体是 JSON          | 支持                                                                             |
| 对方用签名证明身份（HMAC 等）    | 支持，验签逻辑写在该渠道的连接器里                                               |
| 我们主动轮询 / 拉取文件          | **不支持**（没有拉取框架）                                                       |
| 请求体是表单 / XML / CSV         | **不支持**（端点按 JSON 解析，失败返回 400 `BODY_NOT_JSON`）                     |
| 靠来源 IP 白名单或 mTLS 证明身份 | **端点不检查 IP**；只能在连接器的 `authenticate` 里自己处理，mTLS 由前置代理负责 |

不满足的，先别动手，评估要补哪一块。

## 步骤

下面以渠道代码 `BCB` 为例。**渠道代码必须是大写字母、数字、下划线**（端点会把 URL 里的渠道名转成大写再查找；密钥变量也用这个代码）。

### 1. 写 Adaptor：`apps/api/src/modules/raw/connectors/bcb/bcb.adaptor.ts`

实现 `ChannelAdaptor`（见 `channel-adaptor.ts`）。以 `zai/zai.adaptor.ts` 为样例，读取工具在 `adaptors/support/`（`fields.ts`、`money.ts`）。

4 条规则，缺一不可：

1. `convert` **永不抛异常**，任何问题都返回 `PARSE_FAILED`。
2. `convert` 是**纯函数**，不碰数据库、时钟、网络。
3. **不构造匹配键**，不归一化账号；只原样报告机构号 / 账号（或网络 / 地址 / memo），数据库去匹配。
4. **不改写值**，只做 trim 和 `network` 转大写；金额以最小单位给出时，用 `minorUnitsToDecimal` 换成小数字符串。

三种结果：

- `CONVERTED`：一笔**已完成**的入金，带 `UnifiedDepositMessage`（字段说明见 `unified-deposit-message.ts`）。
- `IGNORED`：合法但不是已完成的入金（待确认状态、测试消息、别的事件类型），原文仍会保存。
- `PARSE_FAILED`：缺字段或字段非法，写给开发看的原因，会进 `raw.adaptor_error`。

映射变了就把 `adaptorVersion` 加一（写入每笔入金的 `adaptor_version`）。

### 2. 写连接器：`.../bcb/bcb.connector.ts`

实现 `ChannelConnector`（见 `channel-connector.ts`），用 `@Injectable()`，构造函数注入自己的 Adaptor 和 `WEBHOOK_SECRETS`：

| 成员                        | 要求                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `channelCode`               | 与 `stp.channel.channel_code` 一致，大写                                                                                       |
| `sourceAddress`             | `stp.channel_source` 的来源标识，**全局唯一**（数据库约束）。对方不公布 IP 时用机制名，例如 `ZAI_WEBHOOK`                      |
| `rails`                     | 会产生的 `'FIAT'` / `'CRYPTO'`，必须与迁移里的 `channel_rail` 一致（启动自检会对照）                                           |
| `adaptor`                   | 上一步的 Adaptor                                                                                                               |
| `authenticate(req)`         | 验签，**永不抛异常**。用 `this.secrets.secretsFor(this.channelCode)` 取密钥（可能有多个，轮换期）；空数组返回 `NOT_CONFIGURED` |
| `eventId(payload, rawBody)` | 去重键，同一事件重发必须得到同一个字符串。对方没有事件 ID 时用交易 ID + 状态，或原文哈希，参考 Zai                             |

### 3. 登记（一行）

`connectors/index.ts` 的 `REGISTERED_CHANNELS` 末尾加一行：

```ts
{ adaptor: BcbAdaptor, connector: BcbConnector },
```

`RawModule` 据此注册，不用改别处。

### 4. 迁移：渠道、rail、来源三处数据

新建 `db/migrations/<时间戳>_bcb_channel.sql`，参考 `20261022000019_zai_channel.sql`：

```sql
-- migrate:up
INSERT INTO stp.channel (channel_code, channel_name, status) VALUES ('BCB', 'BCB Group', 'ACTIVE');
INSERT INTO stp.channel_rail (channel_code, rail) VALUES ('BCB', 'FIAT');
INSERT INTO stp.channel_source (channel_code, source_address, status, note)
VALUES ('BCB', 'BCB_WEBHOOK', 'ACTIVE', 'BCB webhook, authenticated by <header>');

-- migrate:down
DELETE FROM stp.channel_source WHERE channel_code = 'BCB';
DELETE FROM stp.channel_rail WHERE channel_code = 'BCB';
DELETE FROM stp.channel WHERE channel_code = 'BCB';
```

然后 `pnpm db:migrate`。**漏了这一步**，API 启动日志会出现 `channel set-up: BCB: connector registered but no stp.channel row`。

### 5. 签名密钥（不用改代码）

在根目录 `.env` 里设置，`dev-api.sh` 会透传：

- `STP_WEBHOOK_SECRET_BCB=<至少 16 个可打印 ASCII 字符>`：该渠道自己的密钥；
- 或者什么都不设，使用所有渠道共用的 `STP_WEBHOOK_SECRET`。

多个密钥用逗号分隔，当前的在前（轮换期旧的仍被接受）。**没有任何密钥时，该渠道的推送返回 503**，不会放行未签名的请求。

把推送地址配给对方：`POST https://<host>/api/v1/webhooks/bcb`。

### 6. 测试

- **自动的**：`connectors/registered-channels.spec.ts` 对列表里的每个渠道自动检查——命名规则、`source_address` 唯一、Adaptor 面对垃圾输入不抛异常且结果形状合法、纯函数、无凭据的请求不会被接受、事件 ID 稳定。登记后跑一次即可。
- **自己写的**（照 Zai 的 `zai.adaptor.spec.ts` / `zai.connector.spec.ts`）：
  - Adaptor：一条真实的成功入金样例、每个 `IGNORED` 分支、每个必填字段缺失、金额与币种边界、付款方缺失；
  - 连接器：正确签名通过、改动请求体后拒绝、过期拒绝、旧密钥在轮换期仍通过、事件 ID。
- **端到端**：照 `apps/api/test/webhooks.int-spec.ts` 加一组：签名正确的推送入库、同一事件重发只存一次、渠道停用返回 403。

### 7. 自检清单

- [ ] `pnpm lint`、`pnpm typecheck`、`pnpm test` 通过
- [ ] API 启动日志里**没有** `channel set-up:` 开头的错误
- [ ] 用签名正确的样例推送，返回 200 并出现一笔 `NEW` 入金，渠道列是 `BCB`
- [ ] 入金页、待确认页的渠道下拉里出现 `BCB`（前端从数据库读，不用改）
- [ ] 没配密钥时推送返回 503；签名错误返回 401 且什么都没保存
- [ ] 更新 `docs/PROJECT_OVERVIEW.md` 里这个渠道的说明

## 不需要改的地方

撮合引擎、入账、入金列表与待确认页（含渠道筛选）、审计、重复交易号 / 交易哈希的拦截（`(channel_code, provider_txn_id)` 唯一约束）、webhook 端点与响应规则、密钥提供者、配置模块。
