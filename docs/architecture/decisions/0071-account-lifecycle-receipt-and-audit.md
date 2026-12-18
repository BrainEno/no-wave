# ADR 0071: 账号生命周期回执与运营审计

- Status: Accepted
- Implementation: Done — 双 provider 迁移（PostgreSQL `0044` / SQLite `0030`）、`application/account-lifecycle.ts` 合同、四个生命周期持久化端口、两个 store 的原子切换与保留期清扫、`account.lifecycle.mail.requested` 回执投递器、outbox 指标与 worker/drain 回调、`GET /api/v1/admin/account-lifecycle` 只读接口与 OpenAPI 均已按本 ADR 实现；schema 一致性由 `account-lifecycle-schema-parity.test.ts` 把门，行为一致性由 `account-lifecycle-contract.test.ts` 在两个 provider 上把门，回执投递语义由 `account-lifecycle-delivery.test.ts` 把门，管理员接口的权限、分页与 `no-store` 由 `server-account-lifecycle.test.ts` 把门。
- Date: 2026-12-04
- 关联：[ADR 0009](0009-message-notification-recipient-timing.md)、[ADR 0026](0026-moderation-reports-and-appeals.md)、[ADR 0059](0059-identity-mail-through-a-private-outbox.md)、[ADR 0070](0070-production-messaging-semantics.md)

## 上下文

[ADR 0070](0070-production-messaging-semantics.md) §7 给出了账号停用与恢复的语义：
状态是 `auth_accounts` 上的显式列，停用撤销该账号的全部会话，恢复需要再次证明密码。
但那次决策明确留下了两件**未接线**的事：

1. **停用的邮件回执**。一个人点了"停用"，然后什么也没有发生——没有信，没有记录，
   没有任何一个可以回答"这件事到底做完了没有"的事实。
2. **运营审计**。当有人申诉"我的账号被人停用了"或者"我没有收到停用通知"时，
   平台没有任何可查的东西。`auth_accounts.status` 只说"现在是关着的"，不说
   "什么时候关的、谁关的、当时发没发通知"。

这两件事看起来像两个功能，其实是同一件事的两半：**一次账号状态迁移是一个
需要被记住、并且需要被通知的事实**。把这两半分开做，会得到一个通知系统和一个
互不相干的日志；合起来做，它们共享同一个标识——审计行的 id 就是回执的幂等键。

有三个约束必须在设计开始时就写清楚，否则实现一定会违反其中之一：

- **审计不能变成一份通讯录**。如果审计行里存了邮箱，它就成了"谁注册了这个
  站点"的名单；如果存了 IP，它就成了行踪记录。一个保留 365 天的表必须能在
  保留期结束之前被读出来回答问题，而它读出来的东西不应该比问题本身更多。
- **回执不能携带凭据**。[ADR 0059](0059-identity-mail-through-a-private-outbox.md)
  的身份邮件携带的是一个 bearer 密文链接（AAD 绑住 purpose 与 token 摘要），
  它必须在 worker 内存里解开才能投递。停用回执没有任何需要读者证明的东西——
  它只是告诉账号本人"你的账号被停用了，请用密码登录以恢复"。让这两种邮件共用
  一个事件类型，会让"这个载荷里有没有密文"这个问题变得无法回答，而这个问题
  正是防止 bearer 链接漏进日志的那道闸。
- **两个 provider 必须给出一致的可观察行为**。SQLite 与 PostgreSQL 的同一段
  事务边界、同一组约束、同一套清扫语义；这不是"尽量一致"，是硬门禁。

## 决策

### §1 审计是一次迁移的事实，不是按键的记录

新增一张表 `account_lifecycle_audit`，每一行是一次**状态迁移**：

| 列 | 含义 |
| --- | --- |
| `id` | 审计行 id（UUID），也是回执的幂等键来源 |
| `subject_id` | 被迁移的账号 |
| `actor_id` | 执行迁移的人；自助停用时就是账号自己 |
| `action` | `deactivated` 或 `reactivated`——封闭集合 |
| `occurred_at` | 迁移发生的时刻 |
| `receipt_status` | `pending` / `sent` / `failed` / `skipped` |
| `receipt_outbox_id` | 回执事件的 outbox 行 id；没有回执时为 `NULL` |
| `receipt_sent_at` | 回执送达时刻；未送达为 `NULL` |
| `receipt_attempts` | 投递尝试次数 |

**表里没有外键。** 这是有意的：一条"账号被停用过"的记录不能因为账号行将来
被删掉而消失，审计必须比它描述的对象活得久。同理，这张表不参与账号删除的
级联，保留期由自己的清扫负责（§6）。

**没有邮箱、没有 IP、没有密码哈希、没有令牌。** 这不是遗漏，是这张表存在的
理由：一个保留一年的表，它读出来的东西不应该比它回答的问题更多。它回答的是
"这个账号什么时候被谁停用了，当时有没有通知到"。

**只有真正的迁移才写一行。** 对一个已经是 `deactivated` 的账号再调用一次
停用，返回 `updated: false`，**不写审计、不写回执**。一份记录按钮按压次数的
"审计"没有审计价值：它把噪声和事实混在一起，让真正的迁移淹没在里面。

索引：按账号查（`account_lifecycle_audit_subject_idx`）、按时间倒序读
（`account_lifecycle_audit_time_idx`）、按回执状态查
（`account_lifecycle_audit_receipt_idx`，唯一）。

### §2 回执是独立的事件类型，载荷是封闭的

停用回执**不是**身份邮件事件。它有自己的事件类型：

```
account.lifecycle.mail.requested
```

事件键（幂等键）：

```
account-lifecycle:account_deactivated:<auditId>
```

载荷**只有四个字段**，一个不多：

```json
{
  "purpose": "account_deactivated",
  "auditId": "…",
  "subjectId": "…",
  "occurredAt": "2026-12-04T10:00:00.000Z"
}
```

封闭形状被强制了两次：解析器拒绝任何多出来的键（一个第五个字段的载荷会被
**拒绝投递**，而不是被投递出去），并且 `purpose`、`auditId`（UUID）、
`subjectId`（有界、无空白）、`occurredAt`（ISO-8601 UTC）逐个校验。事件键必须
等于 `accountLifecycleEventKey(auditId)`，事件的 `aggregate_id` 必须等于载荷里的
`subjectId`——**一个键与载荷不一致的事件不投递**。一个会猜的 worker 会把畸形
事件变成一封错误的信，而错误的信比没有信更糟。

**收件人在投递时才决定。** 事件里没有地址，`auth_accounts` 在投递那一刻的地址
才是收件人（[ADR 0009](0009-message-notification-recipient-timing.md) 的同一条
规则）。账号在停用之后换过邮箱，回执要发到现在拥有这个账号的信箱。

**信里没有凭据。** 正文不出现地址，链接指向公开的 `/sign-in` 页面——停用之后
只有密码能恢复账号，一封带 bearer 链接的信既没必要也不合适（凭据会进日志、
进收件箱、进截图）。

### §3 停用与恢复各自是一个事务

**停用**在一个事务里完成四件事：

1. `auth_accounts.status` 变成 `deactivated`，`deactivated_at` 写下时刻；
2. 该账号的**全部**会话被撤销；
3. `account_lifecycle_audit` 写下 `deactivated` 一行；
4. `outbox_events` 写下回执事件（`receipt_status = pending`）。

**恢复**在一个事务里完成三件事：

1. 密码证明在事务外先过一次，进入事务时**再比一次**——一次恢复如果发生在别人
   已经动过这个账号之后，就不能落地；
2. `auth_accounts.status` 变回 `active`，`deactivated_at` 清空，新会话在**同一个
   事务**里建立；
3. `account_lifecycle_audit` 写下 `reactivated` 一行。

第 2 条是关键：会话不与状态同事务，"账号是活的但没有会话"就会成为一个数据库
可以被留在里面的状态，而那正是"恢复成功了但用户还是进不去"的来源。

恢复**不写回执**：恢复是账号主人自己发起的动作，他知道发生了什么。

### §4 回执至少投递一次，但已经送到的不得再送一次

outbox 是 at-least-once 的（[ADR 0038](0038-notification-integrity.md)），
所以同一个回执事件会到达 worker 两次以上。为了不让收件箱收到两封信：

- 投递器在 **SMTP 之前**读 `findAccountLifecycleReceipt({ auditId })`；状态已经是
  `sent` 就**跳过**，不写任何东西。
- `sent` 是**终态**。一次迟到的失败重投可以把 `receipt_attempts` 加一，但
  **不得**把状态改回 `failed`，也**不得**改动 `receipt_sent_at`——信箱里已经有
  那封信了。
- 送达写 `sent` 与 `receipt_sent_at`；失败写 `failed`；实例关闭邮件或账号在
  投递时已不存在写 `skipped`。`skipped` 的理由是一个**有界的代码**（`MAIL_DISABLED`、
  `ACCOUNT_MISSING`、`ALREADY_SENT`），不是消息、不是地址。
- 投递失败**抛出**，让 outbox 重投；投递成功**不抛出**。

回执的投递有自己的一组指标（`api_account_lifecycle_receipts_total{outcome}` 与
`api_account_lifecycle_receipt_duration_ms`）和 worker/drain 的独立日志。它**不是**
身份邮件的观测：回执没送到意味着"一次操作没有告诉它所关于的那个人"，这与
恢复链接没落地是不同的事实。

### §5 管理员只读接口

```
GET /api/v1/admin/account-lifecycle
```

- **只读、只给管理员**。允许名单是 `ADMIN_USER_IDS`，与审核队列**同一份**
  （`domain/administrators.ts` 是它唯一的读取器）。两份解析同一个环境变量就是
  两次可能给出不同答案的机会。
- 这个读**不依赖审核功能是否开启**。审核队列是关于内容的，这里是关于账号的；
  一份只在别的功能打开时才存在的审计，恰好会在最需要它的时候消失。
- **倒序**（最新在前）、**分页**（`limit` 1–100，默认 50；`offset` 0–10000）、
  **过滤**（`subjectId`，是账号 id，不是搜索词：空串、带首尾空白的串、超长串
  一律 `400`）。
- 答案**不返回地址**。行里只有 `id / subjectId / actorId / action / occurredAt /
  receipt{status, sentAt, attempts}`。
- 答案 `no-store`：这是一份运行视图，被缓存的副本可能会被别人读到。
- 原始端口**不暴露**给传输层。facade 上只有 `readAccountLifecycleAudit`，并且它
  自己做管理员检查——一个"跳过权限检查的原始读"不应该出现在运输层能看见的地方。

### §6 保留期 365 天，由自己的时钟负责

- `account_lifecycle_audit` 的行保留 **365 天**，之后被清扫。
- 清扫是**独立**的：`maintenance` 有自己的 pass、自己的计数
  （`accountLifecycleAuditEntries`）与自己的端口
  （`purgeExpiredAccountLifecycleAudit`）。它**不依附**于审核用例的删除，
  因为账号生命周期与内容审核是两件事，一件事的清扫不该由另一件事的开关控制。
- 清扫在两个 provider 上语义一致：过期的行被删除，未过期的行留下。

### §7 迁移与运维

- 迁移：PostgreSQL `0044_account_lifecycle_audit.sql`，SQLite
  `0030_account_lifecycle_audit.sql`。两份迁移的语句集合必须一致
  （`account-lifecycle-schema-parity.test.ts`），并且都不得出现邮箱、IP、令牌
  形状的列。
- 跨 provider 迁移（`provider-migration-*`）把 `account_lifecycle_audit` 当作
  一等行搬运：它没有外键，所以它可以自由地跟着它描述的账号行一起走；一次
  丢掉它的切换，会让操作者失去关于任何一次停用的答案。
- 迁移重放会校验 `action` 与 `receipt_status` 是否在封闭集合里：一个携带了
  本平台不会产生的值的重放，不应该在目标库里留下一行解释不了的记录。

## 后果

- **一次停用现在留下四个可查的事实**：状态、时刻、审计行、回执状态。申诉
  "我没有收到通知"从此有一个可回答的对象。
- **审计表不是通讯录**。它没有地址、没有 IP、没有令牌，所以保留一年这件事
  才站得住。
- **停用与恢复的原子边界变宽了**。以前 `setIdentityAccountStatus` 只需要写状态
  与撤销会话；现在它还写审计行与回执事件，因此它的调用方必须提供这两样。
  审计行 id 由应用层生成（它同时是回执的幂等键），store 不发明 id——一个由
  store 发明的幂等键在重试的两侧不会是同一个键。
- **投递路径多了一个分支**。一个不认识的事件类型会落进消息通知分支，而那个
  分支会拒绝它——回执**永远**不会被当作某个人的收件箱通知投递出去。
- **不改动** [ADR 0009](0009-message-notification-recipient-timing.md)（收件人
  仍然在投递时决定）、[ADR 0059](0059-identity-mail-through-a-private-outbox.md)
  （身份邮件仍然携带 bearer 密文链接）、[ADR 0026](0026-moderation-reports-and-appeals.md)
  （审核审计的保留期与表格不变）、
  [ADR 0038](0038-notification-integrity.md)（at-least-once 与死信不变）与
  [ADR 0070](0070-production-messaging-semantics.md)（§7 的状态语义不变，本 ADR
  只补上它留下的两件未接线的事）。
