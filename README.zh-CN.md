# no-wave —— 新产品实现

> **语言 / Language:** **简体中文** · [English](./README.md)
>
> 两版内容同步维护；若翻译与源码或英文原版有歧义，请以源码及 [English](./README.md) 为准。
>
> 第一次使用？直接看[快速开始](#quick-start)，或阅读完整的[本地开发](#local-development)说明。

本仓库是 no-wave Web 与 API 产品的独立实现。旧项目只作为功能与行为参考，不需要保留或照搬其代码。

**名称说明。** `no-wave` 是项目、仓库与包 scope 的名称，也是本地资源的前缀；无浪潮 / No Wave 是面向读者的品牌。详见[名称与关系](docs/development/names.md)。

## 目录

- [快速开始](#quick-start)
- [产品与工程方向](#product-and-engineering-direction)
- [当前实现状态](#current-implementation-status)
- [环境要求](#prerequisites)
- [Node.js 还是 Bun：选择运行时](#nodejs-or-bun-choosing-the-runtime)
- [用 Bun 跑完整条链路](#running-the-whole-chain-under-bun)
- [持久化运行时与部署建议](#persistence-runtime-and-deployment-guidance)
- [可观测性](#observability)
- [本地开发](#local-development)
- [其他检查与命令](#other-checks-and-commands)
- [PostgreSQL 集成测试](#postgresql-integration-tests)
- [数据库与 URL 配置参考](#database-and-url-configuration-reference)
- [CI](#ci)
- [术语说明](#lexical-note)

<a id="quick-start"></a>

## 快速开始

日常开发请**优先使用本地数据库**。这条路径不需要 Docker，也**不会消耗 Neon 额度**。

```sh
corepack enable                    # 只需一次；当 pnpm 不在 PATH 时执行
pnpm install --frozen-lockfile
pnpm setup:local                   # 生成 .env.local：SQLite + 随机的 JWT secret
pnpm db:migrate                    # 创建 apps/api/data/no-wave.sqlite
pnpm dev                           # API :4000 + worker 探针 :4001 + Web :3000
```

在另一个终端验证整条链路：

```sh
pnpm check:local
```

如果写作台提示“已发布”，但公开页面看不到，且本机没有邮箱/SMTP 服务，可以直接跑：

```sh
pnpm verify:publish
```

它会启动一次性本地栈，补齐公开页面所需的作者资料，通过 Web 写作台代理发布，
匿名读回文章，并打印文章页与作品目录链接。用
`pnpm verify:publish --keep` 可以保留栈和链接，用 `--api-url` / `--web-url`
可以验证已经启动的链。详见[无邮箱服务验证发布可见性](docs/development/local-development.md#41-publishing-visibility-without-mail)。

`pnpm dev` 会打印安全的数据库摘要，例如：

```text
persistence  SQLite (apps/api/data/no-wave.sqlite)
```

重置、排错以及可选的 Docker PostgreSQL 步骤见[本地开发](#local-development)。

<a id="product-and-engineering-direction"></a>

## 产品与工程方向

产品面向华语文学与数字艺术的阅读、发表空间。新产品要保留旧产品的人文科节奏、阅读重量与中文优先的表达，同时让跨设备体验更轻、更容易被感知为一个完整产品。

设计是与工程并列的一等工作流，而不是实现完成后再补的装饰。设计语言需要在大规模实现前写清楚；当前唯一的 Web 实现是 `apps/web-rr` 的 React Router 应用，而视觉设计系统仍处于概念阶段。相关文档见[UI 设计系统（概念阶段）](packages/web-ui/docs/UI_DESIGN_SYSTEM.md)，其中把已完成的技术决定与视觉提案分开记录。

实现刻意保持为**全栈 pnpm monorepo**：一个 Web 应用、一个 API 服务，加上共享契约与 UI 基础组件。这让架构在拆分成多服务之前仍可审读。API 是带有明确应用层边界的模块化单体，因此未来即使拆分服务，也不必先重写 HTTP 契约或 Web 应用。

品牌文案与首篇文章已经是中文优先；面向用户的 UI 文案集中在 `packages/web-ui/src/lib/ui-copy.ts`，因此扩展语言主要是数据工作，而不是重写页面。编辑器路径也已落地：Lexical 提供成熟的编辑行为，项目把自定义工作集中在发表流程、中文排版与呈现上。旧行为从 Next.js 页面迁移到框架无关的共享包，这也是移植工作最终只保留一个框架的原因。

审核工具、分析与实时客户端仍未完成。依赖邮件的邮箱验证和密码找回**已经实现，但默认关闭**，需要运维设置 `MAIL_ENABLED` 才会启用；它们不是“尚未实现”。详见[账户邮件：开启前不会发送](docs/operations/mail-setup.md)。图片上传需要配置 `MEDIA_S3_*` 对象存储；未配置时媒体写入会返回 `503`。

<a id="current-implementation-status"></a>

## 当前实现状态

- 本地 Web/API 链路、REST API 契约测试与设计语言文档均已就位。
- 身份生命周期、资料编辑、文章/评论发表、通知收件箱、审核角色检查、Web 认证 Cookie 边界均已实现。
- 注册会在同一事务里创建默认作者资料，新发布的作品因此有公开署名；写作台可查看并修改笔名。
- 后端身份生命周期仍是初版：邮件验证/找回**默认关闭**，审核工具、实时客户端与外部推送尚未完成；正式上线前仍需一轮安全加固。
- 当前 Web UI 是唯一的 React Router 实现，功能可用；视觉设计仍是概念阶段，不是已完成的设计系统。
- API 认证使用 Bearer token。浏览器通过同源 Web 路由认证并取得 HttpOnly Cookie，浏览器代码不会把长期 token 放在 local storage。
- 旧的 `API_GRAPHQL_URL` 与 `NEXT_PUBLIC_SITE_URL` 已移除（#350），不再读取。REST API 地址使用 `API_BASE_URL`，站点地址使用 `SITE_URL`。新代码必须使用 `/api/v1` REST 路径；见 [REST 幂等性](docs/architecture/rest-idempotency.md)。

结构化工程审查、架构决定与路线图分别见 [docs/audit](docs/audit)、[docs/architecture/decisions](docs/architecture/decisions) 和 [docs/roadmap](docs/roadmap)。

<a id="prerequisites"></a>

## 环境要求

- **Node.js 24.x**，由 `package.json#engines` 与 CI 固定。使用 SQLite 时建议 **24.15.0 或更新版本**，因为更早的小版本中 `node:sqlite` 仍是 Release Candidate API。
- **pnpm 10**，由 `packageManager` 固定。若 `pnpm` 不在 `PATH`，先执行一次 `corepack enable`。
- **Docker Desktop / Docker Engine**：仅可选的本地 PostgreSQL 配置与容器镜像检查需要。默认的 SQLite 路径不需要 Docker。
- **Bun 1.4.5 或 1.4 线上的更新版本**：**仅当**你打算让整条链路跑在 Bun 上时才需要。默认每个角色都跑在 Node.js 24.x 上，所以 Bun 是替代选项而不是前置条件——但它是**受支持**的替代选项，[整条链路](#running-the-whole-chain-under-bun)可以跑在它上面。用 `npm install --global bun@1.4.5` 或 `curl -fsSL https://bun.sh/install | bash` 安装，然后用 `bun --version` 确认。最低 **1.4.5**，因为正是这个版本学会了读 `pnpm-workspace.yaml` 并应用本仓库的四个本地补丁。

### 两个包管理器：pnpm 与 Bun

本仓库用 **pnpm** 安装，这一点没有改变。`pnpm-lock.yaml` 是仓库构建与发布用的锁文件，
CI 用 `pnpm install --frozen-lockfile` 安装。

Bun 是安装同一棵树的**第二种、同样受支持**的方式。`bun.lock` 与 `pnpm-lock.yaml` 并排提交，
`package.json` 里带着 Bun 从 `pnpm-workspace.yaml` 投影出来的字段（`workspaces`、`overrides`、
`patchedDependencies`、`packageExtensions`、`trustedDependencies`），因此一份 checkout 不必先
被"迁移"就能用 Bun 安装。

|                       | pnpm                             | Bun                                  |
| --------------------- | -------------------------------- | ------------------------------------ |
| 锁文件                | `pnpm-lock.yaml`                 | `bun.lock`                           |
| 安装                  | `pnpm install --frozen-lockfile` | `bun install --frozen-lockfile`      |
| 磁盘上的 store        | `node_modules/.pnpm`             | `node_modules/.bun`                  |
| 读取的 workspace 文件 | `pnpm-workspace.yaml`            | `pnpm-workspace.yaml`（自 1.4.5 起） |
| 四个本地补丁          | 已应用                           | 已应用（自 1.4.5 起）                |

两份锁文件都不是本仓库从另一份推导出来的：两者都由同一个 `pnpm-workspace.yaml` 和同一个
`package.json` 解析得到，而 `pnpm bun:check` 证明用 Bun 解析会让 `pnpm-lock.yaml` **逐字不变**。

<a id="nodejs-or-bun-choosing-the-runtime"></a>

## Node.js 还是 Bun：选择运行时

本仓库的每个服务默认跑在 **Node.js** 上，你要求时也可以跑在 **Bun** 上。运行时是一个
**选择**，而不是代码的分叉：入口相同、配置相同，而且——这正是重点——**线上的答案**
也相同。迁移本身见 [ADR 0060](docs/architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md)，
API 的传输层契约见 [ADR 0063](docs/architecture/decisions/0063-runtime-migration-phase-8-api-transport-contract.md)，
Web 层的见 [ADR 0064](docs/architecture/decisions/0064-runtime-migration-phase-9-web-transport-contract.md)。

### 切换整条本地链路

```sh
pnpm dev                    # Node.js —— 默认
pnpm dev --runtime bun      # Bun
NW_RUNTIME=bun pnpm dev     # 同样的选择，只是写在环境里
```

`--runtime` 在命令行上指定运行时，`NW_RUNTIME` 在环境里指定；命令行优先。
`pnpm dev --runtime bun` 把 **API** 与 **通知 worker** 换到 Bun 上。Web 层的**开发**
服务器**故意留在 Node.js 上：它是 Vite 进程，而 Vite 的插件宿主是 Node.js API。
`pnpm runtime:inventory` 会列出哪些角色可切换、哪些固定。

两个运行时的 **watcher** 有一处差别会影响到角色的关闭流程，所以两个运行时下角色的
做法一致：**释放完所有资源后，角色自己结束自己的进程**。Node 的 watcher 把程序放在
独立进程里，程序干完活就结束；Bun 的 watcher 在 POSIX 上把程序放在 **watcher 自己的
进程**里，watcher 的文件句柄会让程序一直活着——在 Windows 上它同样让程序活着。Bun
还会在收到 reload 信号时立刻替换那个进程，于是 reload 会把需要多步完成的异步关闭
**截断**——**监管方**要求关闭时，两个运行时下的关闭报告都是完整的；reload 的报告则
不是。在 Windows 上**两个**运行时都不会等关闭做完：那里没法把信号投递给另一个进程，
`SIGTERM` 直接终止程序。
`pnpm runtime:doctor` 会在你这台机器上把差异逐条量出来；
[ADR 0060](docs/architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md)
记录了这些差异。

### 用 Bun 启动 Web 服务器

**Web 服务器**（`apps/web-rr/server.ts`）是部署时运行的入口。先构建客户端——服务器提供
的是构建产物，不是源码：

```sh
pnpm build                                  # 在仓库根目录执行
cd apps/web-rr
bun server.ts                               # Bun
node server.ts                              # Node.js
```

也可以走启动器，它会解析运行时，并以**同样的方式**为两个运行时加载环境文件：

```sh
cd apps/web-rr
node ../../scripts/run.ts --nw-runtime bun server.ts
NW_RUNTIME=bun node ../../scripts/run.ts server.ts
```

部署场景**建议用启动器**：它在两个运行时下以同样方式加载 `.env` 与 `.env.local`，而
且当请求的运行时没装时，它报的是**一句话**而不是一次 spawn 失败。服务器在
`server_listening` 这行日志里自报家门——`runtime`、`runtimeVersion`、`runtimePath`
与 `nodeCompatVersion`——所以读日志的人不必猜。

同样地，从仓库根目录用 Bun 跑 API 与 worker：

```sh
NW_RUNTIME=bun pnpm --filter @no-wave/api start
NW_RUNTIME=bun pnpm --filter @no-wave/api worker:notifications
```

API 自己的 package 脚本本来就走启动器，所以 `NW_RUNTIME` 不需要改命令就能传到它们。

### 看看两个运行时到底哪里不同

```sh
pnpm runtime:doctor       # 差异，逐条在这台机器上量出来
pnpm runtime:inventory    # 哪些角色带运行时、哪些能切换
pnpm runtime:capabilities # 证明能力表还成立
```

`pnpm runtime:doctor` 会列出每一处差异和仓库对它的回答——环境文件的语义、watch 的
开关、SQLite 驱动的接口面、证书库——并标明每一条是**被探针量过**的，还是**只是写下
来**的。`pnpm runtime:capabilities` 就是那个探针：它在两个运行时下逐项测量，和表里
写的对比，**不一致就以非零码退出**。升级运行时之后跑它。`pnpm runtime:capabilities
--only watch` 只测一项能力。

闸门报告**四种**状态，它们之间的区别正是重点：

| 状态      | 含义                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **PASS**  | 两个运行时下都测了，全部吻合。                                                                                                 |
| **FAIL**  | 测了，有东西不吻合。报告会指出是哪个值、期望是什么、差别在哪。                                                                 |
| **SKIP**  | **这个平台测不了**，问题**从未被问过**。报告会逐条列出跳过了哪些能力，并在末尾说明——跳过的检查**永远不会**读起来像通过的检查。 |
| **ERROR** | 测量**做不成**：探针抛了、运行时挂了、或者根本没起来。                                                                         |

**没有测到**的字段、**类型错误**的值、**没有结果**的探针、**执行失败**的探针，是四件
不同的事，四件都**不允许**通过。SQLite 释放探针报告数据库的**文件实际**发生了什么——
`released`、`busy`（已报告的 Bun-on-Windows 缺陷：文件仍然被锁住）、`failed` 或
`unknown`——因为退出码无论文件被释放还是被锁住都是 0，它在这件事上什么也没说。这个
探针**只在 Windows 上**测：POSIX 上**开着的文件也能删**，所以那个问题在别的平台上
根本没有答案。闸门还会把两个运行时
**互相比**，所以**没人写下来的差异**同样会被报告，哪怕表里已经写明了一处已知的差异。

`pnpm runtime:parity` 比较两个运行时**回答**了什么；`pnpm runtime:api-wire-parity` 与
`pnpm runtime:web-wire-parity` 比较那些**根本到不了应用**的请求在**线上字节**上的
差别。

有两条探针是**被 Windows 作业实测纠正**的，纠正写在**期望**里，而不是藏在代码里。
SQLite 关闭探针原先问的是「`close()` 抛不抛异常」，而缺陷说的是**文件**被锁住，
于是探针改成问「关掉之后文件能不能被删掉」——量到的答案是这个缺陷在 Bun 1.4.5 上
**不再复现**，因此两个运行时现在都被要求报 `released`，文件一旦又被锁住，闸门就会
失败。watch 探针原先把文件放在临时目录的**短拼法**里，而运行时把它们解析成**长拼法**，
Bun 的 watcher（按字符串比较路径）因此认为「自己工作目录之内的文件」在目录之外；
探针现在让文件、工作目录与解析出来的路径**只有一种拼法**。

实测还量出一件事：**平台本身就是答案的一部分**。Bun 的 `--watch` 重启在 POSIX 上是
「把运行中的进程换成同一个程序的新映像」（那儿有 `execve`，进程号不变），在 Windows
上只能**另起一个**（那儿没有 `execve`）。于是期望表里有了 `windows:`——它在 Windows
上**整体替换**通用期望；静态能力表里「两个运行时答得是否一样」由**行为**
（`behaviour`）决定，而不是由**句子**决定，所以 doctor 在 Windows 上**不再**报告
一条并不存在的差异。

平台也会**改变差别的形状**：`watch-exit` 这条能力在 POSIX 与 Windows 上都存在——
Bun 的 watcher 在两个平台上都让程序活着，而 Windows **另外**加上一条：那里没法把
信号投递给另一个进程，所以两个运行时都不会等一次完成的关闭。

<a id="persistence-runtime-and-deployment-guidance"></a>
<a id="running-the-whole-chain-under-bun"></a>

## 用 Bun 跑完整条链路

这是用 [Bun](https://bun.sh) 运行 no-wave 的**标准、完整流程**：安装、配置、数据库、API、
Web 层、测试，以及每一项出问题时怎么办。

**pnpm 保留。** pnpm 仍然是本仓库的包管理器——`pnpm-lock.yaml` 是仓库构建与发布用的锁文件，
CI 用 `pnpm install --frozen-lockfile` 安装。Bun 是**第二种、同样受支持**的安装与运行方式，
不是替代品：`bun.lock` 与 `pnpm-lock.yaml` 并排提交，描述的是同一批 manifest。这里没有删掉
或削弱 pnpm 路径的任何一步。

### 1. 前置条件

| 需要什么    | 版本                                   | 为什么                                                                                               |
| ----------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Node.js** | **24.x**（`package.json#engines`、CI） | 仍然是必需的：`node scripts/preflight.cjs`、构建工具链，以及测试的参照运行器都是 Node 的。           |
| **pnpm**    | **10**（`packageManager`）             | 仓库安装所用的包管理器。若不在 `PATH`，先 `corepack enable`。                                        |
| **Bun**     | **1.4 线上的 1.4.5 或更新版本**        | Bun 链路的运行时。`npm install --global bun@1.4.5`，或 `curl -fsSL https://bun.sh/install \| bash`。 |
| **Docker**  | 可选                                   | 仅 PostgreSQL 配置需要。默认的 SQLite 路径不需要。                                                   |

```sh
node --version      # v24.x
pnpm --version      # 10.x
bun --version       # 1.4.5 或更新
```

> **Bun 1.4.5 是最低版本，原因是具体的。** Bun 是在 **1.4.5** 上学会读 `pnpm-workspace.yaml`
> 的——workspace 通配、`overrides`、`patchedDependencies` 与受信任的依赖。更早的 Bun 会消费
> `pnpm-lock.yaml`，却**不应用**本仓库的**四个本地补丁**，于是工具链会静默地用一个与应用
> 不同的 glob 引擎运行。Bun 1.4.5 会应用它们，而 `pnpm patches:check` 会在装好的那棵树上
> 验证这一点，无论它是谁装的。

### 2. 用 Bun 安装

```sh
bun install --frozen-lockfile
```

它按已提交的 `bun.lock` 装出那棵树。同一棵树也可以由 pnpm 装出来：

```sh
pnpm install --frozen-lockfile
```

**两棵树在磁盘上不同，在内容上等价。** pnpm 的 store 在 `node_modules/.pnpm`，Bun 的在
`node_modules/.bun`；两者对带 scope 的包名扁平化方式相同。本仓库的每个工具对两者都可用——
补丁检查尤其会同时搜索**两个** store，所以无论哪棵树装的，`pnpm patches:check` 都是同一条命令。

装完立刻验证：

```sh
pnpm patches:check     # "All 4 repository patches are applied to the installed tree."
```

### 3. 让两份锁文件保持同步

Bun 的锁文件与 manifest 镜像是**生成产物**，仓库会检查它们是否仍与 manifest 一致：

```sh
pnpm bun:check         # 用 Bun 解析并比对；有漂移就退出非零
pnpm bun:lock          # 重新生成 bun.lock 与 package.json 里的镜像
```

`pnpm bun:check` **不会**留下被修改的工作树：它解析、比对，然后把已提交的文件放回去。
它同时也是"**Bun 的解析不影响 pnpm 的锁文件**"这一点的检查——若 Bun 的解析改动了
`pnpm-lock.yaml`，检查就会失败。

### 4. 配置

配置对两个运行时**完全相同**，也由同一条命令生成：

```sh
pnpm setup:local
```

它写出 `.env.local`：SQLite provider、生成的 `AUTH_JWT_SECRET`，以及一个**独立的**
`BFF_CLIENT_ADDRESS_SECRET`——地址桥接密钥**绝不**复用 JWT 密钥。写了什么、怎么重置，见
[本地开发](#本地开发)。

### 5. 数据库

```sh
pnpm db:migrate        # 创建 apps/api/data/no-wave.sqlite
```

迁移跑在启动它的那个运行时上，产出的 schema 是同一个。

### 6. 整个产品，跑在 Bun 上

```sh
pnpm stack:check:bun    # 启动、逐项探测、停止；退出码 0 表示每一项检查都通过
pnpm stack:start:bun    # 同上，但保持运行直到 Ctrl+C
```

这一条命令就是 **Bun 上的整条链路**：构建 Web 客户端、迁移数据库，然后启动 API、Web 服务器
以及（配了 PostgreSQL 时）通知 worker——**每一个子进程都在 Bun 上**。随后它像访客那样走一遍
产品：注册、通过 Web 层的 Cookie 边界登录、写作并发表、把已发表的页面当作服务端渲染的 HTML
读回来、以第二位读者身份评论，最后排空通知外箱。它用了哪个运行时会在报告之前打印出来，也
在 `--json` 的载荷里。

等价的写法，如果你想写得更明确：

```sh
pnpm stack:check --runtime bun     # 命令行指定运行时
NW_RUNTIME=bun pnpm stack:check    # 环境变量指定运行时
```

`--runtime` 优先于 `NW_RUNTIME`。默认行为不变：`pnpm stack:check` 仍然跑在 Node.js 上，
与此前完全一致。

### 7. 开发：API 与 worker 跑在 Bun 上

```sh
pnpm dev --runtime bun      # API 与通知 worker 跑在 Bun 上
```

Web 层的**开发**服务器**故意留在 Node.js 上**：它是 Vite 进程，而 Vite 的插件宿主是 Node.js
API。**生产**的 Web 服务器可以跑在 Bun 上，见
[用 Bun 启动 Web 服务器](#用-bun-启动-web-服务器)。

### 8. 测试跑在 Bun 上

测试套件用 `node:test` 写。Bun 用自己的 runner 跑这些文件，文件清单来自与 Node runner
**同一份发现逻辑**，因此两个 runner 执行的是**完全相同**的文件。

```sh
bun scripts/test-bun.ts root        # 整个 root 组
bun scripts/test-bun.ts api-unit
bun scripts/test-bun.ts api-integration
bun scripts/test-bun.ts web-http
bun scripts/test-bun.ts web
```

或者用 package 脚本：

```sh
pnpm test:bun:full        # bun scripts/test-bun.ts root
pnpm test:bun             # bun scripts/test-bun.ts web-http
```

**Node 仍然是门禁。** `pnpm test` 未改，是 CI 强制的那一条。Bun 的运行是**第二意见**：它先得
是绿的，才值得被信任——目前它是绿的，实测结果见
[本仓库上的 Bun](#本仓库上的-bun)。

### 9. 出问题时

| 现象                                                                                | 含义                                                                                    | 怎么办                                                                                                                                          |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Bun is not available. Put bun on PATH, or point NW_BUN_BINARY at the binary.`      | 请求的运行时没装，或 `NW_BUN_BINARY` 指的不是可执行文件。                               | 装 Bun 1.4.5，或改对路径。这个错误在**任何东西被启动之前**就抛出，所以不会留下半启动的栈。                                                      |
| `bun.lock does not match the manifests.`                                            | manifest 变了，但 `bun.lock` 没有重新生成。                                             | `pnpm bun:lock`，然后提交结果。                                                                                                                 |
| `<package> is installed without the repository's patch.`                            | 那棵树不是从已提交的 manifest 装出来的——通常是装了一半，或者 Bun 早于 1.4.5。           | `pnpm install --frozen-lockfile`（或 `bun install --frozen-lockfile`），再跑 `pnpm patches:check`。                                             |
| `pnpm-lock.yaml changed while Bun resolved the manifests.`                          | 两个管理器对那棵树的描述不一致。这永远不该发生。                                        | 跑 `pnpm install --frozen-lockfile`，再 `pnpm bun:lock`，并把输出开成 issue。                                                                   |
| Bun 下 API 启动时没有带上本地配置。                                                 | Bun 接受 `--env-file-if-exists` 却**静默忽略**它——这个旗标什么都不加载，也不报错。      | 通过 `scripts/run.ts` 启动该角色（`NW_RUNTIME=bun pnpm --filter @no-wave/api start`），它在两个运行时下加载 `.env` 与 `.env.local` 的方式相同。 |
| watcher 在 Ctrl+C 时不退出。                                                        | Bun 的 watcher 在 POSIX 上把程序放在 **watcher 自己的进程**里，于是它一直占着文件句柄。 | 角色会自己应对：释放完所有资源后，角色自己结束自己的进程。`pnpm runtime:doctor` 会在你这台机器上逐条打印这个与其它差异。                        |
| `bun install` 警告 `expected a version, a tag, a git repository or a tarball URL`。 | `package.json` 里的 `packageExtensions` 镜像用了 Bun 用不了的 specifier。               | 用 specifier map（`"@no-wave/glob-match": "*"`）。`workspace:*` 与数组在那里不被接受。                                                          |

### 本仓库上的 Bun

下表是**本次实现**的实测数据：同一台机器、同一棵树、同一份负载、每行同一条命令。
Node.js 是 **24.19.0**，Bun 是 **1.4.5**（`1.4.5+a7733435c`），Linux x64，**2 核**。

根组每个运行时跑了**三轮、交替进行**，用同一棵 pnpm 装出来的树，机器上没有别的负载：
Node.js **655.9 / 633.2 / 637.5 s**（中位数 637.5），Bun **422.8 / 418.9 / 443.7 s**
（中位数 422.8）。最后一对是最终代码；前两对取自实现仍在收尾的阶段，三对互相吻合。

| 负载                                       |     Node.js |         Bun |                 差异 |
| ------------------------------------------ | ----------: | ----------: | -------------------: |
| **root 测试组** —— 4315 个用例，463 个文件 | **637.5 s** | **422.8 s** | **−33.7 %（1.51×）** |
| `api-unit` 组 —— 969 个用例                |      99.0 s |      47.8 s |              −51.7 % |
| `web-http` 组 —— 623 个用例                |      55.8 s |      22.2 s |              −60.2 % |
| `web` 组 —— 335 个用例                     |     121.9 s |      82.5 s |              −32.3 % |
| **冷装** —— 空 store，完整依赖树           |   **8.0 s** |   **2.4 s** |    **−70 %（3.3×）** |
| Web 构建                                   |      15.3 s |      13.6 s |                −11 % |
| **API 冷启动**到 `/health`                 | **1180 ms** |  **561 ms** |            **−52 %** |
| Web 冷启动到 `/`                           |     1387 ms |      774 ms |                −44 % |

**"有没有明显提升"的答案是：有——在主导开发者日常的负载上有，在没有的地方没有。**

- **测试套件快约三分之一**，而且两轮结果**完全一致**：4315 个用例、**3833 通过、0 失败、
  482 跳过**、463 个文件，两个运行时都一样。
- **冷启动快约一倍**，这是平台休眠之后用户能感觉到的差别。
- **Web 构建只快约 10 %**，因为 Vite 构建的主体是运行时改变不了的工作。
- **稳态吞吐是唯一一行"取决于谁在问"的。** API 的 `/health` 只有几百微秒的工作量，所以
  在 2 核机器上客户端与服务端共用瓶颈：

  | 服务端      |           Node.js 客户端（c=8） |                   Bun 客户端（c=8） |
  | ----------- | ------------------------------: | ----------------------------------: |
  | **Node.js** | 2653–2822 rps，p50 2.07–2.13 ms | 10 780–11 306 rps，p50 0.64–0.66 ms |
  | **Bun**     | 3603–3904 rps，p50 1.58–1.65 ms |      17 073–17 678 rps，p50 0.43 ms |

  **读列，不读格**：Bun 服务端对 Node 客户端多答 **+36 %**，对 Bun 客户端多答 **+58 %**；
  而**客户端**对数字的影响远大于服务端——所以一个不注明客户端的吞吐数字不是测量。

**怎么复现。** 根组每个运行时一条命令，用同一棵树：

```sh
time node scripts/test.ts root        # Node.js
time bun scripts/test-bun.ts root     # Bun，同样的文件、同样的发现逻辑
```

安装那一行需要空 store——先 `rm -rf node_modules ~/.local/share/pnpm/store
~/.bun/install/cache`，因为热 store 量的是缓存而不是安装器。冷启动的数字来自
`pnpm stack:check` 与 `pnpm stack:check:bun`，它们会打印每个角色应答所用的时间。

**一条值得知道的差异。** 在 Bun 下，一个**取消了 HTTP 请求并立刻退出**的进程，在它的退出被
报告之前**到不了对端**：对端的"连接已关闭"事件会晚到一小会儿。Node 的 teardown 在退出被
报告时已经到达对端。产品不受影响——socket **确实**被取消了，**确实**到达了对端——但断言
对端视角的测试必须**等**那个事件，而不是假定它已经发生。
`apps/api/src/infrastructure/monitor-process.test.ts` 在等待的地方写明了这一点。

## 持久化运行时与部署建议

`DATABASE_PROVIDER` 选择运行时适配器：

- `sqlite`（默认）使用 Node 内置 SQLite 驱动与本地文件。
- `postgres` 使用 `pg`、`DATABASE_URL` 以及 `apps/api/migrations/postgres` 下的版本化 SQL 迁移。

SQLite 是**本地开发**与单机安装的默认选择。由于 `node:sqlite` 仍是 Release Candidate API，**生产/服务器部署推荐 PostgreSQL**。SQLite WAL 不等于跨主机复制或高可用。运行边界、Node 升级回归要求，以及重新评估驱动选择的条件，见[持久化提供方部署建议](docs/deployment/persistence-provider-guidance.md)与 [ADR 0010](docs/architecture/decisions/0010-sqlite-first-and-online-provider-cutover.md)。

Neon 生产分支的 PostgreSQL URL、私有媒体存储与服务开通见 [Neon 部署与运维](docs/operations/neon-deployment.md)。**不要把该页当作日常本地开发流程**：它会把生产 URL 拉进 `.env.local`，而本地探针会写入数据。账户邮件（密码找回、邮箱验证）已经完成但**默认关闭**，只有运维在 `.env.local` 设置 `MAIL_ENABLED` 后才会发送；详见[账户邮件：开启前不会发送](docs/operations/mail-setup.md)。

## 定时维护

过期会话、已关闭的限流窗口，以及超过保留期的软删除作品，由一个一次性进程
`pnpm --filter @no-wave/api maintenance` 清理，预期由调度器每小时运行一次。
没有它，低流量实例永远不会清理：进程内那两次顺带的清扫只在有写入时才发生。调度
命令、边界参数与退出码见[定时维护](docs/operations/scheduled-maintenance.md)。

<a id="observability"></a>

## 可观测性

API 在 `/metrics` 输出结构化指标，并提供独立的 API/worker/Web 运维探针，以及文章、评论指标。`/metrics` 不会返回内部服务配置；见 [API 可观测性](docs/operations/api-observability.md)。健康检查与就绪检查会由本地链路和 CI 覆盖。

<a id="local-development"></a>

## 本地开发

### 推荐：本地 SQLite（不用 Neon，不用 Docker）

除非确实需要 PostgreSQL 的提供方一致性，否则都走这条路径。

1. 安装依赖：

   ```sh
   corepack enable
   pnpm install --frozen-lockfile
   ```

2. 生成局部环境文件：

   ```sh
   pnpm setup:local
   ```

   它会写入被 Git 忽略的仓库根目录 `.env.local`，内容为 `DATABASE_PROVIDER=sqlite`、`DATABASE_PATH=data/no-wave.sqlite`，以及随机生成的 48 字节 `AUTH_JWT_SECRET`。脚本不会覆盖已有文件；需要重新生成时使用 `pnpm setup:local --force`。

3. 显式执行迁移。`pnpm dev` 不会在启动时自动改 schema：

   ```sh
   pnpm db:migrate
   ```

4. 启动三个受监督进程：

   ```sh
   pnpm dev
   ```

   `pnpm dev` 会启动 API（`:4000`）、独立通知 worker（就绪探针 `:4001/ready`）与 Web（`:3000`），API/worker 共享同一持久化配置。它等待三个角色就绪，保留热重载，并用一次 `Ctrl+C` 停止整套进程；任一角色意外退出或持续失去就绪都会联动停止，不留下半套服务。`pnpm dev --check` 会额外跑连通性探针；`pnpm check:local` 可在第二个终端执行。详见 [通知 worker 运行契约](docs/operations/notification-worker.md)。

5. 验证链路：

   ```sh
   pnpm check:local
   ```

   探针按数据库 → API → Web 的依赖顺序检查。若不想写入，使用 `pnpm check:local --read-only`。

> **为什么本地优先？** `pnpm check:local` 会刻意创建一次性账号、资料和已发布文章。反复对 Neon/共享分支跑这一流程会浪费额度，也会把开发数据写进共享数据库。本地 SQLite 可随时丢弃、启动快，而且不需要任何凭据。

### 我的数据在哪里？

默认 SQLite 文件是 `apps/api/data/no-wave.sqlite`，WAL/SHM 文件与它放在同一目录。`DATABASE_PATH` 相对于 `apps/api` 解析，而不是仓库根目录。`pnpm dev` 打印的是**仓库相对路径**，既能定位文件，又不会在复制终端输出时泄露用户主目录：

```text
persistence  SQLite (apps/api/data/no-wave.sqlite)
```

本地 PostgreSQL URL 会打印已隐藏密码的 URL；若是**外部** URL，则打印 `PostgreSQL (external DATABASE_URL; host withheld)` 并提醒切回本地数据库。终端不会输出密码、完整 `DATABASE_URL`、Neon 主机名、token 或生产路径。

shell 中导出的变量优先于 `.env.local`，而 `.env.local` 被 Git 忽略。若要重置本地 SQLite，先停止 `pnpm dev`，删除 `apps/api/data/no-wave.sqlite*`，再执行 `pnpm db:migrate`。完整变量说明见 `.env.example` 与[本地开发与本地验证](docs/development/local-development.md)。

### 本地开发时避免 Neon

- 不要把 Neon 的 pooled / unpooled `DATABASE_URL`、`DATABASE_URL_UNPOOLED` 粘贴进 `.env.local`。
- 不要在 `pnpm dev` 之前运行 `neon env pull`；它可能用生产 URL 覆盖 `.env.local`。如果已经执行过，运行 `pnpm setup:local --force`。
- `pnpm setup:local --postgres` 会忽略从 shell 继承的外部 `DATABASE_URL`，改为写入一次性的本地 compose URL。
- 当 `DATABASE_URL` 或 `DATABASE_URL_UNPOOLED` 指向外部主机时，`pnpm dev` 会给出警告。看到警告后，清除两个变量并重新生成 `.env.local`：

  ```sh
  # macOS / Linux
  unset DATABASE_URL DATABASE_URL_UNPOOLED
  pnpm setup:local --force

  # PowerShell
  Remove-Item Env:DATABASE_URL, Env:DATABASE_URL_UNPOOLED
  pnpm setup:local --force
  ```

  重新打开一个终端也会清除仅在当前 shell 中导出的变量。

仅用于部署的 Neon 步骤请放在独立环境中，参考 [Neon 部署与运维](docs/operations/neon-deployment.md)，不要混进本地开发循环。

### 可选：Docker 中的本地 PostgreSQL

只有在需要 PostgreSQL 行为（连接配置、持久化 outbox，或集成测试数据库）时才使用。它仍然是本地数据库，凭据也仍是一次性值。

```sh
pnpm db:up                         # postgres:17-alpine + no_wave_dev + no_wave_test
pnpm setup:local --force --postgres
pnpm db:migrate
pnpm dev
```

`pnpm db:down` 停止容器但保留 volume；`pnpm db:reset` 停止容器并删除 volume。只有希望 `pnpm test` 同时跑 PostgreSQL 集成套件时，才取消注释 `.env.local` 中的 `TEST_DATABASE_URL`。绝不要把 `.env.local` 指向共享、预发布或生产数据库：探针会写入数据。

### 验证与排错

| 现象                                 | 可能原因                                       | 处理方式                                                                          |
| ------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `SQLite schema is not current`       | 尚未执行迁移。                                 | `pnpm db:migrate`。                                                               |
| `AUTH_JWT_SECRET is N bytes`         | secret 缺失或太短。                            | `pnpm setup:local --force`。                                                      |
| 认证路由返回 `503`                   | API 使用了无效 secret 启动。                   | 用有效的 `.env.local` 重启。                                                      |
| `4000` 或 `3000` 端口被占用          | 另一个开发进程还在运行。                       | 停止它，或设置 `PORT` / `WEB_PORT`。                                              |
| API 步骤通过但页面为空               | Web 仍在使用 fixture，或无法连到 API。         | 检查 `API_BASE_URL=http://127.0.0.1:4000`，再跑 `pnpm check:local`。              |
| `pnpm dev` 警告外部数据库            | shell 或 `.env.local` 中存在 Neon/共享 URL。   | 清除 `DATABASE_URL` / `DATABASE_URL_UNPOOLED` 并执行 `pnpm setup:local --force`。 |
| 请求 `localhost` 出现 `fetch failed` | `localhost` 解析到 `::1`，而 API 只监听 IPv4。 | 在 `API_BASE_URL` 中使用 `127.0.0.1`。                                            |

### 一条可移植命令

`pnpm stack:start` 会以普通 `node` 子进程启动 API、Web、迁移与 outbox drain，不依赖 Vercel service binding。`pnpm stack:check` 做同样的事，但会额外用一条命令验证整个栈。两者都只从文档中列明的变量组装环境，不继承整个 shell。默认配置会使用一次性的本地 SQLite 文件；运行前不要导出 Neon `DATABASE_URL`，因为 `stack:check` 会采用它。见 `scripts/portable-stack.ts`。

### 部署

本仓库只有一条部署路径，不再附带平台清单：两个容器镜像（`apps/api/Dockerfile`、`apps/web-rr/Dockerfile`）加上上面三个进程。CI 的 `container-image` 任务会构建这两个镜像、在同一网络启动、只靠 `API_BASE_URL` 打通两层，并从外部用 HTTP 探测；`portable-stack` 任务则不用 Docker 跑同一批进程。因此「部署的东西」就是「被测过的东西」——契约见 [可移植栈](docs/operations/portable-stack.md)，镜像细节见[容器镜像](docs/operations/portable-stack.md#container-images)。

`vercel.json` 已于 2026-11-07 删除（[ADR 0029](docs/architecture/decisions/0029-one-deployment-path.md)）：它把同样的三个工作负载声明为 Vercel Services，但本仓库从未真正部署过；一份没人运行的清单只是声明，不是配置。把容器托管到任何平台仍然可行，但要重新引入平台清单，需要一个真正跑过的部署来验证。

<a id="other-checks-and-commands"></a>

## 其他检查与命令

| 命令                                 | 作用                                                                                                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                     | 对所有 workspace 做类型检查。                                                                                                                                                 |
| `pnpm test`                          | 运行根级单元测试与 API 契约测试列表。                                                                                                                                         |
| `pnpm test:routes`                   | Web 路由级 smoke 检查。                                                                                                                                                       |
| `pnpm build`                         | 构建 React Router Web 应用。                                                                                                                                                  |
| `pnpm dev --api-only` / `--web-only` | `--api-only` 启动 API + worker；`--web-only` 只启动 Web（外部 API/worker 由外部管理）。                                                                                       |
| `pnpm dev --runtime node\|bun`       | 选择 API 与 worker 跑在哪个运行时上；`NW_RUNTIME` 做同样的事，只是写在环境里。                                                                                                |
| `pnpm dev --check --exit`            | 探针完成后停止全部受监督进程；CI 使用。                                                                                                                                       |
| `pnpm runtime:doctor`                | 列出 Node.js 与 Bun 的差异，逐条在这台机器上量出来。                                                                                                                          |
| `pnpm runtime:capabilities`          | 在两个运行时下测量每一项运行时能力；表过时了就失败。报告 PASS / FAIL / SKIP / ERROR 四种状态；跳过的能力**绝不**报成通过。`--json` 出机器可读结果，`--only <能力>` 只测一项。 |
| `pnpm runtime:inventory`             | 列出带运行时的角色，以及哪些能切换。                                                                                                                                          |
| `pnpm runtime:parity`                | 逐个请求比较两个运行时**回答**了什么。                                                                                                                                        |
| `pnpm runtime:api-wire-parity`       | 比较两个运行时下 API 的**线上字节**。                                                                                                                                         |
| `pnpm runtime:web-wire-parity`       | 比较两个运行时下 Web 层的**线上字节**。                                                                                                                                       |
| `pnpm check:local --read-only`       | 不写入数据，只验证链路。                                                                                                                                                      |
| `pnpm verify:publish`                | 无邮箱服务验证写作台发布可见性，并打印文章链接。                                                                                                                              |

<a id="postgresql-integration-tests"></a>

## PostgreSQL 集成测试

根级 `pnpm test` 可以在没有数据库的情况下运行：`apps/api/src/persistence/sqlite.test.ts` 会在本地执行，缺少 `TEST_DATABASE_URL` 时 PostgreSQL 套件会自行跳过。把 `TEST_DATABASE_URL` 指向**可丢弃**的数据库即可启用：

```sh
pnpm db:up
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/no_wave_test \
  pnpm --filter @no-wave/api test:integration
```

Windows PowerShell 需要先设置 `$env:TEST_DATABASE_URL`，再执行同一命令。运行迁移或集成测试时，`DATABASE_URL` 与 `DATABASE_URL_UNPOOLED` 都不得指向生产。

<a id="database-and-url-configuration-reference"></a>

## 数据库与 URL 配置参考

- `DATABASE_PROVIDER` 选择 `sqlite` 或 `postgres`；两者共用同一套 REST 契约。
- `DATABASE_PATH` 相对于 `apps/api` 解析，默认是 `data/no-wave.sqlite`；`:memory:` 仅适用于临时测试。
- `DATABASE_URL` 是 PostgreSQL 查询 URL。本地 PostgreSQL 请使用 `.env.example` 中的 compose 值。`DATABASE_URL_UNPOOLED` 是仅用于部署迁移的覆盖项。
- `DATABASE_AUTO_MIGRATE=true` 是一次性本地环境的便捷开关；文档流程仍显式执行 `pnpm db:migrate`。
- `API_BASE_URL` 告诉 Web 服务 API 在哪里。`pnpm dev` 会自动接线；本地链路不要把它指向远程 API。
- `POSTGRES_PORT` 可修改 `compose.yaml` 发布到主机的端口。
- 优先级为：shell 导出 > `.env.local` > 代码默认值。绝不要把共享、预发布或生产凭据写进 `.env.local`。

<a id="ci"></a>

## CI

CI 分阶段执行依赖安装、类型检查、Web/API 测试、路由 smoke、容器镜像 smoke、Playwright e2e、PostgreSQL 集成，以及本地链路任务（`pnpm dev --check --exit`）。Bun 侧的检查同样是门禁：`bun-pilot` 用 Bun 的 runner 跑测试套件，文件清单与 Node 完全一致；`bun-dev-chain` 直接在 Bun 的 watcher 下跑整条开发链（`pnpm dev --runtime bun --check --exit`，PostgreSQL 上跑 `--api-only` 那条）。开发链之所以要单列为门禁，是因为两个运行时的 **watcher** 在「程序跑在哪个进程里」上不同，而测试是直接启动角色的、不经过 watcher——于是这处差别对测试套件不可见，直到它跑到了开发者的终端上。**Windows 的能力门禁**同样是门禁：它在 Windows 上量两个运行时，而平台自身的限制会改变答案；它的失败写成 annotation，所以红灯仍然读得到。GitHub Actions 是唯一受支持的 CI；覆盖不完整的 GitLab 流水线已移除，避免误把较弱检查当成同等门禁。见 `.github/workflows/ci.yml`。推送 main 和指向 main 的 PR 会触发检查；同一 PR 的新提交会取消旧运行，不会取消 main 的运行。没有 PR 的分支不会触发该工作流。

<a id="lexical-note"></a>

## 术语说明

部分历史文档仍把 Web UI 称为“portability/content spike”。该 spike 已退役：`apps/web-rr` 是唯一的 Web 实现。设计系统文档是概念提案，不是第二个框架，也不是另一套已部署的 UI。

## 一条命令运行完整测试

先执行 `node scripts/preflight.cjs` 检查 Node 24，再安装依赖、启动 Docker，
运行 `pnpm test:e2e:install` 安装 Chromium，然后执行 `pnpm test:all`。
该命令依次运行根测试、生产 Web 测试、隔离 PostgreSQL 集成测试及两组隔离
SQLite 浏览器测试。PostgreSQL 使用随机本地端口和一次性容器，不使用或删除
开发者的 compose 数据卷；失败或中断时尝试清理。运行需要可用的 Docker 和
镜像下载权限。若清理失败，请按输出提示手动移除对应容器。

普通 `pnpm test` 没有配置 `TEST_DATABASE_URL` 时会跳过 PostgreSQL 集成测试，
也不运行 Web 行为测试和浏览器测试；不能视为完整测试。完整说明见英文 README。

## 许可证

本项目采用 [Apache License 2.0](LICENSE) 授权。
