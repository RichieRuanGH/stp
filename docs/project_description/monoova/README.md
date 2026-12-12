# Monoova 资料

Monoova 是澳洲的支付平台，用一套 API 完成 AUD 的收款、账户管理和付款，另有单独的 FX 产品。这个文件夹只记录 **Monoova 自身的模型和规则**，不涉及本系统的设计；本系统目前没有接入 Monoova。

依据：[developer.monoova.com](https://developer.monoova.com/) 官方文档，2026-12-07 读取。**没有在 Sandbox 实测过。**

## 文件

| 文件 | 内容 |
|---|---|
| [01_账户模型.md](01_账户模型.md) | mAccount、Ledger、虚拟账户、PayID、mWallet 是什么，彼此什么关系，谁有余额 |
| [02_资金流向.md](02_资金流向.md) | 钱怎么进、怎么在内部转、怎么出；失败、退回、退款时钱去哪里 |
| [03_API与Webhook.md](03_API与Webhook.md) | 主机、认证、常用接口、webhook 事件与验签、防重复 |
| [04_变更与待确认.md](04_变更与待确认.md) | 2027 年两次重大变更的时间表；官方文档的矛盾和没写清的地方 |

## 五个要点

1. **mAccount 是资金中心，但不能直接收款。** 要收银行转账，必须先在它下面建虚拟账户（BSB + 账号）。
2. **虚拟账户本身没有余额。** 钱默认都进 mAccount；要让每个客户有独立余额，就给虚拟账户挂一个 Ledger。
3. **付款基本只用一个接口**（Execute a Transaction）：NPP、Direct Credit、BPAY、内部转账都走它，靠“从哪出”和“到哪去”两个参数区分。国际来源的 NPP 付款（IPS）和 FX 另有接口。
4. **NPP 付款被拒或被退回时，钱回到 sign-in mAccount，不回到原来的子 mAccount 或 mWallet。** 从 Ledger 付款大概率也一样（待确认），按客户分账时要自己把钱转回去。
5. **如果开启了每日自动结算，mAccount 余额每个工作日 16:00（悉尼时间）会被清零**，转到绑定的银行账户；余额为负则从该账户扣款。

## 标注

| 标注 | 含义 |
|---|---|
| （无标注） | 官方文档的说法 |
| **推断** | 根据官方内容推出来的，官方没有直接写 |
| **待确认** | 官方没写清或前后矛盾，汇总在 04 |

## 怎么查原文

- 全部页面目录：`https://developer.monoova.com/llms.txt`
- 任何页面地址后面加 `.md` 就是原文，例如 `https://developer.monoova.com/account-hierarchy.md`。`/api/` 下的接口页返回的是带字段说明的 JSON。

| 主题 | 页面 |
|---|---|
| 账户层级 | [account-hierarchy](https://developer.monoova.com/account-hierarchy)、[virtual-account](https://developer.monoova.com/virtual-account)、[ledger-account](https://developer.monoova.com/ledger-account)、[payid](https://developer.monoova.com/payid) |
| 收款 | [electronic-payments](https://developer.monoova.com/electronic-payments)、[BPAY 收款](https://developer.monoova.com/CRs5-bpay)、[payto](https://developer.monoova.com/payto)、[direct-debit](https://developer.monoova.com/direct-debit)、[card-payments](https://developer.monoova.com/card-payments) |
| 收款控制 | [whitelisting](https://developer.monoova.com/whitelisting)、[reconciliation-rules](https://developer.monoova.com/reconciliation-rules) |
| 付款 | [付款总览](https://developer.monoova.com/t_Bh-overview)、[execute-a-transaction](https://developer.monoova.com/api/execute-a-transaction)、[npp-osko](https://developer.monoova.com/npp-osko)、[direct-credit](https://developer.monoova.com/direct-credit)、[BPAY 付款](https://developer.monoova.com/bpay)、[internal-transfers](https://developer.monoova.com/internal-transfers)、[international-payments](https://developer.monoova.com/international-payments) |
| Webhook | [webhooks](https://developer.monoova.com/webhooks)、[receive-payment](https://developer.monoova.com/api/receive-payment) |
| 结算 | [每日结算报表](https://developer.monoova.com/api/get-all-transactions-in-a-daily-settlement) |
| FX | [fx](https://developer.monoova.com/fx) |
| 变更 | [Client Change Centre](https://developer.monoova.com/r10-integration) |

**只看了指南、没有细读接口的部分：** FX API、Onboarding（KYB）API、银行卡、Payment Links、PayTo 协议类型和状态码。需要用到时再补。
