# no-wave 全面代码审查报告（2026-12-03）

Status: active

> 本报告是一次只读审查的快照。除本文件与 `docs/README.md` 的索引登记外，本次审查**没有修改任何业务代码、数据库、CI 配置、PR 或既有 Issue**。新增的 Issue 只有 #442–#445。所有结论都标注了证据来源（文件路径与行号、命令与退出码、实测数值）；无法验证的内容明确列入第 12 节。

## 0. 审查元信息

| 项 | 值 |
| --- | --- |
| 仓库 | `BrainEno/no-wave` |
| 审查基线 | `main` @ `b77295f0bc85cde106d96d36cbbbfd6b63a14eb9`（Merge PR #436） |
| 工作分支 | `arena/c09da528-no-wave`（从基线创建，本次无代码改动） |
| 审查日期 | 2026-12-03（UTC；用户位于台北）。精确的分钟级时间未记录（unknown） |
| 本地运行时 | Node.js **v24.15.0**（从 npm 安装至 `/tmp/node24`）；pnpm **10.20.0**（经 corepack）；系统默认 Node 为 v22.22.3，未用于验证 |
| 审查范围 | 整个仓库；重点专项为「登录与会话管理」，并附加 UI 一致性、性能、架构、CI |

## 1. 项目概况与设计思路

**定位。** 无浪潮（No Wave）是面向华语文学与数字艺术的阅读与发表平台（`README.md`）。仓库是一个 **pnpm 全栈 monorepo**：一个 Web 应用（React Router Framework Mode，`apps/web-rr`）、一个 REST API（`apps/api`，模块化单体）、以及共享的 HTTP 语义包与 UI 包。

**设计理念（从文档与代码中可核实的部分）。**

- **API 是领域规则、授权与身份的唯一权威**；Web 只做 BFF（`AGENTS.md`「Architecture boundaries」）。
- **浏览器不持有长期 token**：访问 token 与刷新 token 只以 `HttpOnly` Cookie 存在，并按 Path 收窄（`packages/web-http/src/cookies.ts:27-29`）。
- **先持久化业务事实，再做最佳努力投递**（outbox 模式，`apps/api/src/persistence/outbox-worker.ts`）。
- **决策可追溯**：59 份 ADR（`docs/architecture/decisions/`），`docs/README.md` 索引 111 条文档，每份文档带 `Status:`（`active`/`done`/`archived`），由 `scripts/doc-evidence.test.ts` 守门。
- **以门禁代替约定**：内联样式、内联中文文案、字体、契约、OpenAPI、依赖未使用项等都有脚本守门（`package.json` 的 `lint:*`、`contract:check`、`openapi:check`、`knip:deps`）。

**技术栈。**

| 层 | 技术 |
| --- | --- |
| Web | React 19、React Router 8（Framework Mode）、`@no-wave/web-ui`（组件 + 样式）、Lexical 0.53（编辑器）、GSAP 3.15（动效）、`fflate`、`marked` |
| 共享 HTTP | `@no-wave/web-http`：框架无关的 `Request`/`Response` 处理（BFF 代理、Cookie、刷新协调器、上游超时与限流） |
| API | Node 24 原生 HTTP，无框架；持久化 `node:sqlite`（默认）或 PostgreSQL（`postgres` 3.x 驱动）；S3 兼容对象存储（`@aws-sdk/client-s3`）；`sharp` 图像处理；`pinyin-pro` |
| 测试 | `node:test`（单元/集成，约 462 个文件）、Playwright 1.65（E2E，62 个 spec）、`axe-core` 无障碍扫描 |
| 工程 | pnpm 10.20 + frozen lockfile、ESLint 10、stylelint、Prettier、knip、TypeScript 7.0.2、Docker（容器镜像与 compose） |

### 1.1 代码规模（`git ls-files` 实测）

| 范围 | 文件数 | 行数 | 说明 |
| --- | ---: | ---: | --- |
| 全部受跟踪文件 | 1,674 | — | 含文档、锁文件、字体许可证等 |
| TS/JS 源（`.ts/.tsx/.js/.mjs/.cjs/.jsx`） | 1,310 | 241,927 | 含测试与脚本 |
| 　其中测试（文件名或目录匹配 `*.test.ts`、`test/`、`e2e/`、`test-support`） | 571 | 115,189 | 分类为启发式，两类有少量交叉 |
| 　其中生产代码（排除测试、`scripts/`、`.d.ts`） | 687 | 112,123 | |
| 　其中 `scripts/` 工程脚本 | 97 | 25,126 | |
| CSS（`globals.css` 为唯一 token 源，1,720 行） | — | 27,703 | |
| SQL 迁移 | 68 | 1,829 | PostgreSQL 40 个、SQLite 27 个 |
| Markdown 文档 | 183 | 23,565 | |
| JS 遗留文件 | 2 | — | `packages/eslint-typescript/index.js`、`scripts/preflight.cjs`（符合 AGENTS.md 的「不新增 js」约定，属于既有例外） |
| 生成/数据类 | 60 | — | 锁文件、`openapi.json`、审计 JSON |

**按包（行数，含测试）：** `packages/web-ui` 131,949（434 文件）；`apps/api` 84,622（459）；`packages/web-http` 16,013（103）；`apps/web-rr` 28,672（196）；`e2e` 24,102（82）；`scripts` 26,053（102）；`packages/glob-match` 608。

## 2. 架构

### 2.1 分层与依赖方向

```mermaid
flowchart LR
  subgraph Browser
    UI["React 组件 / 页面<br/>packages/web-ui"]
  end
  subgraph WebTier["Web 层（apps/web-rr，BFF）"]
    Routes["React Router 路由<br/>apps/web-rr/app/routes"]
    HTTP["@no-wave/web-http<br/>框架无关 BFF 策略"]
    Refresh["刷新协调器<br/>InMemory / PostgreSQL"]
  end
  subgraph API["API 服务（apps/api，模块化单体）"]
    REST["transport/rest<br/>路由 · 编解码 · 错误映射"]
    App["application<br/>身份 · 文章 · 通知 · 限流"]
    Dom["domain<br/>错误与不变量"]
    Pers["persistence<br/>SQLite / PostgreSQL 适配器"]
    Outbox["outbox-worker<br/>独立进程"]
  end
  DB[("SQLite 文件 或 PostgreSQL")]
  Obj[("S3 兼容对象存储<br/>MEDIA_S3_*")]
  UI -->|同源 fetch| Routes
  Routes --> HTTP
  HTTP --> Refresh
  HTTP -->|Bearer + 上游超时| REST
  REST --> App --> Dom
  App --> Pers --> DB
  App --> Obj
  Pers --> Outbox
```

**依赖方向核查（实测）：**

- 对 `packages/web-http/src`、`packages/web-ui/src`、`apps/api/src`、`apps/web-rr/app`、`packages/glob-match/src` 做了相对导入图的强连通分量分析（自写脚本，仓库外运行）：**五个源树均无循环依赖**（SCC 数均为 0）。
- `apps/api` 不引用 `web-*` 任何模块（0 处）。
- `packages/web-ui/src` 中无 `node:` 导入（0 处）。`packages/web-http` 中唯一的 Node 依赖位于 `*.node.ts` 三个文件，并且只能通过 `package.json#exports` 的子路径引入；根入口 `index.ts` 不重导出它们，因此浏览器打包不会拖入 Node 运行时。
- 客户端组件（如 `chrome.ts`、`notification-provider.tsx`）通过 `@no-wave/web-http` 根入口导入纯函数，这是可接受的。

### 2.2 模块职责（摘要）

- `apps/api/src/transport/rest`：HTTP 边界。`handler.ts` 集中管理集合准入（`ARTICLE_COLLECTION_READS`）、写限流、幂等；`routes/` 按资源拆分 16 个文件。
- `apps/api/src/application`：用例层，如 `identity.ts`（注册/登录/刷新/找回）、`article-*`、`notion-*`、`rate-limit.ts`。
- `apps/api/src/persistence`：每个资源一组 `sqlite-*-store.ts` 与 `postgres-*-store.ts`，并有 `provider-migration-*` 处理在线迁移。
- `packages/web-http/src`：BFF 策略（同源校验、Cookie 合同、刷新协调、上游超时、流式 JSON、限流退避）。
- `packages/web-ui/src`：组件与样式（`components/`、`lib/`、`styles/globals.css`）。

### 2.3 架构评价

**做得好的：**

- 分层清楚，框架无关的 BFF 层使 React Router 路由保持为一行适配器（`apps/web-rr/app/routes/api.auth.ts`）。
- 持久化适配器有对称的 SQLite 与 PostgreSQL 实现，并有迁移与一致性测试。
- 刷新协调与 Cookie 合同有 ADR（0025）与测试支撑，而非散落的约定。

**复杂度与技术债（需要关注）：**

1. **文档目录承载可执行代码。** `docs/audit/` 有 117 个文件，其中 33 个是 TypeScript（`*-lines.ts`、`verify-*-lines.ts`），还有大量 `*-line-count.json`、`*-line-exclusions.json`、`*-runtime-check.json`。这些是「行数守卫」形式的审计产物，被测试执行，却放在文档目录里，难以归属与维护。**建议：** 将可执行守卫迁入 `scripts/` 或 `scripts/lib/`，`docs/audit/` 只保留 Markdown 结论。（类别：架构改进建议）
2. **UI 包兼具服务端职责。** `packages/web-ui/src/lib/api-content.ts:1` 直接导入 `upstreamTransportFor` 等服务端上游工具，`lib/public-pages.ts` 也位于 Web 层之外。UI 包因此不是纯展示层。**建议：** 把数据获取类 `lib` 收敛回 `apps/web-rr` 或 `web-http`。（架构改进建议）
3. **Web 上游与刷新策略的文件数量较多。** `packages/web-http/src` 中有 `upstream-*.ts` 约 12 个模块。每个模块都有对应测试，行为上有清楚的边界，但理解成本较高。（架构观察，非缺陷）
4. **历史命名残留。** HMAC 域分隔字符串仍使用 `bot-thk:` 前缀（`apps/api/src/application/identity.ts:202`、`article-views.ts:85`、`rate-limit.ts:181`），`docs/development/names.md:22` 说明其为有意保留（改动会改变已存摘要与限流键）。这是正确的决定，但应在代码旁注明。

## 3. API 清单与接口契约

**REST API（`docs/api/openapi.json`，由 `pnpm openapi:check` 校验）：** 62 个路径，79 个操作，64 个 schema。

| 资源组 | 操作数 | 代表端点 |
| --- | ---: | --- |
| `me`（当前用户） | 24 | `/api/v1/me/...`，含邮箱验证、会话、收件箱、草稿、点赞、关注流 |
| `articles` | 12 | 列表、详情、创建、更新（`PUT`，带 `expectedRevision`）、删除/恢复、相关推荐、浏览计数 |
| `imports` | 10 | Notion 导出/导入、作业状态（支持 `ETag`、`Prefer: wait`） |
| `conversations`（私信） | 8 | 会话、消息、已读 |
| `users` | 5 | 目录搜索（`GET /users`）、关系 |
| `authors` | 3 | 目录与作品列表 |
| `tags` | 4 | 目录、文章 |
| `featured` | 2 | 精选编排 |
| `taxonomies` | 2 | 分类目录（DELETE 见 #439） |
| `categories` | 3 | 目录、文章 |
| `comments` | 2 | 评论编辑与删除 |
| `auth` | 1 | `POST /api/v1/auth/{action}`（login、register、refresh、logout、forgot-password、reset-password、verify-email） |
| `media`、`health` | 1 + 1 | 媒体读写、健康检查 |

**契约机制。** `docs/api/openapi.md` 说明 OpenAPI 的读取与注册流程；`scripts/web-api-contract.ts` 比对 Web BFF 路由与 API 路由的集合；`scripts/generate-openapi.ts` 从 `operations.ts` 生成文档。**已知缺口：** 契约检查只比较路由与方法集合，不比较响应体形状，因此 #439（DELETE 返回裸布尔，与 `DeletionReceipt` 不一致）未被发现。

**认证 API。** Bearer token；`POST /api/v1/auth/login` 与 `register` 的 Web 代理有 4 KiB 请求体上限（`packages/web-http/src/auth.ts:47`）；所有变更请求需要精确的同源 `Origin`（`policy.ts:79-100`）。

## 4. 数据库结构

- **PostgreSQL 迁移**（`apps/api/src/persistence/migrations/`，40 个文件），共 **32 张表**（去重后的 `CREATE TABLE` 结果）：
  - 内容：`articles`、`article_translations`、`article_taxonomies`、`article_media_refs`、`article_comments`、`article_likes`、`featured_articles`、`external_content_links`、`taxonomies`、`taxonomy_translations`、`media_assets`
  - 用户与身份：`auth_accounts`、`auth_sessions`、`auth_refresh_tokens`、`auth_access_tokens`、`auth_identity_tokens`、`auth_rate_limits`、`revoked_sessions`、`user_profiles`、`user_profile_translations`、`user_follows`
  - 通信：`conversations`、`conversation_participants`、`messages`、`notifications`、`outbox_events`
  - 导入与迁移：`notion_import_jobs`、`import_plan_generation`、`provider_migration_*`（4 张）
- **SQLite 迁移**（`migrations/sqlite/`，27 个文件）与之平行，适配器有对应的 `sqlite-*-store.ts`。
- 迁移机制：`pnpm db:migrate` 显式执行，API 在存在未决迁移时拒绝启动（`.github/workflows/ci.yml` 注释）。

## 5. 主要数据流（摘要）

1. **阅读**：浏览器 → Web 路由（SSR loader）→ `@no-wave/web-http` 的公共读取 → API `/api/v1/articles`…；公共页面带 ETag 与缓存策略（`apps/web-rr/app/lib/resource-etag.server.ts`）。
2. **写作**：写作台（`packages/web-ui/src/components/authoring/*`）→ `/api/authoring/*` 代理 → `forwardAuthoringRequest` 注入 Bearer → API `PUT /api/v1/articles/{id}`（`expectedRevision` 乐观并发）。
3. **身份**：见第 7 节。
4. **通知**：写操作把事件与业务数据同事务写入 `outbox_events`，`outbox-worker`（独立进程，`SERVICE_ROLE=notification-worker`，端口 4001）投递到 `notifications`。
5. **Notion 导入**：`notion_import_jobs` 作为持久化作业表，带租约（`NOTION_JOB_LEASE_MS = 60s`）、所有者与全局配额（`apps/api/src/application/notion-durable-jobs.ts:9-18`）；由 `pnpm jobs:notion` 与 drain 命令驱动。

## 6. 多维度评估

> 分类说明：**[Bug]** 已证实的错误行为；**[风险]** 可利用或可能造成损害但未造成已证实的错误；**[架构]** 结构与可维护性建议；**[产品缺口]** 文档承诺与功能之间的差距。每条都标注对应 Issue（若已登记）。

### 6.1 健壮性

- **[Bug 已证实，既有 Issue #439]** `apps/api/src/transport/rest/routes/conversations.ts:130`、`taxonomies.ts:68` 返回 `{ data: deleted }`（裸布尔），而 OpenAPI `DeletionReceipt` 要求 `{ data: { deleted } }`（`openapi/schemas.ts:349`）。`server-messaging.test.ts:73`、`server-engagement.test.ts:416` 把错误形状固化在断言中。
- **[正面]** 登录对未知账号执行假 scrypt（`apps/api/src/security/passwords.ts`），并在会话创建时重新校验凭据（`identity.ts:309-322`）。
- **[正面]** 刷新请求有单飞协调（`packages/web-http/src/refresh-coordinator.ts`），瞬时失败与definitive 失败使用不同的复用窗口（5 秒 / 250 毫秒，#244）。
- **[正面]** 上游超时与请求体读取有显式截止时间（`packages/web-http/src/`，并有 `request-body-deadline` 相关测试）。
- **[风险，#443]** 忘记密码对已存在账号同步等待邮件发送，耗时泄露账号是否存在（第 7.4 节）。

### 6.2 安全

- **身份与会话**：见第 7 节。Cookie 属性为 `HttpOnly; SameSite=Lax`，`Secure` 随协议；`nw_session` 是唯一非 HttpOnly 的标记，不携带凭据（ADR 0025）。
- **CSRF**：`isSameOriginMutation` 要求 `Origin` 存在且精确匹配（`policy.ts:85-99`）；缺失即拒绝。
- **[风险，#440]** 身份限流的邮箱桶先扣后验、无解锁路径，已知邮箱可被定向锁定（登录与找回）。文档记录了配额数字，但未记录副作用（`apps/api/src/application/identity.ts:308`、`:359`）。
- **[风险，#438]** `GET /users|authors|tags|categories` 不在集合准入与限流之内（`apps/api/src/transport/rest/handler.ts:30-31`），空查询的作者目录可全表扫描（`sqlite-profile-store.ts:244-246` 注释确认）。
- **[风险，#415]** ADR 0026 已接受但**尚未实现**任何举报、审核或申诉功能（`docs/architecture/decisions/0026-moderation-reports-and-appeals.md` 的 `Implementation: Not started`）。公开社区化之前，这是必须关闭的发布门禁。
- **[低，待验证]** `packages/web-http/src/cookies.ts:44-50` 的 `isSecureRequest` 无条件信任 `x-forwarded-proto`，不经过 `WEB_TRUSTED_PROXY_HOPS` 约束。攻击者只能影响自己的请求，因此没有已知的受害者路径；但与 API 侧的 client-address 信任模型不一致，建议统一。
- **[正面]** 日志脱敏有测试（`apps/api/src/infrastructure/log-redaction.test.ts`）。`/metrics` 默认状态未核实（unknown）。
- **[未完整审阅]** 未对全仓库做密钥扫描；未通读 `.env.example`。

### 6.3 架构

见第 2.3 节。补充：

- **[正面]** 「先持久化、后投递」的 outbox 模式在代码中有对应实现（`outbox-worker.ts`）。
- **[产品缺口]** README 承认：实时客户端、外部推送、审核、分析仍不完整（`README.md` Current implementation status）。

### 6.4 UI / UX 与设计一致性（专项）

**结论概要：** 视觉与交互的工程纪律较好（内联样式与中文文案有守门，减少动效与深色模式有处理），但**组件层缺少统一原语**，设计文档与实际实现存在偏差。

| 维度 | 实测证据 | 评价 |
| --- | --- | --- |
| 原始 `<button>` | `packages/web-ui` 与 `apps/web-rr/app` 中 **400** 处（`grep '<button'`） | **[架构]** 没有统一的 `Button` 组件；`components/ui/` 只有 `confirm-dialog`、`prompt-dialog`、`inline-runs`、`parts` |
| 按钮样式来源 | `class="nw-btn"` 154 处，`nw-btn nw-pri` 13 处，`nw-btn nw-sec` 3 处；另有容器后代选择器，如 `.nw-rs button`（globals.css:469）、`.nw-la button`（:486）、`.nw-np-row button`（:124） | **[架构/一致性]** 同一语义按钮由三种机制实现（类、容器后代、裸标签），圆角也不一致：`.nw-btn` 为 `border-radius: 0`（:232），而 `.nw-reader-tools .nw-btn` 改为胶囊（:477） |
| 设计规范 vs 实现 | `packages/web-ui/docs/UI_DESIGN_SYSTEM.md` 写「没有装饰性容器。不用阴影、渐变、玻璃拟态、圆角卡片」；`globals.css` 中有 **23** 处 `box-shadow`（含深色模式重复声明）、2 处渐变（均为下拉箭头图标） | **[偏差]** 部分阴影承担焦点/选中提示，属有意使用，但规范未说明例外；Issue #416 已覆盖 |
| 状态与错误提示 | `role="alert"` 97 处、`role="status"` 151 处；`nw-auth-error`/`nw-auth-status` 仍在 5 个 `components/auth/*.tsx` 中使用（18 处） | **[一致性]** 登录页外的 admin 位置已清理（#351 中的旧证据已过时），但语义类名仍跨界 |
| 内联样式 | `style={{` 仅 1 处（passage-annotations.tsx），`lint:inline-styles` 通过（上限 15，实际未超） | **[正面]** |
| 国际化 | `lint:inline-copy` 通过：基线 **2501**，实测 **2500**（`scripts/check-inline-copy.ts`）。公共阅读面文案已进入 `ui-copy.ts` | **[正面]**；基线仅差 1 行，可下调以防回退 |
| 无障碍 | 有 `axe-core` 扫描（PR #432「让每个界面都按同一条无障碍标准被扫描」）；`prefers-reduced-motion` 在 CSS（globals.css:284、296）与 WebGL 首屏（hero-canvas.tsx:437）中处理 | **[正面]**。未在本次运行 Playwright，无障碍结论依赖 CI |
| 首屏动效 | `hero-canvas.tsx` 有 WebGL 主路径与 Canvas2D 回退（`runWebGl` / `runCanvas2d`，:111、:286），DPR 上限 2，离屏暂停（:189、:246） | **[正面]**。这不是重复代码，而是有意的降级路径 |
| 视觉回归 | `e2e/` 中 **0** 处 `toHaveScreenshot`（`grep`） | **[缺口]** #361 |
| 响应式 | `globals.css` 中有多个 `@media` 断点（共 29 处 `@media`） | 未做截图验证 |
| 页面文案 | 按路径设置 `lang` 的逻辑见 `apps/web-rr/app/root.tsx`（具体行号未逐一复核） | 未深入核实 |

**UI 一致性的根因判断（已证实）：** 组件库与样式系统是「类名约定 + 全局 CSS」，而非「原语组件 + 变体」。这使每个新页面都可能新增样式选择器，也解释了为什么 #351、#416 会反复出现。**推荐路径：** 先定义 `Button`、`Notice`（状态提示）两个原语并迁移 `nw-btn` 的使用点，再用 Playwright 截图基线（#361）锁定视觉，最后收窄 CSS 选择器。

### 6.5 性能

**实测（本地构建与快速基线）：**

- `pnpm build` 通过，耗时 14 s（Vite）。客户端入口与根块（gzip 估算，`gzip -c | wc -c`）：
  - `root-CQ5FmEHy.js` 86,123 B（≈ 31.8 kB gzip），其中含 `ScrollSmoother`、`ScrollTrigger`；
  - `entry.client-B8mU-OOD.js` 219,295 B（≈ 68.1 kB gzip）；
  - `motion-state-BB85ZlJB.js` 70,029 B；
  - `lexical-newlines-B6077Srt.js` 269,410 B（≈ 86.9 kB gzip），只在写作路由加载。
- 服务端 `build/server/index.js` 2.875 MB（731 kB gzip）。
- `pnpm perf:baseline:quick` 通过（exit 0；本机、单进程、SQLite，**不代表生产容量**）：公共文章列表读 p50 14.3 ms、p95 30.2 ms，453.9 req/s（c=8）；饱和点出现在 c=2。其余写路径数值未在本报告中采信（unknown）。

**问题与建议：**

- **[性能，#444]** GSAP 与 ScrollSmoother 通过根布局 `SiteChrome` 被每个页面加载（`root.tsx:108`、`site-chrome.tsx:20-22`、`:143`）。**注意：** 这些是构建产物大小，未在真实浏览器中测 LCP/TBT。
- **[性能，#438]** 目录查询使用 `instr(lower(...))` 等模式（`sqlite-profile-store.ts:272-275`；`postgres-profile-store.ts:99, :146`）。是否有索引、连接池上限等细节**未逐一核实（unknown）**，此处仅作为待测项。
- **[正面]** 文章列表有集合准入（`http-collection-admission.ts:4-6`）。
- **[正面]** 性能基线存在于 CI（`performance-baseline` 作业）。是否在 `required-checks` 中以及其设计理由，本次**未核对（unknown）**。

### 6.6 测试

**实测：** `pnpm test` 退出码 0，耗时 396 s，**3,688** 个用例：**3,217 通过、0 失败、471 跳过**。

- **跳过的 471 个用例**：PostgreSQL 相关用例需要 `TEST_DATABASE_URL`（例如 `PostgreSQL card cursors …` 标注 `# SKIP`；`… Set TEST_DATABASE_URL to run PostgreSQL tombstone concurrency tests.`）。本地未设置时不会运行，**CI 的 `postgres-integration` 作业承担这部分覆盖**（本次未执行）。
- **[盲区，#439]** 契约测试固化了错误形状（`server-messaging.test.ts:73`），没有比对响应体与 OpenAPI。
- **[盲区，#443]** 没有任何测试比较找回密码在存在/不存在账号时的响应时间。
- **[盲区，#361]** E2E 有 62 个 spec，但没有截图基线。
- **[盲区]** 本次未运行 Playwright E2E。CI 中的分片配置见 `ci.yml`（e2e 作业 4 分片）。
- **[正面]** `scripts/test-all.ts`、`scripts/ci-policy.test.ts`、`scripts/lint-policy.test.ts` 等对测试本身与门禁做了元测试（例如「每个测试文件由某个脚本运行」，`scripts/test.ts` 输出可见）。
- **[正面]** 刷新、认证与并发相关测试较多（`packages/web-http/test/refresh-*.test.ts`、`apps/api/src/persistence/identity.integration.test.ts`），本次通过 `pnpm test` 间接验证。

### 6.7 CI/CD

`.github/workflows/ci.yml` 与 `codeql.yml`。

**正面：**

- `required-checks` 聚合作业使用 `if: always()` 并逐一检查 8 个必需作业结果（`ci.yml:608-640`），避免「跳过即通过」。
- 顶层 `permissions: contents: read`；并发组按 PR 取消旧运行（`ci.yml:11-14`）。
- Node 与 pnpm 版本固定（24 / 10.20.0），`pnpm install --frozen-lockfile`。
- 覆盖面广：`verify`（audit/test/lint/format/typecheck/knip/build/路由/发布可见性）、Postgres 集成、两种持久化的本地链路、E2E 四分片、容器镜像（非 root、健康检查）、性能基线。
- Dependabot 按周分组更新（`.github/dependabot.yml`）；CodeQL 每周运行。

**问题：**

- **[Bug/CI 阻断，#442]** `verify` 中的 `pnpm audit --audit-level high`（`ci.yml:34`）当前失败，所有 PR 与 main 推送都会被阻断（第 8.1 节）。
- **[风险，#445]** 第三方 Action 只按主版本标签固定（31 处 `uses:`，全部为标签）。
- **[风险，#445]** `pnpm test` 的第一步 `fonts:prepare` 在缺少本地缓存时从 `raw.githubusercontent.com` 下载字体源（有 commit 与 blob 校验，`scripts/fonts/source-download.ts:146`）。在证书链被替换的环境中会以 `fetch failed` 失败（第 8.2 节）。
- **[未知]** 两个失败运行：Dependabot 运行 `46376239815` 与 dynamic 运行 `46375463686`（均为 2026-11-30 前后的失败）。`gh run view --log-failed` 无法读取其日志。**原因未知，未做推断。**
- `knip` 完整报告（`knip:report`）本地为非门禁命令（`package.json` 中仅报告）。

## 7. 重点业务专项：登录与会话管理

### 7.1 调用链（逐层）

```
浏览器 /sign-in  (packages/web-ui/src/components/auth/sign-in-form.tsx)
  └─ POST /api/auth/login   (apps/web-rr/app/routes/api.auth.ts)
       └─ handleAuthRequest  (packages/web-http/src/auth.ts:72)
            ├─ isSameOriginMutation(Origin, Host)           policy.ts:79
            ├─ readLimitedJson(4 KiB)                        auth.ts:114
            └─ callAuthApi → upstreamTransportFor(...).request(kind:"auth", deadline)
                 └─ API POST /api/v1/auth/login
                      └─ createIdentityService.login         apps/api/src/application/identity.ts:302
                           ├─ requireOnly / normalizeEmail / passwordInput
                           ├─ limitPasswordRequest("login", email, ip)   ← 先扣费（#440）
                           ├─ store.findIdentityAccount
                           ├─ verifyPassword（scrypt；未知账号用假哈希）  passwords.ts
                           ├─ prepareSession → tokens(...)
                           └─ store.createIdentitySession(session, {email, passwordHash})
                                 ← 适配器按已验证的凭据重新校验（identity.ts:321）
       ← 响应：body 只含 accessExpiresAt；tokenCookieHeaders 写 nw_access / nw_refresh / nw_session（cookies.ts:87）
```

**受保护读写（authoring/inbox/account 等）：**

```
浏览器 → /api/authoring/*  → forwardAuthoringRequest   (packages/web-http/src/forward.ts:139)
  ├─ 可选 guardedCall：先 GET /api/v1/me，比对 expectedActorId → 不符则 409 ACCOUNT_CHANGED（:200-201）
  ├─ 第一次调用（Bearer = nw_access）
  ├─ 若 401 且存在 nw_refresh：resolveSessionRefresh(refreshToken)   session-refresh.ts:50
  │     ├─ 键 = SHA-256(["no-wave/refresh/v2", apiUrl, refreshToken])  refresh-coordinator.ts:39
  │     ├─ InMemoryRefreshCoordinator.resolve：同键并发共享一个 Promise；已完成结果复用 5 s（瞬时失败 250 ms）
  │     └─ rotate → POST /api/v1/auth/refresh → API rotateIdentityRefresh（一次性；重放撤销整族）
  ├─ 成功：用新 access 重试一次（不循环）
  └─ 写回 Set-Cookie：若 rotated 存在则写三枚新 Cookie，无论响应是资源结果还是错误（forward.ts:277-281）
```

**登出与重置：** `logout` 在无 `nw_refresh` 时直接返回成功并清 Cookie（`auth.ts:119-121`）；上游失败时仍清 Cookie（`auth.ts:139`、`:150`）。重置密码成功时清 Cookie（`auth.ts:200`），因为 API 已撤销全部会话。

### 7.2 逐层检查结论

| 检查点 | 结论 | 证据 |
| --- | --- | --- |
| 同源 / CSRF | ✅ 缺 `Origin` 直接拒绝 | `policy.ts:85` |
| 请求体上限 | ✅ 登录与注册 4 KiB | `auth.ts:47` |
| token 不进入浏览器 JSON | ✅ 只返回 `tokenType` 与 `accessExpiresAt` | `auth.ts:162` |
| Cookie 属性 | ✅ HttpOnly（nw_session 例外，设计如此）、Path 收窄、SameSite=Lax | `cookies.ts:27-70` |
| 并发刷新只消耗一次 | ✅ 单飞协调，有测试覆盖 | `refresh-coordinator.ts`；`packages/web-http/test/refresh-concurrency.test.ts`（通过 `pnpm test`） |
| 刷新成功后写回新 Cookie（即使随后失败） | ✅ | `forward.ts:277` |
| 刷新被明确拒绝时清 Cookie（自动路径） | ✅ 与 ADR 0025 表格一致 | `forward.ts:242-246` |
| 显式 `/api/auth/refresh` 失败时不清 Cookie | ✅ 与 ADR 0025「显式刷新」列一致（设计如此，非缺陷） | `session-refresh.ts` 与 `auth.ts:125-131` |
| 上游超时/网络错误不清 Cookie | ✅ | `session-refresh.ts:53-64`、`:84-88` |
| 账号切换 | ✅ 可选 `expectedActorId` 在写入前比对 `/me`（`forward.ts:200-201`），并在刷新后重新比对（ADR 0025 第 2 节） | |
| 登录枚举 | ✅ 错误信息一致，假 KDF | `identity.ts:310-311`、`passwords.ts` |
| 找回枚举 | ❌ 响应体一致，但耗时不一致（#443，已实测） | `identity.ts:244、:367` |
| 注册枚举 | ⚠️ `409` 明示邮箱已占用，已在 `api-authentication.md:28` 记录为已知取舍 | |
| 暴力破解 | ⚠️ 邮箱桶先扣后验、无解锁（#440）；IP 桶存在 | `identity.ts:308` |
| 多实例刷新 | ⚠️ 默认内存协调器；ADR 0025 规定 `WEB_INSTANCE_COUNT>1` 时拒绝启动，`postgres` 协调器需显式配置。**本次未运行多实例验证。** | ADR 0025 第 3 节 |
| 过期/重放 | ✅ 重放 → 撤销整族（API 侧，`identity.integration.test.ts` 描述） | |

### 7.3 发现的边界问题

1. **[Bug 候选，已证实]** 找回密码的耗时侧信道（#443）。服务层实测：存在账号 **301.1 ms**，不存在账号 **0.0 ms**（脚本见第 10 节；300 ms 模拟 SMTP，各 9 次取中位数）。
2. **[风险，已证实]** 定向锁定登录/找回（#440）。
3. **[低，待验证]** `isSecureRequest` 信任 `x-forwarded-proto`（见 6.2）。
4. **[已确认的设计，不是缺陷]** 显式 `refresh` 失败不清 Cookie（ADR 0025 表格）。这一点在审查初期被怀疑为缺陷，经对照 ADR 与代码后确认。
5. **[未追踪]** 内存协调器在 5 秒窗口内把**成功的 TokenSet（含新明文 token）**保留在进程内存中（`refresh-coordinator.ts` 的 `settled` Map）。ADR 0025 说明这是有意的、仅内存、短期。风险较低，但属于明文驻留，记录在此供安全评审参考。

### 7.4 找回密码时序问题的实测

```ts
// 探针（仓库外，/tmp/probe/timing.ts，未提交）：
// 使用 identity.ts 的 createIdentityService，内存 store，300 ms 模拟邮件发送器，MAIL_ENABLED=true
// 对每种情况运行 9 次 requestPasswordReset，取中位数
```

结果：账号存在 **301.1 ms**，账号不存在 **0.0 ms**。此数值来自服务层，不含 HTTP 与 BFF 开销；真实 SMTP 延迟通常更大，因此线上差异只会更明显，但**尚未在真实部署上验证**。

## 8. 验证执行记录

### 8.1 门禁结果（基线 `b77295f`，Node 24.15.0，pnpm 10.20.0）

两轮执行。**第一轮**：除 `audit`、`lint`、`format:check`、`openapi:check`、`contract:check`、`slices:check` 外，其余因字体预取的 TLS 证书问题失败（见 8.2）。**第二轮**：设置 `NODE_OPTIONS=--use-system-ca` 后重跑失败项，全部通过。

| 命令 | 退出码 | 耗时 | 备注 |
| --- | ---: | ---: | --- |
| `pnpm install --frozen-lockfile` | 0 | 5.5 s | |
| `pnpm audit --audit-level high` | **1** | 1 s | 1 critical：GHSA-ghv9-86vm-4v8m（cross-spawn，#442） |
| `pnpm lint` | 0 | 76 s | 含 css-vars、stylelint、inline-styles（≤15）、inline-copy（2500 ≤ 2501）、lint:typescript |
| `pnpm format:check` | 0 | 4 s | |
| `pnpm openapi:check` | 0 | <1 s | |
| `pnpm contract:check` | 0 | 4 s | |
| `pnpm slices:check` | 0 | <1 s | |
| `pnpm typecheck` | 1 → **0** | 7 s → 15 s | 第一轮：`react-router typegen` 加载 `vite.config.ts` 时字体预取 TLS 失败；第二轮通过 |
| `pnpm fonts:prepare && pnpm fonts:check` | 1 → **0** | 1 s → 4 s（prepare 约 193 s） | 第二轮 prepare 实际下载并校验字体 |
| `pnpm knip:deps` | 2 → **0** | 6 s → 22 s | 第一轮因 vite 配置加载失败 |
| `pnpm test` | 1 → **0** | 2 s → 396 s | 第二轮：3,688 个用例，3,217 通过，0 失败，471 跳过（PostgreSQL 无 `TEST_DATABASE_URL`） |
| `pnpm build` | 1 → **0** | 1 s → 14 s | |
| `pnpm test:routes` | 1 → **0** | 2 s → 3 s | 第一轮失败原因是 `apps/web-rr/build/server/index.js` 不存在（前置 `build` 未成功产出），**不是 TLS 问题**；第二轮构建成功后通过 |
| `pnpm --silent verify:publish --json` | 1 → **0** | 2 s → 14 s | 自建栈，发布后匿名读取文章与归档页面，JSON 报告全部 `pass` |
| `pnpm --silent knip:report` | 0 | 24 s | 仅报告，不门禁 |
| `pnpm perf:baseline:quick` | 0 | 17 s | 所有路径在阈值内（见 6.5） |

### 8.2 环境问题与其修正（非仓库缺陷）

- 初始 `pnpm` 不在 PATH；`corepack enable` 后 `pnpm -v` 为 10.20.0，但 corepack 默认使用系统 Node 22。改用从 npm 安装的 Node 24.15.0（`/tmp/node24`）后，`pnpm install --frozen-lockfile` 成功。
- 第一轮中 `test:routes` 的失败是构建产物缺失（连锁于构建失败），与证书无关；`verify:publish` 与 `typecheck` 的第一轮失败日志中出现 TLS 字样（`verify-publish.log` 共 10 处匹配）。
- 字体预取（`scripts/fonts/generate.ts --prepare`）访问 `api.github.com` 与 `raw.githubusercontent.com` 时，Node 报告 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。这是沙箱出口的证书链问题；设置 `NODE_OPTIONS=--use-system-ca` 后成功。该问题已记录在 #445 中，作为受限网络下的可运维性问题。

### 8.3 未执行的门禁

| 门禁 | 状态 | 原因 |
| --- | --- | --- |
| `pnpm test:e2e`（Playwright，62 个 spec，4 分片） | **未执行** | 本次未运行；浏览器是否已安装未检查（unknown） |
| `pnpm --filter @no-wave/api test:integration`（PostgreSQL） | **未执行** | 本次未设置 `TEST_DATABASE_URL`，未启动 PostgreSQL |
| `local-dev-chain`（`pnpm dev --check --exit`） | **未执行** | 需要启动长驻进程；`verify:publish` 已覆盖同类链路 |
| `container-smoke` / 镜像构建 | **未执行** | 本次未执行（Docker 可用性未检查，unknown） |
| `pnpm stack:check` | **未执行** | 与 `verify:publish` 重叠，未单独运行 |
| 远程 CI 运行（`gh run list`） | **已查询** | 最近一次 main 绿灯为 2026-11-30（run `46483309311`）；本次未触发新的 CI 运行 |

### 8.4 远程 CI 状态

- 最近两次 **main** 的运行（`gh run list`，run `46483309311` 与 `46483309035`）均为成功。
- 当前 **main 上的同一门禁**（`pnpm audit --audit-level high`）已失败（本地复现，8.1 节）。因此**截至本报告，main 的 CI 应视为失败**，直到 #442 修复。
- 本次未检查 PR 上的最新运行，也未对既有 PR 做任何操作。

## 9. 现有开放 Issue 清理建议

审查开始时 `gh issue list --state open` 记录为 19 个（会话早期读数）；撰写本节时复核为 **17 个**（含本次新建的 4 个，#442–#445），即既有开放 Issue 为 **13 个**（其间有 2 个已被他人关闭，具体编号未记录，unknown）。**本节只提出建议，不关闭任何 Issue。**

| # | 标题（节选） | 结论 | 证据与理由 |
| --- | --- | --- | --- |
| [#441](https://github.com/BrainEno/no-wave/issues/441) | setup:local 不生成 BFF_CLIENT_ADDRESS_SECRET | **仍存在，保留** | `scripts/setup-local.ts:70` 与 `:135` 只生成 JWT 密钥；`grep BFF_CLIENT` 无命中。P3 合理 |
| [#440](https://github.com/BrainEno/no-wave/issues/440) | 身份限流邮箱桶先扣后验，可定向锁死 | **仍存在，保留** | `identity.ts:308`、`:359` 位置未变。建议先执行方案 1（文档化） |
| [#439](https://github.com/BrainEno/no-wave/issues/439) | DELETE 返回裸布尔，违反 DeletionReceipt | **仍存在，保留** | `routes/conversations.ts:130`、`taxonomies.ts:68` 仍为 `{ data: deleted }`；测试 `server-messaging.test.ts:73`、`server-engagement.test.ts:416` 仍固化错误形状。建议评估是否升至 P2（存在性探测） |
| [#438](https://github.com/BrainEno/no-wave/issues/438) | 目录与搜索 GET 不受准入/限流保护 | **仍存在，保留（P2）** | `handler.ts:30-31` 的集合列表不含 users/authors/tags/categories；`identity.ts`/`routes/identity.ts:330-350` 未限流 |
| [#418](https://github.com/BrainEno/no-wave/issues/418) | 未保存草稿跨刷新/导航的恢复契约 | **仍存在，保留（P2）** | `docs/roadmap/phase-gates.md:63` 仍未勾选；编辑器只提供页内恢复（与 issue 描述一致） |
| [#417](https://github.com/BrainEno/no-wave/issues/417) | 决定并验收公共 Web 的繁体中文范围 | **部分完成，建议收窄后保留** | 决策已记录：`docs/development/locale-scope.md`（Status: active）选择 B（暂不支持）。但该文档「尚未覆盖」一节仍记录：`PUT /api/v1/articles/{id}` 可为既有作品新增 `zh-TW` 版本（`apps/api/src/transport/rest/bodies.ts:76` 接受 `zh-TW`），以及既有繁体作品的处置未决定。建议：把标题收窄为这两个缺口，或拆分后关闭原 Issue |
| [#416](https://github.com/BrainEno/no-wave/issues/416) | 建立唯一可执行的 UI token 与实现说明 | **部分完成，建议收窄后保留** | 已完成：`IMPLEMENTATION_NOTES.md` 已归档（`packages/web-ui/docs/IMPLEMENTATION_NOTES.md:3`）；token 校验存在（`packages/web-ui/src/lib/design-tokens.test.ts`）。未完成：规范「不用阴影」与 23 处 `box-shadow` 的偏差；组件状态与按钮原语缺口（6.4） |
| [#415](https://github.com/BrainEno/no-wave/issues/415) | 关闭 ADR 0026 发布门禁并交付举报/申诉链路 | **仍存在，保留（P1）** | ADR 0026 状态为 `Accepted — design accepted …; nothing implemented`，`Implementation: Not started`。公开运营的硬门禁 |
| [#361](https://github.com/BrainEno/no-wave/issues/361) | 引入视觉回归测试与组件清单 | **仍存在，保留（P3）** | `e2e/` 中 `toHaveScreenshot` 0 处。注意：issue 正文称 E2E 为 38 个 spec，当前为 **62**，正文数字已过时 |
| [#355](https://github.com/BrainEno/no-wave/issues/355) | 三个名字（bot-thk / no-wave / 无浪潮） | **基本完成，建议关闭** | `README.md:1` 为 `no-wave`；包名为 `@no-wave/*`（`apps/api/package.json:2`、`packages/web-ui/package.json:2`）；`compose.yaml:19` 容器名 `no-wave-postgres`，`:25` 数据库名 `no_wave_dev`；`docs/development/names.md` 说明三者关系。残留的 HMAC 域分隔符是有意保留（`names.md:22`）。建议关闭时说明该残留的处理 |
| [#351](https://github.com/BrainEno/no-wave/issues/351) | 状态/错误类名漂移、按钮无类名、省略号不一致 | **部分完成，建议收窄后保留** | 已完成：admin 中的 `nw-auth-*` 已清理（issue 中 `featured-shelf-panel.tsx` 证据已过时）；通知类改用中性类名（PR #410）。未完成：`components/auth/*.tsx` 仍有 18 处 `nw-auth-error`/`nw-auth-status`；无统一 `Notice` 组件；原始 `<button>` 仍为 400 处 |
| [#331](https://github.com/BrainEno/no-wave/issues/331) | Phase 6 托管资格验证、告警演练、Notion 持久化 worker | **部分过时，建议收窄后保留** | `phase-gates.md` 仍有 25 项未勾选（`grep '\[ \]'`），托管资格与告警演练仍未完成。但 issue 声称「Notion 导入后台作业仅有状态机而无队列与 worker」已**不准确**：仓库有 `notion_import_jobs` 持久化表、租约与配额（`notion-durable-jobs.ts:9-18`）、drain 与 `jobs:notion` 命令（`apps/api/package.json:16`）。应更新正文 |
| [#284](https://github.com/BrainEno/no-wave/issues/284) | UI polish backlog（阅读、写作台、错误页、首页） | **部分完成，建议收窄后保留** | 已完成：邮件关闭时隐藏「发送验证邮件」（`authoring-workspace.tsx:500`，条件 `!mailEnabled`）；错误页标题位置（PR #425）。未验证：1440×900 首屏、文章页摘要重复、其余条目采纳结论（issue 要求逐条给出结论，尚未看到） |

**建议关闭：** #355。
**建议收窄后保留：** #417、#416、#351、#331、#284。
**仍存在、必须保留：** #441、#440、#439、#438、#418、#415、#361。

**新增 Issue（本次创建）：**

| # | 标题 | 优先级 | 类型 |
| --- | --- | --- | --- |
| [#442](https://github.com/BrainEno/no-wave/issues/442) | `pnpm audit` 门禁因 cross-spawn critical 公告阻断 verify 与全部合并 | P1 | bug |
| [#443](https://github.com/BrainEno/no-wave/issues/443) | 忘记密码响应耗时泄露账号是否存在，与 ADR 0014 承诺不一致 | P2 | bug |
| [#444](https://github.com/BrainEno/no-wave/issues/444) | 根布局让每个页面加载 GSAP ScrollSmoother/ScrollTrigger（root 块 ≈ 32 kB gzip） | P3 | enhancement |
| [#445](https://github.com/BrainEno/no-wave/issues/445) | Actions 仅按标签固定，且 `pnpm test` 依赖外网字体下载与系统 CA | P3 | enhancement |

**不建 Issue，改为现有 Issue 的评论建议（避免重复）：**

- #417：补充「PUT 仍接受 zh-TW 并可新增繁体版本」的静态证据（见上表）。
- #351/#416：补充原始 `<button>` 计数与 `box-shadow` 计数。
- #331：更新 Notion worker 的事实。

## 10. 问题索引（本次新增）

### #442 — [P1] `pnpm audit` 门禁阻断（bug）
- 证据：`ci.yml:34`；`pnpm-lock.yaml:1939`（`cross-spawn@7.0.6`）、`:4989`（eslint 依赖）；公告 `GHSA-ghv9-86vm-4v8m` / `CVE-2026-137199`，发布于 2026-12-01（`gh api /advisories/...`）。
- 根因：**已证实**为外部公告晚于最后绿灯；修复版本 7.1.0。
- 验收：本地与 CI 的 `pnpm audit --audit-level high` 退出 0，`required-checks` 绿。

### #443 — [P2] 找回密码耗时侧信道（bug）
- 证据：`identity.ts:244、:360-367`；ADR 0014:32-35；探针实测 301.1 ms vs 0.0 ms。
- 验收：慢速假 SMTP 下两类账号的中位耗时差 < 50 ms（HTTP 层测试）；ADR 与 `api-authentication.md` 同步。

### #444 — [P3] 根布局加载动效库（enhancement）
- 证据：`root.tsx:26、:108`、`site-chrome.tsx:20-22、:143`；构建产物 root 块 86,123 B、entry 219,295 B。
- 验收：非首页初始 JS 不含 ScrollSmoother；增加体积预算；附改动前后数据。

### #445 — [P3] Actions 固定与字体外网依赖（enhancement）
- 证据：31 处 `uses:` 为标签；`scripts/fonts/source-download.ts:146`；沙箱 TLS 失败与 `--use-system-ca` 修正。
- 验收：Action 全部固定为 commit SHA；受限网络说明写入文档；TLS 失败给出可操作提示。

## 11. 推荐开发顺序与依赖关系

1. **#442（P1，立即）**：解除全部 PR 阻断。它是所有其他合并的前置条件，改动小（锁文件/依赖覆盖或升级 eslint）。
2. **#441（P3，快速收益）**：`setup-local` 生成 BFF 地址密钥，与 #442 无依赖，可并行。
3. **#439（P3，契约）**：修正 DELETE 响应形状并同时更新两条测试断言；同时补充「响应体形状」契约检查，否则问题会复现。
4. **#438（P2，可用性）**：为 `users/authors/tags/categories` 增加准入与限流；依赖准入设计，与 #440 的限流策略讨论一并考虑。
5. **#443（P2，隐私）**：依赖现有 outbox 与 worker；先写测试（HTTP 层计时）再改投递路径。完成后同步 ADR 0014。
6. **#440（P3）**：先做文档化（方案 1），再决定是否软化邮箱桶。
7. **#415（P1，公开化前置）**：先由 owner 关闭或正式豁免 ADR 0026 的 gate，再实现。**依赖产品与法务决策，不宜由工程独立推进。**
8. **UI 系列（#351 → #416 → #361 → #444）**：先定义 `Button` 与 `Notice` 原语并迁移，再以截图基线锁定视觉，然后处理动效加载（#444）。截图基线应在原语稳定后建立，否则会反复更新。
9. **#418（P2）**：需要明确「本地恢复」与「服务器草稿」的产品边界，依赖产品决策。
10. **#417、#355、#331、#284**：收窄或关闭的文档与路线图工作，可在任何时间处理。

**关键依赖：** #442 阻断一切；#443 依赖 outbox 设计；#415 依赖 ADR gate 决策；UI 截图基线依赖原语稳定。

## 12. 验证边界与未解决问题

**未验证事项（明确列出）：**

- 未运行 Playwright E2E、PostgreSQL 集成测试、容器镜像与 `local-dev-chain`（见 8.3）。相关结论只依据静态阅读与 CI 配置。
- 未在真实浏览器中测量 LCP/TBT/CLS；性能结论基于构建产物大小与服务层基线。
- #443 的耗时差仅在服务层测得；未在真实 SMTP 与网络条件下测量。
- 多实例刷新协调（`WEB_REFRESH_COORDINATOR=postgres`）未运行。
- 账号密码修改与邮箱变更流程（`account.ts`、`identity.ts` 第 430 行附近）只做了部分追踪，未完整审阅。
- 未审阅 `apps/api` 所有 SQL 语句的参数化情况；未做渗透测试或模糊测试。
- Dependabot 运行 `46376239815` 与 dynamic 运行 `46375463686` 的失败原因未知（日志不可读）。
- `isSecureRequest` 的 `x-forwarded-proto` 信任模型（6.2）标记为待验证。
- 未核对 PR 上的最新 CI 运行；只核对了 main 的历史运行与本地复现。
- 本报告中的若干行数统计（测试/生产拆分等）为启发式分类，仅供量级参考。

**本次未解决的问题**（不在本报告的修复范围）：#438–#445 全部保持开放；#415 需要 owner 决策。

## 13. 工作记录（可审计摘要）

**实际使用的工具与接口**

- `bash`：git（`status`、`log`、`ls-files`、`show`）、`pnpm`（install、门禁脚本）、`node`（探针与依赖图脚本，均在 `/tmp` 下，未提交）、`gh`（`issue list/view/create`、`pr list`、`run list/view`、`api /advisories/...`）、`grep`/`awk`/`sed`/`wc`。
- `read_file`、`write_file`（本报告与 `docs/README.md` 的索引行）。
- `fetch_page`、`web_search`：未使用。
- 连接器（Google Drive、Notion）已在会话中开启，**本次未调用**。

**阅读的核心文件与调用链**

- 身份与会话：`packages/web-http/src/{auth,forward,session-refresh,refresh-coordinator,cookies,policy}.ts`；`apps/api/src/application/identity.ts`（登录、刷新、找回段落）、`apps/api/src/security/passwords.ts`；`apps/web-rr/app/routes/api.auth.ts`；`docs/architecture/decisions/0014-*.md`、`0025-*.md`。
- 架构与 UI：`AGENTS.md`、`README.md`、`apps/web-rr/app/root.tsx`、`packages/web-ui/src/components/chrome/site-chrome.tsx`、`hero-canvas.tsx`、`packages/web-ui/src/styles/globals.css`（抽样）、`packages/web-ui/docs/UI_DESIGN_SYSTEM.md`。
- API：`apps/api/src/transport/rest/handler.ts`、`routes/identity.ts`、`routes/conversations.ts`、`routes/taxonomies.ts`、`bodies.ts`、`openapi/`。
- 持久化与作业：`apps/api/src/persistence/migrations/`（列表）、`application/notion-durable-jobs.ts`、`notion-import-job.ts`。
- CI：`.github/workflows/ci.yml`（全文）、`codeql.yml`、`.github/dependabot.yml`。
- 文档治理：`docs/README.md`、`scripts/doc-evidence.test.ts`、`docs/development/locale-scope.md`、`docs/development/names.md`、`docs/roadmap/phase-gates.md`。

**关键判断及其验证方式**

1. **CI 当前因外部公告失败**：`pnpm audit` 退出码 1 + `gh api /advisories` 的发布时间 2026-12-01 + 最近绿灯 2026-11-30。已验证。
2. **找回密码存在耗时侧信道**：代码路径（`await deliver`）+ 服务层探针 301.1 ms vs 0.0 ms。已实测（服务层）。
3. **登录与刷新链路的并发与 Cookie 写回设计成立**：逐行阅读 `forward.ts` 的所有 reply 分支（277–281 行统一写回 `rotated`），并对照 ADR 0025 的表格；`pnpm test` 中的 refresh 系列测试通过（未逐一审阅断言）。
4. **#417、#355、#284 部分完成**：分别对照 `locale-scope.md`、`README.md`/`compose.yaml`、`authoring-workspace.tsx` 的当前代码得出。
5. **#331 中 Notion worker 的描述已过时**：`notion-durable-jobs.ts` 与 `notion_import_jobs` 表存在。

**遇到的限制、失败与修正**

- **初始误判 1**：字体预取失败被当作代码缺陷（typecheck、test、build 等全部失败）。查看日志后确认是 TLS 证书链问题，改用 `--use-system-ca` 重跑后全部通过。
- **初始误判 2**：`hero-canvas.tsx` 中两段相似渲染循环看似重复。核对后确认是 WebGL 与 Canvas2D 的有意降级路径。
- **初始误判 3**：怀疑显式刷新失败时不清 Cookie 是缺陷。对照 ADR 0025 表格后确认是设计。
- **Issue 证据过时**：#351 引用的 `featured-shelf-panel.tsx` 已无 `nw-auth-*`；#284 的「邮件关闭仍显示按钮」已修复；#361 的 spec 数量已变化（38→62）；#331 的 Notion 描述已不准确。均已在第 9 节更正。
- **Issue 证据与代码一致**：#439、#440、#441、#438 的行号与内容经核对仍成立，仅有少量行号偏移。
- **命令限制**：`gh run view --log-failed` 无法读取失败运行的日志。
- **写作时的错误**：`box-shadow` 计数以 `grep` 结果 23 为准（Issue #416 写的是 21）。

**最重要的三个技术判断及证据**

1. **main 的 CI 门禁现已失败，阻断所有合并**（#442）。证据：本地 `pnpm audit` 退出码 1；`gh api /advisories/GHSA-ghv9-86vm-4v8m` 的 `published_at`；`ci.yml:34` 与 `required-checks` 的依赖关系。
2. **找回密码违背了自己的非枚举承诺**（#443）。证据：`identity.ts:360-367` 与 `:244` 的代码路径；ADR 0014:32-35 的承诺；服务层计时 301.1 ms vs 0.0 ms。
3. **登录与刷新的 BFF 设计总体可靠**。证据：`forward.ts:277-281`（所有分支写回轮换后的 Cookie）、`session-refresh.ts` 与 `refresh-coordinator.ts`（单飞与复用窗口）、ADR 0025 表格与代码一致；这些路径都在通过的 `pnpm test` 覆盖范围内。

**运行环境信息**

- 模型提供商与模型 ID：不在本报告披露范围内。
- Agent 框架与版本：Arena Agent Mode；版本**未知**。
- 可用工具：bash、文件读写编辑、网页抓取与搜索、图片工具、语音工具、`ask_user`，以及 Google Drive 与 Notion 连接器（已开启，本次未用）。
- 权限：沙箱内终端与文件系统读写 ✅；GitHub 通过 `gh` 读取与创建 Issue ✅（创建了 #442–#445）；未合并 PR、未关闭 Issue、未推送代码变更。网络白名单仅限 GitHub、npm、PyPI。
- 本次提交：仅本报告与 `docs/README.md` 的索引行。

## 14. 结论

no-wave 的工程纪律在同类项目中属于较高水平：分层清楚、门禁密集、决策可追溯、身份与刷新链路经过认真设计。当前最紧迫的问题并不在代码内部，而是 **CI 被一个新发布的开发期依赖公告阻断**（#442），这使所有 PR 无法合并。其次是**找回密码的耗时侧信道**（#443），它违背了 ADR 的明确承诺，且可被实际测得。UI 层的主要风险是**缺少统一的组件原语**，导致样式与规范漂移（#351、#416）。性能方面，除首屏动效库的全站加载（#444）外，目录查询的无保护路径（#438）更需要优先处理。

**推荐的第一步：** 修复 #442，然后按第 11 节的顺序推进。

## 15. 附录：Modern Web Guidance 对照与后续状态（2026-12-03 续）

### 15.1 状态更新

- **#442（`pnpm audit` 门禁被 cross-spawn 公告阻断）已由 PR #447 修复并合入 main**（`75b7ca9`）。本报告第 8 节记录的「main 应视为失败」是审查时刻的状态，不再适用。
- **`Error.cause` 保留（`scripts/test-all.ts`）已由 #447 合入 main**，并带有 `scripts/test-all.test.ts` 的覆盖。
- 本附录之外的正文未随后续改动修订；以 main 的当前代码与 CI 为准。

### 15.2 依据与执行

参考 `GoogleChrome/modern-web-guidance`（v1.0.3）。其 `skills/modern-web-guidance` 通过 `legacy-scan` 检查确定性的过时写法（52 条规则，覆盖约 20% 的指南语料）。

| 步骤 | 结果 |
| --- | --- |
| `npx modern-web-guidance@latest legacy-scan . --json` | exit 0；53 条发现（扫描 732 个文件，跳过 586 个文档与测试文件） |
| 逐条复核 | 见 15.3 |

### 15.3 逐条复核与处置

`legacy-scan` 是启发式扫描，结果需要按 keep/drop 规则逐条核对。下表记录每一类发现的结论。

| 发现 | 复核结论 | 处置 |
| --- | --- | --- |
| `dark-mode`：`globals.css` 缺少 `color-scheme` | 属实 | 已由 #447 合入（`globals.css` 的 `color-scheme` 分支） |
| `dark-mode-toggle`：阅读页切换主题只写 `data-theme` | 部分属实。站点没有 `<meta name="color-scheme">`，新增它是功能变更 | 未改（有意保留） |
| `js/abort-signal-timeout`：`notion-image-fetch.ts`、`notion-source.ts` | 属实，纯超时 | 已由 #447 合入 |
| `js/abort-signal-timeout`：`monitor-scrape.ts` | 不适用：同时合并父信号并做取消判断 | 未改 |
| `js/error-cause`：`scripts/test-all.ts` | 属实 | 已由 #447 合入 |
| `js/copying-array-methods`（`[...x].sort()` 等） | 对数组行为等价，但没有减少 bug 或复杂度；需要 ES2023+ lib；`web-rr` 测试会编译 `apps/api` 源码，而 `web-rr` 为 ES2022，曾因此导致类型检查失败 | **撤回**。对 `Set`/`Map`/`NodeList` 不适用，其余为风格层面改动 |
| `js/promise-with-resolvers`（`notification-worker.ts`、`api-readiness.ts`） | 生命周期与 resolve 时序不变；收益仅是去掉 `let x!` 的赋值写法；需要 ES2024 lib，且 `web-rr` 仍会编译 `api-readiness.ts`，只能部分采用 | **撤回**。未发现因旧写法引发的缺陷 |
| `js/promise-with-resolvers`（`notion-job-poll.ts`、`http-collection-admission.ts`） | 惰性共享字段，改动范围较大 | 未改 |
| `js/text-decoder`（2 处） | 误报：`TextDecoder` 已在使用；第二处是 Latin1 二进制签名比较，drop 条件命中 | 未改 |

**撤回改动的理由。** 对于 `toSorted` 与 `Promise.withResolvers`，本次没有找到能证明收益的具体场景。它们引入的成本是真实的：提升 `apps/api` 的 lib 到 ES2024，并让 `apps/api` 的源码进入与浏览器侧（`web-rr`、`web-ui`、`web-http`）共享的类型检查边界。按照「没有明确收益则撤回」的原则，相应代码已全部还原，未保留。

### 15.4 未覆盖与未验证

- `legacy-scan` 只覆盖约 20% 的指南语料。视觉与交互类指南（scroll-driven、view transitions 的实际使用）未系统检查。
- `<img>` 的 `loading` 策略：10 个 `<img>` 中 3 个未设置 `loading`，其中首页 hero 为有意的 `fetchPriority="high"`，其余两处是否首屏需要布局数据才能判断，未做结论。
- `web-ui` 与 `web-http` 的浏览器兼容策略（是否允许 ES2023+ API）是产品或工程决定，本报告不做判断。
