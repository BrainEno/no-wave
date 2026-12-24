# no-wave —— 新产品实现

> **语言 / Language:** **简体中文** · [English](./README.md)
>
> 需要完整的开发、运维手册或架构决策记录？请直接查看[文档索引](docs/README.md)。

本仓库是 **no-wave**（面向读者的品牌名：**无浪潮 / No Wave**）的独立全栈实现，致力于提供中文优先的华语文学与数字艺术阅读与发表空间。名称边界见[名称与关系](docs/development/names.md)。

## 架构概览

- **Monorepo**：pnpm 10 工作区（同时通过 `bun.lock` 支持 Bun 1.4.5+ 安装与运行）。
- **Web（`apps/web-rr`）**：React Router 7 Framework Mode SSR 与客户端交互写作台，复用框架无关组件包 `packages/web-ui` 与 HTTP 契约包 `packages/web-http`。
- **API（`apps/api`）**：模块化 REST 单体（`/api/v1`，见[OpenAPI 契约](docs/api/openapi.md)），本地默认使用 SQLite，生产支持 PostgreSQL 适配器。
- **Worker（`apps/api/src/persistence/notification-drain.ts`）**：独立运行的持久化 Outbox 与通知处理进程（[Worker 运维契约](docs/operations/notification-worker.md)）。

## 快速开始（本地 SQLite）

日常开发**无需 Docker**，也**不会消耗 Neon 额度**。需 **Node.js 24.x–25.x**（推荐 24.15.0+ 或 25.x）与 **pnpm 10**（亦支持 **Bun 1.4.5+**，详见下方[使用 Bun.js 启动](#使用-bunjs-启动)）。

```sh
node scripts/preflight.cjs         # 安装前检查 Node 24.x–25.x 环境
corepack enable                    # 只需一次；若 pnpm 不在 PATH 中
pnpm install --frozen-lockfile
pnpm setup:local                   # 生成 .env.local（SQLite + 随机 JWT secret）
pnpm db:migrate                    # 初始化 apps/api/data/no-wave.sqlite
pnpm dev                           # API :4000 + worker 探针 :4001 + Web :3000
```

在第二个终端验证整条链路或文章发布可见性：

```sh
pnpm check:local
pnpm verify:publish
```

## 使用 Bun.js 启动

本仓库与 Node.js + pnpm 并列支持 **Bun 1.4.5+** 作为一等运行时与包管理器（仓库已提交 `bun.lock` 并在 CI 中持续校验）。

```sh
pnpm install:bun                   # 使用 bun.lock 锁定安装依赖（--frozen-lockfile）
pnpm setup:local                   # 生成 .env.local（SQLite + 随机 JWT secret）
pnpm db:migrate                    # 初始化 apps/api/data/no-wave.sqlite
pnpm dev --runtime bun             # 使用 Bun 启动 API 与通知 Worker（连同 Web）
```

使用 Bun 运行完整单命令可移植栈（包含 Web 构建、数据库迁移、API、Web、Worker 与 Outbox Drain）：

```sh
pnpm stack:start:bun               # 启动并保持整条 Bun 链路运行
pnpm stack:check:bun               # 启动、执行链路冒烟验收并自动清理退出
```

Bun 测试与锁文件校验命令：

```sh
pnpm test:bun                      # 快速运行 Bun 测试组（web-http）
pnpm test:bun:full                 # 使用 Bun 运行完整根测试套件
pnpm bun:check                     # 校验 bun.lock 一致性（不修改工作区）
pnpm bun:lock                      # 依赖变更后重新生成 bun.lock
```

完整的排错步骤、Docker PostgreSQL 集成测试、Docker PostgreSQL 集成测试、环境变量清单与重置命令请查阅：

- [本地开发与验证指南](docs/development/local-development.md)（含[无邮件场景下的发布可见性说明](docs/development/local-development.md#41-publishing-visibility-without-mail)）
- [配置清单（Configuration Inventory）](docs/operations/configuration-inventory.md)
- [单命令可移植 Node.js 启动栈](docs/operations/portable-stack.md)

## 当前状态与安全边界

- **公开阅读与发现**：已接入真实 API 的首页、作品归档、阅读页、搜索、作者页、分类、标签目录以及全站/标签 Atom/RSS 订阅（`/articles/feed.atom`、`/articles/feed.xml`）。
- **写作台与本机恢复**：基于 Lexical 的文章与评论编辑器，提供默认关闭的本机浏览器草稿恢复能力（[本机恢复使用指南](docs/operations/writing-recovery.md)）。
- **身份与认证**：自托管 Bearer JWT + Web 同源 BFF HttpOnly Cookie 边界；邮件验证与找回已实现但**默认关闭**，需显式配置 `MAIL_ENABLED`（[账户邮件说明](docs/operations/mail-setup.md)）。
- **内容审核**：路由、持久化存储、威胁模型与运维演练均已就绪，保持**默认关闭**（`MODERATION_ENABLED=false`），待发布门禁关闭后再开启（[人工审核手册](docs/operations/moderation-review.md)）。
- **可观测性**：结构化日志与健康探针默认开启；Prometheus 指标端点**默认关闭**，需显式设置 `API_METRICS_ENABLED=true` 启用（[API 可观测性](docs/operations/api-observability.md)）。
- **视觉设计系统**：v3「铅字与朱印」设计令牌位于 `packages/web-ui/src/styles/globals.css`（[UI 设计系统](packages/web-ui/docs/UI_DESIGN_SYSTEM.md)），开发环境可通过 `/dev/components` 核对组件状态矩阵。

## CI 与质量门禁

GitHub Actions（`.github/workflows/ci.yml`）是本仓库唯一受支持的 CI 流水线。所有 Pull Request 均通过 `required-checks` 总门禁验证 `verify`、`postgres-integration`、`local-dev-chain`、`bun-dev-chain`、`bun-pilot`、`react-router-prototype`、`portable-stack`、`container-image`、`e2e`、`full-local-suite` 与 `windows-capabilities`。

常用本地校验命令：

```sh
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test
pnpm build
```

完整测试策略与 Playwright 端到端测试指南见[测试策略](docs/testing/strategy.md)与[浏览器端到端测试](docs/testing/end-to-end.md)。

## 文档导航

- **总索引**：[docs/README.md](docs/README.md)（含项目负责人 / 新接入 Agent / 运维三条角色路径）
- **路线图与阶段门**：[docs/roadmap/phase-gates.md](docs/roadmap/phase-gates.md)
- **架构决策记录（ADR）**：[docs/architecture/decisions/README.md](docs/architecture/decisions/README.md)
- **运维与可观测性**：[docs/operations/api-observability.md](docs/operations/api-observability.md) · [docs/operations/operational-monitor.md](docs/operations/operational-monitor.md)
- **审计与验收记录**：[docs/audit/2026-12-round3-hardening-acceptance.md](docs/audit/2026-12-round3-hardening-acceptance.md)

## 安全与开源协议

- **安全漏洞上报**：请遵循 [SECURITY.md](SECURITY.md) 通过私密渠道提交安全报告。
- **许可证**：本仓库采用 [Apache License, Version 2.0](LICENSE) 开源许可。
