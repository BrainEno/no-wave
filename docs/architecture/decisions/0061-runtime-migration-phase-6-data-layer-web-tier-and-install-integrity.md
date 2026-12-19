# ADR 0061: 把迁移做到底：数据层能力对齐、第二个服务可切换与安装完整性

- Status: Accepted
- Implementation: Done
- Date: 2026-12-06
- 关联：[ADR 0060](0060-runtime-neutral-launcher-and-staged-bun-migration.md)、[ADR 0012](0012-portable-web-framework-migration.md)、[ADR 0029](0029-one-deployment-path.md)

## 上下文

ADR 0060 的 T5 把运行时变成了**用户可以声明的选择**：`--nw-runtime`、`NW_RUNTIME`、
容器里的 `RUNTIME`。审计报告 §J.4b 记录了当时的证据。

但「能切换」和「切换之后是安全的」是两件事。T5 结束时有三处仍然敞着：

1. **BUN-06（高风险，未验证）**：Windows 上 Bun 的 `node:sqlite` 在语句仍存活时
   `close()` 之后**文件仍然被锁住**（删除目录报 EBUSY）。本仓库有 182 处 `.prepare()`。Linux 上复现不出来，
   于是它既没有被证明安全，也没有被证明危险——它只是**没人知道**。
2. **第二个服务不在可切换面内**：API 镜像已经能选运行时，Web 镜像还是写死的
   `node server.ts`。于是「用户可以在 Node.js 与 Bun 之间切换运行时」这句话对
   部署的一半不成立。
3. **BUN-08（中等）**：`patchedDependencies`（playwright、prettier、vite 三个
   patch）在 `bun install` 下不生效。开发环境一旦用 Bun 装依赖，Web 的构建结果
   可能与锁文件描述的不一致，而且**没有任何东西会说出来**。

## 决策

### 10. 运行时差异要用**探测**说，不能用**假设**说

T6 把 SQLite 驱动的差异**实测**了一遍（Node 24.23.0 / Bun 1.4.5，同一台机器），
结论与直觉相反：

- 两个运行时的 `node:sqlite` 表面**几乎完全一致**：实例方法、语句方法、错误形状
  （`ERR_SQLITE_ERROR`）、双重 `close()` 的 `ERR_INVALID_STATE`、回滚语义、
  大整数默认抛 `ERR_OUT_OF_RANGE` 而 `setReadBigInts(true)` 之后按 bigint 返回——
  **逐条相同**。
- 唯一的表面差异：`StatementSync.close()` **Node 有、Bun 没有**。仓库目前不调用它，
  所以今天不是缺陷；但它是给未来代码埋的陷阱，必须写进能力表。
- EBUSY 隐患在 Linux 上**不复现**（两个运行时的 `close()` 都正常返回，随后语句抛
  「statement has been finalized」）。

因此本阶段新增四样东西：

1. **能力表新增 SQLite 驱动的逐条事实**（`scripts/lib/runtime-capabilities.ts`），
   包括「Bun 没有 `StatementSync.close()`」这条将来会咬人的差异，以及
   「Windows 上关闭行为不同」这条按平台成立的差异。
2. **启动时的运行时能力探测**（`apps/api/src/infrastructure/runtime-sqlite.ts`）：
   进程启动时检查驱动表面并发出 `api.sqlite_runtime` 事件（`runtime`、`platform`、
   `usable`、`missingCapabilities`），在 **Bun + Windows** 这个已知的危险组合上
   **拒绝启动**，给出补救办法。把「未验证的高风险」变成「可检测的、会拒绝的」——
   这是能在 Linux 上做到的最好结果。
3. **关闭路径的结构性保证**（`apps/api/src/persistence/sqlite-lifecycle.ts`）：
   关闭数据库时把 EBUSY 形状的失败翻译成一句人话（哪个运行时、哪个平台、怎么
   绕过），而不是把 `EBUSY` 抛给调用者自己去猜；重复关闭不再是错误。
4. **危险组合在开发链开始前就被拒绝**（`scripts/lib/runtime-hazards.ts`）：
   API 是权威的闸门，但让开发者先起一整条链、再读到一句错误，代价太高。开发链
   在任何角色启动之前就用**同一套措辞**拒绝同一个组合。

### 11. 第二个服务也进入可切换面

Web 镜像与 API 镜像用**同一套办法**：镜像同时携带两个运行时（Bun 按官方发布件的
SHA256 固定并校验；API 镜像是 Alpine 取 musl 构建，Web 镜像是 Debian 取 glibc
构建，摘要各自对应），`RUNTIME` 选择运行时，未知值**被拒绝**而不是由 shell 报错，
健康检查用**同一个运行时**执行探针文件（`apps/api/healthcheck.mjs`、
`apps/web-rr/healthcheck.mjs`），CI 用**同一个镜像**在 Bun 下再起一次并从容器外
探测。

Web 的**开发**服务器仍然固定在 Node 上：那不是本仓库的服务，是 Vite 进程。生产
SSR 服务是本仓库的服务，所以它进入可切换面。

### 12. 安装的完整性要能被检查

三个 patch 是仓库的一部分（playwright、prettier、vite）。`bun install` 不会应用
它们——它消费同一个 lockfile，却没有 `patchedDependencies` 的等价物，于是安装
**成功**，工具链却与锁文件描述的不一致，而且没有任何东西会说出来。

本阶段新增 `pnpm patches:check`：它从 `patches/*.patch` **推导**出每个 patch 改的
文件与它新增的那一行（因此新增或修改 patch 不必改这个脚本），再检查**安装后的
树**里有没有那行；缺失时报告原因与补救（用 pnpm 装）。它同时校验 `patches/` 与
`pnpm-workspace.yaml` 的引用是同一集合——两边不一致同样是缺陷。

### 13. 每个进程都自报家门

API 已经在启动时用 `api.runtime_identity` 事件自报运行时。worker 与 Web 同样自报，
**事件名在两个运行时下相同**，只有字段不同——parity 比较事件名与次数，名字变了
会被误报成行为差异。

顺带修掉一处**说谎**：Web 之前记 `node: process.version`，而在 Bun 下那是 Bun
**模拟**的 Node 版本（`v26.3.0`，而 Bun 自己才 1.4.5）。字段现在叫 `runtime`，
模拟版本另存为 `nodeCompatVersion`。

### 14. 声明要能被检查，文档不算

「运行时是用户可以声明的选择」这句话此前散落在启动器、每个服务的启动日志和部署
文件里，是**散文**，散文会漂移。

`scripts/lib/runtime-inventory.ts` 把声明收成一份**程序可以核对**的清单：每个
在运行时下运行的进程，它的入口、运行时是**可切换**还是**固定**（固定必须写理由）、
它自报家门的事件名与字段。`pnpm runtime:inventory` 打印这份清单，并核对每个
事件名**仍然在它所声明的那个文件里**——角色改了事件名，命令会失败。CI 的
`verify` job 跑它。

## 后果

- **正面**：Windows + Bun 这个组合从「未验证」变成「会拒绝启动并说明原因」；
  部署可以把 API 与 Web 两个层都切到 Bun；一次 Bun 驱动的安装会被发现；运行时
  声明不再会悄悄漂移。
- **代价**：Bun + Windows 的用户暂时拿不到 Bun 驱动的 API（他们可以用 Node，
  或者把 SQLite 换成 PostgreSQL——错误信息里写了两条路）。这是刻意的：在
  EBUSY 上「先启动再说」比「启动后关库时炸掉」好。
- **不变的部分**：代码里**仍然没有运行时分支**。能力探测只报告事实并拒绝危险
  组合，不改变任何正常路径。

> **后续更正（ADR 0065，Windows CI 实测之后）**：这里写的缺陷症状是**旧**的。
> Bun 的 `node:sqlite` 并不是「`close()` 抛 EBUSY」——它**不抛**，而是把**文件
> 留在锁定状态**（已报告缺陷 oven-sh/bun#40001 的原话是「`close()` 之后文件仍然
> 被占用，删除目录失败并报 `EBUSY`」）。Windows CI 上的能力闸门实测（Bun 1.4.5）：
> **文件被释放了，缺陷不再复现**；两个运行时在这一点上**行为一致**。
>
> 因此上面「拒绝启动」的**理由**变了：拒绝不再是「绕开一个坏掉的驱动」，而是
> **策略**——这个仓库的数据层从未在 Bun + Windows 上跑过。拒绝本身保留，闸门
> 会盯着这个能力：文件一旦又被锁住，闸门会失败。
>
> **后续补充（链级拒绝的范围）**：决策 10 的第 4 项说「危险组合在开发链开始前就被
> 拒绝」。这句话现在带着**范围**：链级拒绝与 API 的权威闸门**同范围**——API 的
> 闸门在 SQLite provider 的 factory 里，所以链级拒绝只在「本次会启动 API 或
> worker」**并且**「provider 是 SQLite」时成立。Windows + Bun + PostgreSQL 与
> `--web-only` 因此**不再**被拒绝：它们都不是 API 拒绝的那个组合，而拒绝一个能跑
> 的组合是缺陷，不是谨慎。可移植栈（`scripts/portable-stack.ts`）在 Web 构建、
> 迁移与任何子进程启动**之前**用同一套预检，于是同一个组合在那里也是一句拒绝，
> 而不是一次代价很高的失败。

## 被否决的方案

- **在 Linux 上模拟 Windows 的 EBUSY**：模拟出来的失败与真实的 EBUSY 不是同一件事，
  会给出一个假的安心。改为**探测危险组合并拒绝**。
- **让 Web 镜像也带 Node 与 Bun，但健康检查仍用 Node**：那样健康结论出自一个
  不在服务的运行时，等于容器在说谎。探针必须与运行时同源。
- **把 patch 语义差异写成文档**：文档不会在 CI 里失败。一个会失败的检查比一段
  描述更有用。
- **把运行时声明留在各自的源文件里**：分散的声明必须逐处同步，漏一处就漂移。
  收成一份清单并让程序核对，才谈得上「声明」。
