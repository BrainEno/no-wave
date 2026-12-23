# Round 3 剩余议题系统性加固与验收记录（2026-12）

Status: active

本记录汇总 2026-12 Round 3 长程开发轮次的 GitHub 议题清理结果、五大工程支柱的架构拆分、本地及 CI 验证结论，以及与现行阶段门（[phase-gates.md](../roadmap/phase-gates.md)）的对应关系。

## 1. GitHub 开放议题清理结果

在 `main`（`a2885fcf`）基线上逐一核对了全部 11 个开放议题：

- **已关闭（5 个，已附源码与测试证据）**：`#481`、`#480`、`#445`、`#444`、`#440`。
- **已更新描述（4 个，同步最新完成边界与剩余项）**：`#415`、`#361`、`#418`、`#331`。
- **本轮聚焦推进（6 个剩余议题全覆盖）**：`#418`、`#331`、`#415`、`#361`、`#284`、`#482`。

## 2. 五大工程支柱与模块分层

### Pillar 1：本机未保存草稿持久化恢复（#418）

- **存储与信封契约**：`packages/web-ui/src/lib/writing-recovery-storage.ts`（版本校验、配额安全写入与损坏条目隔离）+ 单元测试。
- **脱敏导出与校验**：`packages/web-ui/src/lib/writing-recovery-export.ts` + 单元测试。
- **未保存离开守卫**：`packages/web-ui/src/lib/writing-unsaved-guard.ts` + 单元测试。
- **段落级只读差异与冲突分类**：`packages/web-ui/src/lib/writing-recovery-diff.ts`、`packages/web-ui/src/lib/writing-recovery-diff-copy.ts`、`packages/web-ui/src/components/authoring/writing-recovery-diff-view.tsx` + 单元测试。
- **零正文泄漏诊断遥测**：`packages/web-ui/src/lib/writing-recovery-telemetry.ts` + 单元测试。
- **双语文案与恢复横幅**：`packages/web-ui/src/lib/writing-recovery-copy.ts`、`packages/web-ui/src/components/authoring/writing-recovery-banner.tsx` 及 v3 令牌样式表。
- **浏览器契约 E2E**：`e2e/writing-recovery-contract.spec.ts`（在强制 CSP fixture 下验证 `localStorage` 信封、损坏条目容错与 `beforeunload` 守卫）。

### Pillar 2：持久化 Notion 导入对等性与运维演练（#331）

- **Provider 无关存储契约与 PostgreSQL 对等适配器**：`apps/api/src/persistence/notion-import-job-store-contract.ts`、`apps/api/src/persistence/notion-import-job-store-postgres.ts`（`FOR UPDATE SKIP LOCKED`、崩溃循环死信扫描、`GREATEST` 租约释放）+ 单元测试。
- **跨 Provider 行为对等验证套件**：`apps/api/src/persistence/provider-parity-harness.ts`（Unicode NFC 折叠、游标分页平局决胜、错误码映射、乐观锁）+ 单元测试。
- **队列指标、退避策略、对账与死信回放规划**：`apps/api/src/application/notion-import-metrics.ts`、`apps/api/src/application/notion-import-backoff.ts`、`apps/api/src/application/notion-import-reconciler.ts`、`apps/api/src/application/outbox-dlq-replay-planner.ts` + 单元测试。
- **可执行的故障恢复演练、SLO 燃烧率与阶段门审计**：`scripts/ops/recovery-drill-scenarios.ts`（6 组迟滞告警注入与恢复轨迹）、`scripts/ops/slo-burn-rate.ts`（MWMBR 燃烧率计算）与 `scripts/ops/phase-gate-auditor.ts` + 单元测试。

### Pillar 3：内容审核默认关闭门禁与跨端对等审计（#415 / ADR 0026）

- **客户端能力状态机、申诉面板与双语文案**：`packages/web-ui/src/lib/moderation-capability.ts`、`packages/web-ui/src/lib/moderation-appeal-copy.ts`、`packages/web-ui/src/components/moderation/report-trigger.tsx`、`packages/web-ui/src/components/moderation/appeal-panel.tsx`（`MODERATION_ENABLED=false` 时零 DOM 残留）+ 单元测试。
- **跨 Provider 对等审计、队列优先级、审计脱敏与运维演练**：`apps/api/src/application/moderation-parity-audit.ts`、`apps/api/src/application/moderation-queue-policy.ts`、`apps/api/src/application/moderation-audit-log-sanitizer.ts`、`scripts/ops/moderation-drill.ts` + 单元测试。
- **安全边界**：本轮严格保持 `MODERATION_ENABLED` 默认关闭，不开启未审批的线上审核入口。

### Pillar 4：组件状态矩阵与视觉一致性守门（#361 & #284）

- **组件状态矩阵与 WCAG 对比度审计**：`packages/web-ui/src/lib/component-state-matrix.ts`、`packages/web-ui/src/lib/design-token-contrast.ts`（核对明暗两套 v3「铅字与朱印」令牌对比度、44px 触控底线与已声明变量）+ 单元测试。
- **交互式状态预览面板**：`packages/web-ui/src/components/dev/component-state-preview.tsx` 已接入 dev-only `/dev/components` 画廊（`component-gallery.tsx`）。
- **布局与排版遥测扩展**：`e2e/support/layout-metrics.ts` 与 `e2e/visual-consistency.spec.ts` 扩展至 6 个公开路由 × 桌面/移动端（1440×900、375×812、390×844）及 `/write` 首屏校验。

### Pillar 5：文档治理、README 瘦身与断链门禁（#482）

- **入口精简**：`README.md` 与 `README.zh-CN.md` 均精简至 80 行以内（远低于 250 行上限），消除重复命令清单，保留 Apache 2.0 协议、SECURITY 指南、Prometheus 404 默认说明与唯一 CI 门禁说明。
- **角色导航**：`docs/README.md` 顶部新增 **Owner / New Agent / Operations** 三轨阅读路径。
- **自动化文档与 ADR 健康门禁**：`scripts/check-docs-health.ts` + `scripts/adr-index-auditor.ts` 及单元测试（校验 README 行数预算、三轨导航、活动文档 `Status:` 头、ADR 编号唯一性与零相对断链）。

## 3. 范围边界说明

- 本轮所有新增模块均遵循单文件职责单一、分层清晰的原则，未引入 `"use client"` 指令，未增加 `packages/web-ui/src/components` 内联中文文案基线，未使用未声明 CSS 变量或新增环境变量。
- 真实外部宿主机资格、线上邮件中继凭据及 `MODERATION_ENABLED=true` 开启决定仍归属产品负责人与运维审批，不因本轮代码合并而隐式关闭。
