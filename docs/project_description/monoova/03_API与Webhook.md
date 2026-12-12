# Monoova · API 与 Webhook

## 1. 主机

**Sandbox 和生产的核心域名只差一个连字符，很容易写错。**

| 用途 | Sandbox | 生产 | 认证 |
|---|---|---|---|
| 核心：账户、付款、报表、旧版 webhook 订阅 | `https://api.m-pay.com.au` | `https://api.mpay.com.au` | Basic |
| PayTo、银行卡、新版 webhook 订阅等 | `https://sand-api.monoova.com` | `https://api.monoova.com` | Bearer |
| Portal 注册 | `https://sandbox.monoova.com` | 由 Monoova 开通 | 登录 |

## 2. 认证

| 方式 | 用法 | 失败锁定 |
|---|---|---|
| Basic | 用户名 = API Key，密码留空 | 生产连续失败 5 次锁定，联系 Monoova 解锁 |
| Bearer | `/au/security/oauth-v1/Token` 取令牌：用户名 = mAccount 编号，密码 = API Key | 失败 10 次封锁，在 Portal 更换 API Key 解锁 |

- API Key **按 mAccount 发放**，只显示一次。更换后，PayTo 和银行卡还要在 Portal 里同步更新 API Gateway Key。
- 令牌有效期官方写法不一致（24 小时或 60 分钟），应以返回的过期时间为准。

## 3. 常用接口（核心主机）

| 用途 | 接口 |
|---|---|
| 测试认证 | `GET /tools/v1/ping` |
| 创建虚拟账户 | `POST /receivables/v1/create` |
| 启用 / 停用虚拟账户 | `POST /receivables/v1/status` |
| 创建 Ledger | `POST /ledger/v1/create` |
| Ledger 余额 | `GET /ledger/v1/balance/{ledgerAccountNumber}` |
| Ledger 流水（含滚动余额） | `POST /ledger/v1/transactions` |
| 注册 PayID | `POST /receivables/v1/payid/registerPayId` |
| 修改 PayID 状态 | `POST /receivables/v1/payid/updatePayIdStatus` |
| 白名单 | `POST /receivables/v1/whitelisting/create` |
| 对账规则 | `POST /receivables/v1/reconciliationrules/create` |
| **付款 / 内部转账** | `POST /financial/v2/transaction/execute` |
| 只校验不付款 | `POST /financial/v2/transaction/validate` |
| **查付款状态** | `GET /financial/v2/status/{uniqueReference}` |
| 退款 | `POST /receivables/v2/refund` |
| mAccount 余额 | `GET /mAccount/v1/financials/{mAccount 编号}` |
| BPAY 收款报表 | `GET /bpay/v1/bpayInReport/{date}` |
| 被拒收款报表 | `GET /receivables/v2/rejectedTransactions/{date}` |
| 每日结算报表 | `GET /reports/v1/settlement/{date}` |

### 付款示例：从 Ledger 用 NPP 付到银行账户

根据官方字段拼成，未实测。`token` 应填什么编号见 [04 第 2 节](04_变更与待确认.md)。

```json
{
  "uniqueReference": "a6b29123-77cf-4d7e-bd5e-d3ed6a4845b0",
  "totalAmount": 100.00,
  "paymentSource": "mWallet",
  "mWallet": { "token": "<16 位 Ledger 编号>" },
  "disbursements": [
    {
      "disbursementMethod": "NppCreditBankAccount",
      "toNppCreditBankAccountDetails": {
        "bsbNumber": "802-985",
        "accountNumber": "819877339",
        "accountName": "Merchant Pty Ltd"
      },
      "lodgementReference": "INV-10023",
      "amount": 100.00
    }
  ]
}
```

## 4. 付款防重复

| 规则 | 说明 |
|---|---|
| 每次都传 `uniqueReference` | 官方标为可选，但强烈建议；每笔新付款用新值 |
| 重复提交 | 返回 `UniqueReferenceExists`，不会付两次，**也不会返回原来的结果** |
| 超时或 500 | 先查状态，再决定是否重发 |
| execute 返回 200 | 只代表已受理，**不代表到账** |
| 查状态 | 顶层 `status = Ok` 只表示查询成功；付款结果看 `transactionStatus` |

## 5. Webhook

### 5.1 两套订阅系统，不通用

| | 旧版（Legacy） | 新版（Notification Management） |
|---|---|---|
| 接口 | 核心主机 `/subscriptions/v1/create` | `*.monoova.com/au/core/notification-v1/Subscription` |
| 事件 | 收款、付款、拒绝（下表） | PayTo 协议和指令、银行卡、异步任务 |
| 注意 | **`subscriptionStatus` 默认 Off**，要传 On 才会推送 | 官方说将来会取代旧版 |

### 5.2 主要事件（旧版订阅）

| 事件 | 何时触发 | 形式 |
|---|---|---|
| `NPPReceivePayment` | 收到 NPP | 单笔 |
| `InboundDirectCredit` | 收到 Direct Credit | 批量 |
| `PayToReceivePayment` | 收到 PayTo 款 | 单笔 |
| `PendingInboundRtgsImt` | 收到 RTGS / IMT，待清算 | 批量 |
| `InboundRtgsImtStatus` | RTGS / IMT 状态变化 | 单笔 |
| `NppPaymentStatus` | NPP 付款成功或被拒 | 单笔 |
| `NppReturn` | NPP 付款被退回 | 单笔 |
| `DirectEntryDishonour` | 直接扣款或 Direct Credit 付款被拒 | 单笔，2027 年改批量 |
| `DirectDebitClearance` | 直接扣款已清算 | 每天一次 |
| `InboundDirectDebit` | 第三方从我方虚拟账户扣款 | 批量 |
| `NPPCreditRejections`、`InboundDirectCreditRejections` | 收款被规则拒绝 | 数组 |

批量通知带 `TotalCount`、`TotalAmount`，用来核对有没有漏处理。

**金额类型不统一**，单位都是元：`NPPReceivePayment`、`NppPaymentStatus`、`NppReturn`、`PayToReceivePayment`、`InboundRtgsImtStatus` 是字符串；`DirectEntryDishonour`、批量的 `TotalAmount`、拒绝通知是数字。

### 5.3 `NPPReceivePayment` 关键字段

| 字段 | 说明 |
|---|---|
| `TransactionId` | Monoova 交易号，**用它防止重复入账** |
| `Amount` | 字符串，单位元，如 `"150.00"` |
| `DateTime` | 悉尼当地时间，**不带时区** |
| `Bsb`、`AccountNumber` | 收款的虚拟账户 |
| `PayId`、`PayIdName` | 付款人用 PayID 付款时才有 |
| `SourceBsb`、`SourceAccountNumber`、`SourceAccountName` | 付款人账户，付款行提供时才有。Direct Credit 没有 `SourceAccountName`，用 `RemitterName` |
| `PaymentDescription`、`EndToEndId` | 付款附言、端到端编号 |
| `LedgerAccountNumber`、`LedgerUniqueReference` | 进了 Ledger 时才有 |
| `RefundDetails` | 已全部或部分退款时才有，例如 Smart 规则退还多付部分（**推断**） |

### 5.4 验证与重试

| 项 | 规则 |
|---|---|
| 共享密钥 | 把订阅时登记的 `securityToken` 放在请求头里带回，格式 `<类型> <凭据>`，登记时两部分都要写；用恒定时间比较 |
| 签名 | `Verification-Signature`：base64，SHA256，用 Monoova 公钥验证。公钥每年更换 |
| 公钥 | `/public/v1/certificate/public-key` 或证书 `/public/v1/certificate`，不需要认证 |
| 通知去重 | 请求头 `Webhookid`，重复即为重发 |
| 返回 2xx | 视为送达，不再重发。保存后立即返回，不要等后续处理 |
| 返回 400 | **不会重发**，只用于报文真的有问题 |
| 返回 401 | 密钥或签名不对时返回 |
| 返回 5xx | 会重发。次数和间隔待确认 |
| 补救 | `/subscriptions/v1/report/{date}` 查推送记录，`/subscriptions/v2/resend/{id}` 重发 |

## 6. Sandbox

- 自助注册。**PayTo、银行卡、Ledger、自定义来源账户默认没有开通**，要联系 Monoova。
- 模拟收款在 Portal 里操作：New payment → Simulate a payment，支持 NPP 和 DE。
- 示例外部账户：BSB `802950`，账号 `22090100` 至 `22090103`；对应的 PayID 依次为 `+61-422020901`、`sample@monoova.com`、`38126015228`、`987654321`。
