# Phase 6 Host Qualification & Alert Drill Baseline (#331)

Status: active

本文件记录仓库内可重复执行的 Phase 6 托管资格检查、SQLite 备份回滚演练与可观测性告警演练基线（对应 issue #331）。

## 1. 仓库内已验证项（本地 & CI 可复现）

运行以下命令即可在任意候选主机或本地环境重复验证：

```bash
node scripts/ops/host-qualification-check.ts /tmp/no-wave-host-qual
node scripts/ops/alert-drill-runner.ts
```

### 1.1 主机耐久与回滚演练基线（macOS 本地验证，2026-12-23）

| Check | Status | Verification Scope |
| --- | --- | --- |
| Persistent Storage fsync & Atomic Rename | PASS | 写入临时文件、`fsync`、原子 `rename` 及 SHA-256 回读校验 |
| SQLite WAL Persistence Across Reopen | PASS | 启用 `PRAGMA journal_mode = WAL`、写入标记并跨连接重新打开验证 |
| SQLite Backup & Rollback Restore Drill | PASS | `PRAGMA wal_checkpoint(TRUNCATE)` 备份 → 模拟错误发布写入 → 清理 WAL/SHM 旁路文件并从备份恢复 → SHA-256 与 v1 基线状态一致性校验 |
| Cold-Start Latency Budget | PASS | 冷启动 p50/p95/max 预算校验（默认预算 `<= 1500ms`） |
| Health Endpoint Contract & Version SSOT | PASS | `/health` 返回 `status=ok` 且版本号与单一事实源一致 |

### 1.2 可观测性告警演练基线（5/5 场景通过）

| Scenario | Status | Fired & Resolved Rules |
| --- | --- | --- |
| HTTP 5xx Transient Blip Suppression + Sustained Burn | PASS | `http_5xx_burn_rate`（瞬时抖动抑制 + 持续超阈值触发 + 自动恢复） |
| Database Outage & Query Latency Spike | PASS | `db_health_down`, `db_latency_p95_high` |
| Transactional Outbox Backlog & Dead-Letter Surge | PASS | `outbox_dead_letters`, `outbox_backlog_age` |
| Transactional Mail Delivery Degradation | PASS | `mail_failure_rate` |
| Durable Notion Import Dead-Letter & Queue Stall | PASS | `notion_import_dead_letter`, `notion_import_queue_stall` |

## 2. 仍需真实外部云主机执行的切流项（C 类）

上述基线证明仓库内的资格探针、回滚恢复脚本与告警规则均可确定性通过；实际生产切流前，仍需由负责人在真实生产托管主机（配备持久卷与真实域名）上重新执行同一套探针并留存生产环境输出，因此 [phase-gates.md](../roadmap/phase-gates.md) 中的外部主机验收条目保持诚实状态，不做虚假勾选。
