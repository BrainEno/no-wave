# 账户邮件：供应商选择

Status: active

Related: [ADR 0015](../architecture/decisions/0015-transactional-mail-over-a-generic-smtp-relay.md), [ADR 0059](../architecture/decisions/0059-identity-mail-through-a-private-outbox.md), [ADR 0073](../architecture/decisions/0073-pluggable-transactional-mail-providers.md), [账户邮件：加密 outbox，默认关闭](mail-setup.md)

账户邮件有四种出口。三家 HTTP 供应商都有不需要付款方式的免费层；通用 SMTP
提交中继保留为本仓库从 ADR 0015 起的默认出口。

选哪一种是**部署的决定**，由 `MAIL_PROVIDER` 决定。业务逻辑里不出现任何供应商
的名字，改换供应商是一次环境变量变更，不是一次改代码。

## 四种出口

| `MAIL_PROVIDER` | 免费额度（各家当前公开条款） | 需要什么 |
| --- | --- | --- |
| `smtp`（默认） | 取决于你自己的中继 | 一个中继账号、一套域名、一条 SPF/DKIM 记录 |
| `sendgrid` | 每天 100 封 | 一个 API key + 一个经过验证的发件人 |
| `resend` | 每月 3000 封，每天 100 封 | 一个 API key + 一个经过验证的域名 |
| `brevo` | 每天 300 封 | 一个 API key + 一个经过验证的发件人 |

三种 HTTP 供应商的免费层都**不需要信用卡**。额度用尽之后它们会拒绝或限流，
这时部署会看到 `identity_mail_failed` 与死信，而不是"已发送"。

身份层的限流（每地址每小时 5 次、每对端每小时 20 次）让本仓库的量远低于上述
任一日上限。ADR 0015 当年选 Brevo 是因为它的 300/天 比 Resend 的 100/天 宽松；
现在三家都在，选择变成了部署的事。

**额度是当前的公开条款，不是承诺。** 它们可能变化；部署前请自己核对供应商的
价格页，本仓库不替供应商担保。

## 配置

```dotenv
MAIL_ENABLED=true
MAIL_PROVIDER=sendgrid
MAIL_SENDGRID_API_KEY=<你的 key>
MAIL_FROM=no-reply@your-domain.example
MAIL_FROM_NAME=No Wave
AUTH_IDENTITY_BASE_URL=https://your-public-site.example
AUTH_IDENTITY_MAIL_ENCRYPTION_KEY=<dedicated-secret-of-at-least-32-bytes>
```

同样的 `MAIL_ENABLED`、`MAIL_PROVIDER`、key 和发件人配置必须在 **API**、
**Web**（只读开关）以及 **worker / 一次性 drain**（真正投递）上对齐。

`MAIL_FROM` 三家都要：它是发件人地址，供应商必须能验证它，而验证发件人需要
域名的 DNS 记录。这一步三家都一样，是**发件人身份**的问题而不是**协议**的
问题。

`MAIL_PROVIDER_ENDPOINT` 覆盖请求发往的地址。多数部署不需要设它——每家的默认
端点就是对的。它存在的理由有两个真实的场景：SendGrid 的 **EU 区域**
（`https://api.eu.sendgrid.com/v3/mail/send`，把流量留在账号开通的区域里），
以及供应商前面还有一层自己的网关。这个值必须是一个绝对的 `https://` URL；
只有**回环地址**允许用 `http://`，那是本地中继（和 SMTP 路径上
`MAIL_SMTP_SECURITY=none` 是同一条理由：流量不出这台机器，没有 wire 可偷听）。
带凭据、带查询串、带片段的值一律被拒绝。

`MAIL_PROVIDER_TIMEOUT_MS` 给单次 provider 请求一个上限（最大 60000 毫秒）。
不是一个整数的值会被忽略而不是被传下去——一个拼错的超时值不应该变成一次
没有上限的等待。

key 只从环境变量读。它出现在 HTTP 请求的 `Authorization`（Brevo 可以用
`api-key`）头里，不出现在 URL、请求体、错误消息、日志或数据库里。
`MAIL_SENDGRID_API_KEY` 必须是 `SG.` 开头的形状，`MAIL_RESEND_API_KEY` 必须是
`re_` 开头——形状不对在这里就被认出来，而不是变成供应商的一个 401。

**没有配置完整的供应商不会发信。** `MAIL_PROVIDER=sendgrid` 而没有 key 时，
capability 报告 `MAIL_PROVIDER_INCOMPLETE`，界面显示"邮件发送尚未配置完成"，
而不是显示"请查收邮箱"然后什么都没有。

而且 API 会**拒绝**这次请求，而不只是让界面知道：`POST /api/v1/auth/forgot-password`
和 `POST /api/v1/me/email-verification` 回答 `409 MAIL_PROVIDER_NOT_READY`，
不会签发 token，也不会把事件写进 outbox。这和 `409 MAIL_DISABLED`（开关是关的）
是**两个不同的答案**，因为给访客的建议不同：前者是"运维还没配好，稍后再试"，
后者是"这个站点不发信"。但两者的共同点是——请求不能看起来被接受了，而那封信
永远不会到。

## 换一个供应商

1. 在新供应商处建账号，验证发件人（这一步需要 DNS 记录）。
2. 把 key 放进部署的密钥存储，**不要**提交进 Git，也不要写进 `.env.example`。
3. 设 `MAIL_PROVIDER` 与对应 key 变量，重启 API 与 worker/drain。
4. 用一个受控地址走一遍：[发送并验证](mail-setup.md#start-and-verify) 里的步骤。

已经排队的 identity-mail 事件在换供应商之后仍由新供应商发送——事件里存的是
加密后的链接，不是某个供应商的凭据。**但 key 轮换期间不要轮换
`AUTH_IDENTITY_MAIL_ENCRYPTION_KEY`**：那是另一把钥匙，它管的是链接而不是信。

## 每家的坑

**SendGrid。** `from` 对象需要地址**和**名字；名字给 `""` 和完全不给是两回事，
后者会被拒。它的请求体里 `personalisations` 和收件人列表必须一致，所以本仓库
的 provider 从收件人**构造** personalisation，而不是两个都接受。

**Resend。** 收件人在请求体的 `to` 里，不在 personalisation 里。发件人是一个
字符串，可以写成 `Name <address>`。免费层每天 100 封是四家里最紧的日上限。

**Brevo。** 它的字段名和另外两家都不一样：`sender`、`to`、`text.content`，
发件人的名字是单独的一个字段而不是地址的一部分。它的 key 可以用 `api-key`
头或 `Bearer` 呈现；`MAIL_BREVO_KEY_STYLE` 决定用哪一种，默认 `api-key`。

**SMTP。** 见 [ADR 0015](../architecture/decisions/0015-transactional-mail-over-a-generic-smtp-relay.md)。
它是默认出口，也是在没有免费额度可用的部署里唯一的选择。

## 失败是怎么分类的

三家共用同一套语义（`apps/api/src/infrastructure/mail/mail-http.ts`）：

| 供应商的回答 | 本仓库的判断 | 值得再试吗 |
| --- | --- | --- |
| 2xx | 已接受 | — |
| 401 / 403 | 凭据被拒 | **否**——重试只会推迟运维发现配置错了 |
| 400 / 4xx | 请求被拒 | **否** |
| 413 | 信太大 | 否 |
| 429 | 被限流 | **是** |
| 5xx | 供应商故障 | **是** |
| 连不上 | 不可达 | **是** |
| 超时 | **不确定** | 作为失败处理，绝不当作成功 |

超时的处理值得单独说一句：一封超时之后状态未知的信如果当成成功，就会永远
丢掉一封；当成失败重试，则可能发出两封。这里的选择是——**失败，并且不在这
一次调用里重试**，让 outbox 的持久重试策略接手，并且记住"至少一次"这条性质
（[ADR 0059](../architecture/decisions/0059-identity-mail-through-a-private-outbox.md)）。

失败日志只带用途和一个有界的错误码（`MAIL_PROVIDER_RATE_LIMITED`、
`MAIL_PROVIDER_UNAUTHORIZED`、`MAIL_PROVIDER_SERVER_ERROR` 等），**不带**收件人
地址、不带链接、不带凭据、不带供应商的原始错误体（除非它短且不含地址）。

## 排障：访客说"没收到信"

| 现象 | 大概率的原因 | 去哪里看 |
| --- | --- | --- |
| 页面显示"邮件发送尚未配置完成" | provider 的 key 或 `MAIL_FROM` 没配 | `GET /api/v1/mail` 的 `reason` |
| 页面显示"本站未启用邮件功能" | `MAIL_ENABLED` 没有打开 | `GET /api/v1/mail` 的 `enabled` |
| 请求直接被拒（`409`） | 同上，但这是 API 的拒绝而不是界面的判断 | API 的响应体里的 `error.code` |
| 界面正常，但信没到 | provider 拒了或限流了 | worker 的 `identity_mail_failed` 与 outbox 的死信 |
| 信到了但进了垃圾箱 | SPF/DKIM/DMARC 没配，或发件人没在供应商处验证 | 供应商后台的投递记录 |

`GET /api/v1/mail` 是公开的，不需要会话。运维可以用它确认部署自己认为的答案，
而访客看到的是同一个答案。

## 部署边界

本仓库没有创建任何供应商账号，没有凭据进入仓库，也没有向任何真实供应商发送
过一封信。三家供应商的实现由单元测试和本地 HTTP 替身验证，**不是**由真实
投递验证的。第一次真实的发送是部署步骤：核对供应商条款、验证发件人、配置
DNS，然后用一个受控地址走一遍流程。

不要仅凭单元测试就把"真实投递已完成"记为完成。
