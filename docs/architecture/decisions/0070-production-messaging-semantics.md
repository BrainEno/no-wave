# ADR 0070: 生产级消息语义（参与者级删除、屏蔽、接收偏好、投递与已读、回复引用、撤回、账号停用）

- Status: Accepted
- Implementation: Done — 双 provider 迁移（PostgreSQL `0043` / SQLite `0029`）、领域模型与五个领域错误、持久化端口与两个 store、REST 与 OpenAPI、BFF 路由与 Messenger UI 已按本 ADR 实现；schema 一致性由 `messaging-schema-parity.test.ts` 把门，行为一致性由 `messaging-semantics-contract.test.ts` 在两个 provider 上把门。账号停用与恢复已接线（`POST /me/deactivation`、`POST /auth/reactivate`），登录页在 `ACCOUNT_DEACTIVATED` 时切换到恢复表单；屏蔽可解除（`DELETE /api/blocks/:userId`），线程页读取屏蔽列表并在能识别对方时提供解除按钮。停用的邮件回执与运营审计已由 [ADR 0071](0071-account-lifecycle-receipt-and-audit.md) 接线（独立回执事件、`account_lifecycle_audit` 表与管理员只读接口）。
- Date: 2026-12-16
- 关联：[ADR 0009](0009-message-notification-recipient-timing.md)、[ADR 0011](0011-persistent-api-write-rate-limits.md)、[ADR 0026](0026-moderation-reports-and-appeals.md)、[ADR 0038](0038-notification-integrity.md)、[ADR 0069](0069-notification-delivery-topology.md)

## 上下文

私信功能已经有 Social Graph、会话与消息的最小可用形态，但它的语义停在"能发能读"这一步。
七个问题在代码里没有答案，而每一个都必须在**两个 provider 上给出一致的可观察行为**：

1. **删除**。`DELETE /api/v1/conversations/:id` 只允许创建者执行，并且**物理删除**整段
   会话：会话、参与者、消息、outbox 事件与通知行一起消失。这不是"删除"，这是删档。
   一方删档，另一方的记录也一起没了——既不满足"双方记录保留"，也让"会话是否存在"
   变成了一个可被探测的信号。
2. **屏蔽**。没有屏蔽。一个不想再收到某人消息的人，唯一能做的是退出会话，而这会
   连带影响其他参与者。
3. **接收偏好**。收件人无法表达"这个会话我不想收""只收我关注的人的消息"。
4. **投递与已读**。没有逐条投递状态，也没有已读回执；未读只有会话级的一个数字，
   而且未读判定依赖 `conversation_sequence` 与 `last_read_sequence` 的比较，缺一个
   可被索引支撑的投递事实。
5. **回复与引用**。消息之间没有任何关联，一句话被误解时无处指认。
6. **撤回**。说错了不能收回，文本永远留在库里。
7. **账号停用**。`auth_accounts` 只有 `user_id / email / password_hash / created_at /
   email_verified_at`，**没有停用或删除状态**。一个想离开的人无法离开：会话还在，
   还能登录，还能发消息。

同时，几条既有约束必须原样成立，不能因为这次扩展而退化：

- 消息是数据库中的唯一可信来源；消息与 `message.created` outbox 事件必须同事务提交。
- 消息幂等键以 sender 为作用域：同键同请求重放，同键不同请求冲突。
- 不可访问的资源统一回答 `404`，不能因为"知道存在"而多给信息。
- 未读必须建立在会话 sequence 与参与者 read sequence 之上，并保持索引有效。
- 实时通知只是可选加速层；数据库始终是最终一致的唯一来源。

本 ADR 把上面七件事一次性写定，并给出**两个 provider 必须一致**的可观察语义。

## 决策

### §1 参与者级删除（替代物理删除）

`DELETE /api/v1/conversations/:id` 从"删除整段会话"改为"删除我这一侧的视图"：

- **任何活跃参与者**都可以删除自己这一侧，不再只有创建者可以（原先的创建者特权在
  参与者级语义下没有意义）。
- 删除只写 `conversation_participants.deleted_at`（以及删除时刻的
  `deleted_sequence`），**不删除任何消息、参与者、outbox 事件或通知行**。
- 删除之后，该参与者看不到这个会话：`GET /conversations/:id` 回答 `404`，
  `GET /conversations/:id/messages` 回答 `404`，会话不出现在 `GET /conversations`。
- **对方完全不受影响**：会话、消息、未读计数、已读状态全部保持原样。这是"双方记录
  保留"的字面含义——记录留在库里，谁也没有替谁销毁。
- **新消息会让被删的会话重新出现**：新消息写入时把该参与者的 `deleted_at` 清空、
  `deleted_sequence` 归零，于是会话回到列表，历史也重新可见。这与主流通讯工具
  "删掉会话，对方再发来一条时会话回来"的行为一致，也让"删除"永远不会被理解为
  "静默丢弃"。
- 删除是**幂等**的：重复删除同一个会话仍然回答 `{ "deleted": true }`。
- 非参与者删除仍然是 `404`（不是 `403`）：删除权本身就是"是不是成员"这唯一的证据，
  回答 `403` 等于把"会话存在"告诉外人。

**为什么不是物理删除**：物理删除让双方记录同时消失，既不能满足保留要求，也让
"会话是否还在"变成一个只能靠破坏才能回答的问题。参与者级删除把"删除"降格成
一个**视图状态**，而所有事实仍然留在数据库里。

### §2 屏蔽：服务端强制的对称隔离

`message_blocks(blocker_id, blocked_id, created_at)` 记录一次屏蔽。屏蔽是**对称**的：
平台把一条屏蔽当作"互相屏蔽"处理。

- **发送被拒绝**：向一个"与自己存在屏蔽关系（含对方屏蔽自己）"的参与者所在的会话
  发消息、回复或引用，一律拒绝，答 `403 MESSAGE_BLOCKED`。错误文案是通用的，
  不点名是谁屏蔽的谁。
- **读取被过滤**：读者永远看不到与自己存在屏蔽关系的参与者所写的消息——消息列表、
  会话列表的 `lastMessage` 投影、未读计数三处都过滤。数据库里这些行仍然存在。
- **通知不产生**：被屏蔽的消息不进入收件箱，不产生 `message.created` 通知。
- **参与者变更被拒绝**：把一个与自己（或与现有参与者）存在屏蔽关系的人加进会话，
  被拒绝；移除参与者是允许的（离开永远被允许）。
- **解除屏蔽**：`DELETE /api/v1/blocks/:userId` 取消记录，此后双方立刻恢复互相可见，
  因为记录从未被销毁。

**屏蔽是服务端强制的，不是客户端隐藏入口**。上面前五条全部发生在服务端：写路径、
读路径、通知投递路径与参与者变更路径。UI 只是把这些结果显示出来。

**为什么对称**：单向屏蔽在实现上要求每条读路径判断"谁是发起方"，而这对两个方向的
可见性没有带来任何好处，却让"被屏蔽的人能不能看见屏蔽者的消息"变成一个需要额外
规则的问题。对称只有一条规则：**有屏蔽关系的两个人之间，消息不互相可见、也不能
互发**。

### §3 接收偏好：数据库里显式的、逐收件人的投递判定

`message_receiving_preferences(user_id, conversation_id, mode)`。`conversation_id` 为
空串表示"全局默认"，非空表示"只针对这个会话"；会话级覆盖全局级。`mode` 有三档：

| mode | 含义 |
| --- | --- |
| `all` | 全部接收（默认） |
| `following_only` | 只接收"我关注的人"发来的消息 |
| `none` | 一条都不接收 |

- 偏好在**写入消息的同一个事务里**被判定，写进 `message_deliveries` 的每一行
  `state`。被抑制的行 `state = 'suppressed'`。
- 被抑制的消息**仍然写入数据库**：数据库是唯一可信来源，偏好是投递决定，不是删除
  决定。收件人看不到它、不收到通知、未读数不变；发送方仍然看到自己写下的这一条。
- 偏好**不回溯**：改了偏好不会把此前被抑制的消息补送进来，也不会把此前送达的消息
  撤回。判定发生在写入那一刻，并把结果写进 `message_deliveries`，就是为了让这个
  决定可复查。
- `following_only` 复用既有的 `user_follows` 图；没有关注关系时消息被抑制。

### §4 投递与已读：逐条投递行 + 会话级 read sequence

`message_deliveries(message_id, user_id, state, delivered_at, read_at)`，与消息在
**同一个事务**里写入。

- 每个活跃参与者（发送者除外）一行。`state` 是 `delivered` 或 `suppressed`；
  `delivered_at` 只在 `delivered` 时有值。
- **已读**仍然以会话 sequence 为准：`conversation_participants.last_read_sequence`
  记录该参与者读到哪一条，未读数是 `conversation_sequence > last_read_sequence`
  的计数——这条判定和它的索引不变（[ADR 0026](0026-moderation-reports-and-appeals.md)
  之后一直在用），**没有被换成逐条 `read_at`**。
- `markConversationAsRead` 在同一个事务里把 `last_read_sequence` 推进到会话当前
  sequence，**并**把 `message_deliveries` 中对应消息的 `read_at` 补上。两者永远
  一起写，所以"未读数"与"逐条已读回执"不会互相矛盾。
- 消息响应里带一个 `delivery` 汇总（`delivered` / `read` / `suppressed` 三个计数），
  **只对这条消息的发送者可见**。收件人看不到别人的已读情况。

**为什么不把未读换成逐条 `read_at`**：逐条已读会让"我读到了第几条"这个事实被复制
到每一行上，标记已读变成一次随历史长度增长的写入，而会话 sequence 已经是同一个
事实的无重复表示。两者并存，且由同一个事务保证一致。

### §5 回复与引用

消息新增两个可空引用：`reply_to_message_id`（回应哪一条）与 `quoted_message_id`
（引用哪一条）。规则：

- 被引用的消息必须**存在于同一个会话**，且**没有被撤回**。否则写入被拒绝
  （`404 MESSAGE_REFERENCE_NOT_FOUND` / `409 MESSAGE_REVOKED`）。
- 被引用的消息必须对发送者**可见**：被屏蔽的消息不能被回复或引用。
- 两个引用可以同时存在，也可以都为空。
- 引用关系**不随撤回而消失**：被撤回的消息仍然占着它的引用位置，客户端据此显示
  "原消息已撤回"。

### §6 撤回

发送者可以撤回**自己**的消息：

- **窗口**：`MESSAGE_REVOKE_WINDOW_SECONDS`（默认 900 秒）。窗口外撤回答
  `409 MESSAGE_REVOKE_WINDOW_CLOSED`。
- **效果**：消息行**保留**，正文被替换成墓碑文本（`[withdrawn]`），`revoked_at`
  落库。API 读出的正文是空串加上 `revokedAt`——空正文加上撤回标记，客户端不需要
  猜。原文从数据库里消失，这才是撤回的意义。
- **幂等**：撤回一条已撤回的消息仍答 `200`，返回同一条（已撤回的）消息。
- **事件**：撤回与 `message.revoked` outbox 事件在同一个事务里提交，与
  `message.created` 的做法一致；实时层因此能知道"这条被撤回了"，而数据库仍然是
  唯一来源。
- **谁不能撤回**：不是发送者的人撤回别人的消息，得到 `404`（不是 `403`）：撤回权
  本身就是"是不是这条消息的作者"这唯一的证据。

### §7 账号停用：显式状态 + 会话撤销 + 禁止新消息

`auth_accounts` 新增 `status`（`'active'` / `'deactivated'`）与 `deactivated_at`。
**没有可复用的既有字段**，所以状态是新增的显式列，不是从别处推断出来的。

- **停用是原子的**：`setIdentityAccountStatus` 在一个事务里写下状态并**撤销该账号
  的全部会话**。它复用 `IdentityStore` 已经确立的原子边界（`revokeIdentitySessions`
  与账号写同锁），不绕过它们。
- **停用后不能登录**：`POST /auth/login` 对已停用账号答 `403 ACCOUNT_DEACTIVATED`，
  而不是 `401`——凭据是对的，账号是被关掉的，两者必须可区分。
- **停用后不能发消息**：消息写入路径检查发送者的账号状态；已停用账号发消息被拒绝
  （`403 ACCOUNT_DEACTIVATED`）。这条检查是**写路径上的**，不是 UI 上的。
- **停用后不能被加进会话**：把已停用账号加为参与者被拒绝。
- **记录保留**：停用不删除任何消息、会话或参与者行。对方仍然看得见此前的往来。
- **恢复需要再次证明密码**：`POST /auth/reactivate` 用邮箱与密码恢复账号并签发新
  会话。停用撤销了全部会话，所以"手里有一个会话"不足以恢复账号——否则一个被盗的
  会话就能把账号永久保活。

### §8 限流、幂等与错误映射

- **所有新写接口都有用户级 bucket**：`POST /blocks`、`DELETE /blocks/:userId`、
  `PUT /message-preferences`、`POST /conversations/:id/messages/:messageId/revoke`、
  `POST /me/deactivation`、`POST /auth/reactivate` 各自在写限流表里有一份策略，
  既有账户 bucket 也有 IP bucket。**没有只靠 IP 的新写接口**。
- **幂等键仍以 sender 为作用域**。消息请求指纹扩展为
  `{ conversationId, senderId, body, replyToMessageId, quotedMessageId }`；当两个
  引用都为空时指纹保持旧形状，因此升级前写下的消息仍能被同键同请求重放。
- **领域错误必须进中央映射**：新增 `MESSAGE_BLOCKED`（403）、
  `MESSAGE_REVOKE_WINDOW_CLOSED`（409）、`MESSAGE_REVOKED`（409）、
  `MESSAGE_REFERENCE_NOT_FOUND`（404）、`ACCOUNT_DEACTIVATED`（403）。没有进映射的
  领域错误会退化成不泄露细节的通用 `500`，所以这是硬门禁而不是风格问题。
- **不可访问的资源统一 `404`**：不属于你的会话、被你删除的会话、别人的消息、
  撤回窗口外的目标，都不因为"状态码不同"而泄露存在性。

### §9 实时通知仍然只是加速层

`message.created` / `message.revoked` 事件进入 outbox，通知投递在**投递时**选择
接收者（[ADR 0009](0009-message-notification-recipient-timing.md)），并且必须跳过
被屏蔽或被偏好抑制的接收者。数据库里的 `messages` 与 `message_deliveries` 始终是
最终一致的来源：删掉实时层，收件箱仍会从数据库里读出正确结果。

## 后果

- **删除不再是破坏动作**。`DELETE /conversations/:id` 现在只改一个参与者的视图状态，
  对方的一切原样保留；新消息会让会话回来。此前"创建者才能删、删了就没了"的语义
  被替换掉，相应地，既有 REST 合同测试里"非创建者删除得到 404"的断言必须改写：
  现在任何成员删除自己这一侧都得到 `200 { deleted: true }`。
- **屏蔽有了服务端落点**。§2 的五条规则分布在写路径、读路径、通知路径和参与者
  变更路径上，因此"屏蔽"不再是一个只能靠前端隐藏入口实现的假象。
- **偏好与投递成为可复查的事实**。`message_deliveries` 的每一行都记录了"这一条对
  这一位收件人意味着什么"，包括"被抑制"这一结论。
- **未读判定没有被推翻**。会话 sequence 与 read sequence 仍然是未读的唯一依据，
  索引形态不变；逐条 `read_at` 是它的伴生记录，不是它的替代品。
- **撤回会改写正文**。`[withdrawn]` 墓碑满足两个 provider 里 `messages.body` 的
  `CHECK (length(body) > 0)`（SQLite 不能删除 CHECK 约束，所以"清空正文"这条路在
  SQLite 上走不通），而 API 读出的是空正文加 `revokedAt`。
- **账号停用让 `auth_accounts` 多了两个字段**，并且改变了登录路径的失败形态。
  `provider-migration-row-applier.ts` 的列 allowlist 必须同步这两个字段，否则
  跨 provider 的迁移会丢掉它们。
- **本 ADR 不改动** [ADR 0009](0009-message-notification-recipient-timing.md)（接收者
  仍按投递时的活跃成员选择，发送者始终排除）、[ADR 0011](0011-persistent-api-write-rate-limits.md)
  （写限流仍是账户 bucket 先扣、IP bucket 后扣）、[ADR 0038](0038-notification-integrity.md)
  （lease fencing、at-least-once、retry/dead-letter 不变）与
  [ADR 0069](0069-notification-delivery-topology.md)（通知拓扑与就绪门槛不变）。
