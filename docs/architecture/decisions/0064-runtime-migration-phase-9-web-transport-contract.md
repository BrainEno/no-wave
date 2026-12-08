# ADR 0064: Web 层自己拥有协议错误的答案，两个运行时的线上字节一致

- Status: Accepted
- Implementation: Done
- Date: 2026-12-08
- 关联：[ADR 0063](0063-runtime-migration-phase-8-api-transport-contract.md)、[ADR 0062](0062-runtime-migration-phase-7-connection-lifecycle-and-web-tier-parity.md)、[ADR 0060](0060-runtime-neutral-launcher-and-staged-bun-migration.md)

## 上下文

ADR 0063 把 **API 层**的传输层契约定下来了：协议错误由传输层回答，判据是**解析器
拒绝了什么**，答案等**解析器说完**再上线。

**Web 层**从来没有被这样问过。Web 层的**答案**被比较过（ADR 0062 的
`pnpm runtime:web-parity`），Web 层的**连接纪律**也被统一过（ADR 0062 末段），
但是**传输层本身**——那些**根本到不了应用**的请求——从来没有被并排对照过。

这一阶段先把它问出来。方法是**裸 socket**：拿 `node:net` 直接写字节，因为
`fetch` 的连接池会把要测的东西藏起来，而连接池正是两个运行时不同的地方。

### 一、Web 层**没有**接管 `clientError`，于是**运行时**拥有协议错误

`clientError` 是 `node:http` 里「解析器拒绝了这个请求」的**标准出口**。Web 层
（`apps/web-rr/server.ts`）从来没有监听它，于是这个答案由**运行时**给出，而两个
运行时给出的方式不同。

而 Web 层比 API 层**更糟**一层：API 层的应用有自己的 `400` 信封可以顶上来，Web
层的应用是 React Router，它对「请求根本没到」的回答是**框架自己的** `404`/`405`。

### 二、实测：**9 处**线上字节不同

新增 `pnpm runtime:web-wire-parity`（两个生产 Web 进程，一个 Node、一个 Bun，一串
裸 socket 请求），第一次跑出 **9 处**差异：

| 位置 | Node | Bun |
| --- | --- | --- |
| 状态行（`200`） | `HTTP/1.1 200 `（**短语为空**） | `HTTP/1.1 200 OK` |
| 状态行（`405`） | `HTTP/1.1 405 `（**短语为空**） | `HTTP/1.1 405 Method Not Allowed` |
| 星号形式 | 应用答案（带 4 个浏览器安全 header） | canonical `400`（**不带**安全 header） |
| 星号形式的请求 id | **没有** | 有 |
| 畸形 chunk 的 `allow` | **没有** | 有（`GET, HEAD`） |

**状态行**那一处最刺眼：Node 写出来的是 `HTTP/1.1 200 `——短语的位置上是**空的**。
原因在 `node:http`：`writeHead(200, "OK", headers)` 会把 `statusMessage` 设成
`"OK"`，但 `writeHead(200, headers)`（**两参数**形式）**不会**——而 React Router 的
`sendResponse` 走的是**三参数**形式，中间那个短语来自 Fetch `Response` 的
`statusText`，默认是**空字符串**。Bun 则**自己**按状态码补上标准短语。

于是一模一样的应用，一模一样的请求，两个运行时给出**两个状态行**。

### 三、canonical 答案**带上了应用的 header**

修好状态行之后还剩 5 处，根因是另一个，而且更微妙：

- **Node**：解析器在**应用的 handler 之前**就抛出了解析错误——应用**根本没跑**，
  response 上**没有**任何 header。
- **Bun**：应用的 handler **先跑完**，然后解析器才抱怨。于是应用的
  `Allow: GET, HEAD` 已经**挂在 response 上**了。

而 `writeHead(status, headers)` 是**合并**语义：它**不会**清掉之前 `setHeader` 设过
的同名 header。于是 Bun 的 canonical `400` **带着应用的 `allow`** 上线，Node 的
canonical `400` **不带**。

同一个协议错误，两套 header 集合。

## 决策

### 26. Web 层自己拥有协议错误的答案

`apps/web-rr/server.ts` 现在监听 `clientError`，并且**自己**写答案：

- **解析器拒绝的请求**：Web 层自己的 `400`，`content-type:
  application/json; charset=utf-8`，`cache-control: no-store`，`connection: close`，
  `content-length`，以及 Web 层自己的错误信封
  `{"error":{"code":"BAD_REQUEST","message":"The request could not be parsed."}}`，
  外加 `x-request-id`。
- **星号形式的目标**（`OPTIONS *`）：**应用**回答同一个协议错误——和 ADR 0063 的
  API 层同一条规则。Node 的解析器**接受**它（交给应用），Bun 的解析器**拒绝**它
  （传输层回答）；要让两个运行时一致，就不能让答案取决于「解析器放不放行」。

新增 `packages/web-http/src/protocol.node.ts`（`@no-wave/web-http/protocol`），
里面是 Web 层的传输层守卫。

### 27. 守卫包住 `writeHead`、`write` 和 `end` **三个**出口

只包 `writeHead` 和 `end` **不够**：Bun 的压缩中间件会**自己**调
`this.writeHead(this.statusCode)`（**单参数**形式），那一次调用绕过了守卫对
「参数里带短语」的判断，状态行就又空了。

所以守卫包住**三个**出口：

- `writeHead`：把**第一次**调用的参数**留着**，并且在消息没到齐时**不上线**；
- `write`：消息没到齐时把 body **缓冲**起来（写 body 就等于把 header 推上线，而
  header 正是解析器可能还要换掉的东西）；
- `end`：同上。

第一次 `writeHead` **胜出**：后来的调用不覆盖它——否则应用的 `405` 会被传输层的
`400` 顶掉，或者反过来。

### 28. 「消息到齐了」不是 `request.complete`，而是**两个信号合起来**

`request.complete` 说解析器是否把消息读完了，但它对**没有 body** 的消息**太晚**：
运行时只在请求流结束时才设它，而一个**不读 body** 就回答的 handler 跑在那一刻
**之前**。所以在 handler 里，`complete` 对一个普通 `GET` 仍然是 `false`——一个
拿它当判据的传输层会把**每一个**无 body 的答案都扣住不放。

判据改成两个信号合起来：

- **没有声明 body**（无 `content-length`，或 `content-length: 0`）→ 消息在 header
  齐的那一刻就**到齐了**。`content-length: 0` 是「声明没有 body」，**不是**一个
  body——反向代理和 API 网关会给无 body 的请求加这个 header。
- **声明了 body** → 消息在解析器说 `complete` 时才到齐。

### 29. canonical 答案**顶掉**应用的 header

`writeHead` 是**合并**语义，所以 canonical 答案在写出去之前，先把 response 上
**已经有的 header 全部摘掉**（`clearResponseHeaders`）。

这不是洁癖：Bun 的路径上应用**先跑**，应用的 header 已经挂上去了；Node 的路径上
应用**没跑**，response 是干净的。摘掉之后，两条路径给出的是**同一套 header**。

同样的道理，星号形式的 canonical 答案在**设置浏览器安全 header 之前**写出——
否则 Node 的答案带 4 个安全 header 而 Bun 的不带。

### 30. 状态行带**标准**短语

Bun 按状态码补标准短语，Node 写调用方给的那个（没给就是空的）。于是短语由
**传输层**补上（`standardReasonPhrase`），调用方自己给了短语就**用它自己的**。

状态行是答案的一部分，而两个运行时给出两个状态行，就是两个答案。

### 31. 传输层要在**协议层**对照，因为那正是差异所在

新增 `pnpm runtime:web-wire-parity`：两个**生产** Web 进程（一个 Node、一个
Bun），一串**裸 socket** 请求，比对**线上字节**（状态行、header 集合、body、连接
是否关闭）。

- 比对 header **集合**而不是顺序。
- 易变的部分先归一化：`date`、`keep-alive`、`vary`，以及 header 与 body 里的 uuid。
- 每次比较都**断言具体的差异**，而不是断言「没有差异」——比较逻辑最容易出的错
  就是**悄悄地把不等当成相等**，而那种门禁比没有门禁更糟。比较逻辑本身有**单元
  测试**（`scripts/lib/web-wire-parity.test.ts`）。

### 32. Web 层也**一条连接一个答案**

客户端多发字节时（声明 7 字节却发 8 字节），解析器会把它当成下一个请求的开头
而报错——在 Bun 下，那本来会在同一条连接上写出**第二个**答案。解析器弄坏的连接
**关掉**（它已经不同步，不能复用）。

## 后果

- **正面**：那 9 处差异变成 **0 处**。12 个探针在两个运行时下**逐字节一致**，
  包括状态行的短语、`x-request-id`、canonical 答案的 header 集合。
- **正面**：畸形 chunk、未知 transfer-encoding、非法 content-length 现在得到的是
  **Web 层自己的** `400 BAD_REQUEST`（带错误信封），**不是**框架的 `404`/`405`。
- **正面**：`OPTIONS *` 在两个运行时下得到**同一个**答案。
- **正面**：**状态行**在两个运行时下一致。一个只看状态行的客户端（代理、监控、
  日志抓取）不再因为部署了哪个运行时而看到不同的东西。
- **正面**：canonical 答案**不再**带着应用的 header——`Allow: GET, HEAD` 不再出现在
  一个「请求根本没到」的 `400` 上。
- **正面**：`server_listening` 现在报**真正在监听**的端口，而不是**配置**的端口。
  `PORT=0` 时配置端口是 `0`，而一个说 `port: 0` 的日志行是在说谎——照着它连的人
  连不上。
- **代价**：消息没到齐的请求，它的答案**晚一点**上线（等解析器说完）。
- **代价**：canonical 答案会**摘掉** response 上已有的 header。对一个**真的**到了
  的请求，这没有影响（canonical 答案只在解析器拒绝时写）。
- **代价**：多一次并排对照要跑两个生产 Web 进程，约几秒。
- **不变的部分**：代码里**仍然没有运行时分支**。守卫在两个运行时下是同一段代码、
  同一句判断。

## 被否决的方案

- **让两个运行时各自保留自己的默认行为**：那正是缺陷本身。同一串畸形字节得到两种
  契约，而**没有任何一道闸门**会知道。
- **在比较里把状态行归一化掉**：状态行是答案的一部分。归一化掉它，这道闸门就再也
  看不见 `HTTP/1.1 200 ` 这种答案了。
- **只包 `writeHead` 和 `end`**：Bun 的压缩中间件会自己调 `writeHead`，那一次调用
  会绕过守卫对短语的判断。
- **用 `request.complete` 当「消息到齐」的判据**：它对无 body 的请求**太晚**，会把
  每一个普通 `GET` 的答案都扣住。
- **让 canonical 答案合并应用的 header**：那正是 Bun 侧多出 `allow` 的原因。
- **在比较里把 `allow`、`x-frame-options` 之类**列成「可忽略」**：它们**不是**噪声，
  它们是**答案不一样**的证据。把差异归一化掉，闸门就再也看不见这类缺陷了。
