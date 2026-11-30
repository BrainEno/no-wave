# 阶段门剩余条目归属（#331）

Status: active

本文件为 [phase-gates.md](phase-gates.md) 中 25 条未勾选条目给出归属。
它只说明每条属于哪一类、依据是什么、建议怎么处理；**不勾选任何条目，也不构成裁剪**。
“正式裁剪归档”须由负责人批准后，才能在 phase-gates.md 中改写。

与 #331 验收标准的对应：

- 标准 1（真实托管资格验证、回滚演练、指标留档）：未完成，属于 C 类，需要真实账号与主机。
- 标准 2（可执行的告警规则，覆盖 HTTP 5xx、Outbox 积压/死信、数据库健康、邮件投递失败）：仓库内已满足，见 [运维监测](../operations/operational-monitor.md) 第 3 节与 `pnpm --filter @no-wave/api ops:monitor`。该命令只做有限只读检查，不接外部告警服务，不代表生产已部署。
- 标准 3（明确剩余 25 项的归属）：本文件即为归属记录，裁剪须待负责人批准。

分类定义：A 仓库内可直接推进；B 需要负责人决定；C 需要仓库外资源；D 已部分覆盖，剩余部分归入 B 或 C。

## A. 仓库内可继续推进（无需负责人决策）

- 第 1 项（phase-gates 第 25 行）：Complete the feature-by-feature traceability inventory and record unresolved product behavior.
  - 归属：A 仓库内可推进
  - 说明：仓库内可推进。无对应 issue，需先开 issue。建议：在 docs/audit 中逐功能列出清单，未决的产品行为单列并标注需要的决策。
- 第 6 项（phase-gates 第 67 行）：Add round-trip, malformed-payload, security, accessibility and mobile tests.
  - 归属：A 仓库内可推进
  - 说明：仓库内可推进，下一轮候选。Lexical 往返、畸形载荷、安全与移动端用例可直接写入 e2e/单元测试；中文输入法（IME）组合事件可用 Playwright 模拟，真实输入法仍需人工抽检。键盘操作与短窗口已补齐：文章编辑器的格式条只用键盘即可完成加粗，评论编辑器的字形也能只用键盘完成并到达已发布的内容，窄窗口（390×420）下文章编辑器的光标不再被发布条压住、评论框仍可提交（e2e/editor-contract.spec.ts、e2e/comment-formatting.spec.ts）；真实浏览器往返与安全用例也已补齐：带稳定块标识的文档经真实 API 保存→重载→再编辑→再保存后结构与未改动块的标识保持一致，直接写入 SQLite 的敌意 scheme 历史行在阅读页只呈现为普通文本、页面没有任何非 HTTP(S) 链接（e2e/editor-contract.spec.ts）；换行语义与评论编辑器的 IME 组合事件也已补齐：评论里输入的、粘贴的与编辑时新增的换行都是段落，文章里的软换行仍是块内的一处换行，输入法候选窗里的 Enter 不会被当成段落（e2e/editor-newlines.spec.ts、packages/web-ui/src/lib/lexical-newlines.test.ts）。畸形载荷与移动端用例已补齐：文章与评论的 Lexical 入口现在有 HTTP 边界上的回归——畸形或敌意文档是稳定的 400 且不写入任何东西（不留草稿、不留评论、不留半截编辑），匿名请求是 401（凭据先于请求体，见 [ADR 0058](../architecture/decisions/0058-private-writes-authenticate-before-their-body.md)），合法文档走完写入→读回→改写→再读回的整条路（`apps/api/src/transport/rest/lexical-ingress.integration.test.ts`）；全部 37 个私有写操作由一条行为用例守门，谁把请求体放到凭据前面谁就红（`apps/api/src/transport/rest/private-write-order.test.ts`）。移动端方面，评论输入框在 360–414 像素下不横向溢出，工具条与提交按钮都在屏幕内，并且仍能写出并发表一条评论（`e2e/mobile-editors.spec.ts`）；文章编辑器在手机上的写作与保存此前已由 `e2e/editor-contract.spec.ts` 覆盖。剩下的只有真实输入法的桌面抽检——它属于人工/外部验收，仓库里的 CDP 组合事件代替不了。
- 第 10 项（phase-gates 第 80 行）：Eliminate remaining config/runtime gaps and add API/Web contract checks.
  - 归属：A 仓库内可推进
  - 说明：仓库内可推进，范围已按“配置缺口 + API/Web 契约检查”两半分别落地，剩余部分仍需负责人决定是否关闭本项。配置一侧：仓库内每一处环境变量读取都已盘点成一张表，scope（runtime/tooling/test）、缺省值、必填性、读取位置与用途逐行写明（[配置清单](../operations/configuration-inventory.md)），并由 `scripts/config-inventory.test.ts` 守门——代码读而表里没有、表里有而代码没读、runtime 项漏在 `.env.example` 之外，三种情况都会让检查失败；当前共 118 项。契约一侧：Web 自己拼 API 的路径、API 只认一张路由表，这两件事之间没有任何编译期约束，因此新增了一条基于 Babel AST 的扫描器（`scripts/lib/upstream-contract.ts`），读出 Web 真正构造出的路径与方法，再与 API 的权威路由表 `apps/api/src/transport/rest/routes.ts`（62 条）逐条比对（`pnpm contract:check`，见 [Web/API 上游契约检查](../operations/web-api-contract.md)）。扫描器覆盖字面路径、模板路径、斜杠界定的动态段、查询串（不当作路径段）、分支产生的多条路径、返回单个或多个候选的本地 helper、返回单个或多个动词的 method helper，以及跨模块 import 与跨模块 helper；无法解析的路径会显式报错而不是被跳过。除“调用”之外，扫描器还读“只被点名”的 API 路径——Web 的策略模块用比较和正则判断路径（例如 `packages/web-http/src/article-collection-policy.ts` 决定哪些集合可以流式返回），那是关于 API 的第二份清单，API 改名时它会悄悄失配，现在同样被核对。守门测试 `scripts/upstream-contract.test.ts` 另含正反两组 fixture（`scripts/fixtures/upstream-contract/` 与 `scripts/fixtures/upstream-contract-violations/`）：前者把“扫描器读到了什么”钉死在 `expected.json` 里，后者证明这道门确实会拦下 API 不服务的路径、不接受的方法与不在 auth 动作集合内的动作——只会报“没问题”的门，等于没有门。当前基线：111 个调用点、75 个不同操作、46 个被点名的 API 路径、0 条无法读取的路径、0 条契约违规，sitemap 只读 articles/authors/categories/tags 四个集合。剩余待负责人决定的部分：是否把“API/Web 契约检查”扩展到响应体形状（目前只覆盖路径与方法，响应体由 OpenAPI 文档描述）。路径与方法这一半已经随根测试清单（`pnpm test`）在 CI 中守门，`pnpm contract:check` 只是同一条检查的独立入口。
- 第 12 项（phase-gates 第 106 行）：Verify Web/API end-to-end behavior with real authentication, including reconnect/offline recovery.
  - 归属：A 仓库内可推进
  - 说明：仓库内可推进。注册与登录的真实会话已在 e2e 中使用。通知的“返回在线”重连已有用例（e2e/notification-sync.spec.ts 等）；通知在真实离线（setOffline）下的失败与恢复由 e2e/notification-offline-recovery.spec.ts 覆盖，使用真实认证与真实通知，并已连续 3 次通过。其余模块的离线覆盖未逐项核对，仍需按同一方式补充。
- 第 21 项（phase-gates 第 140 行）：Complete SEO, sitemap, accessibility and PWA behavior after data/persistence contracts stabilize.
  - 归属：A 仓库内可推进
  - 说明：部分可推进：sitemap、hreflang 与可访问性检查可在仓库内补充；PWA 是否需要属于产品决策，归入负责人决定。可访问性一侧已经补齐：判定标准写死在 docs/testing/accessibility.md 与 e2e/support/accessibility.ts（serious/critical 视为阻断，另加 heading-order 与 page-has-heading-one 两条结构规则），产品自有的每个界面都按同一标准扫描——公开阅读面、账户面、私有面、写作台各子页与四类弹层（e2e/accessibility.spec.ts）；扫描发现的真实缺陷已修：空状态的标题层级跳级（EmptyState 的 level）与移动选单里语言切换的可访问名不含可见文字。仍未覆盖的是读屏软件的实际朗读、评论编辑器的真实输入法组合事件与浏览器缩放/强制配色，这些需要人工抽检；PWA 仍是产品决定（U-09）。

## B. 需要负责人决策（产品门禁或架构决策）

- 第 2 项（phase-gates 第 28 行）：Complete email verification, recovery, browser storage, operational hardening and Web authentication before production use.
  - 归属：B 需负责人决定
  - 说明：门禁总条目，不单独实施。关闭条件分散在 #415（发布门禁）与 #418（草稿恢复）以及运维项中；建议负责人指定“生产前”的具体清单后再逐项关闭。
- 第 3 项（phase-gates 第 47 行）：Select and validate SSE/WebSocket only for concrete real-time needs; keep database/outbox state authoritative.
  - 归属：B 需负责人决定
  - 说明：需负责人确认是否存在具体的实时需求。目前没有已批准的实时场景；建议保留，待需求出现后再选型。
- 第 4 项（phase-gates 第 60 行）：Add registered custom-image node/upload support and preserve additional Lexical metadata only after its application document contract is approved.
  - 归属：B 需负责人决定
  - 说明：依据产品门禁（文档契约需先批准）。建议保留，批准后再实施。
- 第 5 项（phase-gates 第 63 行）：Complete durable recovery of unsaved drafts across page refresh or navigation. The editor only offers in-page recovery for an unconfirmed request; it warns the writer not to refresh.
  - 归属：B 需负责人决定
  - 说明：跟踪 #418（P2，已阻塞）。需负责人决定草稿存储位置与保留期，之后才能实施。
- 第 7 项（phase-gates 第 77 行）：Implement the MongoDB adapter against the shared port contract, including transaction/outbox semantics.
  - 归属：B 需负责人决定
  - 说明：ADR 0010 将 MongoDB 列为未来适配器。建议由负责人决定：正式裁剪归档，或延后到需要时再做。
- 第 8 项（phase-gates 第 78 行）：Complete cross-provider contract parity for all domain operations and provider-specific failure behavior.
  - 归属：B 需负责人决定
  - 说明：拆分为两部分：PostgreSQL 与 SQLite 之间的契约一致性可在仓库内推进；涉及 MongoDB 的部分随第 7 项决定。
- 第 9 项（phase-gates 第 79 行）：Implement online change capture, target replay/checkpoints, reconciliation and fenced provider cutover; a configuration-only switch is not a live migration.
  - 归属：B 需负责人决定
  - 说明：依赖写入权威与 RPO/RTO 决策（ADR 0010）。在负责人批准前不实施。
- 第 11 项（phase-gates 第 93 行）：Confirm product rules for tag deletion/moderation and category creation/ownership before expanding those behaviors.
  - 归属：B 需负责人决定
  - 说明：需负责人确认标签删除/审核与分类创建/归属的产品规则。与 #415（举报与申诉链路）相关。
- 第 14 项（phase-gates 第 108 行）：Design cross-engine change capture/checkpoints and recovery after the write-authority and RPO/RTO decisions are approved.
  - 归属：B 需负责人决定
  - 说明：依赖写入权威与 RPO/RTO 决策，与第 9 项相同，需先批准。
- 第 19 项（phase-gates 第 138 行）：Complete the core feature parity journey and its independent acceptance.
  - 归属：B 需负责人决定
  - 说明：需负责人定义“核心功能对等”的验收范围与独立验收人。
- 第 20 项（phase-gates 第 139 行）：Apply the approved Cloud design artifacts to layouts, tokens, components and responsive behavior.
  - 归属：B 需负责人决定
  - 说明：需负责人确认 Cloud 设计产物的位置与范围；与 #416 中未决的设计偏差一并处理。
- 第 23 项（phase-gates 第 151 行）：Decide whether any historical data import is desired and approve a separate runbook before execution.
  - 归属：B 需负责人决定
  - 说明：需负责人决定是否需要历史数据导入；若需要，必须另行批准 runbook，之后才能执行。
- 第 24 项（phase-gates 第 152 行）：Design HA inside the chosen primary engine first; add cross-engine warm standby only after consistency/fencing rules are approved.
  - 归属：B 需负责人决定
  - 说明：按 ADR 与阶段门要求，须先在主引擎内设计 HA；跨引擎热备需一致性与 fencing 规则获批后再做。
- 第 25 项（phase-gates 第 153 行）：Add React Native/Tauri clients only after API/auth contracts stabilize.
  - 归属：B 需负责人决定
  - 说明：未来项。需负责人决定是否延后或裁剪；前提是 API/认证契约先稳定。

## C. 需要外部资源（真实账号、真实主机或外部服务）

- 第 13 项（phase-gates 第 107 行）：Choose and configure any external Web Push/email provider only after requirements and credentials are approved.
  - 归属：C 需外部资源
  - 说明：需要真实的外部 provider 账号与凭据，且须先获得负责人批准。仓库内不能完成。
- 第 16 项（phase-gates 第 120 行）：Qualify at least one actual hosting candidate for zero cost, no credit card, public access, supported Node SSR and persistent-data/worker requirements before selecting a final host.
  - 归属：C 需外部资源
  - 说明：需要真实的托管候选账号，核实零成本、无需信用卡与公网访问。仓库内不能完成。
- 第 17 项（phase-gates 第 126 行）：Validate the selected host's actual signup/payment conditions, sleep/recovery behavior, database durability, object storage and worker execution before deployment.
  - 归属：C 需外部资源
  - 说明：依赖第 16 项选出的真实主机，验证注册/付费条件、休眠恢复与持久存储。仓库内不能完成。
- 第 18 项（phase-gates 第 127 行）：Complete route/E2E/build/typecheck/PostgreSQL integration regression and rehearse rollback before any traffic cutover.
  - 归属：C 需外部资源
  - 说明：回归测试可在仓库内运行（CI 已覆盖大部分）；回滚演练需要真实环境，仓库内不能完成。

## D. 部分已覆盖（剩余部分需要外部资源或决策）

- 第 15 项（phase-gates 第 110 行）：Complete delivery observability and failure-recovery acceptance, including queue-depth metrics, alert thresholds and operational recovery drills.
  - 归属：D 部分已覆盖
  - 说明：部分已覆盖：告警规则、积压与死信阈值、以及本地双 provider 故障/恢复演练已由 ADR 0042 的运维监测完成（见 docs/operations/operational-monitor.md）。剩余的真实主机告警接线与恢复演练需要外部环境。
- 第 22 项（phase-gates 第 147 行）：Verify migrations, backup/restore, health/readiness, graceful shutdown, logs and monitoring.
  - 归属：D 部分已覆盖
  - 说明：部分已覆盖：健康/就绪检查、监控与日志已有实现与文档。剩余的备份恢复演练需要真实存储，仓库内不能完成。

## 维护

- `scripts/phase-gate-disposition.test.ts` 校验：phase-gates.md 中每条未勾选条目原文都出现在本文件中，且只出现一次；本文件不包含已经不存在的未勾选条目。
- 若 phase-gates.md 中某条被勾选或改写，须同时更新本文件，否则测试失败。
