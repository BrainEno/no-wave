# ADR 0067: Cloudflare 容器形态先备好、不启用

- Status: Proposed — 形状、护栏与操作手册已备好且默认关闭；**数据库边界（API 容器直连 Neon）尚未取得明确批准**，本 ADR 在那之前不构成「已决定启用」
- Implementation: Partial
- Date: 2026-12-11
- 关联：[ADR 0029](0029-one-deployment-path.md)、[ADR 0066](0066-one-production-image-contract-for-both-runtimes.md)、[ADR 0012](0012-portable-web-framework-migration.md)、[hosting qualification](../../roadmap/hosting-qualification.md)

## 上下文

三条已经确定的事实把这一轮的问题框住了。

**第一，仓库只有一条部署路径，而且不带任何平台清单。** ADR 0029 删掉了
`vercel.json`，理由写得很直接：那份文件描述的是**没有人跑过的架构**，它看起来
权威、可被机器读取，于是一个读者会照着它规划；它却又不是配置，因为 CI 从不读它。
同一条 ADR 留下了复位的条件：「A host is a place to run that image, not a
configuration in this repository. Reintroducing a platform manifest is allowed, but
only together with a deployment that proves the manifest works.」

**第二，容器契约已经收紧到两个运行时完全对称。** ADR 0066 把 Node 趟和 Bun 趟
并成同一份计划，并在上下文里点出了接下来的形态：「接下来要部署的形态是**容器
平台**（Cloudflare Containers 一类的可缩放到零的宿主）。这类宿主的两个收费点恰好
就是本契约里两条『CI 便利』性质的检查：**冷启动**和**干净停止**。」

**第三，零成本主线已经选好，而且 Cloudflare 不在其中。**
[hosting qualification](../../roadmap/hosting-qualification.md) 逐项核过 Render
（Web）、Neon Postgres（数据库）、Neon Object Storage（媒体）与 Brevo（事务邮件）
的**已公布条款**，结论是「无需信用卡、$0 硬停」。Cloudflare Containers 在同一张
表上不在场，原因不是没查：Cloudflare 自己的[定价页](https://developers.cloudflare.com/containers/platform/pricing/)
把 Free 档的内存、CPU、磁盘全部写作 **N/A**，容器的计费包含在**每月 $5 的
Workers Paid 计划**里。换句话说，Cloudflare 容器形态**在结构上就不可能**是这条
项目的零成本路径——它需要一张卡。

于是形状本身是清楚的：**API/Web 两个容器 + 一层薄 Worker + Neon**。不清楚的是
**数据库那一段**，因为形状里写的是 Hyperdrive→Neon。

## 证据：Hyperdrive 到不了容器里

Hyperdrive 是 **Worker 的 binding**。容器不是 Worker，它拿不到 binding，只能自己
开 TCP 连接去连数据库。这件事不是推测：

- [cloudflare/containers#97](https://github.com/cloudflare/containers/issues/97)
  「Hyperdrive doesn't work inside Cloudflare Containers」（2025-09-24 开）。
  报告者把 `env.HYPERDRIVE.connectionString` 通过环境变量传进容器，容器连不上。
- Cloudflare 团队的 emily-shen 在同一 issue 里回复：**「hyperdrive from inside a
  container isn't supported currently - it's on the roadmap though, but we don't
  have an ETA yet」**。
- 2026-01-08，issue 里仍然有人复现同样的失败：容器解析不了生成的
  `*.hyperdrive.local` 名字（`[Errno -2] Name or service not known`）。
- 同一 issue 里，别人给出的绕行办法正是本文采用的那一条：**「Connect the API
  container directly to Neon, bypassing Hyperdrive」**。

到 2026-12 为止，Hyperdrive 的 changelog 与 Containers 的 changelog 都没有出现
「容器内可用 Hyperdrive」这一条。所以形状里的 Hyperdrive 一段，按**今天**的平台
事实是不成立的。

## 决策

### 一、形态：两个被服务的角色 + 一个被调度的角色 + 一层薄 Worker

| 角色 | 镜像 | 容器内端口 | 探针 | 出网 | 生命周期 |
| --- | --- | --- | --- | --- | --- |
| `api` | `apps/api/Dockerfile` | 4000 | `/ready` | 是（Neon） | 被服务 |
| `web` | `apps/web-rr/Dockerfile` | 3100 | `/healthz` | 否 | 被服务 |
| `notification-worker` | `apps/api/Dockerfile` | 4001 | `/ready` | 是（Neon） | 被调度（一次性 drain） |

三个角色都跑**仓库已经构建、CI 已经证明**的那两个镜像。角色端口、探针路径和环境
变量名**不是抄进文档的**，而是由
[`scripts/cloudflare-deployment-shape.ts`](../../../scripts/cloudflare-deployment-shape.ts)
里的形状与仓库自己的源文件逐项对照得出。

**只有 API 容器需要出网。** Web 容器够不到公网：它通过 Cloudflare 的 outbound
intercept 调用**自己的 Worker**，由 Worker 再转给 API 容器。访客地址的来源因此
仍然是 Worker 看到的那一跳，Web 层与 API 层之间不需要新增信任。

### 二、数据库：容器直连 Neon 的 pooled 端点

`DATABASE_URL` 在这个仓库里**本来就**是 Neon 的 pooled URL（见
[Neon deployment](../../operations/neon-deployment.md)）。容器自己开 TLS 连上去，
和它在任何其它宿主上的行为完全一样：**不改一行应用代码，不加一个新变量。**

**这一条是待批准的边界。** 「API 容器自己开一条到 Neon 的连接」是一次关于
**数据库边界**的决定：它决定了数据面流量不再经过平台侧的那一层。本 ADR 写下
的是形状与证据，**批准权不在文档里**。在得到明确批准之前，这一条按**提案**
处理——形状仍然是「已备好、未启用」，仓库里也不会出现平台清单，费用仍然是 $0。

Hyperdrive 因此**不在这条路径上**。它仍然是 Worker 侧的能力；薄 Worker 不做
数据库工作，所以形状里**不声明 Hyperdrive binding**——声明一个用不到的 binding，
只会让下一个读配置的人以为数据库走的是它。

本仓库用到的 advisory lock 全部是**事务级**的（`pg_advisory_xact_lock`：迁移、
精选书架、Notion 导入任务、Notion 作业），而 pooled 端点在事务期间把一条事务钉在
同一条服务器连接上，所以事务级锁在 pooled 后面仍然成立。会碎的是**会话级**锁
（`pg_advisory_lock`），仓库里没有。

### 三、路由：**一个前缀**，不是一张清单

薄 Worker 只把 **`/api/v1`** 给 API 容器，其余一律给 Web 容器。

这条规则不是省事，是**必须**如此：

- API 自己也答 `/api/media/:id`（`MEDIA_APPLICATION_PATH` 别名，给直接访问 API
  源的客户端用）；
- **Web 层同样答 `/api/media/:id`**——那是浏览器真正请求的路径，Web 层用共享的
  `@no-wave/web-http` 适配器带上缓存与 ETag 规则；
- 单源部署下，访客要拿到的仍是 Web 层那一份答案（带缓存头）。若把 `/api/media/*`
  划给 API 容器，同一个路径会换一副响应头——那是一处没人会主动去查的差异。

同一个道理把 `/metrics` 留在公网之外：它不在版本化前缀下，于是落到 Web 层，而
Web 层不提供它。

### 四、不提交平台清单

仓库**不**包含 `wrangler.toml` / `wrangler.jsonc` / `cloudflare.config.ts`。形状
以**可检查的计划**的形式存在，检查器逐项对照仓库自己的源文件，并且**检查仓库里
没有平台清单**。

这不是谨慎过头，是 ADR 0029 的原话：一份描述没人跑过的架构的清单，正是那一轮
删掉的东西。Cloudflare 形态现在有了账号、有了域名、有了跑通过的部署之后，清单才
能被写进来——那时它有证据。

### 五、Cloudflare 形态**未启用**

零成本主线（Render + Neon + Brevo）**保持主线**。这一轮没有账号、没有 DNS、没有
部署、没有 Hyperdrive 配置、没有产生任何费用。Cloudflare 形态处于「**已备好、
未启用**」：形状、护栏与操作手册在仓库里，平台侧什么都没有。

## 后果

- **Cloudflare 形态永远不能成为零成本路径。** 容器计费包含在 $5/月的 Workers Paid
  里，Free 档没有容器额度。这条路径一旦启用，项目的「无卡、$0 硬停」承诺就**由
  平台承担者决定**，不再由本仓库的零成本主线承担。
- **形状会随仓库一起变。** 端口、探针、前缀、环境变量名任何一处漂移，
  `scripts/cloudflare-deployment-shape.test.ts` 就红；这不是文档，是 CI 里的一个
  断言。
- **未验证的部分说清楚**：没有容器被启动过，没有冷启动被测量过（容器契约测的是
  进程自己的冷启动，不是 Cloudflare 拉起实例的时间），没有 Worker 与容器之间的
  往返被测过，没有 Neon 的 pooled 端点被这个形态连过一次。
- **运维上的已知缺口**：API 的 `/metrics` 不在公网路径上（要经
  `wrangler containers ssh` 或私网取）；迁移仍是**独立的发布步骤**（不在容器启动时
  自动跑），在一个按请求拉起的容器平台上，这意味着一次显式的 `exec` 或一条 CI 步骤。

## 证据

- [`scripts/cloudflare-deployment-shape.ts`](../../../scripts/cloudflare-deployment-shape.ts)：
  形状、路由规则、14 项对照检查、平台清单扫描。
- [`scripts/cloudflare-deployment-shape.test.ts`](../../../scripts/cloudflare-deployment-shape.test.ts)：
  对着**真实仓库**跑一遍（CI 里的护栏），外加每一项检查的**反向对照**。
- [Cloudflare Containers 定价](https://developers.cloudflare.com/containers/platform/pricing/)：
  Free 档 N/A，$5/月 Workers Paid 包含额度。
- [cloudflare/containers#97](https://github.com/cloudflare/containers/issues/97)：
  Hyperdrive 进不了容器，含团队回复与 2026-01 的复现。
- [Cloudflare Containers 文档](https://developers.cloudflare.com/containers/)：
  Durable Object 承载容器、`setInactivityTimeout`、outbound intercept 连接 Worker。
- [Cloudflare Hyperdrive 文档](https://developers.cloudflare.com/hyperdrive/)：
  Hyperdrive 是 Worker binding；Postgres.js 受支持但只在 Worker 内。
