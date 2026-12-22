# Architecture decision records

One numbered file per decision. The number is **permanent**: a decision that is
replaced says so in its own `Status` line and stays where it is, so every link in
the repository keeps pointing at the same decision, and nobody has to remember
which of two `0011`s meant what.

| # | Decision | Status | Implementation | Date |
| --- | --- | --- | --- | --- |
| [0001](0001-monorepo-and-service-boundaries.md) | Monorepo and Service Boundaries | Accepted | Not recorded | 2026-10-22 |
| [0002](0002-web-framework-evaluation.md) | Select Next.js App Router for the Web Application | Superseded | Not recorded | 2026-10-23 |
| [0003](0003-graphql-api-runtime.md) | GraphQL API runtime | Superseded | Not recorded | 2026-10-23 |
| [0004](0004-durable-domain-persistence.md) | PostgreSQL as the new product's system of record | Superseded | Not recorded | 2026-10-24 |
| [0005](0005-clean-architecture-and-replication.md) | Clean Architecture and provider-independent persistence | Accepted | Not recorded | 2026-10-24 |
| [0006](0006-rest-only-business-api.md) | REST-only business API | Accepted | Not recorded | 2026-10-27 |
| [0007](0007-lexical-rich-text-editors.md) | Lexical for article and comment editors | Accepted | Not recorded | 2026-10-27 |
| [0008](0008-self-hosted-api-identity.md) | Self-hosted identity in the independent API | Accepted | Not recorded | 2026-10-28 |
| [0009](0009-message-notification-recipient-timing.md) | Message notification recipients at delivery time | Accepted | Not recorded | 2026-10-28 |
| [0010](0010-sqlite-first-and-online-provider-cutover.md) | SQLite-first persistence and online provider cutover | Accepted | Not recorded | 2026-10-28 |
| [0011](0011-persistent-api-write-rate-limits.md) | Persistent API write rate limits | Accepted | Not recorded | 2026-10-28 |
| [0012](0012-portable-web-framework-migration.md) | Migrate Web to React Router 7 Framework Mode | Accepted | Not recorded | 2026-10-29 |
| [0013](0013-article-slug-and-summary-generation.md) | Generated article slugs and automatic summaries | Accepted | Not recorded | 2026-10-29 |
| [0014](0014-password-recovery-and-email-verification.md) | Password recovery and email verification | Accepted | Not recorded | 2026-10-30 |
| [0015](0015-transactional-mail-over-a-generic-smtp-relay.md) | Transactional mail over a generic SMTP relay | Accepted | Not recorded | 2026-10-31 |
| [0016](0016-editorial-taxonomy-and-editor-role.md) | Editorial taxonomy control and the editor role | Accepted | Not recorded | 2026-11-01 |
| [0017](0017-nextjs-retired-one-web-application.md) | Next.js is retired; one Web application | Accepted | Not recorded | 2026-11-01 |
| [0018](0018-session-id-on-access-tokens.md) | An access token names its session, and a password change is one operation | Accepted | Not recorded | 2026-11-01 |
| [0019](0019-device-list-without-device-fingerprints.md) | A device list with no device fingerprints | Accepted | Not recorded | 2026-11-01 |
| [0020](0020-read-aloud-stays-in-the-browser.md) | Read-aloud stays in the browser | Accepted | Not recorded | 2026-11-01 |
| [0021](0021-reading-marks-stay-on-the-readers-device.md) | Reading marks stay on the reader's device | Accepted | Not recorded | 2026-11-01 |
| [0022](0022-media-library-without-scheduled-reclamation.md) | The media library marks orphans; reclamation is a person's decision | Accepted | Not recorded | 2026-11-02 |
| [0023](0023-a-shared-passage-is-a-link-not-a-record.md) | A shared passage is a link, not a record | Accepted | Not recorded | 2026-11-02 |
| [0024](0024-authors-are-a-directory-not-a-side-effect-of-works.md) | Authors are a directory, not a side effect of their works | Accepted | Not recorded | 2026-11-02 |
| [0025](0025-browser-session-refresh-protocol.md) | The browser session is one cookie contract and one refresh per rotation | Accepted | Not recorded | 2026-11-04 |
| [0026](0026-moderation-reports-and-appeals.md) | Reports, scoped moderation and independent appeals | Accepted | Partial | 2026-11-05 |
| [0027](0027-client-address-behind-a-proxy.md) | The client address is the socket peer unless the deployment names its proxies | Accepted | Not recorded | 2026-11-07 |
| [0028](0028-s3-compatible-media-storage.md) | Server-mediated uploads to S3-compatible media storage | Accepted | Not recorded | 2026-10-29 |
| [0029](0029-one-deployment-path.md) | One deployment path — the repository ships no platform manifest | Accepted | Not recorded | 2026-11-07 |
| [0030](0030-body-search-generated-column.md) | Body search reads a generated column, not the JSON blocks | Accepted | Not recorded | 2026-11-07 |
| [0031](0031-comment-edits.md) | A comment edit replaces the words and nothing else | Accepted | Not recorded | 2026-11-08 |
| [0032](0032-comment-thread-depth.md) | A comment thread has a bottom, and the reader sees all of it | Accepted | Not recorded | 2026-11-09 |
| [0033](0033-off-line-database-copy.md) | Moving a database means an off-line copy, and the target starts empty | Accepted | Not recorded | 2026-11-09 |
| [0034](0034-comment-thread-pagination.md) | A thread pages by top-level comment, and a reply travels with its root | Accepted | Not recorded | 2026-11-09 |
| [0035](0035-article-view-counts.md) | A view is one reader, one work, one day — and never the author | Accepted | Not recorded | 2026-11-09 |
| [0036](0036-notion-as-interchange-format.md) | Notion is an interchange format, not a database the site syncs with | Accepted | Not recorded | 2026-11-03 |
| [0037](0037-import-provenance.md) | An import remembers where each edition came from, in the database | Accepted | Not recorded | 2026-11-09 |
| [0038](0038-notification-integrity.md) | Engagement notifications have a lifetime identity and outbox retries have a terminal state | Accepted | Not recorded | 2026-11-12 |
| [0039](0039-browser-security-policy.md) | 浏览器脚本使用可信 SSR 内容哈希，传输安全只接受原生入口证据 | Accepted | Not recorded | 2026-11-12 |
| [0040](0040-notification-service-operations.md) | 通知投递使用独立进程角色，探针与资源关停必须有界 | Accepted | Not recorded | 2026-11-12 |
| [0041](0041-default-off-notion-import-jobs.md) | Notion 导入任务默认关闭，崩溃后不自动重放写入 | Proposed | Partial | 2026-11-12 |
| [0042](0042-finite-read-only-operational-monitor.md) | 运维告警使用有限只读采集与显式确认的本地事件日志 | Proposed | Partial | 2026-11-12 |
| [0043](0043-offline-signed-alert-handoff.md) | 告警交接使用签名离线批次、独立持久收件箱和显式结算 | Proposed | Partial | 2026-11-12 |
| [0044](0044-public-only-alert-evidence-review.md) | 告警历史证据使用独立公钥、只读集合审阅和不授予权限的导航 | Accepted | Not recorded | 2026-11-12 |
| [0045](0045-default-off-local-writing-recovery.md) | 文稿恢复默认关闭，缓存有界隔离且只允许手动复制编辑字段 | Accepted | Not recorded | 2026-11-12 |
| [0046](0046-local-three-way-writing-merge.md) | 三方文稿合并只在本机取舍，重复或顺序歧义不自动对齐 | Accepted | Done | 2026-11-12 |

| [0047](0047-local-encrypted-writing-backups.md) | 文稿密码文件只在本机验证与手动另存，不托管口令或自动恢复 | Accepted | Done | 2026-11-12 |
| [0048](0048-read-only-local-writing-overlap.md) | 文稿重复审阅使用有界本机候选，不推断合并或去重权限 | Accepted | Done | 2026-11-12 |
| [0049](0049-read-only-local-writing-terms.md) | 术语审阅保留全部字面主张，不把偏好词变成替换权限 | Accepted | Done | 2026-11-12 |
| [0050](0050-read-only-local-writing-cadence.md) | 写作停顿与配对节奏审阅使用单次有界扫描，不推断行文风格或自动润色 | Accepted | Done | 2026-11-12 |
| [0051](0051-read-only-local-writing-parallel.md) | 双语与平行文稿对照审阅使用确定性骨架树对齐，不推断翻译质量或自动回写 | Accepted | Done | 2026-11-12 |
| [0052](0052-server-side-notion-pull-without-storing-tokens.md) | 粘贴 Notion token，由服务器分段拉取数据库；token 只随请求经过、从不保存 | Accepted | Done | 2026-11-22 |
| [0053](0053-notion-oauth-without-stored-tokens.md) | 用 Notion OAuth 代替粘贴令牌，授权结果只交给当前页面、服务器仍不保存 | Accepted | Done | 2026-11-22 |
| [0054](0054-three-work-types.md) | 作品类型只保留三种：小说、诗歌、其他文体 | Accepted | Done | 2026-11-23 |
| [0055](0055-edition-language-from-text.md) | Notion 导入按作品实际语言标注版本，中文页只列中文作品、英文页只列英文作品 | Accepted | Done | 2026-11-21 |
| [0056](0056-staged-prettier-and-typed-lint.md) | 格式检查分目录逐步纳入；ESLint 加入类型感知的 Promise 规则 | Accepted | Partial | 2026-11-21 |
| [0057](0057-design-token-ladders-and-inline-style-policy.md) | 设计令牌阶梯与内联样式政策 | Accepted | Done | 2026-11-24 |
| [0058](0058-private-writes-authenticate-before-their-body.md) | 私有写入先验凭据，再读请求体 | Accepted | Done | 2026-11-27 |
| [0059](0059-identity-mail-through-a-private-outbox.md) | 身份邮件通过加密 outbox 异步投递 | Accepted | Done | 2026-12-03 |
| [0060](0060-runtime-neutral-launcher-and-staged-bun-migration.md) | 运行时无关的启动器与分阶段的 Bun 迁移 | Accepted | Partial | 2026-12-04 |
| [0061](0061-runtime-migration-phase-6-data-layer-web-tier-and-install-integrity.md) | 把迁移做到底：数据层能力对齐、第二个服务可切换与安装完整性 | Accepted | Done | 2026-12-06 |
| [0062](0062-runtime-migration-phase-7-connection-lifecycle-and-web-tier-parity.md) | 连接的生命周期由声明与行为共同决定，Web 层也纳入运行时对照 | Accepted | Done | 2026-12-06 |
| [0063](0063-runtime-migration-phase-8-api-transport-contract.md) | 传输层拥有协议错误的答案，声明与行为一致由传输层统一执行 | Accepted | Done | 2026-12-07 |
| [0064](0064-runtime-migration-phase-9-web-transport-contract.md) | Web 层自己拥有协议错误的答案，两个运行时的线上字节一致 | Accepted | Done | 2026-12-08 |
| [0065](0065-runtime-capability-gate.md) | 运行时能力声明变成可回归的双运行时闸门 | Accepted | Done | 2026-12-08 |
| [0066](0066-one-production-image-contract-for-both-runtimes.md) | 生产镜像只有一份容器契约，两个运行时共用 | Accepted | Done | 2026-12-11 |
| [0067](0067-cloudflare-containers-shape-prepared-not-enabled.md) | Cloudflare 容器形态先备好、不启用 | Proposed | Partial | 2026-12-11 |
| [0068](0068-public-directory-read-governance.md) | 公共目录读由准入池、按地址预算与索引共同治理 | Accepted | Done | 2026-12-14 |
| [0069](0069-notification-delivery-topology.md) | 通知投递拓扑、失败语义与部署门槛 | Accepted | Partial | 2026-12-16 |
| [0070](0070-production-messaging-semantics.md) | 生产级消息语义（参与者级删除、屏蔽、接收偏好、投递与已读、回复引用、撤回、账号停用） | Accepted | Done | 2026-12-16 |
| [0071](0071-account-lifecycle-receipt-and-audit.md) | 账号生命周期回执与运营审计 | Accepted | Done | 2026-12-04 |
| [0072](0072-account-interactions-read-side.md) | 账户互动的读侧——我关注的人、关注我的人、我写的评论 | Accepted | Done | 2026-12-20 |
| [0073](0073-pluggable-transactional-mail-providers.md) | 可插拔的事务邮件提供商 | Accepted | Done | 2026-12-22 |

The status column carries the leading word of each file's `- Status:` line —
read the file for the qualifier ("Superseded by ADR 0012", "Accepted as the
initial direction").

Implementation is independent of the decision status: `Accepted` records a design
choice, not a shipped feature. The implementation column is evidence-based; `Not
recorded` means no implementation audit has been recorded, not that the work is
known to be absent. Explicit `- Implementation:` fields use `Not started`,
`Partial` or `Done` and should state their evidence and remaining scope. Keep the
index value in sync with that field.

`pnpm test` holds this page honest (`scripts/adr-index.test.ts`): the numbers
are unique and contiguous, each file's `# ADR NNNN:` heading agrees with its
filename, every row above matches the file it links to, and every relative link
between decisions resolves. A new decision is one new file plus one new row.

A `Date` is when a decision was written, not when it became the latest word. A
decision that is replaced keeps its number and date and gains a `Superseded by`
status; a decision that was renumbered keeps its original date too — 0028 was
filed as a second `0011` on 2026-10-29 and renumbered on 2026-11-07.

The root Markdown evidence check (`scripts/doc-evidence.test.ts`) additionally
checks local file links in **all versioned Markdown**, including links from an
ADR to roadmaps or operations. New unignored Markdown is included before commit;
node_modules, build outputs and ignored verification artifacts are not evidence.
It validates target files, not whether every fragment heading exists.
