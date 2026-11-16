# Zai 用户与入金账户管理设计

状态：**已实现，待提交**（2026-11-13）。实现与本文的差异见第 12 节。范围：控制台 `Zai users`、`Zai accounts` 两个页面及其后端。

## 1. 目标与范围

让运营能把"我们的客户"和"Zai 上的 user"对应起来，并管理这个 user 的入金账户（钱包、虚拟账户、BPAY）。

**本期做：**

- 为客户开通 Zai user（新建），或把客户关联到 Zai 上已有的 user。
- 展示 user 状态（`verification_state`、`held_state`）、钱包、虚拟账户（BSB 加账号）、BPAY biller 和 CRN。
- 为客户创建虚拟账户（仅在 user 已 `approved` 且未被 hold 时）。
- 解除关联。

**本期不做：**

- 关闭或重建虚拟账户（文档没写能否撤销、关闭后来款如何处理，等问过 Zai）。
- PayID（需 Zai 另行开通）。
- 银行账户、信用卡、直接扣款。它们也是 Zai 的入金方式，但属于"我们主动向付款人扣款"，要保存付款人的卡或银行账户、建扣款授权、建 item 再调用 Make Payment，是一套新的发起流程；信用卡还要 `device_id`、`ip_address` 和 Hosted Fields；且 pre-live 里建卡和直接扣款都返回 422（见 `channel/zai/zai-open-issues.md`），无法验证。银行账户同时也用于出金。本期先做付款人主动转入的虚拟账户和 BPAY。
- Zai `users`、`virtual_accounts` webhook（用手动 Refresh）。
- **把关联用于入金匹配**（webhook 的 `account_id` 对应到客户）。本期只建立并展示关联，匹配引擎的改动单独做，见第 9 节。

## 2. 已确认的决定

1. 开通由运营在页面里手动操作，不自动开通。
2. 本期只做虚拟账户的创建和展示，不做关闭。
3. 只有 `approved` 之后才可以收款：未 `approved`（或 `held_state` 为真）时不能创建虚拟账户，也不展示收款账号。
4. 增加"关联已有 Zai user"的选项。

## 3. 模型

一个客户在一个环境（`PRODUCTION` 或 `PRELIVE`）下，对应至多一个 Zai user。一个 Zai user 有一个钱包（创建用户时自动存在），钱包下至多一个虚拟账户（Zai 对一个钱包同时只允许一个 active 或 pending 的虚拟账户，再建返回 409）。BPAY 的 CRN 随钱包自带。

**关联以"环境"为键，不以凭证为键。** 凭证按"删除再添加"轮换，但同一环境里的 Zai user 不会变；而 pre-live 和生产的 user 互不相通，所以按环境区分，切换凭证时另一个环境的关联只是不显示，不会混用。

## 4. 数据：新增表 `zai_customer_link`

放在与 `zai_credential` 相同的 schema，沿用 `audit.require_event()` 延迟触发器；新建迁移，不改已应用的迁移。

| 字段                                                                        | 说明                                                              |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `link_id`                                                                   | uuid，主键，应用生成 UUIDv7                                       |
| `customer_id`                                                               | 外键到 `customer.customer`，`ON DELETE RESTRICT`                  |
| `environment`                                                               | `PRODUCTION` 或 `PRELIVE`，带检查约束                             |
| `zai_user_id`                                                               | Zai 上的 user ID                                                  |
| `origin`                                                                    | `CREATED`（我们新建）或 `LINKED`（关联已有）                      |
| `wallet_account_id`                                                         | 钱包 ID，可空（开通到一半时为空）                                 |
| `virtual_account_id`、`va_routing_number`、`va_account_number`、`va_status` | 虚拟账户，均可空                                                  |
| `verification_state`                                                        | 最近一次从 Zai 取到的值                                           |
| `held_state`                                                                | 布尔，最近一次取到的值                                            |
| `state_refreshed_at`                                                        | 上面两项的刷新时间                                                |
| `display_name`                                                              | 来自 Zai 的姓名，仅用于列表显示；不存邮箱等个人信息，详情页实时取 |
| 创建、更新的时间和操作人                                                    | 与项目其他表一致                                                  |

唯一约束：

- `(customer_id, environment)`：一个客户在一个环境只有一个 Zai user。
- `(environment, zai_user_id)`：一个 Zai user 只能关联一个客户。
- `(environment, wallet_account_id)`，仅非空时：一个钱包只对应一个客户。

## 5. 流程

### 5.1 新建（Create new）

运营在抽屉里选客户，填 `email`、`first_name`、`last_name`、`country`（默认 `AUS`）。这四项是 Zai payin user 的必填项，我们的客户表里没有邮箱，所以必须由运营录入。

1. 先查关联表，已有关联就直接返回（幂等）。
2. 写入一行（只含 `customer_id`、`environment`、`zai_user_id`、`origin=CREATED`），`zai_user_id` 取确定值 `stp-cust-<customer_id>`。先落库，再调 Zai，这样中途失败可续做。
3. `POST /users`。若 Zai 报该 ID 已存在，当作已创建，继续取 `GET /users/:id`。
4. `GET /users/:id/wallet_accounts` 取钱包，写入 `wallet_account_id`。
5. 刷新并写入 `verification_state`、`held_state`、`display_name`。

虚拟账户不在这一步创建，见 5.3。

### 5.2 关联已有（Link existing）

给 Zai 上已经存在的 user（例如在 Zai 后台或 Postman 里建过的）认领到某个客户。

1. 运营选客户，粘贴 Zai user ID，点击"Look up"。
2. 后端用当前凭证的客户端调 `GET /users/:id`，返回**预览**：姓名、邮箱、`verification_state`、`held_state`、钱包列表、钱包下已有的虚拟账户（平台 API）。这一步不写库。
3. 预览中的检查：
   - 该 Zai user 是否已关联给别的客户（有就拒绝，并说明是哪个客户）；
   - 该客户在此环境是否已有关联（有就拒绝，需先解除）；
   - 钱包里已有、尚未关联给客户的历史入金笔数（`deposit_transaction.receiving_account` 等于该钱包 ID 的行数），只作提示，让运营确认认领对象没错。
4. 钱包只有一个就默认选中；有多个则让运营选一个。钱包下若已有 `active` 的虚拟账户，一并记录，不再提示创建。
5. 运营确认后写入，`origin=LINKED`。

**为什么用"粘贴 ID 加预览"，而不是下拉选择：** 生产里 Zai 的 user 可能很多，`GET /users` 只有分页没有搜索，下拉既慢又容易选错。预览加三项检查已经能防止错配。如果以后需要浏览，再加分页选择器。

### 5.3 创建虚拟账户

仅当钱包存在、尚无 active 或 pending 的虚拟账户，且 user 刚刚（实时从 Zai 取，不用缓存）是 `approved` 且 `held_state` 为假时可用。

1. `POST /wallet_accounts/:id/virtual_accounts`，`account_name` 用客户名（最长 140 字符，会出现在 CoP 查询里）。
2. 返回 202、状态 `pending_activation`，写入 `virtual_account_id` 和 BSB、账号。
3. 页面显示"激活中"，运营点 Refresh 后变为 `active`（pre-live 实测几秒内）。

### 5.4 解除关联

只删除我们这边的关联行，不动 Zai 上的 user、钱包和虚拟账户。需二次确认，进审计。

## 6. 已 approved 才可收款的规则

- **服务端强制：** `verification_state` 不是 `approved`，或 `held_state` 为真时，创建虚拟账户的接口拒绝；`Zai accounts` 的接口也不返回 BSB、账号、CRN，只返回状态和原因。
- **页面：** 显示"Awaiting approval（pending_check）"之类的状态，不显示收款信息。
- **pre-live 里 user 一创建就是 `approved`，无法实测未通过的情形**，所以这条用单元测试覆盖（用假客户端返回 `pending`、`pending_check`、`approved_kyc_check`、`held_state=true`）。
- **`approved_kyc_check` 的处理：** Zai 定义为"通过审核，但被标记待核保"。本期按**不允许收款**处理（只认 `approved`），这是保守选择，与你的"approved 之后才可以收款"一致。
- **生产里的审核规则**文档没写，需向 Zai 确认（见第 10 节）。

## 7. 后端

放在 `apps/api/src/modules/zai/`，沿用 `ZaiClientSource.current()`；没有启用的凭证时一律返回"未有有效凭证开启，请确认检查"，不用环境变量兜底。

| 接口                                             | 作用                              |
| ------------------------------------------------ | --------------------------------- |
| `GET /api/v1/zai/users`                          | 当前环境的关联列表（含客户名）    |
| `GET /api/v1/zai/users/:linkId`                  | 详情，实时从 Zai 取               |
| `POST /api/v1/zai/users`                         | 新建                              |
| `POST /api/v1/zai/users/lookup`                  | 关联前的预览，不写库              |
| `POST /api/v1/zai/users/link`                    | 关联已有                          |
| `POST /api/v1/zai/users/:linkId/refresh`         | 刷新状态、钱包、虚拟账户          |
| `POST /api/v1/zai/users/:linkId/virtual-account` | 创建虚拟账户                      |
| `DELETE /api/v1/zai/users/:linkId`               | 解除关联                          |
| `GET /api/v1/zai/accounts`                       | 收款方式列表（受第 6 节规则限制） |

- 权限：`CHANNEL_MANAGE`（仅 ADMIN），全部写操作进审计。
- 需要在 `zai-client` 补一个按钱包取虚拟账户的调用确认（`VirtualAccountsApi.listForWallet` 已有）和 BPAY 详情（`WalletAccountsApi` 需确认是否已有 `bpayDetails`，没有则补）。

## 8. 页面

**Zai users：** 表格列为客户、Zai user ID、来源（Created 或 Linked）、`verification_state`、`held_state`、刷新时间。点行开右侧只读抽屉，显示全部信息。顶部按钮"Add Zai user"打开抽屉，抽屉里两个标签：**Create new**、**Link existing**。行内有 Refresh 和 Unlink。提示一律用右侧弹出、3 秒无操作自动消失的卡片。

**Zai accounts：** 每个关联一行：客户、钱包余额、虚拟账户（BSB 加账号及状态）、BPAY biller 和 CRN。钱包没有虚拟账户且 user 已 approved 时，行内显示"Create virtual account"。未 approved 的行只显示状态和原因。

两个页面都只显示当前启用凭证所属环境的数据，页头标出环境。

## 9. 后续阶段（不在本期）

- **入金匹配：** Zai webhook 的 `account_id`（钱包 ID）对应到关联表，直接确定客户，不依赖付款方查询。匹配引擎的改动单独评审。
- Zai webhook 接 `users`、`virtual_accounts`，自动更新状态。
- 虚拟账户的关闭和重建、PayID。

## 10. 需向 Zai 确认

1. 生产环境新建的 payin user 会停在 `pending` 或 `pending_check` 吗？需要补哪些字段（`dob`、`government_number` 等）才能到 `approved`？
2. `held_state` 为真的含义，以及它是否影响入金。
3. 虚拟账户关闭能否撤销，关闭后再来的款怎么处理。
4. `approved_kyc_check` 的 user 能否正常收款。

## 11. 测试

- 单元：开通各步骤失败后的续做；Zai 报 ID 已存在时的处理；approved 规则的各状态；关联前三项检查。
- 集成（`stp_db_test`）：三个唯一约束；关联和解除的审计；没有凭证时各接口的返回。
- 前端：只给手动测试步骤，不跑循环测试。

## 12. 实现说明（与上文的差异）

- **迁移：** `db/migrations/20261113000027_zai_customer_link.sql`，表名 `stp.zai_customer_link`。三个唯一约束如第 4 节；另有检查约束：虚拟账户的 id、BSB、账号、状态要么都有要么都空，且虚拟账户必须挂在钱包下。身份列（客户、环境、Zai user、来源）建好后不能改，要换就解除再关联。
- **新建时不留半成品行：** 第 5.1 节写的是"先落库再调 Zai"，实际改为先调 Zai、读到用户和钱包后一次性写库。Zai user ID 由客户确定（`stp-cust-<customer id>`），所以中途失败后重试会取回已创建的用户，效果相同，库里也没有不完整的行。
- **没有单独的 `GET /zai/accounts` 接口：** Zai users 与 Zai accounts 两个页面读同一个 `GET /api/v1/zai/users`（缓存值）。钱包余额和 BPAY 不缓存，在点开行的抽屉里实时读取。
- **多出的接口：** `GET /api/v1/zai/users/customers`，给添加抽屉列出还没有 Zai user 的活跃客户（最多 50 个，可按名称搜索）。
- **收款规则的落点：** 列表用最近一次读到的状态决定是否显示 BSB、账号和按钮；创建虚拟账户和抽屉详情都先实时读 Zai 的状态再判断，列表的缓存值不作依据。
- **BPAY 并入 Zai accounts 列表：** 迁移 `20261113000028_zai_link_bpay.sql` 给关联表加了 `bpay_biller_code`、`bpay_crn`（两列同有同无）。BPAY 不是生成的，Zai 在创建钱包时已经给了，所以只读取：新建、关联、刷新时读一次并保存，和 BSB、账号一样，只有 `approved` 且未冻结的用户才会返回给控制台。`zai-client` 新增 `WalletAccountsApi.bpayDetails`。已有的关联需要点一次“刷新”才会补上 BPAY。
- **BPAY 返回结构已对 pre-live 实测（2026-11-13，只读调用）：** `{ wallet_accounts: { id, bpay_details: { biller_code, reference, amount, currency } } }`。用户、钱包、虚拟账户列表三个返回的结构也核对过，与代码一致。
- **未实测的部分：** 创建用户、创建虚拟账户这两个写操作，以及整个页面流程，没有对 pre-live 实际调用过，只用 Zai 的内存替身测试过（后端集成用例 24 个、单元用例 12 个）。读取类接口（用户、钱包、BPAY、虚拟账户列表）已按真实返回核对。
- **页面：** `Zai users`、`Zai accounts` 已在导航里改为已建页面（`inSprint: true`）。
