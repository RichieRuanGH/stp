# Zai NPP 入金（经虚拟账户）：对象关系、流程与 webhook 记录

实测日期：2026-10-22（pre-live，平台 CloudtechX-Dev）。本文只写实际跑通的内容。
主机和认证见 [zai-bpay-入金流程.md](zai-bpay-入金流程.md)。

## 1. 买家名下的三种"账户"：银行账户、虚拟账户、钱包账户

用户 `stp-buyer-1022144741` 名下现在有：

| 对象                        | ID                                     | 来自哪里                                                        |
| --------------------------- | -------------------------------------- | --------------------------------------------------------------- |
| 银行账户 `bank_accounts`    | `da4dc980-aff9-013f-92f1-0a58a9feac03` | 我们之前为"银行账户付款"测试手工创建的（`POST /bank_accounts`） |
| 钱包账户 `wallet_accounts`  | `42453ea0-aff9-013f-2567-0a58a9feac04` | 创建用户时 Zai 自动生成                                         |
| 虚拟账户 `virtual_accounts` | `a8b5ffc7-7662-4f9f-a980-37ecb41f9a6c` | 这次创建（`POST /wallet_accounts/{id}/virtual_accounts`）       |

|                  | 银行账户                                                                                         | 虚拟账户                                                               | 钱包账户                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 是谁的账户       | **用户自己在别家银行的账户**（外部账户），由我们把号码登记给 Zai                                 | **Zai 发给用户的收款账户**（Zai 的号段）                               | Zai 里记录该用户余额的账户                                                                                        |
| 号码从哪来       | 我们创建时自己填（本次填的是测试值 BSB `082001`、账号 `12345678`）                               | Zai 生成：BSB `803320` 加 9 位账号 `103534137`                         | 无银行号码；对应 BPAY 的 CRN、`npp_details.reference`                                                             |
| 用途             | 作为资金来源（直接扣款）或出金目的地（disbursement）                                             | 供**外部付款方主动转账**进来（NPP、Direct Credit）；Zai 自动对账到钱包 | 实际存放余额；所有入金最终都落在这里                                                                              |
| 读取时的号码     | 遮蔽：`routing_number` `XXXXX1`，`account_number` `XXX678`                                       | 完整                                                                   | —                                                                                                                 |
| 状态字段         | `active`、`verification_status`（`not_verified`）、`direct_debit_authority_status`（`approved`） | `status`：`pending_activation` → `active`                              | `balance`（分）、`active`                                                                                         |
| 创建接口所在主机 | 核心 API（`test.api.promisepay.com`）                                                            | 新 API（`sandbox.au-0000.api.assemblypay.com`）                        | 自动创建                                                                                                          |
| 读取时 `links`   | `self`、`users`、`direct_debit_authorities`                                                      | 无                                                                     | `users`、`transactions`、`batch_transactions`、`bpay_details`、`npp_details`、`payin_details`、`virtual_accounts` |

**关联**：银行账户和虚拟账户**没有任何直接关联**。它们只是共同属于同一个用户。虚拟账户挂在钱包账户上（`wallet_account_id`，`user_external_id` 是用户 ID），钱包的 `links` 里有 `virtual_accounts`；银行账户只挂在用户上。

**区别用一句话说**：银行账户是"别人（用户）的钱从哪里来、或打到哪里去"的外部账户；虚拟账户是"别人把钱打给我们时，Zai 给的收款号码"。

另外两条实测事实：

- 这笔 NPP 入金的 `GET /transactions/{id}/bank_accounts` 返回 **404**：NPP 入金没有关联的银行账户对象，不能用银行账户去反查付款方。
- `GET /bank_accounts/{id}/transactions` 对我们的银行账户返回 404（它从未参与过交易）。

## 2. 流程

| #   | 动作             | 接口                                                                                                                                                              | 结果                                                                                                                                                                                                                                     |
| --- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 创建虚拟账户     | `POST /wallet_accounts/{wallet_id}/virtual_accounts`（新 API 主机）                                                                                               | 202，`pending_activation`；约 4 秒内变 `active`                                                                                                                                                                                          |
| 2   | 模拟 NPP 付款    | `POST https://int-npp-master.platforms.prelive.assemblypayments.com/npp/receive-request`，请求体 `{"vaId":"803320103534137","amount":2500}`；带同一个 Bearer 令牌 | **202**，`{"message":"NPP Payin has been accepted and will be reconciled soon on the user's wallet. A web-hook notification will be sent post successful reconciliation","payment_instruction_id":"CUSCAU2SXXX20261022000000007338287"}` |
| 3   | Zai 对账入钱包   | —                                                                                                                                                                 | 钱包余额由 8000 变为 10500（+2500）                                                                                                                                                                                                      |
| 4   | Zai 推送 webhook | 向 `stp_dev` 的 `url` 发 `POST`                                                                                                                                   | 约 1 秒内送达，见下                                                                                                                                                                                                                      |
| 5   | STP 响应         | —                                                                                                                                                                 | 200，`{"outcome":"CONVERTED","rawMessageId":"39"}`                                                                                                                                                                                       |
| 6   | 回查付款方       | `GET /transactions/{id}/supplementary_data`（新 API 主机）                                                                                                        | 200，见第 4 节                                                                                                                                                                                                                           |

- `vaId` 是 BSB 与账号直接拼接（`803320` + `103534137`）。官方文档说虚拟账户路径只传 `vaId` 和 `amount`，实测一致。
- 模拟接口返回的 `payment_instruction_id` 与后面 `npp_details.end_to_end_id` 和 `clearing_system_transaction_id` 是同一个值，可用来对应。

## 3. 实测的 webhook

### 3.1 请求头

| 头                   | 值                                                             |
| -------------------- | -------------------------------------------------------------- |
| 方法和路径           | `POST /api/v1/webhooks/zai`                                    |
| `Content-Type`       | `application/json`                                             |
| `Content-Length`     | 1674                                                           |
| `User-Agent`         | `Zai-Client/1.0.0`                                             |
| `Webhooks-Signature` | `t=1792712109,v=…`（`t` 为发送时刻的 Unix 秒；我们的验签通过） |
| `X-Forwarded-For`    | `13.237.240.238`（与 BPAY 那次相同）                           |

### 3.2 请求体（原样）

```json
{
  "transactions": {
    "id": "243640b0-b09f-013f-c1a8-0a58a9feac03",
    "created_at": "2026-10-22T23:35:08.670Z",
    "updated_at": "2026-10-22T23:35:08.672Z",
    "description": "Credit of $25.00 to Wallet Account by Debit of $25.00 from NPP Payin Funding Account",
    "payee_name": null,
    "reference_id": null,
    "type": "deposit",
    "type_method": "npp_payin",
    "state": "successful",
    "user_id": "stp-buyer-1022144741",
    "user_name": "Stp Buyer",
    "account_id": "42453ea0-aff9-013f-2567-0a58a9feac04",
    "account_type": "wallet_account",
    "amount": 2500,
    "currency": "AUD",
    "debit_credit": "credit",
    "marketplace": {
      "group_name": null,
      "name": "CloudtechX-Dev",
      "short_name": null,
      "uuid": "59ee85bb-bec3-4fe1-9f9f-ca2157051fb9"
    },
    "related": {
      "transactions": [
        {
          "id": "24363ba0-b09f-013f-7bae-0a58a9feac03",
          "account_id": "9d414fe1-3668-4ce6-8fa8-ddb80fc8ab43",
          "account_type": "npp_payin_account",
          "user_id": "stp-buyer-1022144741",
          "user_name": "Stp Buyer"
        }
      ]
    },
    "payin_details": null,
    "links": {
      "self": null,
      "users": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/users",
      "fees": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/fees",
      "wallet_accounts": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/wallet_accounts",
      "card_accounts": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/card_accounts",
      "paypal_accounts": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/paypal_accounts",
      "bank_accounts": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/bank_accounts",
      "items": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/items",
      "marketplaces": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/marketplaces",
      "npp_payin_transaction_detail": null,
      "supplementary_data": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/supplementary_data"
    }
  }
}
```

### 3.3 与 BPAY 入金报文的对比

| 项                                    | NPP（经虚拟账户）                                                    | BPAY                                             |
| ------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------ |
| `type_method`                         | `npp_payin`                                                          | `bpay`                                           |
| `description`                         | `… by Debit of $25.00 from NPP Payin Funding Account`                | `… from BPAY Funding Account`                    |
| `related.transactions[].account_type` | `npp_payin_account`（`account_id` 有值，是 Zai 内部的 NPP 资金账户） | `bpay_funding_account`（`account_id` 为 `null`） |
| `payin_details`                       | **键存在，值为 `null`**                                              | 键不存在                                         |
| `links.supplementary_data`            | **有路径**                                                           | `null`                                           |
| `links.npp_payin_transaction_detail`  | `null`                                                               | `null`                                           |

两者都**没有**付款方信息。

### 3.4 STP 的处理结果

| 项                        | 结果                                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `raw.raw_message`         | 39 号，渠道 `ZAI`，来源 `ZAI_WEBHOOK`，事件 ID `<交易ID>:successful`，`CONVERTED`，原文 1674 字节原样保存                               |
| `stp.deposit_transaction` | `rail: FIAT`，`currency: AUD`，`amount: 25`，`status: NEW`，付款方三项为空，`receiving_account` = 钱包账户 ID，`adaptor_version: zai-1` |

## 4. 回查付款方：补充数据 API 实测

`GET https://sandbox.au-0000.api.assemblypay.com/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03/supplementary_data` → **200**（pre-live，NPP 入金）。

```json
{
  "id": "243640b0-b09f-013f-c1a8-0a58a9feac03",
  "debtor_name": "paytozaitest",
  "debtor_bsb": "802950",
  "debtor_account": "802950123456780",
  "creditor_account": "803320103534137",
  "creditor_name": "Zai Australia Pty. Ltd.",
  "remittance_information": "(missing)",
  "type": "deposit",
  "type_method": "npp_payin",
  "npp_details": {
    "pay_id": "",
    "pay_id_type": "EMAIL",
    "clearing_system_transaction_id": "CUSCAU2SXXX20261022000000007338287",
    "end_to_end_id": "CUSCAU2SXXX20261022000000007338287",
    "cdtr_ref_inf": "creditor reference",
    "ultm_cdtr_id": "",
    "ultm_cdtr_scheme_nm": "",
    "ultm_cdtr_nm": "ultimate creditor name",
    "isInternationalPayment": false,
    "ctgy_purp": "",
    "debtor_legal_name": "paytozaitest"
  },
  "links": {
    "self": "…/supplementary_data",
    "users": "…/users",
    "wallet_accounts": "…/wallet_accounts",
    "marketplaces": "…/marketplaces",
    "transactions": "/transactions/243640b0-b09f-013f-c1a8-0a58a9feac03"
  }
}
```

- **pre-live 里这个接口对 NPP 入金可用**，不是"仅限生产环境"。（Direct Credit 没有测试。）
- 付款方信息齐全：`debtor_name`、`debtor_bsb`、`debtor_account`；`creditor_account` 就是我们的虚拟账户（BSB 加账号）。
- 模拟器使用的是**固定的测试付款方**：`paytozaitest`，BSB `802950`，账号 `802950123456780`。无法在模拟请求里指定付款方。
- `remittance_information` 是 `(missing)`：模拟请求没有传备注。
- 同一路径发到核心 API 主机（`test.api.promisepay.com`）返回 404，要用新 API 主机。
- 报文发出时 `payin_details` 为 `null`，补充数据在报文送达后用 `links.supplementary_data` 的路径取到。是否有延迟（对账完成后多久可取），本次没有测。

## 5. `related.transactions[].account_id` 是什么

webhook 里的这段：

```json
"related": { "transactions": [ { "id": "24363ba0-…", "account_id": "9d414fe1-3668-4ce6-8fa8-ddb80fc8ab43", "account_type": "npp_payin_account", "user_id": "stp-buyer-1022144741", "user_name": "Stp Buyer" } ] }
```

**实测结论：它不是付款方的账户。** 它是这笔入金在 Zai 内部账本上的**另一半分录**（对手方）。

- 用 `related.transactions[0].id` 调 `GET /transactions/{id}`（核心 API）得到：`type: misc`，`type_method: misc`，`debit_credit: debit`，`account_type: npp_payin_account`，`account_id: 9d414fe1-…`，`description: "Debit of $25.00 from NPP Payin Funding Account for Credit of $25.00 to Wallet Account"`，`amount: 2500`。
- 也就是说：钱包账户被记入 25.00（webhook 的主交易，`credit`），Zai 的"NPP 入金资金账户"被记出 25.00（这条关联交易，`debit`）。`account_id` 就是这个 **NPP 入金资金账户**。
- 这个 ID 无法通过我们的 API 查看：用它调 `GET /wallet_accounts/{id}`、`/bank_accounts/{id}`、`/bpay_accounts/{id}`、`/card_accounts/{id}` 都返回 401 `not_authorized to access that record`。
- 关联交易里的 `user_id`、`user_name` 是**我们自己的用户**（买家），不是付款方。
- **会复用**：对同一个虚拟账户模拟了两笔 NPP 入金（原始报文 39 和 40），两个 webhook 里的 `account_id` 都是 `9d414fe1-3668-4ce6-8fa8-ddb80fc8ab43`，`account_type` 都是 `npp_payin_account`；变化的是关联交易自己的 `id`（`24363ba0-…` 与 `766e2620-…`）。
- **没有测试**：换一个用户和虚拟账户后这个 `account_id` 是否相同（即它是平台级还是用户级）。
- 对照：BPAY 入金的同一位置是 `account_type: bpay_funding_account`，`account_id: null`，没有账户 ID。

所以不能用这个 `account_id` 区分或识别付款方。付款方只能从补充数据 API 取（第 4 节）。

## 6. 能否用 BPAY 付款到虚拟账户

**不能，两者是进入同一个钱包账户的两条独立入口**：

| 入口                           | 付款方使用的号码                                   | 对应的接口                               | 钱包 `links`       |
| ------------------------------ | -------------------------------------------------- | ---------------------------------------- | ------------------ |
| BPAY                           | biller code `230680` 加 11 位 CRN（`93219872390`） | `GET /wallet_accounts/{id}/bpay_details` | `bpay_details`     |
| 虚拟账户（NPP、Direct Credit） | BSB `803320` 加账号 `103534137`                    | `GET /virtual_accounts/{id}`             | `virtual_accounts` |
| 钱包的 NPP 信息                | `pay_id`（本次为 `null`）、`reference`             | `GET /wallet_accounts/{id}/npp_details`  | `npp_details`      |

- 【实测】BPAY 模拟接口的 `crn` 参数用虚拟账户的账号（`103534137`）和 BSB 加账号（`803320103534137`）各试一次，都返回 422 `Unable to process BPAY payment, invalid CRN`，钱包余额没有变化（保持 10500）。
- BPAY 的 CRN 属于钱包，虚拟账户的号码属于银行转账通道（NPP、Direct Credit），两种号码互不通用。
- 所以"目标都是内部钱包账户"是对的：钱包是余额的落点，BPAY 和虚拟账户是到达钱包的两条路径。
- 钱包的 `payin_details` 接口（`GET /wallet_accounts/{id}/payin_details`）对我们返回 422：`Payin method not supported for this user's country. User's country must be United Kingdom.`（只支持英国用户）。
