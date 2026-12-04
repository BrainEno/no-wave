# ADR 0059: 身份邮件通过加密 outbox 异步投递

- Status: Accepted
- Implementation: Done — SQLite/PostgreSQL, Node 24 and worker/drain process acceptance completed locally; production relay qualification remains external
- Date: 2026-12-03
- Issue: #443
- 关联：[ADR 0014](0014-password-recovery-and-email-verification.md)（密码找回与邮箱验证）、[ADR 0015](0015-transactional-mail-over-a-generic-smtp-relay.md)（SMTP relay）、[ADR 0038](0038-notification-integrity.md)（outbox lease 与有限重试）、[ADR 0040](0040-notification-service-operations.md)（常驻 worker 与 one-shot drain）

## 背景

密码找回和邮箱验证都依赖一个 bearer link。旧路径在 API request 内调用 SMTP：
一个慢 relay 会拖住 HTTP；已注册与未知邮箱走不同工作量，SMTP 延迟进一步放大
账户枚举时差。把 bearer token 或完整链接移入普通 outbox payload 也不可接受：
数据库 outbox 和 provider-migration journal 都是持久数据，会扩大一旦泄露时的影响面。

系统已有事务性 outbox、两个身份数据库适配器、常驻通知 worker 与有界 one-shot
 drain。需要让身份邮件复用这套投递边界，同时保留「未知邮箱与已知邮箱响应相同」
和 token 失效/替换的语义。

## 决定

1. **HTTP 只签发并持久化意图，不调用 SMTP。** `MAIL_ENABLED` 关闭时，请求仍在任何
   限流扣桶和 token 签发之前返回现有 `409 MAIL_DISABLED`。启用时，找回与验证 route
   在 token 与 outbox event 的同一数据库事务提交后回答 `202`；没有匹配账户时不签发
   token、不写 event，但状态码与响应体仍和已知邮箱一致。SMTP 延迟不属于 HTTP deadline。

2. **持久 payload 不含 bearer token、收件地址或明文 link。** outbox event 的固定 payload
   只有 `purpose`、SHA-256 `tokenHash` 与 AES-256-GCM `encryptedLink`；`event_key` 由用途
   和 digest 构成。`auth_identity_tokens` 只保存 digest。链接使用独立随机 nonce 和绑定
   purpose/digest 的 AAD 加密。SQLite 与 PostgreSQL 都在 token 签发事务内插入 event，
   并通过同一事务记录 provider-migration journal；journal 看到的也是 ciphertext，而非
   bearer link。

3. **API 与投递进程共用服务器端加密密钥。** 首选 `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY`
   （至少 32 字节）。未配置时，从 `AUTH_JWT_SECRET` 经 HMAC-SHA-256 域分离派生独立
   AES key，以兼容现有 secret 管理。不得把此值放入客户端、outbox、journal 或日志。
   API 和 worker/drain 必须使用相同密钥；有积压 event 时不得直接轮换。先排空身份邮件
   outbox，再轮换；无法解密的事件会按常规重试并最终进入 dead letter。

4. **worker 在发送前重新验证 token 当前状态。** 只向仍存在、未消费、未过期、仍属于
   当前邮箱的 token 发信；邮箱验证 token 还要求账户尚未验证。过期、消费、替换、地址
   变更或已完成验证的旧 event 被安全地 `skipped` 并确认，不会发出过期 link。解密发生在
   投递进程内存中，随后才交给既有 `IdentityMailer`/SMTP port。

5. **两个入口使用同一个 dispatcher。** 常驻 `notification-worker` 与
   `drain:notifications` one-shot process 都通过 `createOutboxDelivery` 路由身份邮件和
   message notifications。outbox 仍是 at-least-once：relay 接受后、数据库确认前进程崩溃，
   可能再次投递；邮件消费者无法向通用 SMTP 保证 exactly-once。

6. **投递监控归 worker 所有。** `api_identity_mail_deliveries_total{purpose,outcome}`
   与 `api_identity_mail_delivery_duration_ms` 由 worker `/metrics` exporter 暴露；失败告警
   在 worker 的有效计数窗口计算，API 不再声称 SMTP 已失败或成功。worker/drain 日志只含
   可用 event id、purpose、耗时、受限错误 code/errorName；不得记录收件地址、链接、token、
   outbox payload 或原始异常文本。

7. **持续保护时差和隐私。** 真实 API + 本地慢速假 SMTP 集成测试在 SQLite 与 PostgreSQL
   共享同一测试契约，重复采样已注册/未知邮箱响应，并断言请求在 relay acknowledgement
   之前完成、两者状态/响应体相同、两组中位数差小于 50ms。测试同时在 active migration
   capture 下检查 outbox、journal 与 worker observations 不含 bearer token 或明文链接，并
   覆盖 token 替换及过期。

## 后果与运维边界

- 客户端继续收到 `202 {"data":{"ok":true}}`，不获知地址是否注册；真实 SMTP 慢或失败不再
  拖住此响应。若 worker 未运行，event 保留在数据库 outbox，直到 worker/drain 再次处理。
- `MAIL_ENABLED` 仍默认关闭。运维必须在 API、Web（决定 UI 开关）和通知 worker/drain
  配置一致；worker/drain 另需 relay 配置与相同加密 key。关闭 mail 时 worker 将已排队的
  身份 event 标为 skipped，不会在之后重新启用时自动复活；重新开启前应评估积压。
- 当 `MAIL_ENABLED` 已开启但 `MAIL_SMTP_HOST` 或 `MAIL_FROM` 未配置时，delivery 报告
  `MAIL_RELAY_NOT_CONFIGURED`，事件进入有限重试/死信，而不是将不发送邮件的 log-only
  fallback 当作成功确认。显式注入的 `createLogMailer` 仅供测试或本地诊断，不被生产
  resolver 选择。
- 单次 SMTP connect retry 与 outbox 持久重试有各自预算。重复发送可能发生；不得把 SMTP
  acknowledgement 解读为最终到达收件箱，也不得通过日志暴露 link 解决投递问题。
- dedicated key 与 JWT secret 轮换会影响未投递 event。对不可解密或已死信事件的处理是
  运维排查后重新发起新的 recovery/verification 请求，而不是把密钥、link 或 token 加入日志。
- 真实 relay 账户、DNS/SPF/DKIM/DMARC、外部监控网络与部署均在本 ADR 之外；不代表生产
  投递已经验证。

## 实施与验收证据

- 应用：`identity.ts`、`identity-mail-contract.ts`、`identity-mail-link.ts`、两个身份 store、
  `identity-mail-delivery.ts` 与 `outbox-delivery.ts`。
- 进程与观测：`notification-worker.ts`、`notification-drain.ts`、`outbox-metrics.ts`、
  worker monitor exposition/alerts。
- 自动化：`identity.integration.test.ts`、`identity-mail-delivery.test.ts`、
  `identity-mail-link.test.ts`、`identity.test.ts`、`outbox-metrics.test.ts`、
  `monitor-exposition.test.ts`、`operational-alerts.test.ts`。
- 本地验收在 Node `v24.12.0` 与原生 PostgreSQL `17.12` 下完成：API integration group 809/809
  通过（含 SQLite/PostgreSQL provider、慢 SMTP HTTP 时差测试及 worker/drain 子进程契约），
  且 identity/mail helper suites 全部通过。该结果仅说明仓库内实现已验证；未配置或测试
  真实生产 relay，也不代表任何部署已经完成。
