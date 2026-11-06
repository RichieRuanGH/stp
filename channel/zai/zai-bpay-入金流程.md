# Zai BPAY 入金：Zai 侧对象与交互流程

实测日期：2026-10-22。环境：Zai pre-live，平台 CloudtechX-Dev。本文只写实际跑通的内容。
无法完成的节点见 [zai-open-issues.md](zai-open-issues.md)。

## 1. 两个主机和认证

| 主机                                                  | 用途                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| `https://au-0000.sandbox.auth.assemblypay.com/tokens` | 取令牌                                                                          |
| `https://test.api.promisepay.com`                     | 核心 API：用户、钱包账户、BPAY 信息、交易、模拟入金                             |
| `https://sandbox.au-0000.api.assemblypay.com`         | 新版 Webhooks API：`/webhooks`、`/webhooks/secret_key`、`/webhooks/{uuid}/jobs` |

- 取令牌：`POST`，JSON 请求体 `grant_type: client_credentials`、`client_id`、`client_secret`、`scope`；返回 `access_token`（有效期 3600 秒）。之后所有请求带 `Authorization: Bearer <access_token>`。
- 同一个令牌两个 API 主机都能用。多数接口（如 `/transactions/{id}/users`、`/wallet_accounts/{id}`）在两个主机上都有且内容相同；但 `/webhooks…`、`/transactions/{id}/supplementary_data` 只在 Webhooks API 主机上，发到核心 API 主机会返回 404（实测见 [zai-transaction-links-回查结果.md](zai-transaction-links-回查结果.md)）。
- `.env` 里两个变量分开：`STP_ZAI_API_URL`（核心 API，联调脚本不使用）、`STP_ZAI_WEBHOOKS_API_URL`（Webhooks API，只有 webhook 相关接口用，留空则默认 `https://sandbox.au-0000.api.assemblypay.com`）。

## 2. Zai 侧的对象

```
平台（marketplace：CloudtechX-Dev）
 ├─ 用户 user                    POST /users
 │   └─ 钱包账户 wallet_account  创建用户时自动存在
 │       ├─ BPAY 信息 bpay_details   biller_code + reference（CRN）
 │       └─ 交易 transaction         type=deposit, type_method=bpay
 └─ webhook                      object_type=transactions
     ├─ 签名密钥 secret_key       POST /webhooks/secret_key（平台级，只设一次）
     └─ 投递记录 job             每次推送一条，含我们返回的状态码和响应体
```

| 对象                       | 关键字段                                                                                                                 | 说明                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 用户 `users`               | `id`（我们指定，不含 `.`）、`first_name`、`last_name`、`email`、`country`（`AUS`）                                       | 实测创建后 `verification_state` 直接为 `approved`                                                     |
| 钱包账户 `wallet_accounts` | `id`（UUID）、`balance`（分）、`currency`                                                                                | 用 `GET /users/:id/wallet_accounts` 取。入金都落在这里                                                |
| BPAY 信息 `bpay_details`   | `biller_code`（`230680`）、`reference`（CRN，11 位）、`currency`                                                         | 用 `GET /wallet_accounts/:id/bpay_details` 取。付款方在 BPAY 里填 biller code 和 CRN 就能付到这个钱包 |
| 交易 `transactions`        | `id`、`type`、`type_method`、`state`、`amount`（分）、`currency`、`debit_credit`、`account_id`（钱包账户）、`created_at` | 入金成功后生成                                                                                        |
| webhook                    | `uuid`、`object_type`、`description`（名称）、`url`、`enabled`、`http_method`                                            | 每种 `object_type` 只能启用一个                                                                       |
| 签名密钥                   | `secret_key`（字符串，至少 32 字节）                                                                                     | 请求体 `{secret_key}`，返回 201。Zai 之后用它给每次推送签名                                           |
| 投递记录 `jobs`            | `object_id`（交易 ID）、`payload`、`request_responses[]`（`response_code`、`message`）                                   | `GET /webhooks/{uuid}/jobs`                                                                           |

## 3. 流程

### 3.1 一次性准备

| #   | 动作                   | 接口                                                                                          | 实测结果                                                 |
| --- | ---------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1   | 创建用户               | `POST /users`                                                                                 | 201，已 `approved`（本次用户 `stp-buyer-1022144741`）    |
| 2   | 取钱包账户             | `GET /users/{id}/wallet_accounts`                                                             | 200，余额 0，AUD                                         |
| 3   | 取 BPAY 信息           | `GET /wallet_accounts/{id}/bpay_details`                                                      | 200，得到 CRN                                            |
| 4   | 设置签名密钥           | `POST /webhooks/secret_key`（Webhooks API 主机）                                              | 201                                                      |
| 5   | 查看已有 webhook       | `GET /webhooks`                                                                               | 200                                                      |
| 6   | 创建 webhook `stp_dev` | `POST /webhooks`，`{url, description: "stp_dev", object_type: "transactions", enabled: true}` | 201，webhook uuid `58b46fde-b436-4fe1-b167-f1b39e76e5cf` |

- 创建 webhook 时 **Zai 没有向我们的地址发送测试报文**（隧道上只出现过我们自己的请求）。创建只需要请求体合法，不依赖我们的端点在线。
- 步骤 4 和 6 由 `pnpm zai:prelive-setup` 完成（`--name stp_dev`）。

### 3.2 一笔 BPAY 入金（pre-live 模拟）

| #   | 动作             | 说明                                                                                                           |
| --- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | 模拟付款         | `PATCH /testing/wallet_accounts/process_bpay`，`{crn, amount}`（分）。仅 pre-live。返回 200 和更新后的钱包账户 |
| 2   | 钱包入账         | 立即生效：`balance` 增加。**没有 pending 阶段，也没有 `batch_transactions` 记录**                              |
| 3   | 生成交易         | `type: deposit`，`type_method: bpay`，`state: successful`，`debit_credit: credit`                              |
| 4   | Zai 推送 webhook | 同一秒内向 webhook 的 `url` 发 `POST`，请求体就是这笔交易对象                                                  |
| 5   | STP 收到并响应   | 验签、保存原始报文、转换入金，返回 200                                                                         |
| 6   | Zai 记录投递     | `GET /webhooks/{uuid}/jobs` 里能看到这次推送和我们的响应                                                       |

### 3.3 STP 侧的处理结果（以 30.00 AUD 为例）

| 项                        | 结果                                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP 响应                 | 200，`{"outcome":"CONVERTED","rawMessageId":"38"}`                                                                                                               |
| `raw.raw_message`         | 渠道 `ZAI`，来源 `ZAI_WEBHOOK`，事件 ID `<交易ID>:successful`，`adaptor_result: CONVERTED`，原文 1545 字节原样保存                                               |
| `stp.deposit_transaction` | `provider_txn_id` = 交易 ID，`rail: FIAT`，`currency: AUD`，`amount: 30`，`status: NEW`，付款方为空，`receiving_account` = 钱包账户 ID，`adaptor_version: zai-1` |
| Zai 侧投递记录            | `request_responses`: `response_code` 200，`message` 为上面的响应体                                                                                               |

## 4. 实测的 webhook 报文

### 4.1 请求

| 项             | 值                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| 方法和路径     | `POST /api/v1/webhooks/zai`                                                                                |
| `Content-Type` | `application/json`                                                                                         |
| `User-Agent`   | `Zai-Client/1.0.0`                                                                                         |
| 签名头         | `Webhooks-Signature: t=<unix 秒>,v=<签名>`（一个 `v`）。`t` 与交易 `created_at` 是同一秒，是新生成的时间戳 |
| 来源 IP        | 本次经 ngrok 的 `X-Forwarded-For` 为 `13.237.240.238`（AWS 悉尼区间）。只是一次观察，不能当作固定地址      |
| 请求体         | 交易对象，外层键 `transactions`                                                                            |

我们的验签实现（HMAC-SHA256，内容为 `t + "." + 原始请求体`，base64url 不带填充）对这条报文验证通过。

### 4.2 请求体字段（BPAY）

| 字段                         | 示例                                                                                         | 说明                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `transactions.id`            | `11e96df0-affe-013f-f317-0a58a9feac03`                                                       | 交易 ID，作为 `provider_txn_id`                |
| `created_at` / `updated_at`  | `2026-10-22T04:22:09.034Z`                                                                   |                                                |
| `description`                | `Credit of $30.00 to Wallet Account by Debit of $30.00 from BPAY Funding Account`            |                                                |
| `payee_name`、`reference_id` | `null`                                                                                       |                                                |
| `type`                       | `deposit`                                                                                    |                                                |
| `type_method`                | `bpay`                                                                                       |                                                |
| `state`                      | `successful`                                                                                 |                                                |
| `user_id`、`user_name`       | `stp-buyer-1022144741`、`Stp Buyer`                                                          | 钱包所属的我们自己的用户                       |
| `account_id`、`account_type` | 钱包账户 ID、`wallet_account`                                                                |                                                |
| `amount`、`currency`         | `3000`、`AUD`                                                                                | 金额是最小单位（分）                           |
| `debit_credit`               | `credit`                                                                                     |                                                |
| `marketplace`                | `{name: "CloudtechX-Dev", uuid, …}`                                                          |                                                |
| `related.transactions[]`     | `account_type: bpay_funding_account`，`user_id`、`user_name` 同上                            | 对应的出账一方是 BPAY 资金账户，**不是付款方** |
| `links`                      | 子资源路径；`self` 为 `null`；`npp_payin_transaction_detail`、`supplementary_data` 为 `null` |                                                |

- **没有 `payin_details`，没有任何付款方的户名、BSB 或账号。**
- 同一笔交易用 `GET /transactions/{id}` 取回时内容相同，只有 `links.self` 有值。

### 4.3 响应要求

Zai 的投递记录显示：我们返回 200 就记为成功，`message` 里保存我们的响应体。失败时的重试行为本次没有测试。

## 5. 本机环境（本次联调的状态）

| 项                             | 状态                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| STP API                        | `pnpm dev:api`，监听 3100                                                                                 |
| STP 控制台                     | Vite，5173。webhook 不经过控制台，隧道指向的是 API 的 3100                                                |
| 公网地址                       | `https://genetics-same-serving.ngrok-free.dev`，由容器 `stp-ngrok` 转发到本机 `host.docker.internal:3100` |
| Webhook 地址                   | `https://genetics-same-serving.ngrok-free.dev/api/v1/webhooks/zai`                                        |
| 原隧道容器 `balance-ops-ngrok` | **已停止**（原先把同一个域名转发到 `app:3001`，供 Jira webhook 使用）。Jira webhook 在恢复前收不到        |

恢复原隧道（需要时再执行）：

```bash
docker rm -f stp-ngrok
docker start balance-ops-ngrok
```
