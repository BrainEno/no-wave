# ADR 0060: 运行时无关的启动器与分阶段的 Bun 迁移

- Status: Accepted
- Implementation: Partial — 启动器、API 脚本改造、Bun 工具链验证、整个 root 组在 Bun 下跑通（与 Node 同一批用例、同样 3310 通过 0 失败）、`packages/web-http` 的 Bun test runner 试点与 API 在 SQLite 与 PostgreSQL 上的双运行时并排观测已完成；**运行时可切换**（T5：启动器与开发链按 `--nw-runtime` / `NW_RUNTIME` 选择 Node.js 或 Bun，能力表与 `pnpm runtime:doctor` 如实列出两者差异，API 镜像同时携带两个运行时并由 `RUNTIME` 选择）已完成；Windows 上的 `node:sqlite` 验证尚未完成
- Date: 2026-12-04
- 关联：[ADR 0010](0010-sqlite-first-and-online-provider-cutover.md)、[ADR 0029](0029-one-deployment-path.md)、[ADR 0017](0017-nextjs-retired-one-web-application.md)

## 背景

审计（`docs/audit/full-audit-and-bun-migration-2026-12.md`）确认了 Bun 与 Node 在
env 文件上的两处相反行为：

1. Bun 接受 `--env-file-if-exists` 并**静默忽略**它——不加载、不报错、继续运行。
   本仓库 API 的 9 个脚本此前都用这个旗标，因此每一次 Bun 运行都在没有本地配置的
   情况下启动。这是最危险的一类缺陷：它不产生任何错误输出。
2. Node 的普通 `--env-file` 拒绝不存在的文件并以退出码 9 结束，而 Bun 的会容忍。

本仓库的 API 脚本此前写成：

```
node --env-file-if-exists=../../.env --env-file-if-exists=../../.env.local src/server.ts
```

这段命令在 Node 下工作，在 Bun 下静默失效。

进一步的实测发现一个更隐蔽的约束：**Node 会校验命令行中任何位置的 `--env-file`**，
包括脚本路径之后的位置。因此启动器本身不能使用 `--env-file` 这个拼写——否则在
启动器有机会判断"文件是否存在"之前，Node 就已经因为缺失文件退出了。启动器必须使用
一个没有任何运行时认领的名字。

## 决定

1. **引入仓库级启动器 `scripts/run.ts`。** 它的语法只有一条：每个前置选项都属于
   启动器，第一个非选项 token 之后的全部内容属于被运行的脚本。env 文件由
   `--nw-env-file`（或 `--nw-env-file=路径`）命名；其余前置旗标（如 `--watch`）
   属于运行时。

2. **启动器自己决定哪些 env 文件存在。** 它检查文件是否存在，只把存在的文件交给
   运行时，并保持它们的顺序。因此：缺失的文件不是错误（CI 与容器构建的常态），
   shell 环境仍然胜过文件，后面的文件仍然胜过前面的文件。

3. **用 `process.execPath` 启动目标脚本。** 于是 `node scripts/run.ts …` 跑 Node，
   `bun scripts/run.ts …` 跑 Bun。启动器不解释运行时差异，只负责 env 文件。

4. **启动器的旗标名是 `--nw-env-file`，不是 `--env-file`。** 因为 Node 会在命令行
   任何位置校验 `--env-file`，使用该拼写会让启动器在缺失文件时以退出码 9 结束，
   恰好破坏它要保证的语义。

5. **API 的 9 个包脚本改走启动器。** `start`、`dev`、`migrate`、`db:transfer`、
   `worker:notifications`、`jobs:notion`、`drain:notifications`、`maintenance`、
   `test:integration` 现在都以 `node ../../scripts/run.ts --nw-env-file …` 开头。

6. **语法只有一份。** `scripts/lib/run-launcher.ts` 持有纯解析逻辑，读取包脚本的
   工具（破坏性本地套件 `scripts/test-all.ts` 与测试库存 `scripts/lib/test-inventory.test.ts`）
   解析的正是启动器解析的东西。破坏性套件丢弃 env 文件，因此开发者的
   `.env.local` 仍然不可能把该套件指向真实数据库。

7. **Node 回归验证保留，Bun 是并行观察对象。** 现有 Node 测试、门禁与 CI 不因本
   ADR 改变；Bun 迁移按阶段推进，每个阶段都必须先在 Node 下保持全绿。

8. **迁移分阶段、可回退。**

   - **T1 工具链**：验证 `bun install` 与三个 pnpm patch（`playwright`、`prettier`、
     `vite`）的兼容性。**pnpm 保留锁文件的发布权**——不是因为 Bun 不能安装，
     而是因为 Bun 目前只能**从 pnpm 锁文件迁移**得到一个正确的依赖树，
     自己独立解析时无法复现 `picomatch` 的 override。
   - **T2 脚本**：本 ADR 已完成的部分——启动器与 API 脚本改造。
   - **T3 test runner**：第一个试点是 `packages/web-http`（54 个文件、564 个用例），
     随后扩展到**整个 root 组**（424 个文件、3780 个用例）。
     **不得**为了通过而削弱断言；断言的语义必须与 Node 下完全一致。
   - **T4 API runtime**：`apps/api` 双运行时并行运行并比对日志、延迟与错误率。
     由 `pnpm runtime:parity` 承担：起两个真的 API 进程，打同一串请求，比对
     **回答**（状态码、响应体、关键响应头）与**日志**（事件名与次数）。
     延迟只报告、不做判据——两台机器两次运行的时钟与负载本来就不同，把它做成
     阈值只会得到一个没有意义的红绿灯；性能有它自己的地方（`pnpm perf:baseline`）。

   每个阶段都必须可以在上一阶段失败时单独回退，不与其他阶段耦合。

9. **运行时是配置，不是命令行的偶然。** T1–T4 让 Bun 成为**并行的观察对象**：
   命令行写死「用 Bun 跑」，可换回来的只有换一条命令。T5 把运行时变成**用户可以
   声明的选择**：

   - 启动器 `scripts/run.ts` 接受 `--nw-runtime node|bun`；`NW_RUNTIME` 为整棵
     进程树声明同一个选择（部署用它），`NW_NODE_BINARY` / `NW_BUN_BINARY` 指向
     具体的二进制。**选项胜过环境变量**：选项更具体。
   - 解析顺序是**显式路径 → 当前进程（当它已经是那个运行时）→ PATH**；找不到就是
     **报错**，绝不静默回退到另一个运行时——一个要求 Bun 却悄悄跑在 Node 上的
     部署，等于对自己的运行时撒谎。
   - 能力表 `scripts/lib/runtime-capabilities.ts` 记录**实测**差异，并给出各自的
     补救；`pnpm runtime:doctor` 把这张表连同「怎么切换」一起打印出来。切换不是
     一句「两者等价」的空话。
   - API 在启动时用 `api.runtime_identity` 事件**自报家门**。事件**名字**在两个
     运行时下相同，只有字段不同——parity 检查比较的是事件的名字与次数，名字随
     运行时变化会被误报成行为差异。运行时也**不进 HTTP 响应体**，同理。
   - API 镜像**同时携带两个运行时**（Node.js 与按校验和固定的 Bun），由 `RUNTIME`
     选择；健康检查用**同一个运行时**执行，所以容器的健康结论出自真正在服务的那个
     运行时。CI 会用**同一个镜像**在 Bun 下再起一次并从容器外探测。

## 后果与运维边界

- **Bun 能安装，但不能独立解析这个仓库的依赖。** 实测（Bun 1.4.5）：

  - 仓库带着 `pnpm-lock.yaml` 时，`bun install` 会**迁移**该锁文件，三个 patch
    （`playwright`、`prettier`、`vite`）全部被应用，`picomatch` 也被正确替换为
    `@no-wave/glob-match`；补丁后的 `prettier` 与 `playwright` 都能正常加载，
    补丁后的 `vite` 构建成功。
  - 仓库**不带** `pnpm-lock.yaml` 时，`bun install` 失败：pnpm 的
    `overrides: picomatch: workspace:@no-wave/glob-match@*` 写法无法被 Bun 解析，
    Bun 把它当作名为 `picomatch` 的 workspace 依赖并报
    `Workspace dependency "picomatch" not found`。

  因此 T1 的结论是：**pnpm 继续发布锁文件**，Bun 可以消费它但不能取代它。
  CI 的 Bun 试点因此仍然用 `pnpm install --frozen-lockfile` 安装依赖，Bun 只当运行时。
  审计报告中「Bun 不支持 `patchedDependencies`」的结论**已被实测推翻**：补丁是被
  应用的，只是依赖解析的来源是 pnpm 锁文件。

- **发现一个 Bun 自身的缺陷：`String.raw` 会把非 ASCII 字符转义成字面
  `\uXXXX` 文本。** Bun 1.4.5（当前最新稳定版）里
  `String.raw`“isn’t”` 得到的是 12 个字符的 `\u201Cisn\u201Dt\u201D`，
  而不是 3 个字符的引号；普通模板字符串不受影响，只有 raw 模板受影响。
  上游 issue [oven-sh/bun#8745](https://github.com/oven-sh/bun/issues/8745)
  已于 2026-11-22 关闭，但修复只进了 `1.4.6-canary`，**还没进稳定版**。

  本仓库的暴露面：**生产代码为零**——没有一个生产文件在 `String.raw` 里放非
  ASCII 字符。只有一处测试夹具受影响（`packages/web-ui` 的书写节奏测试，
  夹具里有弯引号）。那处夹具改成把反斜杠直接写出来，得到的字符串与 Node 下
  `String.raw` 的结果**逐字节相同**，断言一个字没动。

  **在 Bun 升到含此修复的版本之前，`String.raw` 里不要放非 ASCII 字符。**

- **Bun 的 test runner 与 Node 的默认值不同，两处都由工具修正，不动断言。**
  Bun 默认把**所有文件跑在同一个进程**里，而 Node 的 `--test` 给每个文件一个独立
  进程；文件之间泄漏的全局状态因此只在 Bun 下可见。试点用 `--isolate` 恢复 Node
  的隔离。Bun 的单测超时是 5 秒，Node 没有默认超时；试点把超时提到 120 秒，
  因为仓库里有超过 5 秒的慢路径。两者都在 `scripts/lib/bun-test.ts` 里，
  **断言一个字都没有改**。

- **「关于 Node 的测试」要显式地要 Node。** 仓库里有一批测试断言的是 **Node
  自己的行为**：`node --test` 的发现规则与 reporter 输出、`node --watch` 在被
  监视的程序崩溃后的行为、`preflight.cjs` 对 Node 版本的要求。它们原本用
  `process.execPath` 起子进程——在 Bun 下那是 **Bun**，于是测试变成了「用 Bun 的
  行为去断言 Node 的契约」。现在它们通过 `scripts/lib/node-binary.ts` 明确地要
  Node：不在 Bun 上就是 `process.execPath`，在别处就找 PATH 上的 `node`
  （或 `NW_NODE_BINARY`）。**找不到 Node 时大声失败**，不静默跳过。

  这不是「把测试改软」，而是**让它问对问题**：这些测试要检验 Node，于是它们用
  Node；仓库其余的行为由 API 的双运行时并排观测来检验（见下）。

- **`pnpm dev` 目前仍是 Node 工具。** 它用 Node 的 `--watch` 监督三个角色，
  启动前也检查 Node 版本。Bun 的 watch 语义与 `--watch-preserve-output` 不同，
  所以在 Bun 下跑 `pnpm dev` 之前需要另做决定。

- **启动器改变的是旗标拼写，不是语义。** `.env` 与 `.env.local` 的优先级顺序、
  shell 优先、缺失文件不报错这三条契约在 Node 与 Bun 下现在逐条一致，并由
  `scripts/run-launcher.integration.test.ts` 在两个真实运行时上验证（Node 恒定
  运行；Bun 未安装时该部分跳过，而不是让整份测试变绿）。

- **本地开发文档随之更新。** `.env.example` 与 `docs/development/local-development.md`
  不再描述 `--env-file-if-exists`，改为描述启动器。

- **Bun 门禁在 CI 上第一次跑失败，三类失败里有两类是同一个根因。**
  `bun-pilot` 作业原本没有准备字体资产：`.woff2` 是 gitignored 的**构建产物**，
  仓库只提交 receipts（manifest、CSS、OFL）。clean checkout 里一个字体面都没有，
  于是两处检查读到的是一个从未构建过的目录：

  - 字体资产校验直接报 `Missing or unowned font assets in the generated directory`；
  - dev chain 测试的 40 秒启动预算被**字体生成**吃掉——`apps/web-rr` 的 `dev`
    脚本是 `node ../../scripts/fonts/generate.ts --prepare && react-router dev`，
    冷缓存下 Web 角色要先下载上游字体并逐面子集化（2887 个面），几分钟都下不完，
    于是 dev chain 永远打印不出 `Ready.`（诊断输出里没有任何 `error`/`failed`
    行，说明角色没崩溃，只是没就绪）。

  现在 `bun-pilot` 在安装依赖之后补 `pnpm fonts:prepare`，与 Node 门禁一致
  （`pnpm test` 本身就是 `pnpm fonts:prepare && node scripts/test.ts root`）。
  字体提前备好之后，Web 角色启动时的那一步退化成一次离线校验。

  第三类失败是**平台差异，不是 Bun 的缺陷**：Node 的 `readdir` 按字母序返回，
  Bun 返回文件系统自己的顺序，于是比较磁盘 migration 清单的 `deepEqual`
  只在 Bun 下失败。探针（40 个文件 `f00.txt … f39.txt`）证实：Node 返回
  `f00, f01, …`，Bun 返回创建顺序（首项是 `f23.txt`）。清单现在显式
  `.sort()`——生产侧的 migration runner 本来就是排序的，所以**变的只是断言
  不再依赖目录实现的偶然顺序，行为一个字没动**。

  前三类修好之后，门禁**第一次跑到** PostgreSQL 集成组（上一轮 CI 在它之前
  就失败了），于是暴露出第四类失败，而它**同样不是 Bun 的问题**：
  `refresh-shared-web` 用的是**生产** Web 服务器，它服务的是编译后的 bundle
  （`build/server/index.js`）；Node 门禁的 `postgres-integration` 作业有一行
  `pnpm --filter @no-wave/web-rr build`，`bun-pilot` 作业里没有，于是生产进程
  直接以 `Cannot find module` 退出。现在 Bun 门禁也在跑集成组之前构建产物。

  顺带修掉一处**诊断分类器自己的盲区**：分类表里只有 Node 的错误码，而 Bun
  的同义报错措辞不同（`Cannot find module` vs `ERR_MODULE_NOT_FOUND`），所以
  Bun 的启动失败会被说成「没分类」。两种措辞现在归到同一个类别。

- **可切换不等于等价。** 能力表里的八条差异都是**实测**的，其中两条是**静默失效**
  （Bun 接受 `--env-file-if-exists` 与 `--use-system-ca` 却什么都不做）。所以切换
  之后有三件事**不由用户决定**：

  - 字体准备**始终跑在 Node 上**（Bun 忽略 `--use-system-ca`，冷缓存下会连不上
    上游字体源）；
  - **Web 开发服务器始终跑在 Node 上**（它是 Vite 进程，不是本仓库的服务）；
  - watch 参数**按运行时选**（Bun 没有 `--watch-preserve-output`，传了直接起不来）。

  其余的差异对使用者不可见，因为**代码里没有运行时分支**：SQLite 适配器两边
  同一份，HTTP 层两边同一份。

- **API 镜像现在携带两个运行时。** Bun 按官方发布件的 **SHA256** 固定（musl 版，
  与 Alpine 基础镜像匹配），下载后校验，不匹配就**构建失败**而不是悄悄装一个别的
  东西。`RUNTIME` 环境变量选择运行时，默认 `node`；健康检查用同一个运行时执行
  探针文件，因此容器给出的健康结论出自真正在服务的运行时。

- **本 ADR 不改变部署路径。** 仓库仍然不携带平台清单（ADR 0029）；容器镜像与
  健康检查契约不变，变的是镜像里**多了一个可选的运行时**。

## 实施与验收证据

- 启动器：`scripts/run.ts`（进程处理）与 `scripts/lib/run-launcher.ts`（纯语法）。
- 测试：`scripts/run.test.ts`（7 个语法用例）、`scripts/run-launcher.integration.test.ts`
  （Node 4 个 + Bun 4 个真实运行时用例）。
- 脚本改造：`apps/api/package.json` 的 9 个脚本。
- 解析器同步：`scripts/test-all.ts`、`scripts/lib/test-inventory.test.ts`、
  `scripts/worker-env.test.ts`（后者用启动器语法读取被测脚本）。
- 实测（Node 24.23.0 与 Bun 1.4.5，同一份夹具）：现有文件被加载；缺失文件被跳过；
  shell 环境胜过文件；后一个文件胜过前一个；退出码由脚本自己给出。
- T3 试点：`bun scripts/test-bun.ts web-http` → **564/564**（与
  `node scripts/test.ts web-http` 的 564/564 相同，54 个文件相同）。
  Bun 下的 `api-unit` 组为 **899/899**。
- T3 扩展：`bun scripts/test-bun.ts root` → **3785 个用例、3309 通过、0 失败、
  476 跳过**（425 个文件）。同一份文件集合、同一组数字，在 **Node 24.23.0 下也是
  3785/3309/0/476**——两个运行时跑的是**同一批用例**，跳过的那 476 个也逐条一致
  （只有 PostgreSQL 变体在没有 `TEST_DATABASE_URL` 时才跳过）。
  第一次跑这个组时是 **10 个失败**，逐个查清之后分成两类：
  **9 个**是「用 `process.execPath` 起子进程、而 `process.execPath` 在 Bun 下
  是 Bun」——那些测试断言的是 Node 的行为（`node --test` 的发现规则、
  `node --watch` 的崩溃处理、`preflight` 的版本要求），现已改为显式要 Node；
  **1 个**是上面那个 Bun 的 `String.raw` 缺陷。**没有一条断言被削弱。**
- Bun 门禁在 CI 上第一次跑失败，三类失败的根因与修复见上面那条；修完之后本地
  重跑两个门禁，两边都是 **3785 个用例、3309 通过、0 失败、476 跳过**
  （Bun 297.13s / Node 437.34s，425 个文件）。
- 工具链：`bun install`（带 pnpm 锁文件）成功，三个 patch 均被应用，
  补丁后的 `prettier` 可运行、`vite` 可构建；`bun install --frozen-lockfile`
  在 `bun.lock` 存在时通过。
- Node 回归门禁全绿：3757 个用例、3278 通过、0 失败、479 跳过；
  `lint` / `typecheck` / `format:check` / `knip:deps` / `audit` /
  `openapi:check` / `contract:check` / `slices:check` / `build` /
  `test:routes` / `fonts:check` 全部退出码 0。
- T4 观测：`pnpm runtime:parity` 起两个真的 API 进程（Node 与 Bun），打同一串
  **12 条**请求（成功路径、401、404、405、被拒的 body），比对状态码、响应体、
  关键响应头与结构化日志的事件名与次数：**两个运行时逐条一致，零差异**。
  工具本身有**反向对照**：把响应改成按运行时不同，它立刻报出这一条差异并以
  退出码 1 结束——否则「没有差异」这句话没有意义。
- PostgreSQL 路径同样并排跑过：`--provider=postgres` 让两个运行时各自拥有一个
  schema（数据相同，只有运行时不同），实测也是**零差异**。
- T5 实测（Node 24.23.0 与 Bun 1.4.5）：

  - **切换本身**：`node scripts/run.ts --nw-runtime bun …` 起 Bun，
    `bun scripts/run.ts --nw-runtime node …` 起 Node，`NW_RUNTIME=bun` 对整棵
    进程树生效，选项胜过变量；找不到的运行时**报错并给出补救**（而不是回退）。
    集成测试 `scripts/runtime-switch.integration.test.ts` 用**真实运行时**双向验证。
  - **能力表**：八条差异逐条实测（`--env-file` 的缺失文件行为、`--env-file-if-exists`
    的静默失效、`--watch-preserve-output` 不存在、`--use-system-ca` 静默失效、
    `node:sqlite` 两边同面、`String.raw` 的非 ASCII 转义、测试运行器的隔离与
    超时差异）。
  - **API 自报家门**：`api.runtime_identity` 事件在两个运行时下**名字相同**，
    只有 `runtime` / `runtimeVersion` / `runtimePath` 三个字段不同，因此 parity 的
    事件名与次数比较仍然逐条一致。
  - **镜像**：API 镜像同时携带 Node.js 与按校验和固定的 Bun；`RUNTIME` 选择运行时；
    健康检查探针是**文件**（`apps/api/healthcheck.mjs`），仓库自己的守卫用两个
    运行时各跑一遍（15 个用例），CI 再用**同一个镜像**在 Bun 下起一次容器并从
    容器外探测 `/ready` 与健康状态。
- 未完成：Windows 上的 `node:sqlite` 句柄缺陷仍未验证。
