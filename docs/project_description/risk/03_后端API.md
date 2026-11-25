# Risk 模块 · 后端 API

服务：NestJS，前缀 `/api/v1`。认证：会话 Cookie。所有写请求需带 `X-Requested-With` 头。错误统一返回 `{ code, message, requestId }`。
列“前端”标明与前端的交互位置；标“无”的接口前端当前不调用。

**与风控方的数据交换不走 HTTP。** 风控方通过数据库 `risk` schema 里的视图和收件箱交互，见第 3 节；本模块的 HTTP 接口只给控制台使用。

## 1. 通用规则

| 项 | 规则 |
|---|---|
| 权限 | 读审核、回执、审核设置：`RISK_VIEW`；申请复审、修改审核设置：`RISK_MANAGE`；申请本地放行：`RISK_OVERRIDE_REQUEST`；批准本地放行：`RISK_OVERRIDE_APPROVE`（在审批队列接口里使用） |
| 单子类型 | 路径里的 `kind` 只能是 `deposit` 或 `withdrawal`，其他返回 404 `SUBJECT_NOT_FOUND`；`id` 是入金的 `txnId` 或出金单的 `withdrawalId`（UUID） |
| 未声明参数 | 一律 400，不忽略 |
| 缓存 | 读接口响应带 `Cache-Control: no-store` |
| 通用错误 | 400 `VALIDATION_FAILED`；401 `NOT_SIGNED_IN`；403 `PERMISSION_DENIED` |

## 2. 接口一览

| 方法 路径 | 权限 | 前端 | 功能 |
|---|---|---|---|
| GET `/risk/subjects/:kind/:id` | VIEW | 入金、出金详情的“风控审核”区块 | 单子的审核、完成回执和当前可做的操作 |
| POST `/risk/subjects/:kind/:id/re-review` | MANAGE | 区块“申请复审” | 把被拒绝或超时的单子再次交给风控方 |
| POST `/risk/subjects/:kind/:id/override-request` | OVERRIDE_REQUEST | 区块“申请本地放行” | 发起本地双人放行，只是申请 |
| GET `/risk/policy` | VIEW | 风控审核设置页 | 读审核设置 |
| PUT `/risk/policy` | MANAGE | 风控审核设置页“保存” | 修改审核设置 |

取消出金单（`POST /withdrawals/:id/cancel`）属于 Withdrawal 模块；批准本地放行走审批队列（`POST /approvals/:id/approve`）。

## 3. 风控方的数据库接口（非 HTTP）

风控方使用数据库角色 `risk_vendor`，只对下面的对象有权限（详见 02 数据库表第 8 节）。

### 3.1 读取待审核：视图 `risk.v_open_review`

只含状态 SENT、未超时、且 `risk_policy.enabled` 为真的审核；通道关闭时不返回任何行。对方轮询的间隔必须远小于超时时间（建议 1 到 2 分钟）。

| 列 | 说明 |
|---|---|
| request_no | 审核编号，回传时原样带回 |
| direction | CREDIT（入账）/ DEBIT（出账） |
| payload | 完整内容：requestNo、subject（类型和编号）、instruction（方向、币种、金额、外部交易号、客户编号、ledger）、details（入金：渠道、类型、到账时间、网络、交易哈希、Memo、Reference、付款方、收款方；出金：备注、录入人、批准人）；复审时另含 `resubmission_of`、`resubmission_note` |
| payload_hash | 指令的规范化哈希（规则见 01 文档第 3.3 节）；回传时必须原样带回 |
| created_at、expires_at | 创建时间、应答截止 |
| resubmission_of | 复审时是上一条审核的 request_no，否则为空 |

### 3.2 写回决定：表 `risk.review_decision_inbox`（只能插入）

| 列 | 必填 | 说明 |
|---|---|---|
| request_no | 是 | 来自 v_open_review |
| decision | 是 | `APPROVED` / `REJECTED` |
| reason | 否 | 原因，原文保存 |
| vendor_ref | APPROVED 时必填 | 风控方自己的编号；决定为 APPROVED 而没有非空的 vendor_ref 时，记 MISMATCH，不生效（批准必须说明是谁批准的） |
| payload_hash | 是 | 原样回传 v_open_review 里的 payload_hash |
| vendor_event_id | 是 | 对方自己的事件编号；(request_no, vendor_event_id) 唯一，重复插入被数据库拒绝（要重试同一条请带同一个编号） |

对方不能写 `received_at`、`review_id`、`processing_state`、`result`、`processed_at`。我们的收件任务（约每 5 秒）处理后写回结果。对方用视图 `risk.v_inbox_result`（request_no、vendor_event_id、received_at、processing_state、result、processed_at）查看自己插入的行的处理结果：

| result | 含义 |
|---|---|
| APPLIED | 已生效 |
| UNKNOWN_REQUEST | 没有这个 request_no |
| MISMATCH | 回传的 payload_hash 不一致，未生效 |
| CONFLICT | 与已经做出的决定相矛盾，未生效 |
| IGNORED_TERMINAL | 审核已被取代，或单子已是终态 |
| IGNORED_AFTER_LOCAL | 已由本地放行，答复不再接收 |
| CHANNEL_DISABLED | 通道已关闭 |

### 3.3 读取完成回执：视图 `risk.v_completion_report`

入账或出账完成后生成的回执，只含 `ack_state` 为 PENDING 的行，通道关闭时不返回行。

| 列 | 说明 |
|---|---|
| request_no | 与审核相同，对方用它把送审和回执对上 |
| direction、currency、amount、external_transaction_id | 实际执行的指令 |
| rooroo_transaction_id | RooRooEx 的编号，可能为空（出金人工结案） |
| confirm_source | 确认方式 |
| completed_at | 单子到达 DONE 的时间 |
| report_hash | 回执的规范化哈希；回传时必须原样带回 |
| report_payload | 发给风控方的完整内容 |

### 3.4 确认回执：表 `risk.completion_ack_inbox`（只能插入）

| 列 | 必填 | 说明 |
|---|---|---|
| request_no | 是 | 来自 v_completion_report |
| ack | 是 | `CONFIRMED` / `DISCREPANCY` |
| reason | 否 | 不一致时的说明 |
| report_hash | 是 | 原样回传 |
| vendor_event_id | 是 | 对方的事件编号；(request_no, vendor_event_id) 唯一 |

处理结果见视图 `risk.v_completion_ack_result`，result 取值：APPLIED、UNKNOWN_REQUEST、MISMATCH、IGNORED_ALREADY_ACKED（已确认过，不覆盖）、CHANNEL_DISABLED。回执只是通知：确认或不一致都不改变单子状态。

**待定：** 风控方的鉴权方式、发送字段清单、对方登录密码与网络限制（`pg_hba`），见 02 数据库表第 8 节。

## 4. 查询与操作

### 4.1 GET /risk/subjects/:kind/:id

响应 `{ reviews, completion, actions }`：

| 字段 | 说明 |
|---|---|
| reviews | 该单子的全部审核，最新在前，含被取代的。每项：`reviewId`、`requestNo`、`status`（SENT / APPROVED / REJECTED / TIMEOUT / SUPERSEDED）、`decisionSource`（VENDOR / LOCAL_APPROVAL / 空）、`decidedAt`、`vendorRef`、`reason`、`previousReviewId`、`approvalRequestId`（本地放行的审批申请）、`createdAt`、`expiresAt` |
| completion | 完成回执，没有则为空。`reportId`、`confirmSource`、`rooRooTransactionId`（可空）、`completedAt`、`ackState`（PENDING / CONFIRMED / DISCREPANCY）、`ackedAt`、`ackNote`、`overdue`（回执发出后超过 `completionAckOverdueMinutes` 仍未确认，只是提示） |
| actions | 单子现在允许什么，与谁在问无关；真正执行时再检查权限：`reReview`、`requestOverride`、`cancelWithdrawal`（布尔） |

计算 `actions` 时会短暂对相关行加锁（与执行时共用同一套资格检查）。单子类型不对返回 404 `SUBJECT_NOT_FOUND`。

### 4.2 POST /risk/subjects/:kind/:id/re-review

| 请求 | `note`（必填，1–1000，去空格后非空） |
|---|---|
| 条件 | `re_review_enabled` 为真；决定性审核是 REJECTED 或 TIMEOUT；指令没变；入金处于 WAITING_CONFIRM 且原因是 RISK_REJECTED / RISK_TIMEOUT，出金仍是 PENDING |
| 处理 | 同一事务内：入金 WAITING_CONFIRM → PROCESSING（备注“Re-review requested: …”）；旧的 TIMEOUT 审核置 SUPERSEDED（REJECTED 保留）；新开一条审核，`previous_review_id` 指向旧的，内容带 `resubmission_of`；写审计 `RISK_RE_REVIEW_REQUESTED` |
| 响应 | 200，无内容 |
| 错误 | 400 `REASON_REQUIRED`；409 `RE_REVIEW_DISABLED`（审核设置里已关闭）、`RE_REVIEW_NOT_ALLOWED`（审核不是被拒绝或超时，单子不在等待风控的状态，或已有活跃审核）、`INSTRUCTION_CHANGED`（单子在审核之后被改过，是新单子而不是复审） |

### 4.3 POST /risk/subjects/:kind/:id/override-request

| 请求 | `reason`（必填，1–1000，去空格后非空） |
|---|---|
| 条件 | 审批设置里本地放行为开（默认）；决定性审核是 TIMEOUT；超时次数 ≥ `override_min_timeouts`；同一指令没有被风控方 REJECTED 过；单子仍在等风控且指令没变（见 01 文档第 7 节） |
| 处理 | 创建类型 `RISK_OVERRIDE` 的审批请求，`proposed_data` 含 review_id、payload_hash、subject、理由，以及供审批人阅读的交易号、客户、金额、超时次数。**只是申请**：之后必须由另一位持 `RISK_OVERRIDE_APPROVE` 的人在审批队列批准，才会放行；没有任何单人放行的路径 |
| 响应 | 202：`{ approvalRequestId }` |
| 错误 | 400 `REASON_REQUIRED`；409 `OVERRIDE_NOT_ALLOWED`（message 说明哪个条件不满足）、`OVERRIDE_ALREADY_REQUESTED`（这条审核已有待批准的申请） |

批准时（审批队列）会在批准人的事务里重新核对全部条件；条件不再成立时批准失败，返回 409 `OVERRIDE_NOT_ALLOWED`。

## 5. 审核设置

### 5.1 GET /risk/policy

响应：`enabled`、`timeoutMinutesDeposit`、`timeoutMinutesWithdrawal`、`reReviewEnabled`、`overrideMinTimeouts`、`completionAckOverdueMinutes`、`updatedAt`。

### 5.2 PUT /risk/policy

只发要改的项（部分更新）。

| 字段 | 限制 |
|---|---|
| enabled | 布尔；关闭不会放行任何单子，审核照常超时 |
| timeoutMinutesDeposit、timeoutMinutesWithdrawal | 整数 1–1440；只对修改后开出的审核生效 |
| reReviewEnabled | 布尔 |
| overrideMinTimeouts | 整数 1–20 |
| completionAckOverdueMinutes | 整数 1–10080 |

处理：同一事务内更新并写审计 `RISK_POLICY_CHANGED`（含修改前后）；只记审计，不要求第二个人。响应：更新后的设置（同 5.1）。
错误：400 `NOTHING_TO_CHANGE`（一项都没发）、400 `VALIDATION_FAILED`（取值不合法；某项传 `null` 也按不合法处理，不会被当成“没传”）。

## 6. 与其他接口的关系

| 接口 | 关系 |
|---|---|
| GET `/deposits`、GET `/withdrawals` | 查询参数 `riskState`：`WAITING`（等待风控）/ `REJECTED` / `TIMEOUT` / `ACK_DISCREPANCY`（风控方对完成回执报不一致），按决定性审核筛选 |
| POST `/deposits/:txnId/rematch` | 入金原因是 `RISK_REJECTED` / `RISK_TIMEOUT` 时一律拒绝，409 `RISK_REVIEW_DECIDES`（应改为申请复审，或标记失败） |
| POST `/deposits/:txnId/fail` | 风控原因下仍可标记失败 |
| POST `/withdrawals/:id/cancel` | 取消被风控拒绝或超时的 PENDING 出金单 |
| GET `/approvals`、POST `/approvals/:id/approve` | `RISK_OVERRIDE` 请求在审批队列显示和批准；批准时由处理器调用本模块的本地放行 |
| GET `/approvals/required` | 返回 `iam.approval_policy` 里该类型的设置（默认 true）。对 `RISK_OVERRIDE`，false 表示本地放行已关闭，**不表示可以直接执行**：它没有直接执行的分支，开启时也仍是申请加另一个人批准 |
| GET / PUT `/approval-policy` | `RISK_OVERRIDE` 同其他类型列出，`locked` 为 false；`DUAL_APPROVAL` = 本地放行始终可用（默认），`LOG_ONLY` = 已关闭。切换的效果见 01 文档第 7 节 |

## 7. 后台处理（无前端交互）

| 处理 | 触发 | 功能 |
|---|---|---|
| 收件任务（RiskInboxJob） | 约每 5 秒 | 读两张收件箱里待处理的行（每行一个事务，`FOR UPDATE SKIP LOCKED`）：决定交给决定处理，回执确认交给回执处理；处理后写回结果，并立即触发“应用风控决定” |
| 超时任务（RiskTimeoutJob） | 约每分钟 | 把 `expires_at` 已到、仍为 SENT 的审核置 TIMEOUT（只写 `risk`） |
| 应用风控决定（RiskApplyService） | 每分钟的第 30 秒；每次决定生效后立即触发 | 补开缺失的审核；入金：REJECTED / TIMEOUT 转 WAITING_CONFIRM，迟到或本地批准的带回 PROCESSING；对已批准的触发入账 / 出账；出金不改状态（见 01 文档第 5 节） |
| 完成回执扫描（RiskCompletionService） | 每分钟的第 15、45 秒 | 为已 DONE 且有批准审核、还没有回执的入金和出金生成回执（每次最多处理一批，下一次接着做） |
| 模拟风控方（仅开发） | 约每 10 秒，`RISK_MODE=mock` | 读 `v_open_review`，按 `RISK_MOCK_SCENARIO`（approve、reject、silent、mismatch）往收件箱插入结果，并确认回执；只写收件箱，不直接改审核；生产环境启动时拒绝 mock |

四项后台任务受 `RISK_JOBS_ENABLED` 控制（默认同匹配引擎：测试环境关闭）。

## 8. 错误码

| code | HTTP | 场景 |
|---|---|---|
| VALIDATION_FAILED | 400 | 请求体或参数不合法 |
| REASON_REQUIRED | 400 | 复审说明或本地放行理由为空 |
| NOTHING_TO_CHANGE | 400 | 修改审核设置时一项都没发 |
| SUBJECT_NOT_FOUND | 404 | `kind` 不是 deposit / withdrawal |
| RE_REVIEW_DISABLED | 409 | 审核设置里已关闭复审 |
| RE_REVIEW_NOT_ALLOWED | 409 | 当前不能复审：审核不是被拒绝或超时，单子不在等待风控的状态，或已有活跃审核 |
| INSTRUCTION_CHANGED | 409 | 单子在审核之后被改过，是新单子而不是复审 |
| OVERRIDE_NOT_ALLOWED | 409 | 不满足本地放行的条件（message 说明哪一条，包括审批设置里已关闭本地放行） |
| OVERRIDE_ALREADY_REQUESTED | 409 | 这条审核已有待批准的本地放行申请 |
| RISK_REVIEW_DECIDES | 409 | 入金被风控拦下，不能重新匹配（`POST /deposits/:txnId/rematch` 返回） |
| REVIEW_NOT_TIMED_OUT | 409 | 批准本地放行的最后一步发现审核已不是超时状态（正常情况下前面的条件检查会先返回 `OVERRIDE_NOT_ALLOWED`，这个码只在两者之间有并发变化时出现） |
