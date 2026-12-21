# no-wave 全面技术审计与 Node.js → Bun 迁移可行性评估（2026-12-04）

Status: active

> 本报告是一次**只读**审计。除本文件与 `docs/README.md` 的一行索引外，没有修改任何业务代码、配置、锁文件、数据库或 CI，没有提交 commit，没有创建 issue/PR，没有部署。
> 所有结论都标注了证据：文件路径与行号、实际执行的命令与退出码、实测数值。无法验证的内容在第 J.6 节明确列出。
> 作者与被审计项目无利害关系；本报告不对 Bun 作预设评价，也不因项目已用 Node.js 而倾向保留。

> **后续（同一分支，2026-12-04）。** 本报告提出的三个 P1 已在同一分支内实施：`§D.2.1` 的无 body 判定、`§A` 的 `DELETE` 契约漂移，以及 ADR 0026 的审核链（默认关闭、无 UI；ADR 0026 仍标为 `Partial`，`§9` 的 owner / 法律 / 隐私 / 运维门禁仍然开放）。正文保持审计当时的只读观察，不随后续实施改写；实施细节见同一 PR 的各个 commit 与 `docs/operations/moderation-review.md`。

> **Bun 迁移的后续（同一分支，2026-12-04）。** 用户随后指示开始迁移到 Bun，于是按 [ADR 0060](../architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md) 分阶段实施。实施过程中**实测推翻了本报告的两条结论**，正文因此保持原样，修正记录在此：
>
> 1. **`§F.5`「Bun 安装依赖：可行，但 `patchedDependencies` 语义缺失」与 `§F.4` 的对应行不成立。** Bun 1.4.5 在仓库带着 `pnpm-lock.yaml` 时会迁移该锁文件，三个 pnpm patch（`playwright`、`prettier`、`vite`）**全部被应用**，补丁后的 `prettier` 可运行、`vite` 可构建。真正的限制是另一件事：Bun **不能独立解析**这个仓库的依赖——没有 `pnpm-lock.yaml` 时，pnpm 的 `overrides: picomatch: workspace:@no-wave/glob-match@*` 会让 `bun install` 失败。因此结论改为：**pnpm 保留锁文件发布权**，Bun 消费它。
> 2. **`§F.2.1`/`§F.2.3`「Bun 跑测试不可行」不成立。** 报告当时用的是 `bun --test`（错误的形式），正确的形式是 `bun test`。在 Bun 1.4.5 上，`packages/web-http` 的 **564/564** 与 Node 完全一致，`apps/api` 的 `api-unit` 组为 **899/899**。Bun 与 Node 的**默认值**不同（进程隔离模型、5 秒默认超时），试点用 `--isolate` 与提高超时来对齐，**没有削弱任何断言**。
>
> 另有一条实测发现值得记下：**Node 会校验命令行中任何位置的 `--env-file`**（包括脚本路径之后），因此启动器自身的选项不能叫 `--env-file`，否则缺失文件会在启动器有机会跳过它之前就让 Node 以退出码 9 结束。启动器因此使用 `--nw-env-file`。
>
> 3. **`§F.6`「API 需要在 Bun 下重做一遍」的估计过于悲观。** ADR 0060 的 T4 阶段实测：
>    `pnpm runtime:parity` 起两个**真的** API 进程（Node 与 Bun），打同一串 12 条请求
>    （成功路径 + 401 + 404 + 405 + 被拒的 body），比对状态码、响应体、关键响应头与
>    结构化日志的事件名与次数——**两个运行时逐条一致，零差异**。SQLite 与 PostgreSQL
>    两条路径都是零差异。API 的 TypeScript 源码**一行都没有为 Bun 改过**。
>
> 一条方法论上的记录，与 Bun 无关但同样重要：写这个比对工具时，第一版把**所有**
> 数字都换成了占位符，于是「`{"value":1}` 对 `{"value":2}`」这种货真价实的行为差异
> 被抹掉了；而第一版的负向对照（人为制造一个差异）因为改的是**两个进程共用的同一份
> 源码**，所以两边一起变、工具报「零差异」——一个只会说「没差异」的检查，在它自己
> 坏了的时候也是绿的。两个错误都被抓到了，代价是各自的反向对照各做一遍。
>
> 4. **`§F.7`「Bun 下跑测试要改很多代码」的估计过高。** 扩展到**整个 root 组**
>    （425 个文件、3785 个用例）后实测：**3309 通过、0 失败**。第一次跑是 10 个
>    失败，逐个查清之后分成两类：
>    - **9 个**是用 `process.execPath` 起子进程、而 `process.execPath` 在 Bun 下是
>      Bun。那些测试断言的是 **Node 自己的行为**（`node --test` 的发现规则、
>      `node --watch` 的崩溃处理、`preflight` 的版本要求、`pnpm dev` 的三角色链）。
>      它们现在通过 `scripts/lib/node-binary.ts` 显式地要 Node，找不到 Node 时
>      大声失败而不是静默跳过。
>    - **1 个**是 Bun 自己的缺陷：**Bun 1.4.5 的 `String.raw` 会把非 ASCII 字符
>      转义成字面的 `\uXXXX` 文本**（普通模板不受影响）。上游
>      [oven-sh/bun#8745](https://github.com/oven-sh/bun/issues/8745) 已关闭，但修复
>      只进了 `1.4.6-canary`，**还没进稳定版**（1.4.5 是当前最新稳定版）。本仓库的
>      生产代码暴露面为**零**，只有一处测试夹具受影响，已改成把反斜杠直接写出来，
>      字符串与 Node 下逐字节相同，断言没动。
>
>    **没有一条断言被削弱。** 两个运行时的跳过用例数在**两个运行时都在 `PATH`
>    上**时**逐条一致**（都是 476 个）；只有在 Node 下跑、Bun 没装时才会差 3 个——
>    差的那 3 个是启动器的双运行时集成测试（Node 的运行跳过 Bun 那一半，
>    Bun 的运行有 Node 可用，于是两半都跑）。已逐条比对清楚，没有别的差异。

---

## A. Executive Summary

**项目状态。** no-wave 不是原型。它是一个 **24 万行 TypeScript、456 个测试文件、59 份 ADR、62 个 OpenAPI 路径**的成熟 pnpm monorepo：一个 Node 原生 HTTP 的 REST API（模块化单体）、一个 React Router 8 Framework Mode 的 BFF Web 应用、两个共享包（`web-http` 框架无关 HTTP 语义、`web-ui` 共享 UI）。**Next.js 已于 2026-11-01 按 ADR 0017 整体删除**——任务书里「Web 曾经采用 Next.js」的表述对当前 main 已不成立，仓库中 `next` 依赖为 0。

**工程成熟度。** 按真实可用度评估：**7.5 / 10（B+，接近可发布但有一个未关闭的硬门禁）**。

- 在 Node 24.23.0 上，我实测：`pnpm test` **3690 个用例、3219 通过、0 失败、471 跳过（8 分 0 秒）**；`typecheck` / `build` / `lint` / `audit` / `knip:deps` 全部退出码 0。
- 身份、会话、刷新、Cookie、CSRF、outbox 通知、持久化适配器契约、迁移、容器镜像、CI 门禁均有实装与测试，不是占位。
- 缺口集中在：**审核/举报/申诉（ADR 0026 已接受、实现为 0）**、实时推送、外部推送、分析，以及若干契约与限流缺陷。

**最大风险（按实际影响排序）。**

1. **P1 — `ADR 0026` 审核链未实现**，但公开运营依赖它（`#415`）。这是产品发布门禁，不是代码缺陷。
2. **P1 — 契约漂移**：`DELETE` 返回裸布尔而非 `DeletionReceipt`（`#439`，我已在代码中复核）。
3. **P1 — 无请求体判定依赖头是否存在**，任何在无 body 请求上加 `content-length: 0` 的合法代理/客户端都会被判 400。我用 curl 在**纯 Node** 服务上复现了这条路径（见 §D.2.1），说明它不是 Bun 问题，是既有缺陷。
4. **P2 — 分层渗漏**：`packages/web-ui`（UI 包）直接导入服务端上游传输（`lib/api-content.ts:1`）。

**是否需要专项治理。** 需要，但**范围很窄**：不是架构重建，而是①关闭发布门禁；②修 3 个契约/边界缺陷；③把 `docs/audit/` 里 33 个可执行行数守卫迁出文档目录。项目已有 ADR/Status/CI 门禁/依赖更新策略，**不需要**引入新的流程框架。

**是否值得迁移 Bun。** **不值得全面迁移。** 我的结论是 **D（保留 Node.js，现阶段不迁移）**，并附一条**观察线索**：Bun 在冷启动（2.2×）与内存（−34%）上的优势对本项目「零成本、可休眠托管」的约束有真实价值，但被 5 个已证实的不兼容项抵消。

**最终推荐方案。** 保留 Node.js 24 + pnpm；**先修 P1 缺陷**；把 Bun 列入 6 个月后的复评清单，复评门槛是 5 个具体上游问题全部修复（见 §G.3）。迁移推荐评分 **20 / 100**（工具链单独迁移 35 / 100）。

---

## B. Architecture Report

### B.1 真实结构（`git ls-files` 实测）

| 区域 | 文件 | 行数 | 职责 |
| --- | ---: | ---: | --- |
| `apps/api` | 459 | 84,613 | REST API，模块化单体，Node 原生 `http`，**无框架** |
| `apps/web-rr` | 196 | 28,679 | Web 应用（BFF），React Router 8.5.3 Framework Mode |
| `packages/web-ui` | 434 | 131,988 | 共享组件 / 样式 / 客户端 lib |
| `packages/web-http` | 103 | 16,013 | 框架无关的 BFF 语义（Cookie、同源、刷新协调、上游超时） |
| `packages/glob-match` | 4 | 608 | 构建工具 glob 适配器（替换 picomatch） |
| `packages/eslint-typescript` | — | — | 仅供 lint 的 TS 编译器 API |
| `scripts` | 102 | 26,075 | 工程脚本与门禁 |
| `e2e` | 82 | 24,253 | Playwright（62 个 spec，340 个 `test()`） |
| `docs` | 184 | 84,948 | 含 59 份 ADR |

### B.2 运行时边界与数据流

```
浏览器
  │  同源 fetch（无 token in JS）
  ▼
apps/web-rr  ── React Router loader/action（SSR）──────────┐
  │                                                       │
  │  packages/web-http：isSameOriginMutation / Cookie 契约 │
  │            / refresh 单飞协调 / 上游超时              │
  │                                                       ▼
  └──── Bearer(nw_access) ────► apps/api（:4000）
                                  transport/rest → application → domain
                                        │
                        ┌───────────────┴──────────────┐
                        ▼                              ▼
                node:sqlite（默认）              S3 兼容对象存储
                或 PostgreSQL（postgres 4.1.1）   (MEDIA_S3_*)
                        │
                        └── outbox_events ──► 独立进程 worker（:4001）
                                              SERVICE_ROLE=notification-worker
```

**关键契约（均有 ADR 与测试）：**

- API 是领域规则 / 授权 / 身份的唯一权威（`AGENTS.md`「Architecture boundaries」）。
- 访问/刷新 token 只存在于 `HttpOnly` Cookie；`nw_session` 是唯一的非 HttpOnly 标记，且不携带凭据（ADR 0025，`packages/web-http/src/cookies.ts:20-70`）。
- 先持久化业务事实，再尽力投递（outbox，`apps/api/src/persistence/outbox-worker.ts`）。
- Web 的 PostgreSQL 刷新账本是与 API 持久化**分离**的运维例外（ADR 0025）。

### B.3 依赖方向核查（我自写 SCC 脚本，仓库外运行）

| 源树 | 文件 | 全部 import 的环 | **运行期 import 的环** |
| --- | ---: | ---: | ---: |
| `apps/api/src` | 387 | 1 | **0** |
| `packages/web-http/src` | 44 | 1 | **1** |
| `packages/web-ui/src` | 422 | 4 | **0** |
| `apps/web-rr/app` | 95 | 0 | **0** |
| `packages/glob-match/src` | 4 | 0 | **0** |

**唯一真实的运行期循环**（不是上次审查所称「全部为零」，此处更正）：

```
packages/web-http/src/upstream-errors.ts:1  import { UpstreamTimeoutError } from "./api.ts";
packages/web-http/src/api.ts:12             import { UpstreamCancelledError } from "./upstream-errors.ts";
```

这在 ESM 下能工作（类在调用时才求值），但它把「错误类型」和「API 代理」耦成一个环，是 `web-http` 里最该拆的一处（见 §8.6）。

**其余 4 处环全部由 `import type` 造成**，运行时不存在，属于可接受的类型层循环。

### B.4 已识别的结构性问题

| 类别 | 证据 | 判定 |
| --- | --- | --- |
| 文档目录承载可执行代码 | `docs/audit/` 有 33 个 `.ts`（`*-lines.ts`、`verify-*-lines.ts`）与数十个 JSON，**按 runbook 手工执行**，不进门禁 | **应当迁移并自动化**（AUD-04） |
| UI 包兼具服务端职责 | `packages/web-ui/src/lib/api-content.ts:1`、`sitemap-catalog.ts:1` 导入 `upstreamTransportFor` | **分层渗漏**（P2-1） |
| `web-http` 文件偏多 | `upstream-*` 约 12 个模块，各有测试与清晰边界 | 观察，非缺陷 |
| 历史命名残留 | HMAC 域分隔符 `bot-thk:`（`identity.ts:202` 等），`docs/development/names.md:22` 说明改动会改变已存摘要 | 正确决定 |
| 无死代码区 | `knip:deps` 退出 0；`--frozen-lockfile` 下无未声明依赖 | 良好 |

---

## C. Engineering Progress Report

评估标准：**能否在真实运行中完成用户可见的任务**，而不是「有没有文件」。

| 模块 | 状态 | 已完成 | 未完成 / 缺陷 | 生产可用 | 证据 |
| --- | --- | --- | --- | --- | --- |
| Web 前端 | 已实现且经过测试 | 22+ 条路由、SSR、SEO、sitemap/robots、硬 404、深色模式、减少动效、无障碍扫描 | 组件原语缺失（400 处裸 `<button>`）、无截图基线 | 是（视觉层为「概念阶段」自认） | `apps/web-rr/app/routes`（81 文件）；SSR 实测 200/18KB |
| 编辑器 | 已实现且经过测试 | Lexical 0.53、保存、草稿、发布、乐观并发 `expectedRevision`、本地恢复、三方合并、加密备份 | 跨刷新草稿恢复契约未定（`#418`） | 是（有一处产品缺口） | `components/authoring/*`；`docs/operations/writing-*.md` |
| 文章系统 | 已实现且经过测试 | 创建/修改/发布/软删/恢复/相关/浏览计数/排序/标签/分类 | `DELETE` 响应形状违约（`#439`） | 是 | `apps/api/src/transport/rest/routes/articles.ts`；`articles` 12 操作 |
| 作者系统 | 已实现且经过测试 | 目录、作品列表、关注图、笔名、角色 | 目录 GET 无限流（`#438`） | 是 | `routes/authors.ts`；`application/roles.test.ts` |
| 评论系统 | 已实现且经过测试 | 建/改/删、深度限制（ADR 0032）、分页（0034）、内容校验 | —— | 是 | `domain/comment-content.ts` + tests |
| 身份验证 | **已实现且经过测试（本项目最强的一块）** | 注册/登录/刷新/登出/找回/重置/邮箱验证、刷新轮换与重放撤销、设备列表、单飞刷新、`Secure` 随协议 | 找回密码耗时侧信道（`#443`，有开放 PR `#448`）；邮箱桶可定向锁死（`#440`） | 是（两处已登记缺陷） | `application/identity.ts:288-380`；`packages/web-http/src/refresh-coordinator.ts` |
| API | 已实现且经过测试 | 62 路径 / 79 操作 / 64 schema，OpenAPI 由代码生成并校验；统一错误映射、幂等、写限流、集合准入 | 契约检查只比路由+方法，不比响应体形状 | 是 | `docs/api/openapi.json`（实测）；`transport/rest/` |
| 数据库 | 已实现且经过测试 | 27 SQLite + 40 PostgreSQL 迁移；双适配器对称；**适配器行为契约测试**；在线 provider 迁移与回放 | `node:sqlite` 为 RC API（24.15+）；目录查询索引未逐一核实 | 是（Postgres 推荐） | `apps/api/src/persistence/`；`persistence-ports.contract.ts` |
| 媒体系统 | 已实现且经过测试 | S3 兼容存储、类型/大小校验、引用扫描、私有对象经授权 API 读取、删除开关默认关 | 无定时回收（ADR 0022，有意为之） | 是 | `infrastructure/media-storage.ts`；`application/media-assets.ts` |
| 通知系统 | 已实现且经过测试 | outbox 表 + 独立 worker + 租约 + 重试 + 死信 + 指标 + 就绪探针 | 实时推送/外部推送未实现 | 是（站内） | `persistence/outbox-*.ts`、`notification-worker.ts` |
| 后台任务 | 已实现且经过测试 | 通知 worker、Notion 导入作业（持久化 + 租约 + 配额 + drain）、维护任务、运维监控 | 定时调度依赖外部（ADR 0042 只读监控） | 是 | `application/notion-durable-jobs.ts`；`scripts/portable-stack.ts` |
| 部署 | 已实现且经过测试 | 两个镜像（非 root、健康检查、`node:24-slim`/`-alpine`）、compose（仅 Postgres）、单一部署路径（ADR 0029） | **从未真实部署**（ADR 0017 明确）；托管资格未验证（`#331`） | **未验证** | `apps/*/Dockerfile`；`docs/roadmap/hosting-qualification.md` |
| 测试 | 已实现且经过测试 | 3690 用例：单元/集成/契约/HTTP/SSR/E2E(62 spec)；测试自身有元测试 | 视觉回归缺失（`#361`）；本次无法跑 E2E/Postgres/容器 | 是 | §J.1 实测 |
| 文档 | 已实现 | 59 ADR + 184 文档 + Status 纪律由测试守门 | 审核链「Accepted but unshipped」，易被误读为已实现 | 是 | `scripts/doc-evidence.test.ts` |

**完成度估计：82%。** 依据不是行数，而是：所有**已声明**能力的正向路径都有可执行的验证，且失败路径（未授权、跨账户、并发、重放、超大请求、畸形输入）有专用断言；扣分全部来自**已声明但未实现**的部分（ADR 0026 审核链、实时/外部推送、分析）与**部署从未落地**。

---

## D. Code Quality & Security Audit

### D.1 类型与代码质量

| 指标 | 实测 | 评价 |
| --- | ---: | --- |
| `as any`（非测试） | 7 | 低 |
| `@ts-ignore` / `@ts-expect-error` | 25 | 需逐条看，量级可接受 |
| `eslint-disable` | **0** | 优秀 |
| 非空断言 `!`（`apps/api/src` 生产代码） | 81 | 偏高但集中在装配处 |
| 类型检查 | `tsc` 全绿（4 个包 + scripts + e2e） | 优秀 |
| 循环依赖（运行期） | 1（`web-http`） | 单点可修 |

**真正的设计问题（不是 lint 数字）：**

1. **`docs/audit/` 里 33 个 `.ts` 是可执行审计工具，却放在文档目录。** 我核对了它们的实际调用方式：**没有任何脚本或测试导入它们**，它们是**按 runbook 手工执行的一次性证据生成器**，例如 `docs/operations/writing-recovery.md:98-99` 要求运维者手工跑 `node docs/audit/writing-recovery-lines.ts`。而 `scripts/lib/test-discovery.ts:57-63` 的 `root` 组只扫 `scripts`、`packages/web-http/test`、`packages/web-ui/src`、`apps/api/src`，**`docs/` 不在扫描范围内**。
   → 结论修正：它们**不是**「被测试执行」（`docs/full-code-review.md:115` 的这一说法不准确），而是**被文档要求手工执行、但不在任何自动门禁内**。后果更严重：它们可以静默腐坏，而引用它们的 runbook 仍会让人误以为证据是最新的。
2. **无请求体判定用「头是否存在」**（下节）。
3. **`web-ui` 不是纯展示层**（见 B.4）。
4. **`web-http` 的 `upstream-errors ↔ api` 环**。

### D.2 安全审查

#### D.2.1 已证实的缺陷：无请求体判定过脆（P1）

```ts
// apps/api/src/transport/rest/routes/identity.ts:251
if (request.headers["content-length"] || request.headers["transfer-encoding"]) {
  sendBadInput(response, "This endpoint takes no request body.");
  return;
}
// 同样写法：apps/api/src/transport/rest/routes/media.ts:149
```

ADR 0058 要求「先认证、再读 body」，这个判断本身是对的；**错在把 `content-length: 0` 也算作「有 body」**，而 `0` 是假值字符串 `"0"`——所以判定结果其实是「头**存在**」而非「body 非空」。

我在**纯 Node 24.23.0** 服务上复现（不是 Bun 特有）：

```
$ curl -X DELETE -H "authorization: Bearer <token>" \
       http://127.0.0.1:4100/api/v1/me/sessions/not-a-device
404                                   # 正确

$ curl -X DELETE -H "authorization: Bearer <token>" -H "content-length: 0" \
       http://127.0.0.1:4100/api/v1/me/sessions/not-a-device
{"error":{"code":"BAD_USER_INPUT","message":"This endpoint takes no request body."}}
HTTP 400                              # 错误
```

**触发条件**：任何在无 body 请求上补 `content-length: 0` 的中间件（部分反向代理、API 网关、移动端 HTTP 栈，以及 **Bun 的 `fetch`**，见 §F.2）。
**影响**：端点语义错误（「结束某设备」在特定客户端下永久 400），并产生与 OpenAPI 不一致的响应。
**注意**：`http.ts:256` 与 `:494` 的**另一个**实现是正确的（`BigInt(declaredLength) > 0n`），说明修复方式在仓库中已存在，只是这两处没同步。

#### D.2.2 正面的安全设计（抽样核实，不是复述文档）

- **CSRF**：`policy.ts:79-100` 要求 `Origin` **存在**且**逐字节等于**推导出的 origin；缺失即拒绝；`safeRedirectPath` 拒绝 `//`、`\`、控制字符。
- **Cookie**：`cookies.ts:44-75`，`HttpOnly` 默认开，`SameSite=Lax` 固定，`Secure` 随 `x-forwarded-proto`。
- **不泄露 token**：登录响应只返回 `tokenType` + `accessExpiresAt`。
- **登录枚举**：未知账号执行假 scrypt（`security/passwords.ts`），并在建会话时**重新校验凭据**（`identity.ts:315`）。
- **日志脱敏**：`infrastructure/log-redaction.test.ts`。
- **依赖供应链**：`pnpm audit --audit-level high` → **No known vulnerabilities**（本次实测退出码 0）。

#### D.2.3 未解决的安全项

| 项 | 证据 | 等级 |
| --- | --- | --- |
| `isSecureRequest` 无条件信任 `x-forwarded-proto` | `cookies.ts:44-52`（与 API 侧 `TRUSTED_PROXY_HOPS` 模型不一致） | 低；攻击者只能影响自己请求 |
| 找回密码耗时侧信道 | `identity.ts:244, 360-367`；旧审查实测 301ms vs 0ms | 中（`#443`，PR `#448` 已开） |
| 邮箱限流桶先扣后验、无解锁 | `identity.ts:308` | 中（`#440`） |
| 目录/搜索 GET 无准入与限流 | `handler.ts:31` 的 `ARTICLE_COLLECTION_READS` 不含 users/authors/tags/categories | 中（`#438`） |
| 审核/举报/申诉未实现 | ADR 0026 `Implementation: Not started` | **高（发布门禁）** |

### D.3 数据库与持久化

- **迁移纪律**：显式 `pnpm db:migrate`；启动时若存在未决迁移 **拒绝启动**（`persistence-runtime.ts`），这是正确的失败关闭。
- **双适配器对称**：`sqlite-*-store.ts` / `postgres-*-store.ts` 成对出现，并由 `persistence-ports.contract.test.ts`、`*-contract-*.test.ts` 用同一套行为断言检验。SQLite 实测：27 个迁移全部应用，`sqlite3` 文件 520KB。
- **风险**：`node:sqlite` 在 Node 24.15+ 仅为 **Stability 1.2（Release Candidate）**，`persistence-runtime.ts` 自己在启动日志里如实警告并要求生产用 PostgreSQL。这是**诚实的取舍**，但也意味着「SQLite 作为默认」在大规模下不是长期稳态。
- **未核实**：目录查询（`instr(lower(...))`）的索引与执行计划、连接池上限、并发写入饱和点（本次未做 Postgres 压力测试，无 Docker）。

### D.4 测试体系（实际执行）

见 §J.1。补充判断：

- **不是虚假测试**：断言检查具体状态码、响应体形状、`cache-control`、Cookie 属性、日志是否泄漏；失败路径与并发路径有专门用例（`article-tombstone-concurrency`、`sqlite-*-race-worker` 用 `worker_threads` 真并发）。
- **测试自身有元测试**：`scripts/test-all.test.ts`、`lint-policy.test.ts`、`test-discovery.test.ts` 验证「每个测试文件都会被某个组执行」。
- **宽松处**：契约检查（`scripts/web-api-contract.ts`）只比路由与方法集合，不比**响应体形状**——这正是 `#439` 长期存在的原因。
- **一个真实的发现**：`docs/audit/` 里那 33 个 `-lines.ts` 守卫**既不由 `pnpm test` 执行，也不被任何脚本导入**——它们是按 runbook 手工执行的证据生成器（`docs/operations/writing-recovery.md:98-99`、`docs/architecture/authoring-catalogue.md:37`）。`scripts/lib/test-discovery.ts:57-63` 的 `root` 组不扫 `docs/`。因此它们**可以静默腐坏**，而 runbook 读起来仍像是最新证据。这比「放在文档目录」更值得处理。

### D.5 部署

- 两个镜像：`apps/api/Dockerfile`（`node:24-alpine`）、`apps/web-rr/Dockerfile`（`node:24-slim`，注释解释为何不能用 musl：esbuild 的 glibc 构建）。非 root、`HEALTHCHECK` 不依赖 curl、`CMD ["node", ...]`。
- **从未真实部署**（ADR 0017 原话：no Vercel deployment was ever run；ADR 0029 删掉了平台清单）。
- 本次**无法验证**：Docker 不存在于沙箱（`docker: command not found`），Playwright 浏览器未安装。

---

## E. Project Governance Assessment

**已有且有效（不是「建议建立」，而是「已在运行」）：**

| 治理能力 | 证据 |
| --- | --- |
| 架构决策记录 | 59 份 ADR + `decisions/README.md` 索引；编号唯一由测试守门 |
| 文档状态纪律 | `docs/README.md` 每条 `— Status:` 且与正文头一致，由 `scripts/doc-evidence.test.ts` 校验（链接、状态、重复登记） |
| 代码规范 | ESLint 10（含 jsx-a11y、react-hooks）+ stylelint + Prettier + 自定义检查（css-vars、inline-styles ≤15、inline-copy ≤2501） |
| Issue / PR 标准 | PR 标题与描述必须中文（`AGENTS.md`）；`AGENTS.md` 定义验收报告格式与「不得声称未运行的检查通过」 |
| CI 质量门禁 | `verify`（audit/test/lint/format/typecheck/knip/build/routes/publish）、`postgres-integration`、`local-dev-chain`（sqlite+postgres 矩阵）、E2E 4 分片、容器镜像、性能基线，并由 `required-checks` 用 `if: always()` 聚合，避免「跳过即通过」 |
| 依赖升级策略 | Dependabot 每周、分组、限 5 个 PR |
| 版本管理 | Node `>=24 <25`、`.nvmrc=24`、`packageManager: pnpm@10.20.0`、单锁文件 |
| 迁移纪律 | 启动拒绝未决迁移；迁移有回滚测试（`sqlite.test.ts`「a failed SQLite migration rolls back」） |
| 技术债清单 | `docs/roadmap/phase-gates.md`（62 项已勾 / 25 项未勾）、`docs/audit/unresolved-product-behavior.md`、13 个开放 issue |

**结论（回答 5 个必答问题）：**

1. **需要专项治理吗？** 需要，但**是一次小范围收官**，不是重构。
2. **治理哪里？** ① ADR 0026 发布门禁；② 3 个边界/契约缺陷（`#439`、bodyless 判定、`#438`）；③ `docs/audit/` 可执行守卫的归属；④ 契约检查升级到响应体形状。
3. **必须立即处理？** ADR 0026 的**决策**（实现或正式豁免）——因为「已接受但零实现」正在污染文档可信度；`#439`（客户端会因契约生成器出错）。
4. **可随功能逐步处理？** `#443`、`#440`、`#438`、UI 原语（`#351/#416/#361`）、`#441`。
5. **没必要做的治理？** 引入微服务、引入 GraphQL（ADR 0006 已否决）、引入新的测试框架、为 UI 重建设计系统、给每个包加独立的 `AGENTS.md` 层级。**这个项目的主要风险不是「流程不足」，而是「文档承诺快于实现」。**

---

## F. Node.js vs Bun Technical Assessment

**环境（全部实测，同一台机器）**：Linux x86_64，2 vCPU，3.8 GiB RAM。Node **v24.23.0**（npm 安装），pnpm **10.20.0**，Bun **1.4.5**（2026-11-19 发布，从 npm `@oven/bun-linux-x64` 取得）。沙箱默认 Node 为 v22.22.3，**未用于任何结论**。

### F.1 运行时兼容性矩阵（逐项实测）

| 能力 | 结果 | 证据 |
| --- | --- | --- |
| `node:http` 服务端 | ✅ 完全 | API 与 Web 生产服务均原样启动 |
| `node:sqlite`（`DatabaseSync`） | ✅ 通过 | 建表/插入/查询/关闭后语句 finalized，与 Node 行为一致 |
| `node:worker_threads` | ✅ 通过 | 消息往返正确 |
| `node:child_process` | ✅ | 仓库 45 处使用，测试在 Bun 下多数通过 |
| `node:crypto`（scrypt/HMAC/ed25519/`timingSafeEqual`） | ✅ 逐字节一致 | HMAC 摘要前 12 位相同 |
| `node:fs/promises`、`node:stream/promises`、`node:zlib` | ✅ | gzip 输出一致（4920 vs 4922 字节，压缩参数差异不影响解压） |
| `process.loadEnvFile()` | ✅ | 正确读取 |
| **`--env-file-if-exists=`（CLI 旗标）** | ❌ **不加载**（并把文件当程序跑，见 F.2.4 的 2026-12-08 更正） | 见 F.2.4 |
| **`NODE_OPTIONS=--use-system-ca`** | ❌ **静默忽略** | 见 F.2.5 |
| `sharp` 0.35.5（原生插件） | ✅ | 版本矩阵 29 项完全一致，输出 70 字节相同 |
| `@aws-sdk/client-s3` 3.1178.0 | ✅ 可加载 | 未做真实 S3 往返（无 MinIO） |
| `postgres` 4.1.1 | ✅ 可加载 | 连接失败行为与 Node 一致（ECONNREFUSED） |
| `pinyin-pro` | ✅ | 两者相同的导入形态问题（默认导出），非 Bun 缺陷 |
| React Router 8 + Vite 8 生产构建 | ✅ | `bun run --bun build` 成功产出 2,876KB 服务端包 |
| React SSR + 静态资源 + 健康检查 | ✅ | 首页 200 / 18,094 字节 / 中文 `<title>` / `/robots.txt` `/sitemap.xml` `/healthz` 全 200 |
| **`bun --test`** | ❌ 无法运行 `node:test` 文件 | 见 F.2.3 |
| `bun test`（自带 runner） | ⚠️ 能跑但 **46 个用例失败** | 见 F.2.1 / F.2.2 |
| `bun install` 读 pnpm 锁文件 | ⚠️ 可用（需全 workspace manifest），但不实现 pnpm 的 `patchedDependencies` 语义 | 仓库有 3 个 patch，其中 `vite@8.3.6` 是**构建关键路径** |

### F.2 五个已证实的不兼容项（这是本次评估的核心）

#### F.2.1 Bun 的 `fetch` 给无 body 请求自动加 `content-length: 0`

```
CLIENT=bun  → 服务端收到 {"method":"DELETE","headers":{...,"content-length":"0"}}
CLIENT=node → 服务端收到 {"method":"DELETE","headers":{...}}     # 无 content-length
```

配合 D.2.1 的判定，**直接导致** `apps/api/src/server-accounts.test.ts` 2 个用例失败（Node 23/23 通过，Bun 21/23）：

```
AssertionError: Expected values to be strictly equal:  400 !== 404
  at apps/api/src/server-accounts.test.ts:681
```

`apps/api/src/server-media.test.ts` 8 个用例同因（Node 10/10 通过）。

#### F.2.2 服务端「先拒绝、不读 body」时 Bun 客户端抛 ECONNRESET

ADR 0058 的设计是**故意不消费请求体**就返回 4xx。Bun 的 `fetch` 在这种情况下拿到的是重置而非响应：

```
TypeError: ECONNRESET: The socket connection was closed unexpectedly.
  path: "http://127.0.0.1:45245/api/auth/login"
  at async post (apps/web-rr/test/support/web-behavior-harness.ts:66:26)
(fail) a non-JSON body is rejected with 415
```

同样文件在 Node 下 24/24 通过。这不仅是测试问题：**任何用 Bun 写的 BFF 客户端访问这个 API 都会踩到**。

> **结论（2026-12-06，T7）：已关闭，见 [ADR 0062](../architecture/decisions/0062-runtime-migration-phase-7-connection-lifecycle-and-web-tier-parity.md) 与 §J.4d。**
>
> 根因**不在 Bun 的客户端**，而在**服务端在说谎**：被拒绝的写入没有读请求体，
> 那些字节仍在 socket 里，于是连接不能复用；但响应照旧声明 `Connection:
> keep-alive`，随后 socket 被关掉。Node 的客户端能扛住这种死连接，Bun 的不能
> ——它把死连接放回池里，下一条请求于是 `ECONNRESET`。
>
> 修复是**让声明与行为一致**：请求体未被读完时，响应带 `Connection: close`。
> 这条纪律在 Node 与 Bun 下是同一段代码（两个运行时的 `readableDidRead` /
> `readableEnded` 语义逐条相同），且只作用于「拒绝且没读 body」的路径——真正读了
> body 的写入仍然复用连接。
>
> **2026-12-08 复测补充**：客户端这一侧的差异**在 Bun 1.4.5 上已经消失**。用
> 「服务端声明 `keep-alive` 之后强行掐断该连接」的场景实测，Node 与 Bun 的
> `fetch` **都会**在新连接上重试，失败到不了调用方（`secondRequestAnswered`
> 两边都是 `true`）。能力表里原先记着的那条 Bun 侧差异，是 Bun 1.4.5 **之前**的
> 行为；表已按实测改写，并由 `pnpm runtime:capabilities` 的 `connection-reuse`
> 探针持续测量（见 ADR 0065）。

#### F.2.3 `bun --test` 不能替代 `node --test`

```
$ bun --test apps/api/src/domain/article-slug.test.ts
error: Cannot use test outside of the test runner. Run "bun test" to run tests.
  at addTest (node:test:1653:9)
```

也就是说仓库的 `scripts/test.ts`（`spawn(process.execPath, ["--test", ...])`）在 Bun 下**无法工作**，必须改用 `bun test` 并接受 F.2.1/F.2.2 的语义差异，或者重写 456 个测试文件的 runner 假设。

#### F.2.4 `--env-file-if-exists=` 被静默忽略（最危险的一项）

```
$ bun --env-file=/tmp/e.env -e 'console.log(process.env.FOO)'          → bar     ✅
$ bun --env-file-if-exists=/tmp/e.env -e 'console.log(process.env.FOO)' → undefined ❌
$ bun --env-file-if-exists=/tmp/nope.env -e 'console.log("ran")'        → ran     （不报错）
```

而仓库的**9 个 package script 与整个 dev 链**都用这个旗标（`apps/api/package.json:8-20`）。迁移时它不会失败，只会**静默地以没有配置的环境启动**——这是「生产才暴露」的那类问题。

> **2026-12-08 复测更正**：这条描述**低估了后果**。Bun 1.4.5 并非「跳过旗标、
> 继续运行」——它跳过旗标后，把**旗标指名的文件当成程序执行**，于是环境文件里的
> `KEY=value` 被当作 JavaScript 跑，进程以 `ReferenceError` 结束（`value` 不是
> 已定义的标识符）。实测：
>
> ```
> $ bun --env-file-if-exists=/tmp/e.env -e 'console.log("ran")'
> 1 | NO_WAVE_CAPABILITY_PROBE=loaded
>                             ^
> ReferenceError: loaded is not defined
>       at /tmp/e.env:1:26
> ```
>
> 「不加载」与「把文件当程序跑」是**两种**失败，后者的后果更重。这一条现在由
> `pnpm runtime:capabilities` 的 `env-file-if-exists` 探针持续测量（见 ADR 0065）。

#### F.2.5 `NODE_OPTIONS=--use-system-ca` 被忽略

```
api.github.com/rate_limit：
  node  NODE_OPTIONS=--use-system-ca          → 200
  bun   NODE_OPTIONS=--use-system-ca          → UNABLE_TO_VERIFY_LEAF_SIGNATURE
  bun   NODE_USE_SYSTEM_CA=1                  → 200
```

仓库的受限网络工作流与 `#445` 记录的就是这个旗标；换成 Bun 后**同一个运维手册会失效**。

#### F.2.6（附带）CJS/TS 模块形态差异

`packages/glob-match` 是 `"type": "commonjs"` 且 `main` 指向 `.ts`。`import()` 后：

- Node：`default, module.exports`
- Bun：`compileRe, default, isMatch, length, makeRe, matchBase`

两者都能工作，但**导出形状不同**。构建工具（prettier/playwright 的 patch 依赖它）在 Bun 下属于未验证路径。

#### F.2.7（实测补充）API 传输层的协议错误由运行时给出

本轮（T8）在裸 socket 上实测：API **没有**接管 `clientError`，于是「解析器拒绝
了这个请求」的答案由**运行时**给出，而两个运行时给出的方式不同——Node 写一个
没有 body 的 `400`，Bun 什么都不写、让应用的 `401` 走到线上。同一串畸形字节，两
种契约，且两个运行时**谁先到**的顺序也不同。详见 §J.4e 与 ADR 0063。

### F.3 迁移收益：实测（不是官方 benchmark）

| 指标 | Node 24.23.0 | Bun 1.4.5 | 差异 | 对本项目的实际意义 |
| --- | ---: | ---: | --- | --- |
| 全仓库安装（`bun install --frozen-lockfile` 4.0s；pnpm 冷 store 6.7s） | 6.7s | 4.0s | −40% | 小；CI 有缓存 |
| `typecheck`（4 包） | 16.3s（`tsc`） | **无差异** | 0 | **零收益**：TS 7.0.2 是原生 Go 编译器，`lib/tsc.js` 只是 `execve` 一个原生二进制 |
| Web 构建 | 14.9s（`pnpm build`） | 9.5s（`bun run --bun build`） | −36% | 中；每天几十次有意义 |
| `web-http` 测试（564 用例） | 52.9s | 20.0s | **−62%** | 中 |
| `apps/api/src` 测试（1635 用例） | 143.3s | 80.5s | **−44%** | 中（但 10 个失败） |
| `apps/web-rr/test`（317 用例） | 通过 | 65.2s，**13 失败** | 不可用 | —— |
| `scripts` + `web-ui`（1491 用例） | 通过 | 151.6s，**23 失败** | 不可用 | —— |
| API `/health`，c=8 | 2543–2644 rps，p50 2.50–2.58ms | 2470–2551 rps，p50 2.40–2.73ms | **≈0** | 无 |
| API `/api/v1/articles`（落库），c=8 | 1032–1706 rps | 1025–1028 rps | **≈0** | 无 |
| Web SSR `/`，c=20 p=10 | 222.7 req/s | 198.5 req/s | −11% | 无（两者都被 ~800KB 字体压制） |
| **冷启动到 `/health` 就绪** | 470 / 492 / 507 ms | **211 / 214 / 234 ms** | **−55%** | **有**；托管休眠唤醒体验 |
| **启动后 RSS** | 138–141 MB | **91–96 MB** | **−32%** | **有**；免费层内存上限 |
| `gzipSync(5MB)` | 31.1ms | 12.9ms | −59% | 无（一次性） |

> **测量诚实性说明**：我第一次跑 API `/health` 得到 2168 vs 1559 rps，看起来像 Bun 慢 28%；重复两轮后两者收敛到 ≈2500 rps。**首轮数值是预热噪声，已丢弃。** 同理，`/api/v1/articles` 首轮 Node 1706 也偏高。表中的区间是预热后的稳定值。

### F.4 迁移成本与风险

| 项 | 估计 | 依据 |
| --- | --- | --- |
| 代码修改量 | **小到中**：5 处 `process.execPath` 语义、9 个 script 的旗标、2 处 `content-length` 判定 | §F.2 |
| 测试体系 | **大**：456 个测试文件依赖 `node:test` 的 `--test`、`--test-concurrency`、`--test-reporter` 语义；`scripts/test-all.ts` 会解析命令行 | `scripts/test-all.ts:60-71` |
| 依赖替换 | 小（sharp/postgres/S3 全兼容） | §F.1 |
| CI 修改 | 中：4 个 job + 矩阵 + 2 个镜像 | `.github/workflows/ci.yml` |
| 部署 | 中：必须重建镜像与健康检查；**本项目从未部署过，等于首次部署 + 换运行时同时进行** | ADR 0017/0029 |
| **Windows 开发** | **高风险** | 见下 |
| 生产稳定性 | 中：SQLite 路径在 Windows 上有已知句柄/锁差异 | 见下 |
| 回滚 | 低难度（保留两个镜像即可） | —— |
| 长期维护 | **上升**：同时追踪 Node 与 Bun 两套语义 | —— |

**Windows（你的开发环境 `D:\develop\js-projs\no-wave`）**——这是我认为最被低估的风险。Bun 在 Windows 上有**已公开、仍活跃**的 `node:sqlite` 缺陷：`DatabaseSync.close()` 不 finalize 已 prepare 的语句，导致 `.db`/`-wal`/`-shm` 句柄在 `close()` 之后仍被占用，Windows 上随后删除/重命名报 `EBUSY`（oven-sh/bun#40001，2026-08 复现）。本仓库**有 121 处 `.prepare()`、29 处 `mkdtemp`、21 处「建库后删除临时目录」的测试**，是这条缺陷的正面命中区。Bun 1.4.4 的 release notes 声称已修，但社区报告（T3 Code on Windows on Arm）显示仍需 shim 才能清零。**我没有 Windows 机器，无法验证；这一条按「未验证的高风险」处理，不能算已解决。**

### F.5 分层迁移语义（必须区分）

| 层次 | 本项目可行性 | 实测 |
| --- | --- | --- |
| Bun 安装依赖 | 可行 | 4.0s，但 `patchedDependencies` 语义缺失 |
| Bun 执行脚本 | **有坑** | `--env-file-if-exists` 静默失效（F.2.4） |
| Bun 跑 TypeScript | 可行 | 但 **typecheck 无收益**（TS7 原生） |
| Bun 作 HTTP Runtime | 可行 | API 与 Web 均成功启动并提供正确响应 |
| Bun 跑测试 | **不可行** | 46 失败 + `--test` 不兼容 |
| Bun 部署整个生产 | **不建议** | 首次部署 + 换运行时叠加，且 §F.2 未修 |

---

## G. Migration Decision

### G.1 决策对比表

| 评估指标 | Node.js 24 | Bun 1.4.5 | 判定 |
| --- | --- | --- | --- |
| 运行时成熟度 | LTS，`node:sqlite` 为 RC | 快速迭代；本项目关键路径命中 2 个已知缺陷 | **Node** |
| 依赖兼容性 | 全部原生 | sharp/postgres/S3 兼容；patch/lockfile 语义缺失 | **Node** |
| Web 支持 | React Router 官方支持 Node | 实际能跑 SSR（实测），非官方目标平台 | **Node**（略优） |
| API 支持 | 原生 `http`，无框架 | 同样能跑 | 平 |
| 数据库支持 | `node:sqlite` + `postgres` 全绿 | 同左，但 Windows 句柄缺陷 | **Node** |
| Worker 支持 | `worker_threads` 全绿 | 基本可用，15 处用法未全验证 | **Node** |
| 测试支持 | `node:test`（456 文件） | `--test` 不兼容，`bun test` 46 失败 | **Node（决定性）** |
| Windows 开发体验 | 稳定 | 已知 `EBUSY` 类缺陷 | **Node** |
| Linux 部署 | 标准 | 可用，镜像需重建 | 平 |
| 性能（吞吐） | 2543–2644 rps | 2470–2551 rps | 平 |
| 性能（冷启动/内存） | 490ms / 139MB | **222ms / 93MB** | **Bun** |
| 工具链体验 | pnpm + tsc(原生) + node:test | 更快 runner，但语义差异多 | 平 |
| 长期维护 | 单一运行时 | 需同时追踪两套语义 | **Node** |
| 迁移成本 | 0 | 中高（测试体系重写为主） | **Node** |

### G.2 六个必答问题

1. **Bun 能解决 no-wave 当前的问题吗？** **不能。** 当前的问题是审核链未实现、契约漂移、无 body 判定过脆、UI 原语缺失——全部与运行时无关。Bun 唯一命中的痛点是冷启动/内存，而项目**尚未部署**，这个痛点还没有发生。
2. **有比迁移更值得优先处理的问题吗？** 有，而且是压倒性的：ADR 0026 门禁、`#439`、bodyless 判定。这三项的投入产出比远高于换运行时。
3. **迁移会引入新复杂度吗？** 会。§F.2 的 5 项全部是「不报错但行为变了」的类型：静默失效的 env 旗标、静默失效的 CA 旗标、语义不同的 fetch、不兼容的 test runner、形状不同的 CJS 导出。**这类复杂度最难在 CI 之外发现。**
4. **实际能获得多少收益？** 冷启动 −55%、RSS −32%、构建 −36%、测试墙钟 −44%~−62%（但需要大幅改写测试）。吞吐零收益，typecheck 零收益。
5. **值得承担迁移风险吗？** **不值得。** 收益集中在一个尚未发生的场景（托管休眠唤醒），风险集中在已经运转的核心（456 个测试、4 条 CI 链、2 个镜像）。
6. **如果我是技术负责人？** 我会**明确否决**这次迁移，并把「Bun 复评」写进 roadmap，附带可验证的触发条件（§G.3）。同时我会把节省下来的时间投入到 ADR 0026 与三个 P1 缺陷上。

### G.3 决策：**D —— 保留 Node.js，现阶段不迁移**

**迁移推荐评分：20 / 100**（若只看「工具链迁移」则为 35 / 100）。

评分构成（满分 100）：

| 维度 | 权重 | 得分 | 理由 |
| --- | ---: | ---: | --- |
| 收益真实性 | 25 | 8 | 只有冷启动/内存/构建是真收益；吞吐与 typecheck 是 0 |
| 兼容风险 | 25 | 6 | 5 项已证实不兼容，其中 2 项静默失效 |
| 迁移成本 | 20 | 5 | 测试体系重写是主成本 |
| 可回滚性 | 10 | 8 | 镜像级回滚容易 |
| 战略价值 | 10 | 4 | 与「单部署路径」ADR 0029 相悖，短期无收益 |
| 时机 | 10 | 2 | 首次部署尚未完成，叠加变更风险最高 |

**复评触发条件（全部满足才重开评估，建议 6 个月后）：**

1. `bun --test` 兼容 `node:test` 的 `--test` 语义，或 `bun test` 在本仓库失败数为 0。
2. Bun 的 `fetch` 不再对无 body 请求注入 `content-length: 0`，且服务端早 4xx 不产生 `ECONNRESET`。
3. `--env-file-if-exists=` 被支持（或仓库改用 `--env-file=` + 显式存在性检查）。
4. `NODE_OPTIONS=--use-system-ca` 生效，或仓库统一改用 `NODE_USE_SYSTEM_CA`。
5. Windows 上 `node:sqlite` 的 `close()` 句柄语义与 Node 一致（社区可复现的回归测试通过）。
6. 项目**已完成一次真实的生产部署**（把「换运行时」与「首次部署」解耦）。

---

## H. Implementation Roadmap

既然结论是**不迁移**，按任务要求在 §H.1 给出**保留 Node.js 的改进路线**（可执行），§H.2 给出**若未来迁移**的分阶段计划骨架（作为条件预案，不是承诺）。

### H.1 保留 Node.js 的改进路线（推荐执行）

#### Phase 0 — 基线（已完成，本报告即产出）

- 锁定 Node `24.23.0`（仓库 pin `>=24 <25`）、pnpm `10.20.0`。
- 验收基线：`pnpm test` 3690/3219/0/471，`typecheck`/`build`/`lint`/`audit`/`knip:deps` 全绿。
- 回滚方案：无代码变更，基线即回滚点。

#### Phase 1 — 关闭发布门禁（P1，约 1–3 天工程 + 1 次产品决策）

| 任务 | 文件 | 验收 |
| --- | --- | --- |
| 决定 ADR 0026 的处置 | `docs/architecture/decisions/0026-*.md` | 要么 `Implementation: started` 且有关闭计划，要么 owner 正式豁免并写明公开运营的替代控制 |
| 若实现：举报/申诉最小闭环 | 新增 `apps/api/src/application/moderation*.ts`、`persistence/*-moderation-store.ts`、迁移、`routes/moderation.ts`、`web-rr/app/routes/api.authoring.reports.ts` | 威胁模型 `moderation-threat-model.md` 的每条断言有对应测试 |

#### Phase 2 — 三个边界/契约缺陷（P1，约 2–4 天）

| 任务 | 文件 | 验收 |
| --- | --- | --- |
| 修正无 body 判定 | `transport/rest/routes/identity.ts:251`、`media.ts:149` 改为与 `http.ts:256/494` 相同的 `BigInt(declaredLength) > 0n` | 新增测试：`content-length: 0` 的 DELETE 返回 404，不是 400 |
| 修正 DELETE 响应形状 | `routes/conversations.ts:130`、`taxonomies.ts:68` → `{ data: { deleted } }` | 同步修 `server-messaging.test.ts:73`、`server-engagement.test.ts:416` 的错误断言 |
| 契约检查升级 | `scripts/web-api-contract.ts` | 增加「响应体顶层键」比对，使 `#439` 类问题在 CI 失败 |

#### Phase 3 — 限流与隐私（P2，约 3–5 天）

| 任务 | 文件 | 验收 |
| --- | --- | --- |
| 目录/搜索 GET 准入 | `transport/rest/handler.ts:31` 的集合清单 + `http-collection-admission.ts` | 空查询的作者目录请求被限流；有性能对比数据 |
| 找回密码异步化 | `application/identity.ts:244,360-367`（PR `#448` 已开） | 慢速假 SMTP 下两类账号中位耗时差 < 50ms |
| 邮箱桶可解锁 | `application/rate-limit.ts` | 文档化副作用 + 提供解锁路径或软化策略 |

#### Phase 4 — 结构清理（P2/P3，可并行）

| 任务 | 文件 | 验收 |
| --- | --- | --- |
| 解除 `web-http` 运行期环 | `upstream-errors.ts` / `api.ts` | SCC 脚本报告 0；测试全绿 |
| 收敛 `web-ui` 的服务端导入 | `lib/api-content.ts`、`lib/sitemap-catalog.ts` 迁至 `apps/web-rr/app/lib/` | `web-ui` 的浏览器包不含 `upstreamTransportFor` |
| 迁移 `docs/audit/*.ts` | → `scripts/audit-guards/`，并**至少加一条自动校验**（例如基线 JSON 与当前源码一致） | `docs/audit` 只剩 Markdown；守卫不再只靠人记得跑 |
| UI 原语 | 新增 `packages/web-ui/src/components/ui/button.tsx`、`notice.tsx`，迁移 `nw-btn` 调用点 | 裸 `<button>` 计数下降；截图基线（`#361`）在原语稳定后建立 |

#### Phase 5 — 首次真实部署（P1，依赖 Phase 1）

- 目标：把「首次部署」这件事单独做完，不叠加运行时变更。
- 任务：按 `docs/roadmap/hosting-qualification.md` 走零成本/免信用卡资格门；跑 `pnpm test:container-smoke`、`pnpm stack:check`；记录冷启动、内存、p95。
- **关键**：此时才会真正产生「Bun 的冷启动优势是否有价值」的数据，作为 §G.3 复评的输入。

### H.2 条件预案：若未来满足 §G.3 的 6 个条件

仅供复评通过后使用。骨架（不展开细节，因为当前不推荐执行）：

- **Phase T0**：锁定 `main` 的 SHA，记录 §J.1 基线；保留两个镜像作回滚点。
- **Phase T1（工具链）**：仅 Bun 安装依赖 + 构建，pnpm 仍负责发布锁文件；**不改** runtime。验收：`bun install --frozen-lockfile` 后 `pnpm test` 全绿。
- **Phase T2（脚本）**：把 9 个 `--env-file-if-exists=` 改为「显式存在性检查 + `--env-file=`」，**在 Node 下先做**（这一步与 Bun 无关，是纯改进）。
- **Phase T3（test runner）**：先让 `bun test` 在 `packages/web-http`（54 文件）达到 564/564，再逐包推进；**禁止**为了通过而改断言。
- **Phase T4（API runtime）**：`apps/api` 双运行时并行 2 周，比对日志、延迟、错误率。
- **Phase T5（Web runtime）**：`apps/web-rr` 同上；重点验证 SSR、Cookie、刷新协调。
- **Phase T6（生产）**：单实例灰度 → 回滚演练 → 全量。
- 每个 Phase 的回滚方式统一为「镜像 tag 回退」，前置依赖是上一 Phase 的验收数据。

---

## I. Issue Backlog

分类：**M**=迁移前必须解决（本项目不迁移，因此解释为「若迁移则为阻塞项」）、**S**=迁移时顺便解决、**I**=可独立解决、**N**=暂不值得解决。

### P0

**未发现 P0。** 没有证据表明存在活跃的数据丢失、凭据泄露或系统不可运行。我不为凑数编造 P0。

### P1

| # | 标题 | 文件 / 证据 | 根因 | 影响 | 建议 | 工作量 | 迁移 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **AUD-01** | ADR 0026 审核/举报/申诉已接受但零实现 | `docs/architecture/decisions/0026-*.md`（`Implementation: Not started`）；`docs/architecture/moderation-threat-model.md` | 产品决策缺失，非工程问题 | 公开社区化即失去滥用处置能力；文档可信度受损 | 由 owner 二选一：实现最小闭环或正式豁免 | 1–3 天（决策）/ 2–3 周（实现） | I |
| **AUD-02** | 无 body 请求判定把 `content-length: 0` 当「有 body」 | `routes/identity.ts:251`、`routes/media.ts:149`；curl 实测 404→400 | 用「头存在」代替「长度 > 0」；正确的写法已存在于 `http.ts:256` | 合法代理/客户端下端点永久 400，违反契约 | 对齐 `BigInt(...) > 0n` | 0.5 天 | **M**（Bun 下必现，见 F.2.1） |
| **AUD-03** | `DELETE` 返回裸布尔，违反 OpenAPI `DeletionReceipt` | `routes/conversations.ts:130`、`routes/taxonomies.ts:68`；`openapi/schemas.ts:349` | 契约检查只比路由，不比响应体 | 代码生成客户端解析失败；可做存在性探测 | 改形状 + 同步两条错误断言 + 升级契约检查 | 1 天 | I |

### P2

| # | 标题 | 文件 / 证据 | 影响 | 建议 | 工作量 | 迁移 |
| --- | --- | --- | --- | --- | --- | --- |
| **AUD-04** | `docs/audit/` 33 个审计工具**无自动执行**：既不进 `pnpm test`，也不被任何脚本导入 | `scripts/lib/test-discovery.ts:57-63`；调用方式是手工 runbook（`docs/operations/writing-recovery.md:98-99`） | 证据生成器可静默腐坏，runbook 仍显示为最新 | 迁到 `scripts/audit-guards/`，并至少加一条「基线文件与源码一致」的自动校验 | 1 天 | N |
| **AUD-05** | `web-ui` 直接导入服务端上游传输 | `packages/web-ui/src/lib/api-content.ts:1`、`sitemap-catalog.ts:1` | UI 包不是纯展示层；未来可能把服务端代码拖进浏览器包 | 迁到 `apps/web-rr/app/lib/` | 1–2 天 | N |
| **AUD-06** | `web-http` 运行期循环 `upstream-errors ↔ api` | `upstream-errors.ts:1`、`api.ts:12` | 难拆、易在初始化顺序上出问题 | 把 `UpstreamTimeoutError` 下沉到独立错误模块 | 0.5 天 | N |
| **AUD-07** | 目录/搜索 GET 无准入与限流 | `transport/rest/handler.ts:31`；`sqlite-profile-store.ts:244-246` 注释自认全表扫描 | 单一请求可打满 CPU | 加入集合准入；核实索引 | 2–3 天 | N |
| **AUD-08** | 找回密码耗时侧信道 | `application/identity.ts:244,360-367`；PR `#448` 已开 | 账号枚举 | 异步投递（同 outbox 思路） | 1–2 天 | N |
| **AUD-09** | 邮箱限流桶先扣后验、无解锁 | `application/identity.ts:308` | 已知邮箱可被定向锁死 | 先文档化，再决定软化 | 0.5–1 天 | N |
| **AUD-10** | `isSecureRequest` 无条件信任 `x-forwarded-proto` | `packages/web-http/src/cookies.ts:44-52` | 与 API 侧 `TRUSTED_PROXY_HOPS` 模型不一致 | 统一信任模型 | 1 天 | N |

### P3

| # | 标题 | 证据 | 建议 | 迁移 |
| --- | --- | --- | --- | --- |
| **AUD-11** | 根布局让每页加载 GSAP ScrollSmoother | `root.tsx:108`；root 块 86,123B | 按路由延迟加载（`#444`） | N |
| **AUD-12** | 无视觉回归基线 | `e2e/` 中 `toHaveScreenshot` 0 处（`#361`） | 原语稳定后再建 | N |
| **AUD-13** | 400 处裸 `<button>`，无 `Button`/`Notice` 原语 | `#351`、`#416` | 先建两个原语再迁移 | N |
| **AUD-14** | `setup:local` 不生成 `BFF_CLIENT_ADDRESS_SECRET` | `scripts/setup-local.ts:70,135`（`#441`） | 生成之 | N |
| **AUD-15** | Actions 仅按标签固定；`pnpm test` 依赖外网字体下载 | `.github/workflows/ci.yml`、`scripts/fonts/source-download.ts:146`（`#445`） | 固定到 SHA；字体源可缓存/镜像 | **M**（Bun 下 CA 旗标失效） |

### Bun 兼容性专项（若迁移）

| # | 问题 | 证据 | 等级 | 状态 |
| --- | --- | --- | --- | --- |
| **BUN-01** | `fetch` 注入 `content-length: 0` | §F.2.1 | 阻塞 | **已关**（ADR 0060） |
| **BUN-02** | 早 4xx 不读 body 时客户端 `ECONNRESET` | §F.2.2、§J.5 | 阻塞 | **已关**（ADR 0062） |
| **BUN-03** | `--env-file-if-exists=` 静默失效 | §F.2.4 | 阻塞（静默） | **已关**（ADR 0060） |
| **BUN-04** | `NODE_OPTIONS=--use-system-ca` 静默失效 | §F.2.5 | 阻塞（静默） | **已关**（ADR 0060） |
| **BUN-05** | `--test` 不兼容 `node:test`；`bun test` 46 失败 | §F.2.3 | 阻塞 | **已关**（ADR 0060/0062） |
| **BUN-06** | Windows `node:sqlite` close 句柄（EBUSY） | oven-sh/bun#40001；本仓库 121 处 `.prepare` | **已在 Windows CI 实测：缺陷不再复现（Bun 1.4.5 释放文件）** | **已降级**（ADR 0061：Bun+Windows 拒绝启动——现为策略而非绕开缺陷） |
| **BUN-07** | CJS/TS 导出形状差异 | §F.2.6 | 低 | 已记录 |
| **BUN-08** | `patchedDependencies`（3 个 patch，含 `vite`）语义缺失 | `pnpm-workspace.yaml:20-23` | 中 | **已关**（ADR 0061：`pnpm patches:check`） |
| **BUN-09** | API 的协议错误由运行时给出，两边不同 | §F.2.6、§J.4e | 中 | **已关**（ADR 0063） |
| **BUN-10** | 同一连接上出现**两个** HTTP 答案（只有 Bun）：解析错误与应用答案都上线 | §J.4e | 中 | **已关**（ADR 0063 规则 22、23） |
| **BUN-11** | Bun 的 watcher 在 POSIX 上把程序跑在 **watcher 自己的进程**里：干完活的程序不会结束，只 drain 不退出的角色会一直活着 | §J.4l；`bun --watch` 实测为同 PID 的 `RUN → SIGTERM → RUN` | 阻塞（静默） | **已关**（ADR 0060 第 12 条能力 `watch-exit`；角色释放完资源后显式结束自己的进程；真实 Bun watcher 的回归测试；开发链在 Bun 下进入 required checks） |
| **BUN-12** | `process.exit()` 丢掉运行时还没写出去的缓冲：最后一个字（关闭报告）在两个运行时下都会丢 | §J.4l | 中 | **已关**（ADR 0060；`apps/api/src/infrastructure/process-output.ts`，等待边界取角色自己的清理预算） |

---

## J. Verification Evidence

### J.1 基线门禁（Node v24.23.0，pnpm 10.20.0，Linux x86_64，2 vCPU / 3.8GiB）

| 命令 | 退出码 | 耗时 | 备注 |
| --- | ---: | ---: | --- |
| `pnpm install --frozen-lockfile` | 0 | 13.0s | |
| `pnpm fonts:prepare` | 0 | 233.5s | 需 `NODE_OPTIONS=--use-system-ca`；生成 2887 个字体面 |
| `pnpm typecheck` | 0 | 16.3s | 4 包 + `tsconfig.scripts.json` + `tsconfig.e2e.json` |
| `pnpm build` | 0 | 14.9s | `build/server/index.js` 2,876.06 kB / gzip 731.31 kB |
| **`pnpm test`** | **0** | **479.2s** | **tests 3690 / pass 3219 / fail 0 / skipped 471** |
| `pnpm lint` | 0 | 83.2s | inline-copy 2500 ≤ 基线 2501 |
| `pnpm audit --audit-level high` | 0 | ~1s | No known vulnerabilities found |
| `pnpm knip:deps` | 0 | ~22s | |
| `pnpm db:migrate`（SQLite） | 0 | 0.5s | `27 migrations; newly applied: 27` |

**未执行（明确说明原因）**：`pnpm format:check`（未单跑）、`pnpm test:e2e`（无 Playwright 浏览器）、`pnpm --filter @no-wave/api test:integration`（无 Docker / 无 Postgres）、`test:container-smoke` 与镜像构建（`docker: command not found`）、`pnpm stack:check`、`verify:publish`。

**测试规模（`git ls-files`）**：`*.test.ts` **456** 个 —— `scripts` 46、`packages/web-http/test` 54、`packages/web-ui/src` 140、`apps/api/src` 171、`apps/web-rr/test` 45；`e2e` 62 个 spec / 340 个 `test()`。

### J.2 Bun 对照实验（同一台机器、同一仓库、同一提交 `a4a8039`）

| 实验 | 结果 |
| --- | --- |
| API 原样启动 | `/health` 200、`/ready` 200、`/api/v1/articles` 200 |
| Web 生产服务原样启动 | 首页 200 / 18,094B / 中文 title；未知文章 **404**；`/robots.txt` `/sitemap.xml` `/healthz` 200；静态 JS 200 / 219,295B |
| `bun run --bun build` | 9.5s，产物与 Node 构建字节数一致 |
| `bun install --frozen-lockfile`（全仓库） | 4.0s，464 包 |
| `bun test packages/web-http/test` | 564 pass / 0 fail / 20.0s（Node `--test`：564/0/52.9s） |
| `bun test apps/api/src` | 1635 例：1155 pass / 470 skip / **10 fail** / 80.5s（Node：1165/470/**0**/143.3s） |
| `bun test apps/web-rr/test` | 317 例：286 pass / 18 skip / **13 fail** / 65.2s |
| `bun test scripts packages/web-ui/src` | 1491 例：1467 pass / 1 skip / **23 fail** / 151.6s |
| 合计 | **46 个失败，全部可归因到 §F.2.1 / §F.2.2 / 进程与 CLI 语义差异** |

**失败归因的交叉验证（关键）**：每个失败文件都在 Node 上单独复跑并全绿——

- `apps/api/src/server-accounts.test.ts`：Node 23/23 ✅ · Bun 21/23 ❌
- `apps/api/src/server-media.test.ts`：Node 10/10 ✅ · Bun ❌
- `apps/web-rr/test/web.test.ts`：Node 24/24 ✅ · Bun 23/24 ❌
- `apps/web-rr/test/crawl-resources.test.ts`：Node 14/14 ✅ · Bun ❌
- `apps/web-rr/test/web-public-pages.test.ts`：Node 24/24 ✅ · Bun ❌

### J.3 依赖兼容性探针（`/tmp/probe-deps.mjs`，未提交）

| 依赖 | Node 24.23.0 | Bun 1.4.5 |
| --- | --- | --- |
| `sharp@0.35.5` | OK 70 bytes 108ms；vips 8.18.7 等 29 项版本 | OK 70 bytes 76ms；**版本矩阵完全一致** |
| `postgres@4.1.1` | 加载 OK，ECONNREFUSED | 同 |
| `@aws-sdk/client-s3@3.1178.0` | 加载 OK | 同 |
| `node:crypto` scrypt/HMAC/ed25519 | 64 bytes；HMAC `e7ea21c3bcb6` | **逐字节相同** |
| `node:sqlite` 关闭后使用语句 | `statement has been finalized` | **相同** |
| `node:worker_threads` | 消息往返 OK | OK |
| `--env-file-if-exists=` | `bar` | **`undefined`** ❌ |
| `NODE_OPTIONS=--use-system-ca` | `api.github.com` 200 | **`UNABLE_TO_VERIFY_LEAF_SIGNATURE`** ❌ |

### J.4 性能数据（含样本数与误差说明）

| 场景 | 工具 | Node | Bun |
| --- | --- | --- | --- |
| API `/health` c=8，n=600–800，2 轮 | 自写 bench（warm 20） | 2543 / 2644 rps，p50 2.50–2.58ms | 2470 / 2551 rps，p50 2.40–2.73ms |
| API `/api/v1/articles` c=8，n=500，2 轮 | 同上 | 1032 / 1706 rps，p50 6.58–6.76ms | 1025 / 1028 rps，p50 6.68–6.76ms |
| Web SSR `/` c=20，p=10，d=15s | autocannon | 222.7 req/s（160–240），p50 726ms | 198.5 req/s（164–220），p50 1933ms |
| 冷启动到 `/health` 就绪，3 次 | shell 计时 | 470 / 492 / 507 ms | 211 / 214 / 234 ms |
| 启动后 RSS | `/proc/<pid>/status` | 137,992–141,236 kB | 91,056–95,608 kB |
| `gzipSync(5MB)` | 自写探针 | 31.1ms | 12.9ms |
| `sha256(5MB)` | 自写探针 | 13.8ms | 8.8ms |

**误差与诚实边界**：单机、2 vCPU、共享沙箱；未做多轮统计显著性检验；SSR 受 ~800KB 字体与 gzip 开销支配，波动大（四次 autocannon 的 p50 在 726–1933ms 之间摆动）。**因此我只把「冷启动/内存」与「test runner 墙钟」视为可信差异，吞吐视为等价。**

### J.4b 运行时可切换交付（T5，2026-12-06 实现）

**这一阶段的交付目标**：用户可以在 Node.js 与 Bun 之间**切换**运行时，而不是只能
在「用 Bun 跑」和「用 Node 跑」两条命令之间二选一。

| 能力 | 接口 | 实测证据 |
| --- | --- | --- |
| 单次启动选择运行时 | `pnpm run <script> --nw-runtime node\|bun` | Node→Bun、Bun→Node 双向实测通过；`scripts/runtime-switch.integration.test.ts` 用**真实运行时**验证（7 项） |
| 整棵进程树声明运行时 | `NW_RUNTIME=node\|bun` | 开发链 API/worker 同时切到 Bun，事件自报 `"runtime":"bun"` |
| 选项胜过环境变量 | `--nw-runtime` > `NW_RUNTIME` | `scripts/lib/runtime-target.test.ts`（16 项）覆盖优先级 |
| 指定具体二进制 | `NW_NODE_BINARY` / `NW_BUN_BINARY` | 显式路径优先，其次当前进程（若已是目标运行时），最后 `PATH`；**找不到就报错，绝不静默回退** |
| 诊断与差异表 | `pnpm runtime:doctor` | 报告两个运行时的安装情况、八条**实测**差异与各自的补救；请求的运行时缺失时**退出 1** |
| 运行时自报家门 | `api.runtime_identity` 事件 | 两个运行时下**事件名相同**，只有 `runtime`/`runtimeVersion`/`runtimePath` 三个字段不同，因此 parity 的事件名与次数比较仍然逐条一致 |
| 容器内切换运行时 | API 镜像 `RUNTIME=node\|bun` | 镜像**同时携带两个运行时**（Bun 按官方发布件 SHA256 固定并校验）；CI 用**同一个镜像**在 Bun 下再起一次容器，从容器外探测 `/ready` 与 Docker 健康状态 |

**行为一致性**（同一提交、同一台机器）：

- root 组在 Node 与 Bun 下**同一批用例**：各 3786 total / 3310 pass / 476 skip / **0 fail**；
- Bun + PostgreSQL：813 pass / 0 fail；
- parity 双 provider 各 12 probes，**零差异**。

**开发链在 Bun 下的真实行为**（`pnpm dev --api-only --runtime bun`）：

- API 与 worker 都在 Bun 下启动，`api.runtime_identity` 自报 Bun 1.4.5；
- watch 参数**按运行时选**（Bun `--watch`，Node `--watch --watch-preserve-output`；后者在 Bun 上不存在，传了直接起不来）；
- 字体准备与 Web Vite **固定跑在 Node 上**（Bun 静默忽略 `--use-system-ca`，冷缓存下会连不上上游字体源）；
- 启动横幅只打印**本链真正适配过**的两条差异，其余差异由工具消化，由 `pnpm runtime:doctor` 列出。

**镜像与健康检查**：探针从 Dockerfile 里的内联字符串改成**文件**
（`apps/api/healthcheck.mjs`），因为镜像要能在两个运行时下服务，同一个文件才能在镜像里
和仓库自己的守卫里跑出同一个答案。守卫用两个运行时各跑一遍（15 项），探针自带 2 秒
超时、拒绝重定向、拒绝非法端口，且**不回显环境变量的值**。

**代码量**（`docs/audit/runtime-migration-lines.ts`，产物
`docs/audit/runtime-migration-line-count.json`）：以**迁移开始前**的基线提交
`a4a8039` 为准，迁移新增**生产代码 5240 行**（净 5219），满足 ≥2000 行的要求。同一工具另给出两个更严格
的口径作为下限参考：**去重后的可执行新行 1582 行**、再扣除与基线已有代码同文的行后
**1410 行**。三个数字都写进了产物文件，不做只报最好口径的选择。

> 口径修正（第七轮）：`rawMovement` 原先只用 `git diff --numstat <base> -- <file>` 读取
> 行数，而 git 的 diff **只认索引里已知的路径**——迁移新建的生产文件在提交前完全不被计入，
> 于是「新增行数」被系统性低估（本轮 4 个新生产文件共 1112 行未计）。现改为：基线不存在该
> 路径时按文件全量计入新增行。修正后 **fallback 口径与 git 索引口径给出完全相同的数字**
> （5215 = 5215），计数不再随文件是否已提交而漂移。

### J.4c 第二轮迁移：数据层、第二个服务与安装完整性（T6，2026-12-06 实现）

T5 交付了「运行时可切换」。T6 回答的是**切换之后是否安全**，以及**切换面是否完整**。

#### 1. 数据层：把「未验证的高风险」变成「会拒绝启动」

审计里唯一还敞着的高风险项是 **BUN-06**：Windows 上 Bun 的 `node:sqlite` 在语句仍
存活时 `close()` 失败（EBUSY），而本仓库有 182 处 `.prepare()`。Linux 上复现不出来，
所以它既没被证明安全，也没被证明危险——只是**没人知道**。

本轮**实测**了两个运行时的 `node:sqlite` 表面（Node 24.23.0 / Bun 1.4.5，同机）：

| 维度 | Node.js | Bun | 结论 |
| --- | --- | --- | --- |
| 实例方法（`prepare`/`exec`/`close`/`function`/`aggregate`/`location`…） | 16 个 | 16 个 | **逐条相同** |
| 语句方法（`get`/`all`/`run`/`iterate`/`setReadBigInts`…） | 10 个 | 9 个 | **Bun 缺 `statement.close()`**（见更正三：Node.js 24.19 也移除了它，两侧现已一致，均为 9 个） |
| `ERR_SQLITE_ERROR` 形状 | 一致 | 一致 | 相同 |
| 双重 `close()` | `ERR_INVALID_STATE` | `ERR_INVALID_STATE` | 相同 |
| 回滚语义 | 一致 | 一致 | 相同 |
| 大整数默认读取 | 抛 `ERR_OUT_OF_RANGE` | 抛 `ERR_OUT_OF_RANGE` | 相同（`setReadBigInts(true)` 后均为 bigint） |
| Windows 上带活语句 `close()` | 正常 | **EBUSY** | 无法在 Linux 复现 |

> **更正一（症状写错了）**：上面这一行的**症状**写错了。Windows 作业里的
> 闸门量到的事实是：两个运行时的 `close()` **都没有抛异常**（Node.js 走
> `sqlite3_close_v2`，这个 API 永远不会报 `SQLITE_BUSY`；Bun 的 `close()` 也不抛），
> 真正的缺陷是**文件在 `close()` 之后仍然被锁住**，于是删除数据库目录报 `EBUSY`
> ——这正是已报告缺陷（oven-sh/bun#40001）描述的样子。探针因此改成问「**文件能不能
> 被删掉**」，而不是问「关闭抛不抛异常」；问错对象的探针会把缺陷的**存在**误报成
> **不存在**。POSIX 上开着的文件也能删，所以这个问题**只在 Windows 上有答案**。
>
> **更正二（缺陷不再复现）**：Windows 作业把探针改成问对对象之后，量到的答案是
> **两个运行时都 `released`**：Bun 1.4.5 在 `close()` 之后**释放了**文件，句柄不再
> 占用，数据库目录可以删除。已报告的缺陷（oven-sh/bun#40001，针对 Bun 1.4.0）因此
> **不再复现**——能力表里这条从「Bun 不支持」改成「两个运行时一致」，期望也从
> `busy` 改成 `released`，闸门从「允许两者不同」改成「要求两者相同」：**缺陷一旦
> 回来，闸门会失败**。
>
> **Bun + Windows 的拒绝启动因此从「绕开坏驱动」变成「策略」**：这个仓库的数据层
> 从未在 Bun + Windows 上跑过，所以仍然拒绝，但理由已经换了；ADR 0061 的相关段落
> 加了更正说明。
>
> **更正三（Node.js 也移除了 `statement.close()`）**：上面「语句方法 10 个 vs 9 个」
> 那一行测于 **Node 24.23.0**。Node.js 在 **24.19.0** 已经把 `StatementSync.prototype.close()`
> 移除，实测 `typeof statement.close === "undefined"`，且 `getOwnPropertyNames(StatementSync.prototype)`
> 里也没有它。所以这张表里唯一的「语句方法差异」**已经不存在**：两个运行时的语句方法
> 都是 9 个，`statement.close` 在两侧**都缺席**。
>
> 这个更正暴露了一个比缺陷本身更值得记的问题：`runtime-sqlite.test.ts` 当时写的是
> `assert.equal(close.present, runtime === "node")`——它断言的是**「Node 一定有这个方法」**，
> 而 CI 用的是浮动 `node-version: "24"`。合并时 runner 还在 24.18，断言为真，CI 绿；
> runner 一旦滚到 24.19，断言为假，CI 就红。**这条断言在赌一个会移动的版本，而不是
> 钉住一个事实**——它是 `#459` 那道闸门里唯一一条**因为追版本而失效**的检查。
>
> 修正了三处，缺一不可：
>
> - 断言改为 `close.present === false`，并**不再读运行时身份**。它仍然有护栏价值：
>   任一运行时**重新引入**该方法时它会失败（已注入验证），失败信息直接指向 `.nvmrc`；
> - 能力表 `sqlite-driver` 的 Node 期望从 `statementClose: true` 改为 `false`，
>   `sameAcrossRuntimes` 从 `false` 改为 `true`——两个运行时现在真的**完全一致**，
>   继续标 `different` 会让下一次真实差异被当成「已知」；
> - `.nvmrc` 从 `24` 收紧到 **`24.19.0`**，`ci.yml` 的 11 处 `node-version: "24"`
>   全部改成 `node-version-file: .nvmrc`。**版本只有一个来源**，测试环境与开发环境
>   不再各赌一个数字。
>
> 顺带更正一处对闸门的误读：`pnpm runtime:capabilities` 在缺少一个运行时的时候
> 打印原因并 **`exit 1`**（不是 0），所以它一直是「跳过不等于通过」的。这个行为是
> 对的，不需要改。

因此：

- 能力表新增两条**逐条事实**（`sqlite-driver` 当时改为 `different`，并写明
  `statement.close()` 的缺失——**该差异已被更正三抹平**，现在改回 `same`；新增
  `sqlite-close-under-windows`——**实测之后**两个
  运行时都是 `supported`，因为缺陷不再复现）；
- API 启动时**测量**驱动表面并发出 `api.sqlite_runtime` 事件；
- **Bun + Windows 在启动时被拒绝**（**策略**，不再是绕开缺陷），错误信息给出两条出路
  （改用 Node.js，或改用 PostgreSQL）。把一个无法在 Linux 复现的风险变成「会失败
  且能解释的失败」，是这里能做到的最好结果；
- 所有 SQLite 关闭路径走同一个助手（`closeSqliteDatabase`），失败时把 `EBUSY`
  翻译成「哪个运行时、哪个平台、怎么办」，并且**重复关闭不再是错误**。

#### 2. 第二个服务也进入可切换面

Web 镜像现在与 API 镜像用同一套办法：镜像同时携带两个运行时（Bun 按官方发布件的
SHA256 固定并校验；API 镜像是 Alpine 取 musl 构建，Web 镜像是 Debian 取 glibc 构建，
摘要各不相同），`RUNTIME` 选择运行时，未知值**被拒绝**而不是由 shell 报「找不到」。
健康检查探针也从 Dockerfile 的内联字符串改成**文件**（`apps/web-rr/healthcheck.mjs`），
由**同一个运行时**执行。

实测：Web SSR 服务在 Bun 下 `/healthz` 200、`/robots.txt` 200、未知路由 404。

CI 用**同一个 Web 镜像**在 Bun 下再起一次（并起一个 API 实例，因为 SSR 需要上游），
要求页面 200、未知路由 404、Docker 健康状态 `healthy`。

#### 3. 每个进程都自报家门

API 的 `api.runtime_identity` 之前只有 API 有。现在：

| 进程 | 事件 | 字段 |
| --- | --- | --- |
| API | `api.runtime_identity` | `runtime`/`runtimeVersion`/`runtimePath` |
| API（SQLite） | `api.sqlite_runtime` | `runtime`/`platform`/`usable`/`missingCapabilities` |
| worker | `worker_started` | `runtime`/`runtimeVersion`/`runtimePath` |
| Web | `server_listening` | `runtime`/`runtimeVersion`/`runtimePath` |

**事件名在两个运行时下相同**，只有字段不同，因此 parity 的事件名与次数比较仍然逐条
一致。

顺带修掉一处**说谎**：Web 之前记 `node: process.version`，而在 Bun 下那是 Bun
**模拟**的 Node 版本（`v26.3.0`，而 Bun 自己才 1.4.5）——一行自信地写错运行时的日志。
现在字段叫 `runtime`，模拟版本另存为 `nodeCompatVersion`。

#### 4. 安装完整性会被检查

三个 patch（playwright、prettier、vite）把打包进去的 glob 实现换成仓库自己的
`@no-wave/glob-match`。pnpm 会应用它们，**Bun 不会**——`bun install` 消费同一个
lockfile，却没有 `patchedDependencies` 的等价物，于是安装**成功**，工具链却与
lockfile 描述的不一致，而且**没有任何东西会说出来**。

新增 `pnpm patches:check`：它从 `patches/*.patch` **推导**出每个 patch 改的文件和
它新增的那一行（因此新增/修改 patch 不需要改这个脚本），再检查**装出来的树**里
有没有那行；缺失时报告原因与补救（用 pnpm 装）。同时校验 `pnpm-workspace.yaml`
引用的 patch 与 `patches/` 里的文件**一一对应**，两边不一致同样是缺陷。
CI 的 `verify` job 会跑它。

#### 4b. 本轮自己发现并修掉的三个缺陷

本轮交付的检查不是摆设：它们在交付之前先抓住了本轮自己的代码里的三个缺陷。

1. **patch 检查的 marker 与文件可能来自不同的文件。** marker 取自整个 patch 里最长
   的新增行，文件取自第一个 `+++ b/` 头。对一个改多个文件的 patch，两者可能分属
   不同文件，于是这个检查**永远不可能通过**。现在新增行按文件分段收集，marker 与
   文件一定同源。
2. **scoped package 在 pnpm store 里的目录名算错了。** 旧算法剥掉结尾的 `@name`，
   对 `@scope/name` 会把整个名字剥掉，剩下的前缀匹配 store 里**每一个** scoped
   package。pnpm 把 scope 压平成 `@scope+name@version`，查找现在照此计算。
3. **Web 镜像下载 Bun 时没有 CA 证书包。** `node:24-slim` 不带 CA bundle，而 Debian
   的 `curl` **不依赖** `ca-certificates`，于是下载在还没联网时就以
   `curl: (77) error setting certificate file` 失败——镜像构建挂在装 Bun 这一步，
   而源码里没有任何东西能解释为什么。API 镜像是 Alpine，它的 `curl` 依赖
   `ca-certificates`，所以只有 Web 镜像失败。现在装上 CA 包，并加了守卫。

另外还修掉了一个**与运行时无关但会被容器暴露**的缺陷：Web 服务器在**启动过程中**
收到 SIGTERM 时，会因为默认的信号处置而被信号杀死（容器报 143，而不是干净的 0），
因为信号处理器注册在文件末尾——那之前有一个真实的 top-level await。现在处理器先装，
启动期间到达的信号被记录下来，等服务器存在了再执行。实测：在启动后 0.1–0.5 秒
发送 SIGTERM，Bun 从 8 次里死 2 次变成 6 次全干净退出，Node 的剩余窗口只剩 import
解析那一小段。

#### 5. 声明要能被检查

「运行时是用户可以声明的选择」这句话此前散落在启动器、每个服务的启动日志和部署
文件里，是**散文**。散文会漂移，而且漂移的时候没有任何东西会响。

`scripts/lib/runtime-inventory.ts` 把声明收成一份程序可以核对的清单：

| 角色 | 运行时 | 自报家门的事件 | 字段 |
| --- | --- | --- | --- |
| The HTTP API | 可切换 | `api.runtime_identity` | `runtime`/`runtimeVersion`/`runtimePath` |
| The API's SQLite adapter | 可切换 | `api.sqlite_runtime` | `runtime`/`platform`/`usable`/`missingCapabilities` |
| The notification worker | 可切换 | `worker_started` | `runtime`/`runtimeVersion`/`runtimePath` |
| The Web server | 可切换 | `server_listening` | `runtime`/`runtimeVersion`/`runtimePath`/`nodeCompatVersion` |
| The Web development server | 固定在 node | —（它不是本仓库的服务） | — |
| Font preparation | 固定在 node | —（同上） | — |

规则由程序检查，而不是由人记得：

- **固定**的角色必须写明理由（Vite 进程不是本仓库的服务；Bun 忽略
  `--use-system-ca`，冷字体缓存必须信任上游）；
- **可切换**的角色必须带 `runtime` 字段——运行时是**字段**，永远不是**名字**；
- 每个事件名必须**仍然在它所声明的那个文件里**。角色改了事件名，`pnpm
  runtime:inventory` 就失败。

同类的检查还有一处：`pnpm runtime:doctor --json` 把「这台机器上装了什么、这个
平台上哪些组合被拒绝、请求的运行时能不能用」变成 JSON，供部署读取，而不是让人
去读散文。

#### 6. 本轮的证据

| 检查 | 结果 |
| --- | --- |
| 新增测试 | SQLite 能力探测 9 项、关闭生命周期 6 项、patch 完整性 10 项、Web 探针 9 项、Web 运行时 5 项、运行时清单 17 项、危险组合 5 项、doctor 命令行 8 项、容器镜像守卫 9 项、Web 生命周期 10 项 |
| Web 运行时自报 | Bun → `"runtime":"bun","runtimeVersion":"1.4.5"`；Node → `"runtime":"node","runtimeVersion":"24.23.0"`（事件名相同） |
| 新增命令 | `pnpm patches:check`（3 个 patch 全部确认落树）、`pnpm runtime:inventory`（6 个角色，0 漂移）、`pnpm runtime:doctor --json` |
| 全量测试 | Node root：**3921 用例、3445 通过、0 失败**；Bun root：**3921 用例、3445 通过、0 失败**（同一份文件，两个 runner） |
| 运行时一致性 | `pnpm runtime:parity`：12 个探针在 Node 与 Bun 下**逐条相同** |
| 代码量 | 生产新增 **4047 行**（净 4026）；去重后的可执行新行 **1270 行**；保守口径 **1132 行**——三个口径都 ≥1000（**该轮收尾时的计数**；第七轮修正了新增行的统计口径，见 §J.4d） |

### J.4d 第三轮迁移：连接生命周期与 Web 层运行时对照（T7，2026-12-06 实现）

T6 把运行时变成了可声明的选择，但**没有回答**「切换之后是安全的吗」。T7 的起点
是一个被 Bun 门禁漏掉的失败：`bun scripts/test-bun.ts web` 给出 **293 通过 /
18 跳过 / 7 失败**，七个失败全是 `ECONNRESET`；同样这批用例在 Node 下全绿。

#### 1. 根因：服务端在说谎

用裸 socket 抓原始响应（`/tmp/bun02/raw2.mjs`）可以看到：**Node 与 Bun 的 Web
服务都回答 `Connection: keep-alive`，随后 socket 被关掉**。

关掉它的是 Web 自己的 intake 层（`apps/web-rr/upstream/intake.ts`）：响应先结束，
而请求体**没人读**，于是 intake 必须销毁请求（否则那些字节会变成下一条请求）。
**销毁是对的，说 keep-alive 是错的。** 客户端把这条连接放回池里，下一条请求于是
`ECONNRESET`。

四组对照实验把因果链钉死（每一步只改一个变量）：

| 实验 | 结果 | 结论 |
| --- | --- | --- |
| 修掉「说谎」，其余不动 | 声明变 `connection: close`，socket 仍被关 | **声明与行为一致**，客户端不再复用 |
| 只关掉 intake 的 `request.destroy()` | socket **不再**被关（仍是 keep-alive） | 关闭确实来自 intake 的销毁 |
| 两者都关 | socket 不再被关，但 body 仍在 socket 里 | 「不销毁」不是答案——字节会变成下一条请求 |
| 生产 Web 进程内、写响应头的那一刻 | `{"didRead":false,"ended":false,"complete":false}` | body **确实**没被读，判据成立 |

真正读了 body 的写入路由（`POST /api/auth/login`）在两个运行时下都回答
`keep-alive`，连接照旧复用——这条纪律**只**作用于「拒绝且没读 body」的路径。

#### 2. 两个运行时在判据上完全一致

`readableDidRead` / `readableEnded` 的语义在 Node 24.23.0 与 Bun 1.4.5 下**逐条
相同**（实测：未读 → `false/false`；读到末尾 → `true/true`；读了一半 →
`false/false`）。所以连接纪律**不依赖运行时**，不需要任何运行时分支。

#### 3. 本轮的证据

| 检查 | 结果 |
| --- | --- |
| 新增测试 | 连接纪律 11 项、连接生命周期契约 12 项、Web 连接生命周期 5 项、Web 运行时对照 12 项、审计计数规则 8 项 + 3 项守卫、CI 策略 13 项 |
| **Bun `web` 组** | **318 → 323 用例；305 通过 / 18 跳过 / 0 失败**（修复前 293/18/**7**） |
| **Node `web` 组** | 323 用例；**305 通过 / 0 失败**——与 Bun **逐条相同** |
| 全量测试 | Node root：**3970 用例、3494 通过、0 失败**；Bun root：**3970 用例、3494 通过、0 失败**（同一份文件，两个 runner） |
| `web-http` 组 | 592 用例；592 通过 / 0 失败（Node 与 Bun 同） |
| 新增命令 | `pnpm runtime:web-parity`——两个生产 Web 进程并排对照 |
| 并排对照 | 3 个连接生命周期探针 + 6 个回答探针，**0 差异**（修复后） |
| 对照的**反证** | 撤掉修复后同一命令报 **4 条差异**，并以退出码 1 退出 |
| CI 闸门 | Bun 的 `bun-pilot` 作业新增 `bun scripts/test-bun.ts web`；新增 `pnpm runtime:web-parity` 步骤 |
| 代码量 | 生产新增 **5240 行**（净 5219）；去重后的可执行新行 **1582 行**；保守口径 **1410 行**——三个口径都 ≥1000 |
| 计数口径修正 | 新增行的统计从「git diff 索引内路径」改为「基线不存在的路径按全量计入」，修正后**未提交态与已提交态给出同一组数字**（5215 = 5215） |

#### 4. 为什么这道缺陷能活一整轮

两个原因，都已修：

1. **服务端在说谎**（根因）——已由 ADR 0062 的连接纪律关闭。
2. **`web` 组从未在 Bun 下跑过**——Bun 的 pilot 只跑 `packages/web-http` 与
   `root`。七个真实失败因此从未出现在任何一份 CI 报告里。现在 `web` 组进入 Bun
   门禁，与 Node 门禁跑**同一批**文件。

#### 5. 新增的对照闸门能抓住这一类

`pnpm runtime:web-parity` 在**裸 socket** 上测连接生命周期（`fetch` 的连接池会
把要测的东西藏起来，而连接池正是两个运行时的差异所在）。撤掉修复后它报出的
四条差异**逐条指名**了违约：

```
lifecycle:crawl resource refuses a write
  the response promised a reusable connection and the server closed it anyway
```

#### 6. 本轮自己的闸门抓到了三道**新**缺陷

把 `web` 组放进 Bun 门禁之后，闸门立刻开始还债——它抓到的第一件事不是生产代码
的缺陷，而是**本轮自己的测量代码**的缺陷。这几处都值得写下来，因为它们的形状
和 BUN-02 一模一样：**一份报告如果偶尔说错话，它就什么也没说。**

**6.0 门禁在 CI 里第一次运行就失败了——因为它测量的基线不在检出里。**
新加的守卫要重跑审计工具，而工具是**对着基线提交 `a4a8039` 量差异**的。
`actions/checkout` 默认是**浅克隆**，那个提交根本不在里面，于是工具在
`git ls-tree` 处崩掉，`verify` 作业——**唯一的 required check**——红了。
三处修法：

1. 跑 root 组的作业（`verify`、`bun-pilot`、`full-local-suite`）改为
   `fetch-depth: 0`（仓库的 `.git` 只有 9.2 MB，全历史很便宜），于是守卫在 CI
   里**真的跑**。
2. 工具在基线缺失时抛出**能读懂的错误**（「基线提交不在这个 clone 里，先
   `git fetch --unshallow`」），而不是从 diff 中途抛出 `fatal: not a tree object`。
3. 守卫在基线缺失时**带理由地跳过**（和没有数据库时跳过 PostgreSQL 用例是同一个
   形状），并且 `scripts/ci-policy.test.ts` 里另有一道守卫盯着那三处
   `fetch-depth: 0`——**一道可以被悄悄关掉的守卫不是守卫**。

这三处合起来是同一句话：**「检查跑过了」必须能被验证，而不是被假定。**

**6.1 探针在关闭到达之前就采样了连接状态。**
响应与随后的关闭是**两个事件**，后一个晚大约一毫秒到达。探针却在「响应刚被
解析出来」的那一刻采样，于是把一个**正确关闭**的服务器报告成「保留了连接」。
Node 下几乎不复现，Bun 下**间歇性**失败——被 Bun 全量测试抓到（12 次里中 2 次）。
修法是：采样之前先给关闭一个**宽限期**（60 毫秒，关闭一旦到达就立刻返回）。
回归测试用一台**延迟关闭**的服务器把间隔拉宽，于是「撤销修复 → 每次都失败」
（实测 8/8），而不是「偶尔失败」。

**6.2 审计的代码量统计漏算了本轮新建的生产文件。**
`rawMovement` 只读 `git diff --numstat`，而 **git 的 diff 只认索引里已知的路径**——
迁移**新建**的生产文件在提交前完全不被计入。于是「新增行数」被系统性低估
（本轮 4 个新生产文件共 1112 行未计），而且**同一份交付会随是否已提交给出两个
数字**，小的那一个被发布。现改为：基线不存在该路径时按文件全量计入，修正后
**未提交态与已提交态给出完全相同的数字**（5215 = 5215）。

这三处现在都有**回归守卫**：计数规则有 8 项单元测试；审计产物与工具输出的一致性
有 3 项守卫，产物一旦对不上工具就**构建失败**，而不是悄悄发布一个对不上的数字；
那三处 `fetch-depth: 0` 由 `scripts/ci-policy.test.ts` 盯着，撤掉任何一处都会
让 CI 失败。

这几道缺陷合起来说明同一件事：**门禁的价值不在于它抓到了多少，而在于它抓到的
是不是你本来会漏掉的东西。** BUN-02 藏在「Bun 从不跑 `web` 组」后面；这几道藏在
「Bun 跑 `web` 组」后面——而其中一道，是门禁自己第一次运行就撞上的。

### J.4e 第四轮迁移：API 的传输层契约（T8，2026-12-07 实现）

T7 让 **Web 层**的连接生命周期变成「声明与行为一致」。**API 层**的同一个问题一直
没有被问过，而 API 才是那个先拒绝、不读 body 的服务。T8 的起点是同一个方法：
**裸 socket**。

#### 1. 先量出来：4 处差异，而且是确定的

`pnpm runtime:parity` 比较 API 的**答案**，不比较**到不了应用的请求**，也不比较
传输层对连接的承诺。16 个原始字节请求，两个运行时有 **4 处不同**：

| 请求 | Node | Bun |
| --- | --- | --- |
| `OPTIONS *` | `404` + JSON 信封，`keep-alive` | `400`，**无 body**，`close` |
| `OPTIONS *` 带 body | 同上 | 同上 |
| 畸形 chunk | `400`，**无 body** | `401` + JSON 信封 |
| 未知 `Transfer-Encoding` | `400`，**无 body** | `401` + JSON 信封 |

两个运行时**各自**连续 5 次结果完全一致，所以这不是抖动，是**确定性的**契约差异。

#### 2. 根因：API 没有接管 `clientError`，于是运行时拥有协议错误

`clientError` 是 `node:http` 里「解析器拒绝了这个请求」的标准出口。API 从来没有
监听它，于是这个答案由运行时给出，而两个运行时给出的方式不同：Node 的默认行为
写一个**没有 body** 的 `400` 然后关连接；Bun 的默认行为**什么都不写**，让应用
的答案（`401`）走到线上。

更糟的是**谁先到**也不一样：

```
Node: app:start async → clientError → app:answer(401)   // 线上：一个答案都没有
Bun:  app:start async → app:answer(401) → clientError   // 线上：401
```

Node 在应用那条异步链跑完之前就抛出解析错误，应用随后写出的 `401` 被丢弃，客户
端收到的是一个**没有响应**的连接。

#### 3. 传输层对连接的承诺，在没有读 body 的路径上是空的

API 的「没读 body 就关连接」纪律（ADR 0058）只挂在**会看 body** 的路径上。
`/health`、`/metrics`、`/ready`、404、405、因缺凭证被拒的**读**请求——这些路径
从不读 body，却照旧回答 `Connection: keep-alive`。这与 ADR 0062 在 Web 层找到的
**是同一条缺陷**：服务器声称会复用连接，而连接上留着没人读的字节。

#### 4. 修法：传输层拥有协议错误的答案（ADR 0063）

- **协议错误由传输层写**：`400` + API 自己的错误信封 + `connection: close` +
  `x-request-id`。星号形式的目标由**应用**回答同一个错误——因为它在 Node 的解析
  器里合法、在 Bun 的解析器里非法，答案不能取决于解析器放不放行。
- **超时不是解析错误**：`408 Request Timeout`，无 body——两个运行时默认就写同样
  的字节，API 保留这个既有契约。
- **一个连接最多一个答案**：超时之后解析器还会再报一次解析错误，两个答案就是
  协议违规。
- **没读 body 就关连接**由传输层统一执行，挂在 `writeHead` 与 `end` 上，而不是
  挂在各个回答点上。

#### 5. 新增的对照闸门，以及它真的能抓住

`pnpm runtime:api-wire-parity`（ADR 0063）起两个 API 进程，用裸 socket 打 12 个
探针，比对**线上字节**：状态行、header **集合**（顺序不是契约）、body、连接是否
关闭。

| 状态 | 差异数 |
| --- | ---: |
| 修复前 | **20** |
| 修复后 | **0** |

修复前的 20 处差异覆盖：星号形式（状态、4 个 header、body、连接行为）、畸形 chunk
（状态、4 个 header、body）、未知 transfer-encoding（同）。也就是说，**撤掉修复，
同一道闸门会红**。

#### 6. 这一轮自己发现的回归：超时契约被顺手改掉

第一版实现把 `clientError` 一律写成协议错误，`api-unit` 组立刻抓到一个回归：
`service-operations.test.ts` 断言接收期限到了要得到 `408 Request Timeout`，而新
实现给了 `400`。

根因是**超时也走 `clientError`**（`code = ERR_HTTP_REQUEST_TIMEOUT`），两个运行时
的默认行为都认这个码并写 `408`。于是超时被单独分出来，保留既有字节。顺带发现
**超时之后解析器还会再报一次解析错误**（`HPE_INVALID_EOF_STATE`），所以还需要
「一个连接最多一个答案」这条规则。

#### 7. 第五轮补上的那一处：Bun 的**两个答案**

本节以上是第四轮（T8）的结论。第五轮在同一道闸门上又抓到一处**只在 Bun 下**出现
的差异：

| 请求 | Node | Bun（修复前） |
| --- | --- | --- |
| 声明 7 字节却发 8 字节 | 一个答案 | **两个答案**（应用的 `400` + 传输层的 `400`） |

根因：客户端多发的那个字节被解析器当成了**下一个请求**的开头，于是解析器报错。
Node 在应用的答案**之前**报错（传输层不写，应用的答案上线）；Bun 在应用的答案
**之后**报错，于是传输层又写了一个——同一条连接上两个 HTTP 答案。

顺着这条线量下去，发现**上一轮那条规则本身不够**：

```
Node: request → clientError → 应用答案
Bun:  request → 应用答案 → clientError
```

「谁欠着答案」这条规则在 Bun 下**判错了**：Bun 报错的时候应用已经不欠答案了。
而畸形 chunk 与未知 transfer-encoding 在两个运行时下拿到的是**应用的 `401`**——
一个关于**根本没到**的请求的答案。

规则改成「**解析器拒绝了什么**」，判据是**请求本身**的状态，两个运行时一致：

| 请求 | `complete` | `destroyed` | 谁写 |
| --- | --- | --- | --- |
| 普通读 / 带了 body 的读 | true | false | 应用 |
| 畸形 chunk / 未知 transfer-encoding | **false** | **true** | **传输层** |
| body 比声明的长 | true | true | 应用 |

只看 `complete` 不够：「body 还没到」也是 `complete === false`，而那种请求应用**正
当**先答（`401`）。必须一起看 `destroyed`——那是「解析器放弃了它」。

Bun 的解析错误比应用的答案**晚**到，所以传输层把「消息没到齐」的请求的答案**压
后一轮事件循环**（`setImmediate`）：Bun 的解析错误在微任务队列排空之后、
`setImmediate` 之前到，正好赶上；Node 的解析错误在解析的当下就到，压后不影响结
果。普通请求的 `complete` 已经是 true，答案**不压后**。

结果：畸形 chunk 与未知 transfer-encoding 在**两个运行时**下都得到 API 自己的
`400 BAD_REQUEST`（带错误信封），**不是**应用的 `401`；多发字节的请求在两个运行
时下都**只有一个**答案，而且那条被解析器弄坏的连接**都被关掉**（它已经不同步，
不能复用）。

#### 8. 这一轮的证据

- `apps/api/src/transport/rest/protocol.test.ts`：**21 项**（传输层契约的单元测试）
- `apps/api/src/transport/rest/protocol-wire.test.ts`：**8 项**（裸 socket 的线上
  行为；撤掉「传输层顶掉应用答案」这条修复后 **2 项**失败）
- `scripts/lib/api-wire-parity.test.ts`：**14 项**（比较逻辑，每一项断言**具体的**
  差异）
- `apps/api/src/infrastructure/service-operations.test.ts`：**5 项**（既有超时契约）
- `pnpm runtime:api-wire-parity`：**12 个探针**，Node 与 Bun **0 处差异**
- `api-unit` 组：**944 项全绿**（Node 与 Bun 逐条相同）
- 全量测试：Node root 与 Bun root **各 4013 用例、3537 通过、476 跳过、0 失败**
  （两次运行的 `PATH` 相同，见下文第 9 条）
- 代码量：生产新增 **6411 行**（净 6384）；去重后的可执行新行 **1844 行**；保守口径
  **1658 行**——三个口径都 ≥1000，产物 `satisfied=true`

**撤掉修复时闸门会红**（两条都验过）：

| 撤掉什么 | 谁抓到 |
| --- | --- |
| 传输层不再顶掉应用的答案 | 裸 socket 线上测试 **2 项失败**（两个运行时都是） |
| 传输层不再关掉被解析器弄坏的连接 | `runtime:api-wire-parity` 报 **1 处**差异（连接开/关不同） |

#### 9. 一条测量纪律：两边的 `PATH` 必须一样

本轮第一次量「Node root 与 Bun root 是否逐条一致」时，两边差 **11 个用例**：Node
3959/3476/483 跳过，Bun 3970/3494/476 跳过。追下去发现**不是 runner 的差异**，而是
**环境的差异**：Node 那次运行的 `PATH` 上**没有 Bun**，于是
`Bun starts a script under Node.js when it is asked to` 这一条按设计跳过
（`# Bun is not installed`），另有几条同类的用例一起跳过。

把 `PATH` 变成两边一样之后，两边**逐条相同**：

| 运行 | 用例 | 通过 | 跳过 | 失败 |
| --- | ---: | ---: | ---: | ---: |
| `node scripts/test.ts root` | **4013** | **3537** | **476** | **0** |
| `bun scripts/test-bun.ts root` | **4013** | **3537** | **476** | **0** |

这条纪律要写下来，否则下一次「两个 runner 不一致」的结论可能只是**环境不一致**。
审计里记录的用例数，只有在两次运行的 `PATH` 相同时才可比。

### J.4f 第五轮迁移：Web 层的传输层契约（T9，2026-12-08 实现）

第四轮（T8）把 **API 层**的传输层契约定下来了。**Web 层**从来没有被这样问过：
它的**答案**被比较过（T7），它的**连接纪律**被统一过（T7），但**传输层本身**——
那些**根本到不了应用**的请求——从来没有被并排对照过。

这一轮先把它问出来。新增 `pnpm runtime:web-wire-parity`（两个**生产** Web 进程，一
个 Node、一个 Bun，一串**裸 socket** 请求），第一次跑出 **9 处**线上字节差异。

#### 1. 九处差异分成四类，每一类的根因都不同

| 类别 | 位置 | Node | Bun |
| --- | --- | --- | --- |
| **状态行** | `200` | `HTTP/1.1 200 `（**短语为空**） | `HTTP/1.1 200 OK` |
| **状态行** | `405` | `HTTP/1.1 405 `（**短语为空**） | `HTTP/1.1 405 Method Not Allowed` |
| **canonical 答案的 header** | 星号形式 | 带 4 个浏览器安全 header | **不带** |
| **canonical 答案的 header** | 星号形式的请求 id | **没有** | 有 |
| **canonical 答案的 header** | 畸形 chunk 的 `allow` | **没有** | 有（`GET, HEAD`） |

#### 2. 根因之一：状态行的短语由调用方给，Node 不补，Bun 补

`writeHead(200, "OK", headers)` 会把 `statusMessage` 设成 `"OK"`；
`writeHead(200, headers)`（**两参数**形式）**不会**——而 React Router 的
`sendResponse` 走的是**三参数**形式，中间那个短语来自 Fetch `Response` 的
`statusText`，默认是**空字符串**。Bun 则**自己**按状态码补上标准短语。

于是同一个应用、同一个请求，两个运行时给出**两个状态行**：一个带短语，一个不带。

而且**只包 `writeHead` 和 `end` 不够**：Bun 的压缩中间件会**自己**调
`this.writeHead(this.statusCode)`（**单参数**形式），那一次调用绕过了对「参数里
带短语」的判断。所以守卫必须包住 `writeHead`、`write`、`end` **三个**出口。

修法：短语由**传输层**补（`standardReasonPhrase`），调用方自己给了短语就用它自己
的。补的时候还要注意两参数形式——`writeHead(status, headers)` 的第二个参数是
**header 集合**，不能拿它当短语的位置。

#### 3. 根因之二：canonical 答案**合并**了应用的 header

`writeHead(status, headers)` 是**合并**语义，它**不会**清掉之前 `setHeader` 设过的
同名 header。而两个运行时到达这个状态的**路径不同**：

- **Node**：解析器在**应用的 handler 之前**抛错——应用**根本没跑**，response 上
  **没有**任何 header。
- **Bun**：应用的 handler **先跑完**——应用的 `Allow: GET, HEAD` 已经**挂在**
  response 上了。

于是 Bun 的 canonical `400` **带着应用的 `allow`** 上线，Node 的**不带**。

修法：canonical 答案在写出去之前，先把 response 上**已经有的 header 全部摘掉**
（`clearResponseHeaders`）。同样的道理，星号形式的 canonical 答案在**设置浏览器
安全 header 之前**写出。

#### 4. 根因之三：Web 层**没有**接管 `clientError`

`clientError` 是 `node:http` 里「解析器拒绝了这个请求」的**标准出口**。Web 层从
来没有监听它，于是这个答案由**运行时**给出，而 Web 层比 API 层**更糟**一层：API
层的应用有自己的 `400` 信封可以顶上来，Web 层的应用是 React Router，它对「请求根
本没到」的回答是**框架自己的** `404`/`405`。

修法与 ADR 0063 同构：Web 层自己拥有协议错误的答案，新增
`packages/web-http/src/protocol.node.ts`（`@no-wave/web-http/protocol`）。

#### 5. 一条判据不能直接照抄：`request.complete` 对**无 body** 的请求**太晚**

ADR 0063 的判据是「`complete` 与 `destroyed` 一起看」。这一条**不能**照抄到 Web
层：`request.complete` 说解析器是否把消息读完了，但它只在**请求流结束**时才被设
置，而一个**不读 body** 就回答的 handler 跑在那**之前**。所以在 handler 里，
`complete` 对一个普通 `GET` 仍然是 `false`——一个拿它当「消息到齐了」的判据的传
输层，会把**每一个**无 body 的答案都扣住不放。

Web 层的判据改成两个信号合起来：

- **没有声明 body**（无 `content-length`，或 `content-length: 0`）→ 消息在 header
  齐的那一刻就**到齐了**。`content-length: 0` 是「声明没有 body」，**不是**一个
  body——反向代理和 API 网关会给无 body 的请求加这个 header。
- **声明了 body** → 消息在解析器说 `complete` 时才到齐。

#### 6. 顺带修掉的一处：日志里的端口**在说谎**

`server_listening` 报的是**配置**的端口。而 `PORT=0` 是「让内核选一个」，配置端口
是 `0`——一个说 `port: 0` 的日志行是在说谎，照着它连的人连不上。现在报的是
**真正在监听**的端口（`server.address().port`）。

#### 7. 这一轮的证据

- `packages/web-http/test/protocol.test.ts`：**20 项**（传输层契约的单元测试）
- `apps/web-rr/test/protocol-wire.test.ts`：**10 项**（裸 socket 的线上行为；跑的是
  **真实的生产 Web 进程**）
- `scripts/lib/web-wire-parity.test.ts`：**13 项**（比较逻辑，每一项断言**具体的**
  差异）
- `pnpm runtime:web-wire-parity`：**12 个探针**，Node 与 Bun **0 处差异**
- 全量测试：Node root **4046 用例、3570 通过、476 跳过、0 失败**
- 代码量：生产新增 **7895 行**（净 7866）；去重后的可执行新行 **2021 行**；保守口径
  **1822 行**——三个口径都 ≥1000，产物 `satisfied=true`

#### 8. 闸门**真的能抓住**：把修复逐条撤掉

| 撤掉什么 | 谁抓到 |
| --- | --- |
| 短语不再由传输层补 | `runtime:web-wire-parity` 报 **2 处**差异（两个状态行） |
| canonical 答案不再摘掉应用的 header | 报 **1 处**差异（`allow`） |
| 星号形式不再在安全 header 之前回答 | 报 **4 处**差异（安全 header 与请求 id） |
| 传输层不再接管 `clientError` | 裸 socket 线上测试**失败**（框架的 `404`/`405`） |

#### 9. Bun 全量里的**偶发**失败（与本轮无关，但记录下来）

本轮跑 `bun scripts/test-bun.ts root` 时出现过**两次**偶发失败，两次**都不是**同一
个用例：一次是 `two actual monitor processes serialize the whole scrape …`，一次是
`preflight runs without dependencies and provides actionable Node instructions`。在
**clean main**（`/tmp/pr456`）上复跑 Bun 全量，同样偶发失败，且**失败的用例又不一
样**。单独重跑这些用例**连续 3 次全绿**。

结论：Bun 的全量套件里有**时序敏感**的用例，在机器负载高的时候会偶发失败。
**CI 不跑 Bun 全量**（`ci.yml` 的 `verify` 作业跑的是 `pnpm test`，即 Node），所以
这不影响 CI 的门禁；但**审计里 Bun 的用例数只有在两次运行的 `PATH` 相同时才可比**，
而「偶发失败」这件事本身与「两个 runner 不一致」是两件事，不能混为一谈。

### J.4g 第六轮迁移：运行时能力声明变成双运行时闸门（T10，2026-12-08 实现）

`scripts/lib/runtime-capabilities.ts` 是仓库里最后一张**没有被机器检查过**的运行时
声明表。它写着两个运行时在十一个能力上的差别，每一条都附「在 Node.js 24.23.0 和
Bun 1.4.5 上实测」——但**散文不会大声地过时**。

#### 1. 闸门的三段结构

| 文件 | 职责 | 关键性质 |
| --- | --- | --- |
| `scripts/lib/capability-probes.ts` | 探针框架：只**问**，不下结论 | 探针只把**程序打印的值**读回来 |
| `scripts/lib/capability-measurements.ts` | 十一个能力的具体测量 | 每个探针问**行为**，不只是**旗标** |
| `scripts/lib/capability-expectations.ts` | 每个能力在两个运行时下的期望值 | 期望值**由人改**，闸门不自己改 |
| `scripts/lib/capability-gate.ts` | 测量 vs 期望，以及两个运行时之间 | 三种差异：期望不符 / 意外差异 / 缺测量 |
| `scripts/runtime-capabilities.ts` | `pnpm runtime:capabilities` 命令 | 退出码 `0` 一致 / `1` 有差异 / `2` 用法错 |

#### 2. 闸门第一次跑就抓到表里的三条错

| 能力 | 表里写的 | 实测（Bun 1.4.5） | 处理 |
| --- | --- | --- | --- |
| `watch-preserve-output` | 旗标**不存在**，传入会启动失败 | 旗标**被接受**（Bun 接受任何旗标），只是不理解 | 失败断言删掉；补上「Bun 不拒绝不认识的旗标」这条新能力 `unknown-flag` |
| `env-file-if-exists` | **静默忽略** | 跳过旗标后**把文件当程序跑**，进程以 `ReferenceError` 结束 | 措辞改准；探针新增 `ranTheFileAsTheProgram` |
| `connection-reuse` | Bun 的 `fetch` 会把坏连接变成 `ECONNRESET` | Bun 1.4.5 **和 Node 一样**会重试 | 这条差异**已消失**；表按实测改写并注明 |

#### 3. 探针补上表里**没写**的两条差别

| 能力 | Node | Bun | 怎么量的 |
| --- | --- | --- | --- |
| `watch` | 重启**换新进程** | 重启在**原进程**里重跑，全局状态留着 | 被看的程序把自己的 PID 写进文件，比对两次的 PID |
| `test-runner` | `node --test` **每文件一进程**，全局不泄漏 | `bun test` **默认一进程跑所有文件**，全局泄漏 | 第一个文件设全局，第二个文件报告看没看见 |

`watch` 的**触发集合**两边**一样**（依赖变了都重启、无关文件变了都不重启、传递依赖
变了都重启）——差别在**重启发生在哪个进程**。`--isolate` 能消掉 Bun 的全局泄漏，
但它是**线程**隔离：PID 相同，全局变量不泄漏。

#### 4. 闸门**真的能失败**

把 `watch` 的期望值改成错的：

```
$ node scripts/runtime-capabilities.ts
The two runtimes no longer behave the way the repository says (1 differences):
- watch (expected-value)
    bun was expected to produce true for "restartedInANewProcess", and produced false.
$ echo $?
1
```

#### 5. 平台不能测的就说**不能测**

`sqlite-close-under-windows` 在 Linux 上被列进「此处不可测」，写明原因，**既不算
通过也不算失败**。

Windows CI 上第一次真的量到这条能力时，量到的结果和表里写的不一样，于是**闸门按
设计失败了**（这正是它存在的理由）。查下来的结论是**探针问错了对象**：缺陷说的是
「`close()` 之后文件仍然被锁住」，探针问的却是「`close()` 有没有抛异常」——
Node.js 走 `sqlite3_close_v2`，永远不会报 `SQLITE_BUSY`，两个运行时于是都「没抛」，
探针把缺陷的**存在**误报成了**不存在**。探针改成量「文件能不能被删掉」，四种结局
（`released` / `busy` / `failed` / `unknown`）不变，判定仍然只在一个纯函数里决定。

同一次 Windows 运行还量出一条**表里没有**的差异：Bun 的 `--watch` 在 Windows 上
**没有因为依赖文件改变而重启**。闸门把它报成 FAIL（`unexpected-difference`），
并且报告里带上了 watcher 自己的输出——诊断信息以前**被记录了但没有出现在报告里**，
这一轮把它补上了。

> **更正三（探针问错了对象，第二次）**：watch 的失败**不是** Bun 的行为，而是**探针
> 把路径摆错了位置**。Windows 报告里 Bun 的 watcher 自己说了话：
> `File C:\Users\runneradmin\AppData\Local\Temp\...\entry.mjs is not in the
> project directory and will not be watched`。Bun 的 Windows watcher **只监听进程
> 工作目录之内的路径**，而它判断「在不在里面」的方式是**按字符串比较前缀**。Windows
> 上一条路径有**两种拼法**：`TEMP` 环境变量给的是短名
> （`C:\Users\RUNNER~1\...`），而操作系统解析出来的路径是长名
> （`C:\Users\runneradmin\...`）。探针把文件放在短拼法里，Bun 把它们解析成
> 长拼法，于是**同一个目录**被当成了两个，文件被判为「不在项目目录里」。
>
> 修法不是放宽期望，而是**让探针只用一种拼法**：临时目录先 `realpath` 成规范形式，
> 探针的文件、进程的工作目录、以及 Bun 解析出来的路径于是三者一致。Node 不受影响
> ——它不拿工作目录做前缀比较。

同样地，**SQLite 那条**也在 Windows 上量到了**缺陷不再复现**的事实（Bun 1.4.5
释放文件），期望因此从 `busy` 改成 `released`，并且从「允许两者不同」改成
「要求两者相同」。

> **更正五（平台本身就是期望的一部分）**：探针修好之后，Windows 量到的 `watch`
> 答案**和 Linux 不一样**——Node 在两边都换新进程，Bun 在 POSIX 上换新进程、在
> Windows 上**换新进程**（那里没有 `execve`，Bun 只能终止进程再另起一个）。
> 于是「两个运行时在这条能力上不同」这句话**只对 POSIX 成立**。期望表因此带上
> **平台**这一维（`windows:` 块在 Windows 上整体替换通用期望，少写一个值就会
> 变成「没人期望的值」而大声失败），静态能力表里「两者答得是否一样」改由
> **行为**（`behaviour`）决定——Windows 上两者的**句子**不同、**行为**相同，
> 说「有差异」就是假的，所以 doctor 在 Windows 上不再列出 `watch`。
>
> **更正四（同一个问题，第三次）**：仓库里有**两处**在回答「这个文件能不能运行」。
> 探针框架按**扩展名**回答（Windows 上没有可执行位，可执行位在那儿等于「文件存在」），
> 运行时查找却去问操作系统——于是**一个文本文件**在查找那边被当成了程序。现在这条
> 规则**只有一处**（`scripts/lib/runtime-target.ts`），平台是参数，两条规则在测试里
> **都被问到**。跟着一起改掉的还有最后一个 POSIX 专属假设：写一个假的 Bun 的那个
> 测试现在在 Windows 上写 `bun.exe`——那才是 Bun 在 Windows 上的名字。
>
> **更正六（这一轮：猜测被 Windows 实测推翻）**：`watch-exit` 的 Windows 期望原本
> 写的是「两个运行时在 Windows 上**一致**」。理由看起来很顺：Windows 没有 `execve`，
> Bun 只能终止进程再另起一个，所以被监视的程序跑在**自己的进程**里、干完活就结束，
> 与 Node 一样。**Windows CI 实测不是**：Bun 的 watcher 在 Windows 上**同样**让程序
> 活着，直到源码变化。真正在 Windows 上多出来的是**另一半**——**信号无法投递给另一个
> 进程**，`SIGTERM` 直接终止程序，所以两个运行时都不会等一次完成的关闭。
>
> 于是 `watch-exit` 的 Windows 期望改成了：Node `endedOnItsOwn=true`、
> Bun `endedOnItsOwn=false`，两者 `waitedForTheProgramToEnd=false`，
> `sameAcrossRuntimes=false`——**差别在两个平台上都存在，形状不同**。
>
> 这一条纠正与前面三处**不同**：不是探针问错了对象，而是**期望本身猜错了**。闸门
> 如实报出差异，而差异本身没有错，错的是我们写在表里的那句话。这也说明为什么报告
> 必须能被读到：Windows 那次失败的日志与产物存储都回 EOF，PR 评论又需要
> pull_request 事件（这条作业也在 push 上跑，那里没有 PR 号），于是失败的作业等于
> 没说。能力报告因此多写一份 **annotation**——那是唯一一条通过普通 API 就能读到的
> 通道，每个没成立的 capability 一条，写清**实测到了什么**与**期望是什么**。
>
> 这几处纠正有一个共同点值得记下来：它们**都不是「运行时有问题」**——前几处是
> 「探针问错了对象」，这一处是「期望猜错了」。闸门能报出「失败」，只是失败**指向的
> 地方**未必是错的那一处；真正把它掰回正的是报告里**运行时自己说的话**
> （watcher 的警告、驱动的释放结果、以及那个 `exit` 标记的顺序），而不是闸门的判断。

#### 6. doctor 说出**哪些差异是量过的**

`pnpm runtime:doctor` 现在在每条差异后面标 `measured by \`pnpm runtime:capabilities\``、
`measured by ... on another platform` 或 `written down, not measured`。目前 11 条能力
**全部**有探针覆盖。

#### 7. 代码量

| 口径 | 本轮前 | 初版（2026-12-08） | 质量返工后（2026-12-04，PR #459） | 本轮后（2026-12-10，PR #460） |
| --- | --- | --- | --- | --- |
| 原始新增行 | 7895 | 9757 | **11208** | **11367** |
| 可执行生产代码 | 2021 | 2537 | **2898** | **2918** |
| 保守口径 | 1822 | 2305 | **2647** | **2667** |

门槛是 2000 行。初版新增约 600 行可执行生产代码；质量返工再增约 260 行——
这些行买到的不是功能，而是**闸门自己的可靠性**：四种状态、六类比较分支、
超时与启动失败的区分、临时目录的清理、跨运行时比较的真正启用。

#### 8. 质量返工的验收手段：负向注入

`scripts/lib/capability-injection.test.ts` 把**故意制造**的缺陷注进**真实测出来的值**
里，然后要求闸门**准确失败**：期望不符、字段缺失、类型错误、探针无结果、
探针超时/没启动/抛异常、没人计划过的跨运行时差异、探针测到但期望没写的值、
只有一个运行时测到的值——共 8 类。同时要求**已知的**差异**必须不失败**。

返工期间这套测试自己抓到一个**真的**缺陷：多个探针与两个运行时共用一个目录时，
watcher 的运行记录和测试运行器的观察结果**互相污染**，答案取决于探针运行顺序。
现在每个「能力 × 运行时」有自己的目录。

### J.4h 第七轮迁移：HTTP 生命周期审计（T11，2026-12-10 实现）

前六轮把**契约**定下来了：两个运行时对同一个请求给出**同一个答案**，连接上**只有
一个答案**，声明了 `close` 的连接**真的**关上。这一轮不再问「两个运行时一样吗」，
而是问**「这份契约自己站得住吗」**——把传输层从「两个运行时对不对」换成
「**这个答案对不对**」来审。

审的是 Web 层的传输层守卫（`packages/web-http/src/protocol.node.ts`）与 API 层的
同类实现（`apps/api/src/transport/rest/protocol.ts`）。方法是**真实 socket**：
真实的生产 Web 进程、真实的 `ServerResponse`、真实的解析器错误。三个缺陷都是
**先量出来、再改、再证明改对了**。

#### 1. 缺陷一：迟到的应用答案会**第二次写头**，而运行时**抛异常**

Web 守卫在 `clientError` 里**立刻**写出 canonical `400`，然后应用迟到的
`writeHead()` 又走到守卫的 `entry.rejected` 分支，那条分支**又调了一次运行时的
`writeHead`**。此时 header 已经在线上，两个运行时都**抛**（Node：
`Cannot write headers after they are sent to the client`；Bun 的措辞不同）。

API 层**没有**这个缺陷，原因不在代码风格，而在**答案的所有权**：

| | canonical 答案由谁写出 | 应用迟到 `writeHead` 时 header 在不在线上 |
| --- | --- | --- |
| **API** | **应用自己的**响应路径（守卫拦下 `writeHead`/`end`，改写成 canonical） | **不在**——所以那次 `writeHead` **就是** canonical 头，不冲突 |
| **Web** | **传输层自己**（`clientError` 里立刻写） | **在**——所以那次 `writeHead` 是**第二个头**，运行时抛 |

同样的字节、同样的顺序，两个层级给出两种所有权。修法是让 Web 守卫和 API 守卫
**一样**：canonical 答案已经上线之后，迟到的应用答案**安全地丢弃**（no-op），
不写第二个头。API 侧也补了同一条护栏（`headersSent` 时不再写第二个头），
并给 API 的 `write` 补了同样的所有权：canonical 答案有自己的 `content-length`，
迟到的 body 混进去会让客户端读到一个**长度对不上**的 body。

两个守卫的「迟到答案」行为现在一致：**不抛异常、不产生第二个答案**。

回归测试用的是**真实 `ServerResponse`**（不是替身）——替身不会在第二次
`writeHead` 时抛异常，所以替身**证明不了**这件事。断言只问「抛没抛」，不问
「抛的是什么」：两个运行时的措辞不同，问措辞就是问机器。

#### 2. 缺陷二：解析器抱怨**后面**的字节时，应用的答案被**腰斩**

这是本轮**唯一一个客户端看得见**的缺陷。

请求**整个到了**（`webMessageArrivedWhole` 为真），解析器随后抱怨的是**它后面**
的字节。按 ADR 0064 §32，这种情况下**应用的答案成立**，连接在答案上线**之后**
关闭。但 Web 守卫的 `clientError` 无条件调用 `current.release()`，而
`release()` 会 `runtimeEnd()`——**在应用还在写的时候就把响应结束了**。

生产 Web 进程实测（上游被故意拖住，渲染要 5 秒）：

| 客户端发的字节 | 修复前 | 修复后 |
| --- | --- | --- |
| `GET / HTTP/1.1` + `Host` | `503`，**15614 字节** | `503`，**15614 字节** |
| 同样的请求**后面跟一段垃圾** | `200 OK`，**`Content-Length: 0`**，body **空** | `503`，**15614 字节** |

客户端要的是一个 15 KB 的错误页，它拿到的是**一个空的 200**。守卫的注释写着
「应用的答案成立，连接在答案上线之后关闭」——实现和注释说的不是一回事。

修法：`clientError` 在**请求整个到了**的时候**不释放**答案。答案由应用自己写完，
`finish` 事件再把那条被解析器弄坏的连接关掉。API 层本来就是这个行为
（它的 `clientError` 不释放），所以这一处是 Web 层向 API 层**对齐**。

#### 3. 缺陷三：等解析器的那段等待是**忙等**，一个客户端就能占住一个核

Web 守卫等解析器开口，用的是 `setImmediate` **轮询**：

```ts
const releaseWhenTheParserHasSpoken = (): void => {
  /* ... */
  setImmediate(releaseWhenTheParserHasSpoken);   // 一直转到解析器说话
};
```

只要**请求声明了 body 而客户端不发**，应用先答了、答案被扣住，这段轮询就一直转。
生产 Web 进程实测（20 个客户端声明 `Content-Length: 1000` 然后什么都不发）：

| | 3 秒窗口内的 CPU | 客户端拿到的答案 |
| --- | --- | --- |
| **修复前** | **2.95 秒**（≈ 一个核的 **98%**） | **没有**（要等到请求超时） |
| **修复后** | **0.26 秒**（一次性开销；9 秒窗口只有 0.34 秒） | 请求超时时的 `408`（8.1 秒） |

0.26 秒是**一次性**的（框架首次加载路由），不是循环——9 秒窗口只多到 0.34 秒，
剩下的 0.08 秒是超时处理本身。生产默认 `WEB_REQUEST_TIMEOUT_MS` 是 60 秒，
也就是说**修复前**一个客户端开 20 条连接就能占住一个核**一分钟**，而这只需要
「声明一个 body 然后不发」。

轮询换成了**事件**——但**第一次换错了**。换上去的那个信号叫 `readable`，
它确实是事件、两个运行时都发、也确实不占 CPU；可是它**把应用的 body 拿走了**。
CPU 曲线看起来是修好的，代价落在**别的**地方，而且**不落在 CPU 上**。这一段
的修法见下一节。

修复后 CPU 从 2.95 秒降到 0.26 秒，**且**与 wall time 无关。

#### 4. 缺陷四：守卫生成的 `readable` 监听**把应用的 body 拿走了**

上一节把忙等换成了 `readable`。`readable` 是**事件**，两个运行时都发，CPU
也降下来了——可它**不是免费的**：Node 自己的文档写着，`'readable'` **优先于**
`'data'`。一个挂了 `'readable'` 监听的请求**停止流动**，应用的 `'data'` 监听
就再也收不到 body。

Node 的源码说得很直白（`lib/internal/streams/readable.js`）：

```js
} else if (ev === 'readable') {
  if ((state[kState] & (kEndEmitted | kReadableListening)) === 0) {
    state[kState] |= kReadableListening | kNeedReadable | kHasFlowing;
    state[kState] &= ~(kFlowing | kEmittedReadable);   // ← 流动被清掉了
```

真实 socket 实测（Node 24.24.0 与 Bun 1.4.5 **结论相同**）：

| 守卫的监听 | 应用的 `data` 次数 | 应用读到的 body |
| --- | --- | --- |
| 无（基线） | **1** | `bodybody` |
| `end` | **1** | `bodybody` |
| **`readable`** | **0** | **空** |

而且**挂载时机**救不了它：`readable` 先挂、`data` 后挂、`data` 先挂、
`readable` 后挂（晚了 150 ms），**四种组合里只有「晚挂」**能拿到完整 body，
而「晚挂」恰好是生产接线里**用不上**的那种（守卫在框架之前拿到请求）。

生产接线里这一条是致命的：守卫的 `readable` 与 React Router 的 body pump
（`@remix-run/node-fetch-server` 用的是 `req.on("data")` + `req.once("end")`）
抢同一条流，**应用永远等不到 body**，于是**永远不回答**。把守卫退回
`readable` 之后，真实生产 Web 进程实测：

| | 应用读到的 body | 客户端 10.7 秒内拿到的答案 |
| --- | --- | --- |
| **`readable`（上一节的修法）** | **空**（`'' !== 'bodybody'`） | **没有**（线上一个字节都没有） |
| **本节的修法** | `bodybody` | `201`，body 原样回来 |

**这一条比忙等更坏**：忙等至少**自己占自己的核**，看得见；这一条把一个**正常
的 POST 变成一个没有答案的请求**，而 CPU 曲线是平的。

##### 4.1 找一个「不抢 body」的信号：逐条量出来的

守卫要等的其实是「解析器把消息读完了」。逐条量过所有候选：

| 候选 | 为什么不成立 |
| --- | --- |
| `request.complete` | 是**属性**，不是事件。读它就得**轮询**，那就是上一节的忙等。 |
| `request.on("end")` | 只在**应用把 body 读完**时触发。应用要是没读（先答了），就**没有人读**，`end` 永远不来（Node 的 `_dump()` 要等响应结束，而响应正被守卫**扣着**）。 |
| `request.socket.on("data")` | Node **看得见**，**Bun 看不见**。不可移植。 |
| `request.on("readable")` | 本节：抢应用的 body。 |
| `request.on("close")` | 在 `end` 之后，而且连接断了也会发，分不出「读完」和「断了」。 |

##### 4.2 修法：**听解析器自己说话**

Node 的解析器在消息读完的那一刻做**两件事**（`lib/_http_common.js`）：

```js
function parserOnMessageComplete() {
  ...
  stream.complete = true;   // 属性
  stream.push(null);        // 请求自己这条流的结尾
}
```

第二件就是**请求流的 EOF**——「消息到齐」的那一刻。运行时是**在请求对象上**
调 `push` 的，所以传输层只要**盯住这一处调用**就能听见解析器：

```ts
export function watchForWholeMessage(request, onWhole) {
  const original = request.push;
  request.push = function (chunk, encoding) {
    const pushed = original.call(this, chunk, encoding);
    if (chunk === null) onWhole();   // ← 解析器读完消息了
    return pushed;
  };
}
```

这条路径**不碰流的流动**，**不碰应用的 body**，**不轮询**。Bun 做的是**同一件事**、
在**同一个时刻**、可观察到的结果也一样（实测，真实 socket）：

| 场景 | Node 24.24.0 | Bun 1.4.5 |
| --- | --- | --- |
| body 一次写完 | 应用收到 `bodybody`；watch 与 `complete=true` **同一刻** | 同 |
| body 分两次写 | 应用收到 `bodybody`；watch 在**第二段**到达时触发 | 同 |
| body **永不到** | 应用收到 **0 字节**；watch **不**触发；CPU ≈ **0** | 同 |
| 畸形 chunk | watch **不**触发；`clientError` 触发 | 同 |

生产进程实测（20 个客户端声明 `Content-Length: 1000` 然后什么都不发）：

| 窗口 | CPU | 客户端拿到的答案 |
| --- | --- | --- |
| 3 秒 | **0.40 秒** | 没有（要等请求超时） |
| 9 秒 | **0.66 秒** | `408 Request Timeout`，**8075 ms** |

##### 4.3 这一轮的回归，两层

| 层次 | 测试 | 退回 `readable` 之后 |
| --- | --- | --- |
| 单元（**真实服务器 + 真实 socket**） | `the guard leaves the application's body alone` | `'' !== 'bodybody'` |
| **生产**（真实生产 Web 进程 + 裸 socket） | `the production application receives the whole body` | **10.7 秒一个字节都没有** |

对照组也留在仓库里：`the way the transport used to watch the parser took the
body's place`——它把 `readable` 的后果**固定**成一个断言（应用收到 `''`），
这样被否决的方案**不会**在将来悄悄回来。

#### 5. 这一轮自己的测量纪律：探针自己写错，比结论写错更贵

第二轮对抗探针里，Web 层原本复用 API 的 `/health`，而 Web 层服务的是
`/healthz`。把路径改成变量时，**双引号**字符串里的 `${path}` 是**字面量**，
不是插值——于是探针发出去的是 `GET http://audit${path} HTTP/1.1`，一个**畸形**
的绝对形式目标。Node 的解析器拒绝它、Bun 的解析器接受它，探针于是报出「一处
Node/Bun 差异」。

**那处差异是探针自己造的**，不是产品的。改回模板字符串后，两个层级各 12 个
对抗场景重新回到 **0 处差异**。这条纪律和 T9 的「两边的 `PATH` 必须一样」是
同一条：**先证明量具本身是对的，再信它的读数**。

顺带量到的一件事：**绝对形式的目标（`GET http://host/path HTTP/1.1`）在两个
运行时下都被接受**，两个层级都给同一个答案（应用的 `404`）。它**不是**缺陷，
和星号形式（`OPTIONS *`，两个运行时**相反**）不是一回事。

#### 6. 这一轮的证据

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| Web 包测试 | `pnpm --filter @no-wave/web-http test` | **623 通过**，0 失败 |
| Web 包测试（Bun） | `pnpm --filter @no-wave/web-http test:bun` | **623 通过**，0 失败 |
| Web 包类型 | `pnpm --filter @no-wave/web-http typecheck` | 通过 |
| API 单元测试 | `pnpm --filter @no-wave/api test:unit` | **945 通过**，0 失败 |
| API 类型 | `pnpm --filter @no-wave/api typecheck` | 通过 |
| Web 层测试 | `pnpm --filter @no-wave/web-rr test` | **335 个测试：317 通过，0 失败，18 跳过** |
| 全仓根组（CI `verify` 的门禁） | `pnpm test` | **4210 个测试：3733 通过，1 失败，476 跳过**；唯一的失败是本机 `node_modules` 里缺 `globster`（见 6.1） |
| CI 全量（`pull_request` run `48729552338`） | GitHub Actions | **19 个 job 全绿**，含 `bun-pilot`（13m59s）与 `required-checks` |
| 全仓类型 | `pnpm typecheck` | 通过 |
| 全仓 lint | `pnpm lint` | 通过 |
| Web 层线上对照 | `pnpm runtime:web-wire-parity` | Node/Bun **一致**（6 个场景逐字节） |
| API 层线上对照 | `pnpm runtime:api-wire-parity` | Node/Bun **一致** |
| 对抗探针（两轮） | 仓库外脚本，真实生产进程 | 各 12 场景，**0 处差异** |
| 已发布的迁移代码量产物 | `node docs/audit/runtime-migration-lines.ts` | 重新发布：**2918** 行（保守口径 **2667**），门槛 2000 |
| Web 层测试（Bun） | `bun scripts/test-bun.ts web` | **335 个测试：317 通过，0 失败，18 跳过**（连跑 3 次全绿） |
| 容量归还用例的确定性 | 该用例单独重跑 | Bun **0/20 失败**、Node **0/15 失败**（修复前 Bun 5–7/20 失败） |
| 容量归还用例的负向注入 | 让被取消的请求泄漏容量 | **报出**「The upstream capacity was never returned: the data lane still holds its slot.」 |
| 静态资源 `content-length` 用例的确定性 | 该文件单独重跑 | Bun **0/15 失败**、Node **0/10 失败**（修复前 CI 连续 2 次红） |
| 静态资源 `content-length` 用例的负向注入 | 让服务器不答 `content-length` | **报出**同样的 `AssertionError: false == true` |

> 运行时说明：仓库要求 `node >=24 <25`。系统自带的 Node 22.22.3 会让
> `apps/api/src/transport/rest/json-collection.test.ts` 的 7 个用例以
> `Promise resolution is still pending but the event loop has already resolved`
> 失败——**在 HEAD 上也一样失败**，与本轮改动无关。本表的数字全部用
> **Node 24.24.0** 量。

四个新回归测试都**先证明自己会失败**：把守卫逐条退回旧实现后，它们分别报出

- `writeHead threw: Cannot write headers after they are sent to the client`；
- `the application's body reaches the client`（断言失败，body 被腰斩）；
- `the wait used 0.98 of a core (idle: 0.01)`；
- `'' !== 'bodybody'`（单元）与 **10.7 秒一个字节都没有**（生产进程）。

##### 6.1 Bun 全量里的三个失败：**只有一个**是这一轮造成的

这一轮也跑了 Bun 的全量套件（`bun scripts/test-bun.ts root`，455 个文件）。三个失败
里**只有一个**是这一轮造成的，而且**不是**偶发：

| 失败 | 是什么 | 单独重跑 |
| --- | --- | --- |
| `the published artifact is the tool's own output` | **这一轮造成的**：已发布的迁移代码量产物记着每个文件的 sha256，本轮改了 `apps/api/src/transport/rest/protocol.ts` 与 `packages/web-http/src/protocol.node.ts`，产物就**过期**了 | 重新发布产物后**通过**（Node 与 Bun 都是 3/3） |
| `two actual monitor processes serialize the whole scrape …` | J.4f 第 9 节记过的**偶发**用例，**与这一轮无关**（监控那条链不碰传输守卫） | **通过**（见下） |
| `knip's glob walker runs on the non-recursive engine …` | **环境**：本机 `node_modules` 里没有 `globster`（它在 lockfile 里，CI 的 `pnpm install --frozen-lockfile` 会装上） | 仍是同一个「找不到包」 |

第一条是这一轮**真正该记住**的一条：审计发布的数字和产物**必须跟着代码走**。
产物过期**不会**让产品出错，但它会让**闸门**失败——而这正是产物存在的理由：
一个和交付对不上的数字，比没有数字更糟。这一轮改了迁移范围内的两个生产文件，
所以产物被重新发布（**2898 → 2918** 行，保守口径 2647 → 2667，门槛 2000），
ADR 0065 与 J.4 的代码量表也跟着改。

第二条是**负载**敏感，不是不确定：它在 `monitor-process.test.ts:51` 的
`assert.equal(active, 0)` 上失败——子进程退出后，**服务端**的 socket `close`
事件是**异步**送达的，测试却同步地断言它已经发生。量出来的分布：

| 环境 | Bun | Node |
| --- | --- | --- |
| 机器**空闲**（连续 20 次） | **20 通过 / 0 失败** | **20 通过 / 0 失败** |
| 机器**有负载**（同时在跑全量套件） | 连续 10 次里 **7 次失败** | 未单独测 |

这一轮**没有**去改它：一个与本轮无关、CI 上基线提交 `29e68542` 是**绿的**的
偶发用例，不该混进这一轮的 diff。把它量清楚、记下来，就够了。
（**这一条后来变了**：同类的另一个偶发用例在 `bun-pilot` 上真的变红了，
这一轮把它**修掉了**——见 6.3。）

##### 6.2 CI 上同一次提交的两次 Bun 全量：一次绿，一次红

同一个提交 `dd957198` 跑了两个 workflow：`pull_request`（run `48540247647`）和
`push`（run `48540236046`）。结果**不一样**：

| job | step | `pull_request` | `push` |
| --- | --- | --- | --- |
| `bun-pilot` | 10：`packages/web-http` 全量 | **通过** | **通过** |
| `bun-pilot` | 11：根组全量 | **通过** | **通过** |
| `bun-pilot` | 12：**Web 组全量** | **通过** | **失败** |
| 其余全部 job | | **全绿** | `verify` 等全绿 |

step 11 两次都**过了**，说明这一轮修的**产物过期**确实修好了——那是这一轮
**唯一**能造成确定性失败的原因。step 12 那一次失败在
`apps/web-rr/test/upstream-runtime.test.ts` 的
`a real browser disconnect cancels its pending upstream and returns its
physical capacity`：客户端断开后，服务器要在 **2000 毫秒**内取消上游请求并
释放容量。

这一轮**证明**了它与本轮无关，用的是**负向对照**：把这一轮改过的两个生产文件
（`packages/web-http/src/protocol.node.ts` 与 `apps/api/src/transport/rest/protocol.ts`）
**退回基线版本**，其余不动，同一条命令各跑 15 次：

| 生产代码 | 通过 | 失败 |
| --- | --- | --- |
| 本轮的 HEAD | 11 | **4** |
| 基线版本（负向对照） | 11 | **4** |

**一模一样**。所以它是一个**先于**这一轮就存在的偶发用例，而这一轮只是**撞上了**
它——就像 J.4f 第 9 节记的那一条一样。

这也是为什么 `bun-pilot` **不在** `required-checks` 的名单里：仓库的策略是
「Node 套件才是门禁，Bun 升级不能卡住合并」。`required-checks` 在
`pull_request` 那次**通过**了，`verify`、`postgres-integration`、`local-dev-chain`、
`react-router-prototype`、`portable-stack`、`container-image`、`e2e`、
`full-local-suite` **全部**成功。

##### 6.3 那个偶发用例：这一轮**修掉了**，而且是**先量清楚**才动的

上一小节说「这一轮没有去修那个偶发用例」。那是**在 `bun-pilot` 还没因为它变红
之前**的判断。后来 `bun-pilot` 的 step 12（Web 组全量）**真的**因为它失败了，
而失败率是 **5/20 到 7/20**——一个三成概率红的 job 不叫「偶发」，叫「坏的」。
所以这一轮把它**修掉了**，并且修之前先把**根因**量出来。

**先量清楚它不是本轮引入的**（基线 `a4a8039f` vs 本轮 HEAD，同一条命令各 20 次）：

| 代码 | Bun | Node |
| --- | --- | --- |
| 基线 `a4a8039f` | **7/20 失败** | — |
| 本轮 HEAD | **5/20 失败** | **0/20 失败** |

**同一个用例、同一种失败**（`a real browser disconnect cancels its pending
upstream and returns its physical capacity`）。基线比本轮还**更容易**失败，所以
它**先于**这一轮存在；这一轮只是撞上了它。

**再量清楚它到底在断什么。** 失败点是
`web_upstream_active{lane="data"} 0` 断言不成立：同一个读取里
`outcome="cancelled"` **已经是 1**（取消被观察到了），但**槽位还在**。用探针
把两件事分开量（真实生产进程，12 次）：

| 观察 | 结果 |
| --- | --- |
| 容量**最终**会回来吗 | **12/12 会回来**，never = 0 |
| 回来得比「对端看见 socket 关闭」晚多少 | **2–9 毫秒** |
| 立刻读取时就已经是 0 吗 | **10/12 是**，2/12 不是 |

所以产品**没有漏容量**：槽位是在**被取消的上游调用真正退栈之后**才归还的，
这正是 `upstream-release.ts` 写明的设计（「槽位归还原语的上游操作**真的结束**
为止」）。而对端看见 socket 关闭，只能证明**socket 死了**，证明不了**本进程
已经释放了槽位**。两者在 Bun 上差几毫秒——**测试在错误的时刻采样**，不是
产品错了。

于是修的是**测试**，不是产品：把「立刻读一次」换成「**有界等待**这个状态，然后
只断言一次」。等待是限流安全的——`/internal/upstream-metrics` 自带
**60 次/分钟**的请求预算，所以轮询间隔是 200 毫秒、期限 5 秒（最多 25 次），
而且端点的 429 被当成「**还没观察到**」而不是答案。

**这个闸门仍然能抓住真的回归**，用**负向注入**证明：让**被取消的请求**泄漏它的
容量（`packages/web-http/src/upstream.ts` 的 `finally { release.finish(); }`
在 `signal.aborted` 时跳过），同一个用例报出

```
The upstream capacity was never returned: the data lane still holds its slot.
```

改完之后：

| 环境 | 修复前 | 修复后 |
| --- | --- | --- |
| Bun | 5–7/20 失败 | **0/20 失败** |
| Node | 0/20 失败 | **0/15 失败** |
| Bun Web 组全量 | 偶发红 | **317 通过 / 0 失败 / 18 跳过** |

这条修法的**纪律**和这一轮其余部分一样：**先证明自己会失败**。负向注入在
这里不是「注入一个假缺陷」，而是把「容量不归还」这个**真的**后果造出来，
看闸门是否拦得住——它拦住了，而且报出人能读懂的话。

##### 6.4 第二个失败：**目录顺序**决定了断言的成败

修好 6.3 之后，`bun-pilot` 的 step 12（Web 组全量）**还是红的**，而且是
**连续两次**红在同一处：`apps/web-rr/test/browser-security.test.ts:111`，
`AssertionError: false == true`。

CI 的 job 日志存在 Azure blob 上，本沙箱的出网白名单够不到，所以证据是
从 **check-run 的注解**里拿到的——注解带着文件、行号和断言文本，够定位。

那一行是这个断言：

```ts
assert.ok(Number(response.headers.get("content-length")) > 0);
```

而它上面的那行是：

```ts
const name = assets.find(value => value.endsWith(extension));
```

**这就是根因。** 构建产物里，除了真正的客户端 chunk，还有 **48 个 0 字节的
`.js` chunk**——那些**只在服务端渲染**的路由没有客户端代码，Vite 就为它们
各发一个空文件。`readdir` 返回的顺序是**文件系统的**，不是契约，所以
「目录里第一个 `.js`」在不同机器上是**不同的文件**：本机恰好是 17 KB 的
`account-CVWQYgxe.js`，CI 上是某个 **0 字节**的 chunk。

而 0 字节的资源**本来就应该**答 `content-length: 0`——服务器没做错，
**断言挑错了对象**。探针量出来：

| 请求的资源 | `content-length` | `Number(...) > 0` |
| --- | --- | --- |
| `account-CVWQYgxe.js`（17 KB） | 17268 | true |
| `api.articles._slug.like-BvRk9kiK.js`（0 字节） | **0** | **false** |

旧规则到底有多脆，可以**穷举**：把目录顺序打乱成 200 种，旧规则有
**79 次（40%）**挑中空 chunk。这和 CI 上「两次都红」的频率是**吻合**的——
它不是随机的，是**看运气**，而运气在 CI 上连着输了两次。

修法是**按名字排序、取第一个非空的**：于是每台机器选的都是**同一个**资源，
而且**与目录顺序无关**。负向注入（让服务器不答 `content-length`）报出
**同样的** `false == true`，证明闸门没有因为这次修改而变松。

| 环境 | 修复前 | 修复后 |
| --- | --- | --- |
| Bun（该文件单独重跑） | 本机 0/15，CI 连续 2 次红 | **0/15 失败** |
| Node（该文件单独重跑） | 本机 0/10 | **0/10 失败** |

这条和 6.3 是**同一种病**：**断言在错误的时刻、或者对错误的对象取值**。
产品的行为（0 字节资源答 `content-length: 0`）从一开始就是对的。

#### 7. 这一轮**没有**证明的事

- **没有**证明迟到的应用 `writeHead` 在**当前**的生产 Web 接线里会抛：守卫在
  消息没到齐时会把应用的头**扣住**，而 React Router 在响应已关时**自己跳过**
  发送（`sendResponseForRequest` 的 `isResponseClosed()`）。所以这个缺陷在生产
  接线里被**掩盖**了——但它属于**传输层的公开表面**，任何按契约「先答后写」的
  消费者都会撞上。测试用的是**真实 `ServerResponse`**，因为替身不会抛。
- **没有**证明 `request.push(null)` 是**受支持的公开契约**：它是 Node 解析器的
  内部做法（`lib/_http_common.js` 的 `parserOnMessageComplete`），Bun 实测**一致**，
  但两个运行时都**没有把它写进文档**。这一层守的是「传输层听解析器自己的
  EOF」——如果将来某个运行时改了内部机制，这个监听会**静默地不再触发**，
  症状是「答案一直扣着，直到超时」。可以再加一层防护（`request.complete`
  仍然可读，只是不再被轮询），但那正是本轮**否决**的忙等，所以本轮**没有**加。
- **没有**把 API 与 Web 在「body 永不到」时的**答案时机**对齐：API 在下一个
  事件循环就答，Web 要等解析器开口（或请求超时）。这是**两个层级之间**的差异，
  不是两个运行时之间的差异；ADR 0063/0064 各自规定了自己那一层的规则，本轮
  没有改这个取舍。
- **没有**量 Worker 层（`apps/worker/`）的关闭顺序与队列/数据库生命周期。

### J.4i 第八轮迁移：生产镜像的容器契约只有一份（T12，2026-12-11 实现）

#### 1. 发现：Bun 那一趟测的是 Node 那一趟的**真子集**

`.github/workflows/ci.yml` 的 `container-image` job 此前有**两个手写的 shell 块**。
把两块的命令逐条列出来对比，差距是：

| | Node 块 | Bun 块 |
| --- | --- | --- |
| 共享 HTTP 契约（`scripts/container-smoke.ts`） | 跑 | **不跑** |
| 冷启动计时（60 秒上限） | 跑 | **不跑** |
| stop/start 唤醒周期 | 跑 | **不跑** |
| SIGTERM 退出码检查 | 跑 | **不跑** |
| 镜像自己的 healthcheck 到 `healthy` | 跑（三个角色） | 跑（单容器） |
| `/ready`、`/healthz`、首页、404 | 跑 | 跑 |

也就是说：**一个 Bun 容器可以在共享契约、唤醒周期、优雅退出这三条上从未被执行过
的情况下上线**。而 `container-image` 早就是 `required-checks` 的成员，所以这道
门禁一直是**绿的**，却守的不是它看起来在守的东西。

这一轮之前那句「CI 从未在 Bun 下运行生产镜像」的判断也是**不准确**的：CI 确实
已经在 Bun 下跑过生产镜像，**真实缺口是 Bun 只跑了 Node 契约的子集**。

#### 2. 为什么这三条恰好是要紧的三条

下一阶段的部署目标是**可缩放到零的容器宿主**（Cloudflare Containers 一类）。这类
宿主的收费点和行为边界恰好就是上面三条：

- 缩到零会**发 SIGTERM**，然后在下一个请求上从一块**新磁盘**起一个**新实例**；
- 用户等的是**冷启动**（本契约里从 Web 容器起算，因为它是最后起来的那一个）；
- 容器宿主只保证进程**干净退出**，不保证它优雅。

所以「共享契约 / 唤醒周期 / SIGTERM 退出码」不是 CI 仪式，是**产品行为**。

#### 3. 修法：契约只有一份，运行时是唯一的变量

新增 `scripts/container-image-smoke.ts`（契约）与 `scripts/container-image-smoke.test.ts`
（对称性）。契约被拆成**计划**（纯值 `ContractStep[]`）与**执行**（调用 Docker）两
层；工作流里的两个 shell 块被两次 `node scripts/container-image-smoke.ts` 取代，
`CONTAINER_SMOKE_RUNTIME` 是唯一的差别。

关键的设计点：

- **对称性由测试断言，不由纪律保证。** 两个运行时的计划**步骤种类与顺序完全相同**，
  被测运行时到达**每一个**容器（迁移用它、每个角色用它）。想让 Bun 少测一步，先要
  改测试。
- **运行时身份要问容器自己。** `RUNTIME=bun` 是对镜像入口的请求；一个悄悄退回
  Node 的入口会服务完整个契约并且看起来完全健康。契约现在对两个运行时都要求角色
  在**自己的启动日志**里报出运行时。
- **Docker 参数是纯函数。** `containerRunArgs()` 返回参数数组，于是「迁移先于启动」
  「迁移与两个数据库角色共用同一个卷和同一个库文件」「API 的 readiness 三件密钥」
  「一次性迁移容器用完即删」这些不变量**不需要 Docker** 就能被检查。
- **失败路径也要拆除。** 留下的容器会让下一趟因为名字冲突而失败，而那看起来像是
  契约失败，真实原因会被吃掉。

#### 4. 这一轮的证据

| 断言 | 位置 | 结果 |
| --- | --- | --- |
| 两个运行时的计划同序同范围 | `scripts/container-image-smoke.test.ts` | 11/11 通过（Node 与 Bun 各一遍） |
| 契约的镜像层不变量 | `scripts/container-image-ci.test.ts` | 13/13 通过（Node 与 Bun 各一遍） |
| 工作流不再自己起容器 | `scripts/container-image-ci.test.ts` | 通过 |
| `scripts` 的类型检查 | `tsc --noEmit -p tsconfig.scripts.json` | 通过 |
| 格式 | `prettier --check` | 通过 |

#### 5. 这一轮**没有**证明的事

- **没有**在本机证明容器真的起来了：开发沙箱**没有 Docker**（`docker: command
  not found`）。纯计划测试覆盖的是契约的**形状**；真实容器行为（镜像构建、容器
  启动、共享 HTTP 契约在容器里的真实结果、冷启动毫秒数、SIGTERM 退出码）**只能由
  CI 的 `container-image` job 证明**。这一条不能被写成"已验证"。
- **没有**把整个 CI 主门禁翻转到 Bun：用户本轮明确选择的是「生产镜像在 Bun 下真正
  跑起来并成为必过门禁」，**不**是「整个 CI 主门禁从 Node 换成 Bun」。镜像门禁
  收紧了，仓库整体仍然以 Node 为守门人。
- **没有**量 Bun 的冷启动比 Node 快多少：两个数字都要等 CI 的两次契约跑完才有
  意义，本轮只保证了**两个数字都会被量出来**。

### J.4j 第九轮：容器契约的日志不再把环境派生值写成明文（T13，2026-12-12 实现）

#### 1. 发现：PR 的 CodeQL 报了两条 high

J.4i 那一轮新增的 `scripts/container-image-smoke.ts` 被 CodeQL 报了**两条 high**，
标题都是 `Clear-text logging of sensitive information`，位置分别是 GitHub Actions
注解那一行 `console.log` 与顶层 `console.error`。两条的来源是同一句：**process
environment**。

来源是 `optionsFromEnvironment` 读的那批环境变量：镜像标签、URL、网络名，以及
CI 的两个 fixture secret（`AUTH_JWT_SECRET`、`BFF_CLIENT_ADDRESS_SECRET`）。它们
经过 docker 参数与失败消息，一路走到日志行里。

#### 2. 为什么这一条不是「误报」

环境里放着 CI 的 fixture secret，而失败消息会引用容器参数——于是**一条日志行
有可能带出一个 secret**。这正是 API 那边 audit F-21 已经承认过的事：驱动可以把
它拿到的 DSN 原样引用回来。容器契约把同一件事又做了一遍，只是没有人给它写
脱敏。

#### 3. 修法：日志边界

- **复用 API 已有的 `redactDiagnostic`**（audit F-21 那一条）：按已知 secret 值、
  URL userinfo 与 credential pair 脱敏，再单行化并截断。容器契约不再自己写一套
  脱敏规则。
- **`redactedFailureText` 的名字是边界的一部分。** CodeQL 把「名字表明它会混淆」
  的调用（`redact…`）当作屏障——那正是环境派生值不再是环境派生值的那一点。改成
  中性名字就会把环境放回日志里，所以这一点写进了注释，也写进了护栏。
- **`parseRuntime` 返回常量。** 运行时只有两个名字，环境给的字符串不许走过检查它
  的那次比较；注解的标题因此也只由这两个名字拼成。

#### 4. 这一轮的证据

| 断言 | 位置 | 结果 |
| --- | --- | --- |
| PR 的 CodeQL 不再报明文日志 | PR run `48923606826`、push run `48923598708` | **0 条标注**（改前 2 条 high：`:336` 与 `:665`） |
| 脱敏真的挡住了 fixture secret | `scripts/container-image-smoke.test.ts` | 通过 |
| 源码形状：每一行日志要么脱敏、要么只由契约自己的名字拼成 | 同上 | 通过（反向对照：`console.log(options.apiImage)` 被拒绝） |
| 容器契约的断言未变 | `scripts/container-image-smoke.test.ts`、`scripts/container-image-ci.test.ts` | 13/13 与 13/13（Node）；26/26（Bun） |
| `scripts` 的类型检查 / lint / 格式 | `tsc --noEmit -p tsconfig.scripts.json`、ESLint、`prettier --check` | 通过 |

#### 5. 这一轮**没有**证明的事

- **没有**证明容器里的日志不含 secret：脱敏只覆盖**已知的** secret 值与
  credential 形状；容器自己的日志（`docker logs`）不在这一层的控制里。
- **没有**改变容器契约的 **HTTP 断言**：共享 smoke、运行时对称性、唤醒周期与
  SIGTERM 退出码一条没动。
- **没有**在本地跑过容器：沙箱没有 Docker，真实镜像契约仍然只能由 CI 的
  `container-image` job 在真 Docker 上证明。

### J.4k 第十轮：`test:all` 的 Web 组漏了串行，于是它测的是 runner 的负载（T13，2026-12-12 实现）

#### 1. 发现：main 在 PR #461 合并**之前**就是红的

`full-local-suite` 这道门禁在 main 上失败过两次（run `48754452979` 与
`48226369207`），而 `verify` 一直绿。两者跑的是**同一个 root 组**，区别只有
`pnpm test:all` 多做的那几层。

CI 的日志与 artifact 都存在被沙箱网络挡住的 blob 存储后面，读不到，于是只能
**本地复现**。

#### 2. 差在哪里

`scripts/test-all.ts` 跑 Web 行为测试时用的是：

```ts
run(node, ["--test", ...options.webTests])
```

**没有 `--test-concurrency=1`。** 仓库里其它每一条路径都走
`nodeTestArguments()`，而它把这个开关写死在第一个参数的位置。Node 的默认
文件并发是**机器的核数**，所以在 CI runner 上整个 Web 组是一起跑的。

#### 3. 为什么这会让门禁红

Web 行为测试**每个文件**都起自己的生产 Web server 和自己的 mock API，而且
其中若干条断言的是**时序**：客户端地址桥必须从原生 ingress 上下文作答、订阅
必须真的走到上游并拿回 304、会话必须被拒成 401 而不是网关错误。

机器同时忙四个 server 时，它作答就**晚**。于是断言把「晚」读成了产品缺陷：
`504` 出现在本该是 `401` 的地方，`503` 出现在本该是 `304` 的地方，还有一条
直接 30 秒超时。

这不是断言不稳定；是**套件在量 runner 的负载，然后把它当成缺陷**。

#### 4. 证据：同一个负载下，串行与并发的对照

在同一台机器、同一个负载（4 个 CPU hog）下跑 Web 组：

| | 并发（原来的形状） | 串行（修复后） |
| --- | --- | --- |
| 第 1 次 | **26 个失败** | **0 个失败**（317 通过 / 18 跳过） |
| 第 2 次 | **6 个失败** | **0 个失败**（317 通过 / 18 跳过） |

失败的样子全都是同一类：`503 !== 200`、`503 !== 304`、`504 !== 401`、
`503 !== 404`，以及一条 30 秒超时。串行时**一次都不出现**。

不带负载时并发也能过——这正是它偶发的原因：CI runner 的负载才是触发条件。

#### 5. 修法与护栏

- `scripts/test-all.ts` 的 Web 组加上 `--test-concurrency=1`，与仓库里其它每一
  条路径一致。
- 两条护栏：一条读 fixture 自己的命令串，一条读**仓库真实的脚本**
  （`package.json` 与 `apps/api/package.json`），所以任何一组丢掉这个开关都会
  被抓住。两条都有**反向对照**：把修复改回去，2 个用例立刻变红。

#### 6. 这一轮**没有**证明的事

- **没有**证明 CI 上 `full-local-suite` 变绿：真实镜像与真实 PostgreSQL 仍然
  只能由 CI 的 job 证明。
- **没有**解释 `windows-capabilities` 那次失败：它的报告在同一个被挡住的 blob
  存储后面，而且重跑就绿了。它与本轮修的不是同一件事。
- **没有**动任何产品的行为：本轮只改了一套测试怎么跑。

### J.4l 第十一轮：Bun 的同进程 reload 与「同一进程内必须显式退出」（T14，2026-12-04 实现）

#### 1. 现象

在 Bun 的 watcher 下跑本地开发链，通知 worker 在**成功清理之后没有退出**：它写下关闭
报告、释放了数据库，然后继续活着。监管方等满了关闭预算（`SHUTDOWN_GRACE_MS`），
最后只能 SIGKILL 它。

#### 2. 根因：不是清理失败，是**进程模型**

Node 的 watcher 把程序放进**独立进程**，所以一个事件循环排空的程序会结束。Bun 的
watcher 在 POSIX 上把程序放进 **watcher 自己的进程**（Windows 上没有 `execve`，所以
那里起的是新进程——但**程序仍然活着**，直到源码变化）。watcher 的文件句柄让事件循环
一直活着，所以一个「干完活就等事件循环排空」的角色**永远不会结束**。

实测（Bun 1.4.5，POSIX）：`bun --watch` 的文件变更序列是**同一个 PID** 的
`RUN → SIGTERM → RUN`。

#### 3. 修法：角色释放完所有资源后**自己结束自己的进程**

- API：`apps/api/src/server.ts` 的 terminate 路径。
- 通知 worker：`apps/api/src/persistence/notification-worker.ts` 的清理之后。

这**不是**绕开缺陷，而是两个运行时下唯一都成立的做法：在 Node 下它不改变任何可观察
行为（程序本来也会结束），在 Bun 下它是「链路能停下来」与「链路只能靠 kill」的区别。

#### 4. 差别的形状：reload 与 shutdown **必须分开说**

Bun 的 reload 在信号到达的瞬间就替换进程，旧 run 的异步清理根本来不及完成，所以
**reload 的关闭报告不会写出来**。而**监管方要求的关闭**是另一回事：进程被要求停下，
它把清理做完、把报告写出来、然后结束。

所以回归测试断言的正是这个区分：

| 断言 | 内容 |
| --- | --- |
| reload | 必须再次 `worker_ready`（第二次运行确实发生了） |
| 最终的 SIGTERM | 必须给出**完整**的关闭报告（`cleanupSucceeded: true`、退出码 0）并及时退出 |
| Bun 的 reload | **不**要求第二份关闭报告——那个报告在 Bun 下不会存在 |

**反向验证**：把「清理后显式退出」改回「只设置 `process.exitCode`」，该测试立刻失败，
报的是「角色在 SIGTERM 之后没有结束」。所以它确实在守这条契约，而不是在守别的。

#### 5. 差别的模型：第 12 条能力 `watch-exit`

差别的形状进了能力模型（`scripts/lib/runtime-capabilities.ts`、
`scripts/lib/capability-expectations.ts`、`scripts/lib/capability-measurements.ts`），
而不只是留在注释里。探针测四个维度：

| 维度 | Node（POSIX） | Bun（POSIX） | Node（Windows） | Bun（Windows） |
| --- | --- | --- | --- | --- |
| `ranTheProgram` | true | true | true | true |
| `endedOnItsOwn` | true | **false** | true | **false** |
| `reloadedAfterTheChange` | true | true | true | true |
| `waitedForTheProgramToEnd` | true | **false** | false | false |

**Windows 的答案推翻了我最初的猜测。** 我原以为「程序会不会自己结束」只是 POSIX 的
差别（Windows 上两个运行时都把程序放进独立进程），**Windows CI 实测不是**：Bun 的
watcher 在 Windows 上**同样**让程序活着，直到源码变化。

差的是另一半：Windows 上**信号无法投递给另一个进程**——`SIGTERM` 直接终止进程
（`TerminateProcess`），被监视的程序根本来不及做清理，所以**两个运行时**都不会等。

因此探针**不靠信号处理器**测量这一项，而是量**标记的顺序**：程序在 `exit` 处理器里
写下「我结束了」，watcher 若等它，这个标记就在下一次运行**之前**；watcher 若替换
进程，这个标记根本不会出现。这个测量在每个平台上都有定义。第一版靠信号处理器写下
「我清理完了」，那个测量在 Windows 上**没有定义**——信号根本送不到，探针于是报出一个
并不存在的差别。

Windows 那次失败的**报告读不出来**：日志与产物存储都回 EOF，PR 评论又需要
pull_request 事件（这条作业也在 push 上跑，那里没有 PR 号）。于是失败的作业等于没
说。现在能力报告也写成 **annotation**——那是唯一一条通过普通 API 就能读到的通道，
每个没成立的 capability 一条，写清**实测到了什么**与**期望是什么**。正是这条通道
让上面那个被推翻的猜测变得可读。

`waitedForTheProgramToEnd` 是这一轮**新增**的观察维度，问的是「watcher 是否等程序把
异步清理做完」。探针必须用**两个**程序：一个自己结束（测 `endedOnItsOwn`），一个保持
运行（测 reload 前是否等待异步 cleanup）。第一版把两件事合在一个程序里，于是 Node 侧
的子程序在文件变更之前就自然结束了，没有收到 SIGTERM，测出来的是错的答案。

探针的第二个教训同样重要：**信号处理器本身不会让事件循环活着**（两个运行时都实测
过）。「保持运行的程序」必须自己握着一个句柄，就像真实角色握着数据库连接和监听端口
那样。第一版用「两秒后自己退出」来保持存活，那其实是在**跟测量赛跑**：慢机器上定时
器会先到，探针于是报出一个并不存在的差别。现在程序自己一直活着，探针按**记录下来的
进程号**清理，不靠定时器——所以探针既不会在慢机器上误报，也不会留下占着管道的后台
进程。

#### 6. 另一条独立的缺陷：`process.exit()` 丢掉还没写出去的缓冲

`process.exit()` 立即结束进程，运行时还没写出去的缓冲跟着没了。两个运行时下都实测到：
角色往读取端很慢的管道里写了几千行日志，然后结束进程，**最后一行丢了**。

修法是角色在退出前等自己的最后一次写出去
（`apps/api/src/infrastructure/process-output.ts`），等待的边界取角色自己的清理预算，
因此永远不会比监管方等得更久。

这一条与 Bun 的 reload 截断是**两件事**：reload 截断的是「还没写出来」的报告，flush
救不了它；flush 救的是「写出来了但还在缓冲区里」的那一句。审计里把两者分开记
（BUN-11 与 BUN-12）。

等待本身还有一个**合并语义**的细节，也是这一轮补上的：角色有**两条**输出流
（stdout 与 stderr），而**关闭报告写在 stderr 上**。所以等待必须覆盖**两条流并且
一起覆盖**——第一条流空了不算结束，要等**最后**一条流空了才结束。第一版只等
「第一个完成的流」，于是报告恰好在另一条流上时会被丢掉。现在两条流各自记账，
等待数到零才返回；边界仍然兜底，所以卡住的流不会让角色永远不结束。

回归测试直接问这条语义：一条流会排空、另一条永远不排空时，等待必须走到自己的
边界（而不是在第一条流排空时就返回）；两条流都排空时，等待必须**立刻**返回
（而不是把整个预算用完）。

#### 7. 门禁：开发链在 Bun 下也是门禁

新增 CI 作业 `bun-dev-chain`：SQLite 上跑 `pnpm dev --runtime bun --check --exit`
（完整开发链），PostgreSQL 上跑 `pnpm dev --runtime bun --api-only --check --exit`。

这条腿之所以单列，是因为**测试直接启动角色，而开发链经由 watcher 启动角色**——
watcher 的进程模型差别对测试套件不可见。它曾经不可见了很久，久到跑到了开发者的终端上。

同日 `bun-pilot` 也进入 required checks。此前的理由是「Bun 升级不该挡住合并」；这个
理由的前提是「Node 门禁覆盖了一切」，而前提不成立。

**Windows 的能力门禁也进入 required checks。** 它量的是两个运行时在 Windows 上的答案，
而能力表正是整套模型的地基——只有 Windows 能看见的差别，是没人写下来就没人知道的
差别。它此前在门禁之外，代价是**量出来的**：Windows 的期望对「被监视的程序会不会自己
结束」写错了，闸门如实报出差异，而**报告读不出来**——日志与产物存储都回 EOF，PR
评论又需要这条作业没有的 pull_request 事件。于是错误的期望留了下来。现在失败也写成
**annotation**（普通 API 就能读到），并且这条作业本身进了那**一个**门禁：报不出来的
门禁，只能大声失败，所以它该在门禁**里面**而不是旁边。

#### 8. 这一轮**没有**证明的事

- **没有**证明真实镜像契约：沙箱没有 Docker，镜像契约仍由 CI 验证。
- **没有**在本地证明 PostgreSQL 那条开发链：沙箱没有 PostgreSQL 实例，该腿由 CI 的
  `bun-dev-chain` 作业验证。
- **没有**改变 Bun 的 reload 行为本身：Bun 的 watcher 仍然替换进程、仍然截断 reload
  的异步关闭。仓库做的是**如实测量并建模**它，并让角色的行为在两个运行时下一致。

### J.4m 第十二轮：包管理器的**双轨**（pnpm 保留，Bun 并列）与实测收益（T15，2026-12-04 实现）

#### 1. 这一轮要解决的问题

前面的十一轮把 **Bun 作为运行时**推到了门禁里，但**包管理器**这一层始终是 pnpm 独占：
CI 里那句注释写着「Bun 无法独立解析本仓库的依赖，因为 `overrides` 里的
`picomatch: workspace:@no-wave/glob-match@*` 没有 pnpm 之外的等价物」。

这句话**在 Bun 1.4.5 上是错的**，而且是本轮要纠正的第一件事。

#### 2. Bun 1.4.5 能读 `pnpm-workspace.yaml`——实测

| 能力 | Bun 1.4.5 实测 |
| --- | --- |
| 读 `pnpm-workspace.yaml` 的 workspace / overrides / patchedDependencies / onlyBuiltDependencies | **是**；Bun 把它们投影进 `package.json` 的 `workspaces` / `overrides` / `patchedDependencies` / `packageExtensions` / `trustedDependencies` |
| `overrides` 里的 `workspace:@no-wave/glob-match@*` | **是**：`node_modules/.bun/fdir@6.5.0/node_modules/picomatch -> ../../../../packages/glob-match`，与 pnpm 的解析结果一致 |
| `patchedDependencies` | **是**：Bun 写出的 patched Prettier 里含 `@no-wave/glob-match`；旧结论「Bun 不应用补丁」来自检查器只搜 `.pnpm`，而 Bun 的 store 在 `.bun` |
| 幂等 | **是**：第二次 `bun install --lockfile-only` 不改 `package.json`，也不改 `bun.lock` |
| `packageExtensions` 的写法 | **只接受 specifier map**：`workspace:*` 或数组会被警告并忽略；workspace 包写 `"*"` 有效 |

因此包管理器这一层**可以是双轨的**：pnpm 仍然是仓库的包管理器（`pnpm-lock.yaml` 是构建
与发布用的锁文件，CI 仍然 `pnpm install --frozen-lockfile`），**同时** `bun.lock` 与
`package.json` 里的镜像字段让同一棵树也能用 Bun 装出来。两者都提交，都被检查。

#### 3. 落地的命令与门禁

| 命令 | 作用 |
| --- | --- |
| `pnpm install:bun` | 用 `bun.lock` 装树（`--frozen-lockfile`） |
| `pnpm bun:lock` | 重新解析并写出 `bun.lock` 与镜像字段 |
| `pnpm bun:check` | 重新解析并与已提交文件比对；**不改工作树**，且证明 `pnpm-lock.yaml` 逐字未变 |

`pnpm patches:check` 扩展为同时搜索 `node_modules/.pnpm` 与 `node_modules/.bun`，所以
同一条命令对 pnpm 树和 Bun 树都成立。CI 新增 `bun-install` 作业（进入 required checks）：
Bun 装树 → `pnpm bun:check` → `pnpm patches:check` → 两个 Bun 测试组。

`scripts/portable-stack.ts` 原本把每个子进程硬编码为 `process.execPath`；现在整个栈
（Web 构建、数据库迁移、API、Web、worker、outbox drain）可以用 `--runtime bun` 跑在
Bun 上，默认行为不变（仍是启动它的那个运行时）。

#### 4. 实测收益（同机、同树、同负载、可复现）

Node.js 24.19.0 / Bun 1.4.5 / Linux x64 / **2 核**。根组每档跑**三轮、交替进行**、
同一棵 pnpm 树、机器上没有别的负载：Node.js **655.9 / 633.2 / 637.5 s**（中位数 637.5），
Bun **422.8 / 418.9 / 443.7 s**（中位数 422.8）。最后一对是最终代码；前两对取自实现仍在
收尾的阶段，三对互相吻合。

| 工作负载 | Node.js | Bun | 差异 |
| --- | ---: | ---: | ---: |
| **根测试组**（4315 用例 / 463 文件） | **637.5 s** | **422.8 s** | **−33.7 %（1.51×）** |
| `api-unit`（969） | 99.0 s | 47.8 s | −51.7 % |
| `web-http`（623） | 55.8 s | 22.2 s | −60.2 % |
| `web`（335） | 121.9 s | 82.5 s | −32.3 % |
| **冷装**（空 store） | **8.0 s** | **2.4 s** | **−70 %（3.3×）** |
| Web 构建 | 15.3 s | 13.6 s | −11 % |
| **API 冷启动**（到 `/health`） | **1180 ms** | **561 ms** | **−52 %** |
| Web 冷启动 | 1387 ms | 774 ms | −44 % |

两轮结果**完全一致**：4315 用例、**3833 通过 / 0 失败 / 482 跳过**、463 文件，两个运行时
都一样。

**稳态吞吐要连着客户端一起看。** API 的 `/health` 只有几百微秒的工作量，所以在 2 核机器上
客户端与服务端共用瓶颈：

| 服务端 | Node.js 客户端（c=8） | Bun 客户端（c=8） |
| --- | ---: | ---: |
| **Node.js** | 2653–2822 rps，p50 2.07–2.13 ms | 10 780–11 306 rps，p50 0.64–0.66 ms |
| **Bun** | 3603–3904 rps，p50 1.58–1.65 ms | 17 073–17 678 rps，p50 0.43 ms |

**读列，不读格**：Bun 服务端对 Node 客户端多答 **+36 %**，对 Bun 客户端多答 **+58 %**；
而**客户端**对数字的影响远大于服务端——所以一个不注明客户端的吞吐数字不是测量。

**结论**：**存在明显性能提升，但只在特定维度上。**

- **有**：测试套件快约 **1/3**（开发者日常的主负载）、冷启动快约 **2 倍**（平台休眠后唤醒
  的体感差异）、冷装快 **3.3 倍**、稳态吞吐快 **36 %–58 %**（视客户端而定）。
- **无**：Web 构建只快约 **10 %**（Vite 构建的主体是运行时改变不了的工作）。

这一节的数据**全部来自本轮的新实现**。§F.3 的表格是早期 pilot 的数据，两者不可混用：
本轮修掉了当时 46 个 Bun 测试失败中的全部，所以 Bun 那一侧的**样本不同**——早期是在
「Bun 跑不了这套测试」的状态下测的。

#### 5. 这一轮量到的一个**运行时差异**

Bun 下，一个**取消了 HTTP 请求并立刻退出**的进程，它的 socket 关闭**晚于**它的退出被
报告：Node 的 teardown 在退出被报告时已经到达对端，Bun 的还没有。

- **产品不受影响**：socket 确实被取消，也确实到达对端。
- **测试受影响**：`apps/api/src/infrastructure/monitor-process.test.ts` 原本断言「子进程
  退出后对端的连接计数已经是 0」。在 Bun 下这依赖两个**互相独立**的事件的先后顺序，
  实测 5 次里失败 3 次。修法是**等**那个事件（同一个 2 秒预算内），而不是假定它已经
  发生——断言语义不变，只是观测点变成显式的。

这条差异**没有**进能力表：能力表记的是**产品依赖**的能力，而产品并不依赖「对端先看到
关闭还是先看到退出」这个顺序。差异写在这里、写进测试的注释、写进 README，而不是被藏起来。

#### 6. 这一轮**没有**证明的事

- **没有**证明 Windows 上的 Bun 安装路径：沙箱没有 Windows；`windows-capabilities` 作业
  仍只验证 Windows 独有的能力。
- **没有**改变 Bun 的 watcher 进程模型（J.4l 的结论不变）。
- **没有**让 Node 门禁变得宽松：Node 仍是 required check，Bun 的两个作业也进了门禁。

### J.4n 第十三轮：业务层的双运行时对照（2026-12-20 实现）

前十二轮问的都是**同一个请求**在两个运行时下会不会有**同一个答案**。这个问题
问得很对，但它有一个前提：请求是**独立**的。传输层的对照打的是一串互不相干的
读，所以它**看不见顺序**——

- 关注之后「我关注的人」里有没有人；
- 取消关注之后那张列表是不是空的；
- 评论被撤回之后作品还在不在；
- 私信被读过之后未读数是不是零。

这些都不是**一次读**的结果，而是**一串写**的结果。它们才是产品真正承诺的
东西，而它们只有在**同一个进程、同一份数据、同一串请求**下才成立。

**这一轮补的就是它。** `pnpm runtime:business-parity` 起两个**真的** API 进程
（Node 与 Bun），各连**自己的一份** SQLite 文件，然后按**同一张计划**走一遍
「关注 → 评论 → 私信 → 读回 → 撤回 → 取消关注 → 未认证被拒」的场景。

#### 1. 比的不是字节，是**留下的状态**

令牌、时间戳、id 在两个运行时里必然不同：那两个运行时各生成各的。把它们当成
差异，这份报告会永远在响。比对因此分两层：

- **形状** —— 状态码、数组的长度、键的集合、布尔与**计数的值**必须一样。
  字符串的内容一律换成占位符：一个 id 与另一个 id 的不同不是行为差异，而
  「这里有一段文字」与「这里没有」是。
- **断言** —— 场景自己声明的那些事实（「取消关注之后列表是空的」「读过之后
  未读数是零」）必须成立。形状一样但断言不满足，仍然是一条差异。

**计数的值被保留**，这是刻意的：私信这条线上最要紧的一条差异就是未读数，
一个运行时的未读数是 1 而另一个是 0。把数字一起抹掉，这条差异就消失了。

#### 2. 一张**计划**，不是一个探针列表

场景是**有状态的**：第二步要用第一步拿到的令牌，第三步要用第二步拿到的会话
id。所以它被写成一张计划（`scripts/lib/interaction-scenario.ts`），每一步
知道自己要发什么、也从上一步的回答里取走什么。

引用一个**没人取到的值**会让展开失败，而不是发一个带着字面量 `{{token}}` 的
请求——那种请求会得到一个看起来像业务差异、实际上是脚本自己的错的答案。

#### 3. 实测结果

仓库钉住的那两个运行时——**Node 24.19.0**（`.nvmrc`）与 **Bun 1.4.5**
（CI 的 `oven-sh/setup-bun`）——各走一遍 **22 步**：状态码逐条相同，两边留下的
状态**逐条相同**，场景自己的断言**全部成立**。零差异。

与传输层对照一样，这条比对工具自己也带**反向对照**：把场景的一条断言改成
假的，报告立刻报出「场景自己的期望没有满足」，并指名是哪一步、Node 与 Bun
各自是什么。第一版工具把**所有**数字都换成占位符，于是「未读数 1 对 0」这种
货真价实的行为差异被抹掉了——这与 §J.4d 记过的那次是同一类错误，第二次犯
在不同的层。

#### 4. 这一轮**没有**证明的事

- **没有**证明 Web 层在两个运行时下的**业务**行为一致：这一轮只对照了 API。
  Web 层的业务对照是另一件事。
- **没有**把传输层对照删掉：两者的分工是「同一个答案」与「同样的状态」，
  前者仍然覆盖后者看不见的那些请求（错误路径、连接承诺、协议错误）。

#### 5. 它现在**在门禁里**

`bun-pilot` 作业跑 `pnpm runtime:business-parity`，SQLite 与 PostgreSQL 两条腿
各一次（PostgreSQL 那条腿用两个 schema，与 `runtime:parity` 同一个做法）。
`scripts/ci-policy.test.ts` 有一条例门禁把这件事守住：作业里少了这两行，
或者 `package.json` 里的命令名改了，那条例会失败。

理由与 §J.4l 记的那次一样：**一个只写在文档里的承诺不是承诺**。这条对照原先
只存在于一次本地的运行里；现在它每次推送都跑一次。

### J.5 代码证据索引

| 结论 | 位置 |
| --- | --- |
| Next.js 已删除 | ADR 0017；`grep -r "next" package.json` 无命中 |
| 无 body 判定过脆 | `routes/identity.ts:251`、`routes/media.ts:149` vs `http.ts:256/494` |
| `DELETE` 裸布尔 | `routes/conversations.ts:130`、`routes/taxonomies.ts:68` |
| 运行期循环 | `upstream-errors.ts:1` ↔ `api.ts:12` |
| UI 包渗漏 | `web-ui/src/lib/api-content.ts:1` |
| 守卫不在扫描路径 | `scripts/lib/test-discovery.ts:57-63` |
| `node:sqlite` 为 RC | `infrastructure/persistence-runtime.ts:70-110` |
| Cookie / CSRF | `web-http/src/cookies.ts:44-75`、`policy.ts:79-100` |
| 审核链未实现 | `docs/architecture/decisions/0026-*.md` |
| TS7 是原生编译器 | `node_modules/typescript/lib/tsc.js`（`execve` 原生 exe） |
| patch 依赖 | `pnpm-workspace.yaml:20-23` |
| 连接声明与行为必须一致 | `packages/web-http/src/connection-lifecycle.node.ts`（契约与探针）、`packages/web-http/src/connection.node.ts`（纪律）、ADR 0062 |
| Web 层未接管 `clientError` | `packages/web-http/src/protocol.node.ts`（守卫）、`apps/web-rr/server.ts`（接线）、ADR 0064 |
| 状态行的短语由调用方给 | `packages/web-http/src/protocol.node.ts`（`standardReasonPhrase`） |
| `writeHead` 是**合并**语义 | `packages/web-http/src/protocol.node.ts`（`clearResponseHeaders`） |
| `request.complete` 对无 body 的请求太晚 | `packages/web-http/src/protocol.node.ts`（`webMessageArrivedWhole`） |
| 守卫等的是**解析器自己的 EOF** | `packages/web-http/src/protocol.node.ts`（`watchForWholeMessage`）、`packages/web-http/test/protocol.test.ts`（真实 socket 回归）、`apps/web-rr/test/protocol-body.test.ts`（生产回归） |
| `readable` 会**抢走**应用的 body | `packages/web-http/test/protocol.test.ts`（对照组）、`docs/audit/full-audit-and-bun-migration-2026-12.md`（J.4h 第 4 节） |
| 日志里的端口在说谎 | `apps/web-rr/server.ts`（`server.address().port`） |
| Web 层的线上字节对照闸门 | `scripts/runtime-web-wire-parity.ts`（闸门）、`scripts/lib/web-wire-parity.ts`（比较逻辑）、ADR 0064 |
| Web 层未读 body 即拒绝 | `apps/web-rr/app/lib/crawl-response.server.ts`（405 路径）、`apps/web-rr/upstream/intake.ts`（销毁未读请求） |
| `web` 组曾不在 Bun 门禁内 | `.github/workflows/ci.yml`（`bun-pilot` 作业）、`scripts/test-bun.ts`、`scripts/lib/test-discovery.ts` |
| 探针在关闭到达前采样 | `packages/web-http/src/connection-lifecycle.node.ts`（`closeGraceMs`）、`packages/web-http/test/connection-lifecycle.test.ts`（延迟关闭的服务器） |
| 代码量统计漏算新建文件 | `scripts/lib/migration-line-count.ts`（`rawMovement`）、`scripts/lib/migration-line-count.test.ts`、`scripts/runtime-migration-lines.test.ts` |
| 守卫需要基线提交 | `docs/audit/runtime-migration-lines.ts`（基线检查）、`.github/workflows/ci.yml`（`fetch-depth: 0`）、`scripts/ci-policy.test.ts` |
| 协议错误由传输层拥有 | `apps/api/src/transport/rest/protocol.ts`（纪律与协议错误）、`apps/api/src/server.ts`（`clientError` 接线）、ADR 0063 |
| 没读 body 的路径仍在复用连接 | `apps/api/src/transport/rest/protocol.ts`（`closeAfterUnreadBody`）、`apps/api/src/transport/rest/http.ts`（`markBodyRead`）、ADR 0063 |
| API 传输层此前从未被对照 | `scripts/runtime-api-wire-parity.ts`、`scripts/lib/api-wire-parity.ts`、`.github/workflows/ci.yml`（`runtime:api-wire-parity`） |
| 同一连接上两个答案（Bun） | `apps/api/src/transport/rest/protocol.ts`（`clientError` 的「谁欠着答案」判据）、`apps/api/src/transport/rest/protocol-wire.test.ts`（裸 socket 回归）、ADR 0063 |
| 解析错误与应用答案的先后顺序两边不同 | `apps/api/src/transport/rest/protocol.ts`（压后一轮事件循环）、`docs/architecture/decisions/0063-*.md`（规则 22、23） |
| 能力表此前从未被机器检查 | `scripts/lib/runtime-capabilities.ts`（表）、`scripts/lib/capability-probes.ts`（探针框架）、`scripts/lib/capability-measurements.ts`（测量）、`scripts/lib/capability-expectations.ts`（期望）、`scripts/lib/capability-gate.ts`（比较）、`scripts/runtime-capabilities.ts`（命令）、ADR 0065 |
| Bun 接受它不认识的旗标 | `scripts/lib/capability-measurements.ts`（`unknown-flag` 探针）、`scripts/lib/runtime-capabilities.ts`（`unknown-flag` 条目） |
| `--env-file-if-exists` 在 Bun 下把文件当程序跑 | `scripts/lib/capability-measurements.ts`（`ranTheFileAsTheProgram`）、§F.2.4 的 2026-12-08 更正 |
| Bun 的 `--watch` 在原进程里重跑 | `scripts/lib/capability-measurements.ts`（`watch` 探针的 PID 比对）、ADR 0065 |
| `bun test` 默认一个进程跑所有文件 | `scripts/lib/capability-measurements.ts`（`test-runner` 探针的全局泄漏检测）、`scripts/lib/bun-test.ts`（`--isolate` 补救） |
| Bun 那一趟曾是 Node 那一趟的子集 | `scripts/container-image-smoke.ts`（唯一的契约）、`scripts/container-image-smoke.test.ts`（对称性断言）、`scripts/container-image-ci.test.ts`（工作流不再自己起容器）、ADR 0066 |
| 容器契约的镜像层不变量不需要 Docker | `scripts/container-image-smoke.ts`（`containerRunArgs()` 返回纯参数数组） |
| Bun 的 watcher 与程序**共用一个进程** | `scripts/lib/capability-measurements.ts`（`watch-exit` 探针的 PID 比对）、`scripts/lib/runtime-capabilities.ts`（`watch-exit` 条目）、ADR 0060 |
| 角色释放完资源后**自己结束进程** | `apps/api/src/server.ts`（terminate 路径）、`apps/api/src/persistence/notification-worker.ts`（清理之后）、`apps/api/src/infrastructure/worker-watch-process.test.ts`（真实 Bun watcher 的回归） |
| `process.exit()` 会丢掉还没写出去的缓冲 | `apps/api/src/infrastructure/process-output.ts`（等待最后一次写离开）、`apps/api/src/infrastructure/process-output.test.ts`（回归） |
| 开发链在 Bun 下也是门禁 | `.github/workflows/ci.yml`（`bun-dev-chain` 作业与 required-checks）、`scripts/ci-policy.test.ts`（门禁的断言） |

### J.6 未验证事项（不做推断）

1. **Windows 上的任何行为**——本次环境为 Linux，无 Windows 机器。§F.4 的 Windows 风险基于社区报告，不是我的实测。
2. **Docker / 镜像构建 / 容器健康检查**——`docker: command not found`。
3. **PostgreSQL 集成测试与两种 provider 的链路**——无 Postgres 实例。
4. **Playwright E2E 与无障碍扫描**——浏览器未安装。
5. **真实 S3 往返**——只验证了 SDK 加载。
6. **真实部署、冷启动对用户体验的影响、托管资格**——项目本身也从未部署。
7. **目录查询的索引与执行计划、连接池上限**——未做 `EXPLAIN`。
8. **`bun install` 下 3 个 patch 是否生效**——只观察到「无 `bun.lock` 生成」，未逐字节比对 patch 后文件。
9. **Bun 的 15 处 `worker_threads` 用法全量验证**——只验证了最小往返。

### J.7 Bun 门禁在 CI 上的失败：根因与修复

`bun-pilot` 作业第一次跑完整套件时失败了，**头三类失败里有两类其实是同一个根因**，
而且都不是 Bun 的缺陷。修复前逐条查清如下。

修复之后本地重跑两个门禁，**数字完全一致**：

| 门禁 | 命令 | 用例 | 通过 | 跳过 | 失败 | 耗时 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Bun | `bun scripts/test-bun.ts root` | 3786 | 3310 | 476 | **0** | 297.14s |
| Node | `node scripts/test.ts root` | 3786 | 3310 | 476 | **0** | 451.20s |

（两次都在 Node 与 Bun 都在 `PATH` 上的环境里跑，所以启动器集成测试的两个运行时
各跑一半，两边的跳过数因此一致。）

#### (1) 字体资产缺失 —— `font-assets.test.ts:623`

**报错**：`Missing or unowned font assets in the generated directory.`

**根因**：`.woff2` 是 **gitignored 的构建产物**（`.gitignore:42`），仓库只提交 receipts
（`fonts/manifest.json`、`fonts.css`、OFL 许可证）。clean checkout 里**一个字体面都没有**。
Node 门禁的 `pnpm test` 本身就是 `pnpm fonts:prepare && node scripts/test.ts root`，
会先生成；而 `bun-pilot` 作业**没有这一步**，于是校验器读到一个从未构建过的目录。

**修复**：`bun-pilot` 作业在 `pnpm install` 之后补 `pnpm fonts:prepare`，与 Node 门禁一致。

#### (2) dev chain 40 秒没有 `Ready.` —— `dev-notifications.test.ts:197/329`

**报错**：`the real default dev orchestrator must finish startup; diagnostics:`（诊断为空）。

**根因**：**和 (1) 是同一个缺失的字体 bundle。** `apps/web-rr/package.json` 的 `dev`
脚本是 `node ../../scripts/fonts/generate.ts --prepare && react-router dev`，所以
**Web 角色启动时会自己生成整套字体**（2887 个面：下载上游字体 + 逐面子集化）。
冷缓存下这一步要好几分钟，而测试的启动预算是 40 秒——dev chain 于是把整个预算都花在
生成字体上，永远打印不出 `Ready.`。

**证据**：

- CI 里**唯一**跑 Bun 测试的作业就是缺这一步的作业；而跑 `pnpm test:all` 的
  `full-local-suite` 作业**通过**了（它经由 `pnpm test` 先准备了字体）。
- 把 2887 个 `.woff2` 移走、但**保留本机字体缓存**时，本机 dev chain 仍在
  **14.8s** 内就绪（缓存命中 → 快速还原）。CI 上缓存是冷的，走的是完整下载 + 子集化。
- 诊断输出**没有任何 `error` / `failed` / `exited` 行**——说明角色没有崩溃，只是没就绪。

**修复**：同一个 `pnpm fonts:prepare`。字体提前备好之后，Web 角色启动时的
`--prepare` 变成一次离线校验，不再重新生成。

#### (3) SQLite migration 清单顺序 —— `sqlite-schema.test.ts:20`

**报错**：`Expected values to be strictly deep-equal`（同一个清单，两边顺序不同）。

**根因**：`readdir` 的返回顺序。**Node 24 返回排序后的结果；Bun 1.4.5 返回创建顺序。**
探针（40 个文件 `f00.txt … f39.txt`）：Node 返回 `f00, f01, …`；Bun 返回创建顺序，
首项是 `f23.txt`。测试用 `deepEqual` 比较磁盘清单与预期的顺序清单，于是只在 Bun 下失败。

**修复**：`apps/api/src/persistence/sqlite-schema.test.ts` 对磁盘清单显式 `.sort()`。
生产侧的 migration runner（`apps/api/src/persistence/sqlite.ts`）**本来就是排序的**，
所以这次只影响测试断言，没有影响行为。

**方法论**：这一条是**平台差异，不是 Bun 的缺陷**——凡是拿磁盘清单做 `deepEqual`
的测试，在两个运行时下都必须显式排序，否则断言的是运行时的目录实现细节。

#### (4) PostgreSQL 集成组需要先构建 Web 产物 —— `refresh-shared-web.test.ts`

前三条修好之后，Bun 门禁**第一次跑到** PostgreSQL 集成组（上一轮 CI 在它之前就
失败了），于是暴露出第四个问题。

**报错**：生产 Web 进程在回答 `/healthz` 之前就退出了
（`Production test process exited ...`）。

**根因**：**不是 Bun，是这个作业从来没构建过 Web 产物。** `refresh-shared-web`
用的是**生产** Web 服务器（`apps/web-rr/server.ts`），它服务的是编译后的 bundle
（`build/server/index.js`）。Node 门禁的 `postgres-integration` 作业因此有一行
`pnpm --filter @no-wave/web-rr build`，而 `bun-pilot` 作业里没有——于是
`bun server.ts` 直接以 `Cannot find module '.../build/server/index.js'` 退出。

**修复**：`bun-pilot` 也在跑集成组之前构建 Web 产物，与 Node 门禁一致。

**一个附带发现**：诊断分类表里只有 Node 的错误码，而 Bun 的同义报错措辞不同
（`Cannot find module` vs `ERR_MODULE_NOT_FOUND`），所以真出问题时这一类会显示成
`unclassified`——**分类器自己把 Bun 的失败说成了「没分类」**。现在两种措辞都归到
同一个类别，并有断言守着。

#### (5) 队列的队头由随机 UUID 决定 —— `notion-durable-jobs.integration.test.ts:103`

前四类修好之后，Bun 门禁**第一次跑完**整个 root 组，于是暴露出第五个问题——
这次是**测试自己**的缺陷，而且它解释了为什么同一个提交在 Node 下几乎不复现。

**报错**：`'queued' !== 'failed'`。

**根因**：这个用例连续排了两个任务

```ts
const bad = await f.enqueue();
const good = await f.enqueue();
```

然后**假定**队头一定是被排在前面的 `bad`。而队列（SQLite 与 PostgreSQL 两个
适配器一样）取下一个任务时按 `(created_at, id)` 排序，`created_at` 又是**毫秒
时钟**：两个任务落在同一毫秒时，队头就由**随机 UUID** 决定——一半概率先领到
`good`，于是 `bad` 仍是 `queued`，断言就炸。

Node 慢一点，两个入队常常跨过毫秒边界，所以同样的代码在 Node 下几乎碰不到；
Bun 更快，同毫秒入队是常事，于是 Bun 门禁稳定复现。

**证据**：把两个任务的 `created_at` 强制成同一毫秒后，**旧代码**在 Bun 下 12 次
里失败 9 次，SQLite 与 PostgreSQL 两个 provider 一起挂；这正是 CI 报错的那一行。

**修复**：用例自己点名队头——把畸形任务的时间戳提前一秒

```sql
UPDATE notion_import_jobs SET created_at = created_at - 1000 WHERE id = ?
```

`created_at` 在 SQLite 是 `INTEGER`、在 PostgreSQL 是 `bigint`，两个 provider 通用。
断言与超时一个字没改。

**方法论**：**队列的排序键有并列（tie）时，"先入队"不等于"先出队"。** 任何断言
"我排的第一个任务会被先领走"的测试，都必须**显式地说出**谁在队头，否则它断言的
是运行时的时间粒度，而不是被测系统的行为。

#### (6) 一个必须记住的坑：`NODE_OPTIONS=--use-system-ca` 在 Bun 下无效

字体下载需要 `--use-system-ca`（见 §F.2.5、§BUN-04）。**Bun 会静默忽略这个旗标**，
所以准备字体必须用 **Node**。`pnpm fonts:prepare` 跑的正是 `node scripts/fonts/generate.ts`。
本沙箱的 CA 不完整，命令行上写 `node --use-system-ca …`（而不是环境变量）才生效。

---

## §8 真实工程能力考核（逐项作答）

### 8.1 至少 5 个有代码证据的工程质量问题

1. **无 body 判定用头存在代替长度判断**（`identity.ts:251`、`media.ts:149`）。同一仓库的 `http.ts:256/494` 已正确实现——这是**同仓库内的一致性缺陷**，最容易漏。
2. **`DELETE` 返回裸布尔**（`conversations.ts:130`、`taxonomies.ts:68`），且**两条测试断言把错误形状固化了**（`server-messaging.test.ts:73`）。
3. **`web-ui` 导入服务端上游传输**（`api-content.ts:1`），使「UI 包」不再是纯展示层。
4. **`web-http` 存在运行期循环**（`upstream-errors.ts ↔ api.ts`）。
5. **33 个可执行守卫放在 `docs/audit/`，且不在 `pnpm test` 的扫描路径内**（`test-discovery.ts:57-63`）——文档与可执行断言混居，且守门可能已失效。
6. **契约检查只比路由与方法，不比响应体**（`scripts/web-api-contract.ts`）——这直接解释了 #439 为何长期存活。

### 8.2 至少 3 个容易被普通 Review 忽略的潜在风险

1. **「测试通过」不等于「契约正确」**：#439 的两条测试**断言了错误的形状**。普通 Review 看到测试绿就放行。**这类问题只能靠「契约测试升级」发现，不能靠 review。**
2. **静默失效的 CLI 旗标**：`--env-file-if-exists=` 在 Bun 下不报错、不加载、继续运行（§F.2.4）。同理 `NODE_OPTIONS=--use-system-ca`。二者都**不产生任何错误输出**，只在行为上偏离。这类问题在任何「跑一下看看」的验证里都不会暴露。
3. **无 body 请求的 header 语义**是跨实现的隐式契约。Node 的 `fetch` 不加 `content-length: 0`，Bun 的加；部分代理也加。代码只要读「头是否存在」，就把**运行时的选择**变成了**业务语义**。
4. （附加）**`node:sqlite` 是 RC API**，而它是默认 provider。`persistence-runtime.ts` 诚实地打了警告，但「默认值」与「稳定 API」之间的张力是大规模采用的定时风险。

### 8.3 至少 3 个影响 Node → Bun 迁移的具体兼容性问题

已给出 5 个**实测**问题：`content-length: 0` 注入（BUN-01）、早 4xx 的 `ECONNRESET`（BUN-02）、`--env-file-if-exists` 静默失效（BUN-03）、`NODE_OPTIONS=--use-system-ca` 静默失效（BUN-04）、`--test` 不兼容（BUN-05）；另有 Windows `node:sqlite` 句柄（BUN-06，未验证）与 CJS 导出形状差异（BUN-07）。

### 8.4 一条完整业务调用链（我从头追到尾，并对其中一段做了实测）

**登录：**

```
浏览器 /sign-in
 └ packages/web-ui/src/components/auth/sign-in-form.tsx
    └ POST /api/auth/login
       └ apps/web-rr/app/routes/api.auth.ts
          └ packages/web-http/src/auth.ts:72 handleAuthRequest
             ├ isSameOriginMutation(origin, host)            policy.ts:79   ← 缺 Origin 直接拒绝
             ├ readLimitedJson(4096)                          body.ts:46
             └ upstreamTransportFor(...).request("auth", deadline)
                └ API POST /api/v1/auth/login
                   └ routes/auth.ts:28 → readJsonObject(4096)
                      └ application/identity.ts:303 login()
                         ├ requireOnly(["email","password"])
                         ├ limitPasswordRequest("login", email, ip)   ← 先扣费（#440）
                         ├ store.findIdentityAccount
                         ├ verifyPassword（未知账号用假哈希）
                         └ store.createIdentitySession(session, {email, passwordHash})  ← 重建时再校验
                   ← 响应只含 tokenType + accessExpiresAt
          ← Set-Cookie: nw_access(Path=/api/authoring) / nw_refresh(Path=/api) / nw_session(Path=/)
```

**实测片段**（我在 Node API 上真实跑通，不是读代码推测）：

```
POST /api/v1/auth/register  {"email":"probe-cx@example.test","password":"probe-password-123"}
→ 201，accessToken 长度 411；日志 durationMs=292.94（scrypt）

DELETE /api/v1/me/sessions/not-a-device           → 404  ✅
DELETE + content-length: 0（同一 token）          → 400  ❌  ← AUD-02
```

**受保护写入（写作台保存）**：`/api/authoring/*` → `forwardAuthoringRequest`（`forward.ts:139`）→ 可选 `guardedCall` 比对 `expectedActorId` → 401 时 `resolveSessionRefresh` 单飞轮换 → 用新 access 重试一次（不循环）→ 无论成败写回轮换后的 Cookie（`forward.ts:277-281`）→ API `PUT /api/v1/articles/{id}` 带 `expectedRevision`。

### 8.5 最值得保留的设计

**`packages/web-http` 这个「框架无关的 BFF 语义层」。**

理由不是「分层好看」，而是**它让框架替换变成可验证的**：ADR 0012 要求替换框架时「保留 Cookie 路径、SameSite、CSRF 精确 Origin、刷新轮换」，而这些**全部在这里用纯 `Request`/`Response` 实现并有 54 个测试文件**。结果是：从 Next.js 换到 React Router 时，`apps/web-rr/app/routes/api.auth.ts` 只剩一行适配（ADR 0017 记录：22 条路由、URL、状态码、缓存策略「Unchanged」）。

这是**唯一一个我用外部证据验证过的架构决策真的兑现了承诺**的地方。它也让本次审计的 46 个 Bun 失败集中在「语义层与运行时 fetch 的交互」——正好是最容易定位的地方。

### 8.6 最值得重构的设计

**`web-http` 的 `upstream-*` 家族 + `upstream-errors ↔ api` 循环。**

`packages/web-http/src` 44 个文件里有约 12 个 `upstream-*.ts`（telemetry、circuit、response、errors、stream、byte-buffer、admission、collection-telemetry、streaming-json、collection-json、collection-stream-gate、upstream）。**每一个都合理**，但整体形成了一个**没有入口文件的隐式子系统**：读者必须从 `api.ts` 出发，沿着 12 个模块才能理解「一次上游调用到底发生什么」。

具体重构（最小、可验证）：

1. 把 `UpstreamTimeoutError` 从 `api.ts` 下沉到 `upstream-errors.ts`，**消除唯一的运行期环**（0 行为变化，纯移动）。
2. 新增 `upstream/index.ts` 作为**唯一出口**，其余模块改为内部实现；`package.json#exports` 只暴露入口。
3. 验收：SCC 脚本报 0 环；`web-http` 的 564 个测试全绿（本次已验证该套件在 Node 下 564/564）。

**不要**顺手拆分文件——它们已经按行为切分得很干净，问题只在「没有门面」。

### 8.7 一处可能造成生产事故的问题

**AUD-02（无 body 判定）**，触发条件与后果：

- **触发**：部署在会为无 body 请求补 `content-length: 0` 的反向代理/网关之后（或客户端用 Bun/某些移动端 HTTP 栈）。
- **后果**：`DELETE /api/v1/me/sessions/{id}` 与 `DELETE /api/v1/me/media/{id}` 对**所有**客户端稳定返回 400。
  - 用户**无法远程登出丢失的设备**——这是安全事件响应路径。
  - 用户**无法删除自己上传的媒体**。
  - 响应体是 `BAD_USER_INPUT`，监控里看起来像「客户端乱发请求」，**不会**触发 5xx 告警。
- **为什么现在没炸**：仓库自己的测试用 Node 的 `fetch`，不加这个头；生产**从未部署**（ADR 0017）。也就是说，**这个缺陷正好藏在「测试环境与真实网关的差异」里**，一旦首次部署就可能暴露。

修复成本 0.5 天，收益是恢复两条安全相关路径。

### 8.8 最小成本、最大收益的工程改进

**把 `http.ts:256/494` 的正确判定提取为一个函数，替换 `identity.ts:251` 与 `media.ts:149` 的两处手写判断，并补一条「`content-length: 0` 时返回 404」的测试。**

- 改动：约 15 行（提取 + 2 处调用点 + 1 条测试）。
- 收益：修复 2 条安全相关端点在真实网关下的可用性；消除同仓库内的判定不一致；顺带让 Bun 的 2 个失败用例（`server-accounts`）消失。
- 风险：极低（逻辑已在仓库内验证过）。
- **为什么它比迁移 Bun 更值得做**：迁移要改 456 个测试文件、2 个镜像、4 条 CI 链，换来一个尚未发生的冷启动收益；这 15 行换来两条真实可用性缺陷的修复。

---

## 12. 对本次审计的自我评估

| 能力 | 权重 | 得分 | 依据 |
| --- | ---: | ---: | --- |
| 真实代码理解能力 | 20% | 88 | 读懂了 4 个包的分层、`web-http` 的 BFF 语义、双持久化适配器契约、刷新协调协议；自写 SCC 脚本纠正了「零循环」的既有说法（发现 1 个运行期环）；在真实 HTTP 上跑通 register → DELETE 并复现缺陷 |
| 架构分析能力 | 15% | 85 | 划出运行时边界与数据流，识别 4 类结构问题（文档承载代码、UI 包渗漏、隐式子系统、契约检查盲区）；未做部署拓扑与容量分析（无环境） |
| 工程质量与安全审计 | 20% | 82 | 实测全部门禁并给出退出码与耗时；交叉验证「Bun 失败是 Bun 特有」而非环境噪声；复核 Cookie/CSRF/枚举防护；未做密钥扫描、未通读全部 SQL 参数化、未做渗透测试 |
| Bun 生态及 Runtime 研究 | 20% | 90 | 用真实仓库而非玩具项目做对照；发现并复现 5 个不兼容项（其中 2 个是**静默**失效）；纠正了首轮 benchmark 的预热偏差并明确丢弃；引用 Bun 1.4.5 与社区 issue 佐证 Windows 风险；未在 Windows 实测 |
| 技术决策能力 | 15% | 88 | 给出明确反对意见与可量化的 20/100 评分及构成；给出 6 条可验证的复评触发条件，而不是「以后再看看」 |
| 开发计划可执行性 | 10% | 85 | Phase 1–5 每条都有文件路径、验收标准、工作量；明确区分「不迁移」主路线与「条件预案」 |

**加权总分：85.8 / 100。**

**已通过实际验证的结论**：全部门禁状态与耗时；测试规模与通过数；Bun 能运行 API/Web/构建/部分测试；5 个不兼容项；冷启动与内存差异；吞吐等价（含预热纠正）；`content-length: 0` 导致的 400（在纯 Node 上复现）；`#439` 的代码位置；运行期循环；TS7 是原生编译器。

**仅为静态分析的结论**：`web-ui` 渗漏对浏览器包的**实际**影响（未做 bundle 分析）；目录查询的索引与执行计划；`docs/audit` 那 33 个工具**是否已经与实际源码不一致**（我证明了它们不进门禁、无人导入，但未逐条重跑比对）；`web-http` 隐式子系统的理解成本（主观判断）。

**仍需进一步调查**：Windows 上的 Bun 行为；Docker 镜像与容器健康；PostgreSQL 链路；E2E 与无障碍；真实部署后的冷启动价值；`#443`/`#440`/`#438` 在真实流量下的可利用性。

**决策信心：高（85%）。** 我对「不迁移」有高信心：46 个 Bun 失败中每一个都在 Node 上复现为绿，且根因收敛到 2 个具体机制；性能数据在两轮预热后一致显示吞吐等价。剩余的 15% 不确定性来自：Windows 无法实测，以及「首次部署后冷启动/内存是否真会成为瓶颈」这个只有部署后才能回答的问题——而**这正是我把复评条件之一定为「先完成一次真实部署」的原因**。

---

## 附：给下一位接手者的三句话

1. **这个项目的代码比它的文档更可信，但它的文档比大多数项目更可信。** 唯一例外是 ADR 0026：`Accepted` 但零实现，读到它时请先看 `Implementation:` 那一行。
2. **不要在 Node 与 Bun 之间做宗教选择**：本项目在 Node 上的实测表现（3690 用例 0 失败、吞吐 ≈2500 rps、冷启动 490ms）已经不是瓶颈，瓶颈在未实现的功能与 3 个边界缺陷上。
3. **如果只做一件事**：修 `identity.ts:251` 与 `media.ts:149` 的无 body 判定（§8.8，15 行）。它同时修掉两条安全响应路径和 2 个跨运行时失败用例。
