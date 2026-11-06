# Zai 入金 webhook 里的 `links`：逐个调用的实测结果

实测日期：2026-10-23（pre-live，平台 CloudtechX-Dev）。对已收到的两种入金，把 webhook `transactions.links` 里的每个路径都调用一次：

| 入金              | 交易 ID                                | 类型                    |
| ----------------- | -------------------------------------- | ----------------------- |
| NPP（经虚拟账户） | `243640b0-b09f-013f-c1a8-0a58a9feac03` | `deposit` / `npp_payin` |
| BPAY              | `11e96df0-affe-013f-f317-0a58a9feac03` | `deposit` / `bpay`      |

每个路径在两个主机上各调用一次：核心 API（`https://test.api.promisepay.com`，下表"核心"）和新 API（`https://sandbox.au-0000.api.assemblypay.com`，下表"新"）。令牌相同，Bearer。路径格式是 `GET /transactions/{交易ID}/{link}`。

## 1. 一览

webhook 里 `links` 的键：`self`、`users`、`fees`、`wallet_accounts`、`card_accounts`、`paypal_accounts`、`bank_accounts`、`items`、`marketplaces`、`npp_payin_transaction_detail`、`supplementary_data`。

| link                           | webhook 里的值          | NPP 核心 | NPP 新  | BPAY 核心 | BPAY 新 | 返回什么                                                     |
| ------------------------------ | ----------------------- | -------- | ------- | --------- | ------- | ------------------------------------------------------------ |
| `self`                         | `null`                  | —        | —       | —         | —       | 没有路径可调用。取交易本身用 `GET /transactions/{id}`（200） |
| `users`                        | 路径                    | 200      | 200     | 200       | 200     | 钱包所属的**我们自己的用户**，不是付款方（见 2.1）           |
| `wallet_accounts`              | 路径                    | 200      | 200     | 200       | 200     | 入账的钱包：余额和该钱包的各入口链接（见 2.2）               |
| `marketplaces`                 | 路径                    | 200      | 200     | 200       | 200     | 我们的平台信息（见 2.3）                                     |
| `supplementary_data`           | NPP：路径；BPAY：`null` | **404**  | **200** | 404       | 404     | **仅 NPP、仅新主机**有付款方信息（见 2.4）                   |
| `fees`                         | 路径                    | 404      | 404     | 404       | 404     | 响应体 `null`                                                |
| `card_accounts`                | 路径                    | 404      | 404     | 404       | 404     | 响应体 `null`                                                |
| `paypal_accounts`              | 路径                    | 404      | 404     | 404       | 404     | 响应体 `null`                                                |
| `bank_accounts`                | 路径                    | 404      | 404     | 404       | 404     | 响应体 `null`                                                |
| `items`                        | 路径                    | 404      | 404     | 404       | 404     | 响应体 `null`                                                |
| `npp_payin_transaction_detail` | `null`                  | —        | —       | —         | —       | 没有路径可调用                                               |

要点：

- 路径存在但 404 的那几个（`fees`、`card_accounts`、`paypal_accounts`、`bank_accounts`、`items`），是因为入金交易没有关联这些对象。链接是通用模板，不代表可用。
- 大多数路径在两个主机上返回完全相同的内容；`supplementary_data` 只在新主机上有数据。
- BPAY 的 `supplementary_data` 在新主机返回 `404`，响应体是 `{"errors":"Transaction data not found"}`（接口存在，但这笔交易没有补充数据）；在核心主机返回 `{"status":404,"error":"Not Found"}`（路径不存在）。

## 2. 返回内容（200 的几个）

### 2.1 `/transactions/{id}/users`

返回 `users` 对象：钱包所属的用户，也就是我们创建的买家 `stp-buyer-1022144741`。**不是付款方。** 两种入金返回相同。

| 字段                                                                                                 | 值                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`、`first_name`、`last_name`、`full_name`                                                         | `stp-buyer-1022144741`、`Stp`、`Buyer`、`Stp Buyer`                                                                                        |
| `email`                                                                                              | `stp-buyer-1022144741@example.com`                                                                                                         |
| `location`                                                                                           | `AUS`                                                                                                                                      |
| `verification_state`、`held_state`                                                                   | `approved`、`false`                                                                                                                        |
| `roles`                                                                                              | `["customer"]`                                                                                                                             |
| `mobile`、`phone`、`dob`、`government_number`、`drivers_license`、`logo_url`、`custom_descriptor` 等 | `null`                                                                                                                                     |
| `related.addresses`                                                                                  | 地址 ID（`41c8c130-…`）                                                                                                                    |
| `links`                                                                                              | `items`、`card_accounts`、`paypal_accounts`、`payid_accounts`、`bank_accounts`、`bpay_accounts`、`wallet_accounts`（均为 `/users/{id}/…`） |

### 2.2 `/transactions/{id}/wallet_accounts`

返回入账的钱包：`id` `42453ea0-aff9-013f-2567-0a58a9feac04`，`active: true`，`balance` / `total_amount`（调用时为 11500，是**当前**余额，不是入账时的余额），`currency: AUD`。`links` 指向 `users`、`batch_transactions`、`transactions`、`bpay_details`、`npp_details`、`payin_details`、`virtual_accounts`。两种入金返回相同（`links.self` 里的交易 ID 不同）。

### 2.3 `/transactions/{id}/marketplaces`

返回我们的平台 `marketplaces`：`id` `59ee85bb-bec3-4fe1-9f9f-ca2157051fb9`，`name` `CloudtechX-Dev`，`currency: AUD`，`payment_frequency: daily`，`active: true`，`partial_refunds: true`，`enable_virtual_terminal: false`，`seller_white_labeled: false`，管理员邮箱 `email`（已省略），`related.users`（平台负责人用户 ID）、`related.company`（公司 ID），其余颜色、Logo、网站等为 `null`。与付款方无关。

### 2.4 `/transactions/{id}/supplementary_data`（新主机，仅 NPP）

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

这是所有 `links` 里**唯一**带付款方账户信息（`debtor_name`、`debtor_bsb`、`debtor_account`）的路径。付款方是模拟器固定的测试账户。详见 [zai-npp-虚拟账户入金流程.md](zai-npp-虚拟账户入金流程.md) 第 4 节。

## 3. 结论

- 一笔入金 webhook 里的 `links`，**只有 `supplementary_data` 能得到付款方信息**，并且只在 NPP 入金、新 API 主机上。BPAY 入金的所有 `links` 都得不到付款方信息。
- `users`、`wallet_accounts`、`marketplaces` 返回的都是我们自己这一侧的信息（买家用户、钱包、平台），对识别付款方没有帮助。
- 没有任何路径可以反查到"付款方在 Zai 里的账户 ID"。
- 没有测试的情形：通过 PayID 的 NPP 入金（官方示例里 `payin_details` 有值）、Direct Credit、有 item 或手续费的交易、银行账户直接扣款或信用卡产生的交易。上表对这些交易里 `fees`、`items`、`bank_accounts`、`card_accounts` 是否会返回内容，没有结论。
