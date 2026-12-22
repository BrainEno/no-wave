# ADR 0073: 可插拔的事务邮件提供商

- Status: Accepted
- Date: 2026-12-22
- Implementation: Done — `apps/api/src/application/mail-provider.ts` 的 provider 契约、`apps/api/src/application/mail-provider-mailer.ts` 的 port 适配、`apps/api/src/application/mail-switch.ts` 的开关、`apps/api/src/infrastructure/mail/` 下的共享 HTTP 语义与 SendGrid / Resend / Brevo 三个 provider 及解析器、`apps/api/src/transport/rest/routes/mail.ts` 的 `GET /api/v1/mail`、`packages/web-http/src/mail.ts` 的 BFF 转发、`packages/web-ui/src/lib/mail-capability.ts` 与 `mail-capability-copy.ts` 的界面判断与文案、以及三个恢复页与账户页按 capability 呈现均已按本 ADR 实现；provider 的线路与失败语义由 `apps/api/src/infrastructure/mail/mail-providers.test.ts` 把门，provider 的选择与 capability 由 `apps/api/src/infrastructure/mail/mail-provider-resolver.test.ts` 把门，port 适配由 `apps/api/src/application/mail-provider-mailer.test.ts` 把门，经由真实 outbox 的投递由 `apps/api/src/persistence/provider-identity-mail.test.ts` 把门，REST 端点由 `apps/api/src/server-mail-capability.test.ts` 把门，界面判断由 `packages/web-ui/src/lib/mail-capability.test.ts` 把门，BFF 契约由 `packages/web-http/test/mail.test.ts` 把门。
- Scope: account mail transport; extends [ADR 0015](0015-transactional-mail-over-a-generic-smtp-relay.md) and [ADR 0059](0059-identity-mail-through-a-private-outbox.md)

## Context

ADR 0015 选择了通用的 SMTP 提交中继作为事务邮件的唯一出口。它的理由当时
是充分的：任何事务邮件服务都���能说 SMTP，所以换供应商只是一个环境变量，
而不是一次改代码；而且不需要引入任何新依赖。

但那条结论里有一处前提在本轮不再成立。ADR 0015 的第 1 条说"没有供应商名字
出现在业务逻辑里"，这在**只有一个出口**时成立；当部署需要为"小站点、零成本、
不要信用卡"这一档���务单独选型时，它就成了障碍：

- **SendGrid** 的免费额度是每天 100 封，**Resend** 是每月 3000 封（每天 100），
  **Brevo** 是每天 300 封。三家都有不需要付款方式的免费层，但它们的接入方式是
  各自不同的 HTTP API，需要各自的 API key。
- 通用 SMTP 中继并不是"免费"的替代品：它仍然要求一个中继账号、一套域名和
  一条 SPF/DKIM 记录。对一个只想让"忘记密码"能跑起来的部署来说，这是三步
  设置，而不是一次粘贴 key。
- 更要命的是**失败的样子**。现在的模型里 `MAIL_ENABLED=true` 加一份不完整
  的中继配置，API 依然会返回 `202`，页面依然会显示"已发出，请查收邮箱"，
  而那封信永远不会到。本轮实测确认了这条路径：请求被接受、事件被持久化，
  但没有可用的投递路径。

ADR 0015 自己也承认了这个状态：`MAIL_RELAY_NOT_CONFIGURED` 会在 worker 里
失败、被 outbox 重试、最终死信。**它不是一个静默失败，但它对访客是静默的。**

## Decision

**1. 在 port 之后加一层可插拔的 provider，provider 讲 HTTP，SMTP 保留为其中一种。**

契约是 `apps/api/src/application/mail-provider.ts` 里的 `MailProvider`：
一个 `send(letter)` 方法，letter 已经组装完毕（收件人、发件人、主题、正文）。
provider 只知道"怎么把这封信发出去"，不知道"为什么发"——密码重置、邮箱验证
和停用回执对它是同一件事。这条边界让任何供应商的名字都不出现在业务逻辑里，
和 ADR 0015 的初衷一致，只是把"通用中继"换成了"可插拔出口"。

实现的 provider：`smtp`（沿用 ADR 0015 的自有客户端）、`sendgrid`、`resend`、
`brevo`。新增的三个都是**无依赖**的（和 S3 客户端、字体生成器同样的取舍），
每个大约一百行，只做自己那一份请求的拼装。

**2. 契约是"信"，不是"线路格式"。**

三家供应商的请求体互不相同（SendGrid 用 personalisations，Resend 把收件人放在
`to` 里，Brevo 用 `sender`/`text.content`），但它们在**失败**上必须一致：

- 被接受的信就是被接受了，没有"半接受"。
- 限流（429）和服务端故障（5xx）值得再试一次。
- 被拒绝的凭据（401/403）和被拒绝的请求（4xx）不值得：重试只会推迟运维发现
  配置错了。
- 超时是**不确定**的，而不确定的信不能发两次，所以它是失败而不是成功。

这套语义集中在 `apps/api/src/infrastructure/mail/mail-http.ts`，三个 provider
共用。这样"限流要重试、key 错了不要重试"这条规则不会在三个文件里各写一遍
然后慢慢分叉。

**3. 一封信里的地址和链接不会出现在任何错误里。**

收件人是一个信箱，把信箱写进日志意味着日志存储本身变成了一份邮件列表。
provider 的错误体只有在**短**且**不含**地址或链接时才会被保留，否则换成一句
固定的话。投递观测（`identity_mail_failed`）只带用途和一个有界的错误码。

**4. `MAIL_PROVIDER` 是唯一的开关，它读的是环境变量，访客不能选。**

`MAIL_PROVIDER` 取 `smtp`（默认，保持既有部署不变）、`sendgrid`、`resend` 或
`brevo`。名字会 trim 并忽略大小写——这是运维的配置值，不是访客的输入，没有
理由让供应商名字的拼写变成陷阱。一个**不认识**的名字被拒绝，而不是被猜测：
`mailgun` 不是本仓库的 provider，报配置错误比报"投递成功但其实没发"好。

每个 provider 的 key 有自己的变量名（`MAIL_SENDGRID_API_KEY` 等），这样一个
部署可以同时持有两把 key 而仍然说得清哪一把在用。

`MAIL_PROVIDER_ENDPOINT` 覆盖请求发往的地址。多数部署不需要设它——每家的默认
端点就是对的；它存在的理由是 SendGrid 的 **EU 区域**
（`https://api.eu.sendgrid.com/v3/mail/send`，把流量留在账号开通的区域里）和
供应商前面还有一层网关的情况。这个值必须是一个绝对的 `https://` URL，只有
**回环地址**允许用 `http://`（本地中继，理由和 SMTP 路径上
`MAIL_SMTP_SECURITY=none` 相同：流量不出这台机器）。

**5. key 从不进入请求、日志、数据库或错误。**

key 只从环境变量读，出现在 HTTP 请求的 `Authorization`（或 `api-key`）头里，
不进入 URL、不进入请求体、不进入错误消息。key 的**形状**在本地就被检查
（`SG.` 前缀、`re_` 前缀），一个从别处粘贴来的值在这里就被认出来，而不是
变成供应商的一个 401。

**6. 部署的能力（capability）是一个可以公开的事实。**

新增 `GET /api/v1/mail`，回答 `{ enabled, provider, ready, reason }`：

- `enabled`——运维是否打开了邮件开关；
- `provider`——选了哪一种出口（名字不是凭据）；
- `ready`——**现在**真的能发信吗；
- `reason`——不能的话为什么：`MAIL_DISABLED`、`MAIL_PROVIDER_UNSET`、
  `MAIL_PROVIDER_INCOMPLETE`。

这个端点是公开的，因为它回答的是**部署**的事实而不是某个人的事实，而找回
密码页和登录页都需要在访客还没有账号时就知道答案。它不含 key、主机、账号
或地址。

**7. 部署没有可用的出口时，API 拒绝，而不是接受。**

`MAIL_ENABLED=true` 但 provider 没配好时，API 对"请求发一封信"的端点回答
`409 MAIL_PROVIDER_NOT_READY`，而不是 `202`。这是一个**新的**答案，和
`409 MAIL_DISABLED`（开关是关的）分开：两者的建议不同——前者是"运维还没配好"，
后者是"这个站点就不发信"。但共同点是：**请求看起来被接受了、而信却永远不会
到**，这件事不能发生。

这条改动补上了 ADR 0015 留下的那个洞。旧的行为是：请求被接受、token 被签发、
事件被持久化，然后 worker 失败、重试、死信。**对系统不是静默失败，对访客是
静默的**——页面会说"请查收邮箱"，而那个邮箱里不会有东西。

**8. 界面只承诺能兑现的事。**

Web 层（`/forgot-password`、`/reset-password`、`/verify-email`、`/account`）
现在读的是 capability 而不是 `MAIL_ENABLED` 布尔值。三种状态各有各的话：
"本站未启用邮件"、"邮件发送尚未配置"、"邮件发送尚未配置完成"。最后两种是
**部署的问题不是访客的问题**，页面必须说清楚——而不是显示"请查收邮箱"，
然后什么都没有。

`packages/web-ui/src/lib/mail-capability.ts` 是这套判断的唯一来源，
`packages/web-http/src/mail.ts` 是 BFF 的转发层。API 不可达或答案不可解析时，
两者的回答都是"发不了"，而不是"大概能发"。

界面对 API 的两种拒绝也各有一句话：`MAIL_DISABLED` 和 `MAIL_PROVIDER_NOT_READY`
不能共用一句，因为它们对访客的建议不同。

## Consequences and remaining gates

- **旧的部署继续工作。** 没有 `MAIL_PROVIDER` 就是 SMTP，ADR 0015 的配置一个字
  都不用改。既有测试证明这一点。
- **免费额度够用，而且被限流器保护着。** 身份层的限流（每地址每小时 5 次、
  每对端每小时 20 次）让这个站点的量远低于任何一家的日上限。ADR 0015 选
  Brevo 是因为它的 300/天 比 Resend 的 100/天 宽松；这一层把三家都接上了，
  选择变成了部署的事。
- **一次投递仍然是至少一次（at-least-once）。** 供应商接受了信、数据库还没确认
  时的崩溃仍然会产生第二封信。这条性质来自 ADR 0059 的 outbox，没有被本轮
  改变；HTTP provider 没有引入新的重复窗口，也没有减少它。
- **可重试性现在是可知的。** provider 的失败带着 `retryable`：限流和 5xx 是
  true，凭据被拒和请求被拒是 false。outbox 的持久重试策略继续按它自己的
  预算处理事件，provider 的分类决定了"再试一次有没有意义"。
- **真实投递仍未被观察。** 和 ADR 0015 一样：没有创建供应商账号，没有凭据进入
  仓库，第一个真实的发送仍然是部署步骤而不是代码步骤。本轮的实现是**被
  单元测试和本地 HTTP 替身**验证的，不是被真实供应商验证的。
- **域名和发件人身份仍然是部署的义务。** SPF、DKIM、DMARC 和经过验证的
  发件人地址是配置，不是代码；没有它们，信会进垃圾箱。
- **免费层不是永久承诺。** 三家的免费额度都是它们当前的公开条款；额度用尽
  之后 provider 会返回 429 或 4xx，此时部署会看到 `identity_mail_failed` 和
  死信，而不是"已发送"。

## Operations

配置项在 [配置清单](../../operations/configuration-inventory.md) 与
[`.env.example`](../../../.env.example) 里；三个供应商的免费额度、开通步骤和
各自的坑在 [账户邮件：供应商选择](../../operations/mail-providers.md) 里；
开关、加密密钥和 worker 约定仍然在
[账户邮件：加密 outbox，默认关闭](../../operations/mail-setup.md) 里。
