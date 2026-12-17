# ADR 0069: 通知投递拓扑、失败语义与部署门槛

- Status: Accepted
- Implementation: Partial — 拓扑、失败语义与部署门槛已写定；证明就绪耦合的永久回归测试已在两个 provider 上跑通（CI 级）。**门槛 G1–G7 一条都还没有证据**：本次没有创建任何云端资源、账号、DNS 或凭据，因此托管资格与真实部署等级都还没有达到。
- Date: 2026-12-16
- 关联：[ADR 0009](0009-message-notification-recipient-timing.md)、[ADR 0029](0029-one-deployment-path.md)、[ADR 0038](0038-notification-integrity.md)、[ADR 0040](0040-notification-service-operations.md)、[ADR 0068](0068-public-directory-read-governance.md)

## 上下文

被服务的 API **只入队**。`persistMessage` 在同一个事务里写下消息和 `message.created`
事件，然后回答；SMTP 在请求路径上从不出现。消费这个事件的是另一个进程：
`SERVICE_ROLE=notification-worker` 的长驻 worker，或被某个东西调起的
一次性 drain（`pnpm --filter @no-wave/api drain:notifications`）。

问题出在 API 的就绪判定上。[ADR 0040](0040-notification-service-operations.md) §4
规定：`/ready` 同时要求 JWT 配置有效、持久化健康、积压采样可用，并且**最老 pending 事件
的年龄不超过 `API_OUTBOX_MAX_PENDING_AGE_MS`（生产默认 120 秒）**。超龄时
`/ready` 回答 `503`、`status=not_ready`、`notifications.status=backlogged`，
而 `/health` 仍然是 200——进程活着，服务没有就绪。

这条耦合一直是被当作契约写下来的，但**它和托管候选的调度节奏是冲突的**，
冲突此前没有被写下来：

| 候选 | 节奏与失败语义 | 与 120 秒门槛的关系 |
| --- | --- | --- |
| 长驻 worker | 默认 poll 1000 ms，空闲预算 `max(1000, poll×3)` | 事件年龄远低于门槛 |
| GitHub Actions 定时任务 | 最短 5 分钟；只在默认分支运行；高负载时可能延迟或丢弃 | **粗于门槛 2.5 倍以上** |
| cron-job.org | 最快每分钟；请求超时 30 秒；连续失败超过 25 次可能自动停用；不保证准时 | 最好情况下勉强够，失败即停用 |
| Cloudflare Cron | 最细一分钟；Free 每次 10 ms CPU | 受 CPU 预算限制，且 Containers 无 Free plan |
| Render 免费 Web service | 空闲 15 分钟休眠；健康检查连续失败 15 秒停止路由、60 秒后重启 | `/ready` 变 503 即触发停路由与重启 |
| Zeabur Free | 空闲自动休眠；免费 containerized service 必须转为 serverless 或升级 Developer（$5/月） | 免费档不能承担常驻 worker |

也就是说：**把 `/ready` 当作平台健康检查、同时用低频调度器跑 drain，等于让部署大部分
时间处于 503**。Render 会在 15 秒后停止路由、60 秒后重启实例。这不是"投递延迟"，
这是平台把实例当作坏掉的东西。

这个耦合不是推测，而是可复现的。永久回归测试
`apps/api/src/infrastructure/notification-drain-readiness.integration.test.ts`
用真实 SQLite、真实 REST 与真实 `runOutboxDrain` 证明了三件事：

1. 被服务的 `POST /api/v1/conversations/:id/messages` **只入队**：outbox 出现一条事件，
   `notifications` 表仍然是空的；
2. 事件没有被 drain 时，`/ready` 回答 503、`notifications.status=backlogged`，
   同期 `/health` 仍然 200；
3. 真实 drain 投递该事件后，`/ready` 恢复 200，`pendingEvents` 归零，接收人有收件箱行、
   发送者没有。

测试用的门槛是设置允许的**最小值 1000 ms**，并且测试在同一个文件里断言**生产默认是
120000 ms**——两者的差别写在代码里，而不是靠读者记忆。测试还刻意**老化事件**而不是
`sleep`：就绪规则的输入是事件年龄，老化它等于说"drain 已经 5 秒没跑"，测试结果因此
不依赖这台机器有多快。

一次性 drain 与长驻 worker **不是等价物**，而且差异有三层：
一次调起只覆盖调用期间的一件事；调用之间的空档没有消费者；调起本身会失败
（凭据、网络、30 秒超时、平台停用）。低频调度器的理想 cadence 不能替代长驻 worker
的能力。

常驻 worker 也不是免费的。实测（本地、Node v22.22.3、SQLite、冷进程）：
API 从进程启动到 `/ready` 回答 200 是 796–799 ms，空闲 RSS 141–143 MiB；
worker 从启动到就绪 648 ms，RSS 136 MiB。这是第三个进程、第三次冷启动、
又一份内存。

## 决策

1. **生产通知拓扑是长驻 notification worker**，也就是
   [ADR 0029](0029-one-deployment-path.md) 已经确立的三个进程面：API、notification
   worker、Web。理由只有一个：它是唯一能把积压年龄压在 120 秒门槛之下的拓扑。
   门槛是**服务 SLO**，不是调度偏好；用"理想 cadence"去满足一个 SLO 是不成立的。
2. **一次性 drain 保留为降级路径，而它改变的是健康检查，不是代码。**
   无法维持常驻进程的主机**不得**把平台健康检查指向 `/ready`；它指向 `/health`
   （存活探针，200，与积压无关），积压从"路由条件"变成"告警条件"：
   `notification_backlog` 规则（ADR 0040 §5 的 monitor rule）对 API 的 `/metrics` 生效。
   这是生产中运行一次性 drain 的**唯一**受支持方式。
3. **严格失败语义（`/ready` 仍是平台健康检查）只在能说出节奏时才允许。**
   drain 的节奏必须**严格小于** `API_OUTBOX_MAX_PENDING_AGE_MS` 并写出余量，
   调度器本身必须合格。GitHub Actions 定时任务（最短 5 分钟、可能延迟或丢弃）与
   cron-job.org（30 秒请求超时、连续失败 25 次后可能停用、不保证准时）**不合格**；
   说不出节奏的调度器同样不合格。实践上这条会塌回决策 1：能给出可靠节奏的宿主，
   通常也能维持一个进程。
4. **失败语义写死，不随拓扑漂移：**
   - 请求路径**永不**投递；被服务请求的答案不依赖 SMTP；
   - 投递失败**不改变**已被服务请求的状态码；
   - 卡住的积压，在拓扑 1 与 3 下是 `not_ready`（503），在拓扑 2 下是
     `notification_backlog` 告警**触发**。两者**不可互换**：拓扑 2 只有在该规则
     **真的有告警**时才允许，因为它否则把一次投递失败变成沉默；
   - dead letter 单独报告，不计入 pending（ADR 0040 §4）。
5. **部署门槛。** 下面每一条都有证据之前，部署**不得**被称为"已通过托管资格"：
   - **G1** 存在一个投递过程且可被观察：worker 自己的 `/ready`，或调度器的运行历史；
   - **G2** 平台健康检查指向与拓扑匹配的端点（拓扑 1、3 用 `/ready`，拓扑 2 用 `/health`）；
   - **G3** 若使用 drain，其节奏已写明并严格小于门槛，余量也写明；
   - **G4** `notification_backlog` 规则对 API `/metrics` 的告警已生效；
   - **G5** 在**该主机上**跑过真实端到端：一条被服务的消息在门槛内产生接收人的收件箱行，
     且这一点是从主机外部观察到的；
   - **G6** SMTP 路径单独取证：relay 会话只证明可达，不证明真实账户邮件已投递；
   - **G7** 浏览器写路径在**该部署自己的 TLS 终止方式**下验证过（同源判定要比较浏览器
     实际使用的协议，见 `docs/roadmap/hosting-qualification.md` 的审计记录）。
6. **证据分级。** 任何部署声明都必须报出自己的等级，不许混称：
   *local* / *CI* / *published terms* / *hosted qualification* / *真实部署证据*。
   通知这一项今天达到的最高等级是 **CI**（上述回归测试）与
   *published terms*（各平台公开条款）；**没有**任何托管资格或真实部署证据，
   因为本次没有创建任何云端资源、账号、DNS 或凭据。
7. **不改动 [ADR 0009](0009-message-notification-recipient-timing.md)**：收件人仍按投递时
   当前活跃成员选择、发送者始终排除、conversation 锁语义不变。
   **不改动 [ADR 0038](0038-notification-integrity.md)**：lease fencing、at-least-once、
   retry/dead-letter 与终态保留策略不变。生产积压门槛仍是 120 秒；1000 ms 是测试门槛，
   不是生产观测。

## 后果

- **冲突从"部署时才会发现"变成"写在纸上的约束"。** 此前
  `docs/roadmap/hosting-qualification.md` 把通知与调度器笼统记为 PASS，
  读起来像是"外部调度器就够了"。现在写明的是：外部调度器够用，**但它要求把健康检查
  换成 `/health`**，并且要求一条活着的积压告警。两者都不是 PASS 的同义词。
- **一次性 drain 不再是长驻 worker 的替身。** 它是一条降级路径，有自己的健康检查契约
  与自己的门槛清单；混用两者会得到一个既不就绪、也没有告警的部署。
- **零成本宿主仍然能跑这个产品**，但只能以拓扑 2 运行，并且**不能**声称拓扑 1 的保证。
  这一条会写进托管资格文档，而不是留给读者推断。
- **常驻 worker 是有代价的**，而且代价已经被测量：约 136 MiB RSS 与约 0.65 s 冷启动，
  外加一次数据库连接池。这是选择拓扑 1 的价格，不是意外。
- **门槛就是"已通过托管资格"的定义。** G1–G7 全部有证据之前，一次部署没有被资格验收，
  无论供应商的定价页写了什么。
- **SMTP 探针的证据边界被写进门槛 G6。** 仓库里每周的 SMTP 会话探针只证明 relay
  可达；它不证明真实账户邮件、drain 按时运行或部署健康。这条探针**不是** G5 的替代品。
