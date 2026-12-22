# 客户端接口覆盖度检查

Status: active

> 范围提示：本文只回答"客户端要的接口服务端有没有"。范围更大的审视——作为一个文学/长文发布平台，服务端还缺哪些能力——见 [`platform-capability-backlog.md`](./platform-capability-backlog.md)，其中第一项「关注流 `GET /api/v1/me/feed`」已落地。

**目的**：回答两个问题——服务端 `/api/v1` 是否已经覆盖 Flutter 移动客户端
([BrainEno/flutter-blog](https://github.com/BrainEno/flutter-blog)) 的全部接口需求，以及它是否满足当前前端（React Router `apps/web-rr`，共享 UI 在 `packages/web-ui`）的需求。

**结论（摘要）**：

- **路由级覆盖 30/30**：Flutter 客户端调用的 30 个 `client.*Json` 调用点，每一个都能在 `apps/api/src/transport/rest/routes.ts` 的路由表里找到对应项，且请求/响应字段与 `apps/api` 的序列化器一致。
- **当前前端无缺口**：两个前端通过 `packages/web-http` 使用 16 个接口族，全部已实现。
- **真实缺口 4 项 + 2 项观察**：见下方「缺口清单」。P1（登录状态下修改密码）、P2（修改邮箱）、P3（媒体 `src` 语义 + API 侧别名）、P5（路径位寻址的命名与文档）**均已关闭**；只剩 P4（孤儿媒体回收）需要你先定策略。

**检查方法（以及没有做什么）**：静态交叉核对。把 Flutter 客户端 `lib/core/nowave/nowave_api_client.dart` 与 5 个 remote data source 里的全部调用点逐一列出，再对照 `routes.ts`（43 个 route id）、对应 handler、`bodies.ts` 的字段级校验、以及 `http.ts` 的分页与长度上限。**沙箱内没有 Flutter/Dart 工具链，因此没有运行客户端，也没有做客户端与服务端的联调**；下面每条结论都对应到具体文件与行号，凡是没跑过的检查都会明确标注。

> Flutter 客户端自己的迁移审计 `docs/supabase-to-nowave-migration.md` 独立列出了同一批待办（其中 G2 是「修改邮箱/密码」，G3 是「`/me` 里的 email 未使用」），与本表互为佐证。

## 覆盖矩阵

状态列：✅ 已覆盖并字段兼容；⚠️ 已覆盖但有语义注意事项（见 P3）；❌ 缺失。

### 身份与会话

| Flutter 调用 | 服务端路由 | 状态 |
|---|---|---|
| `POST /auth/register` | `auth` action `register` | ✅ |
| `POST /auth/login` | `auth` action `login` | ✅ |
| `POST /auth/refresh` | `auth` action `refresh` | ✅ |
| `DELETE /me/session` | `me.session` | ✅ |
| `GET /me` | `me` | ✅（G3：客户端未使用返回的 `email`，服务端已返回，不是缺口）|
| `GET /me/profile`、`PUT /me/profile` | `me.profile` | ✅ |
| 修改密码 | —— | ❌ → **P1 已实现** `PUT /me/password` |
| 修改邮箱 | —— | ❌ → **P2 已实现** `PUT /me/email` |

### 文章

| Flutter 调用 | 服务端路由 | 状态 |
|---|---|---|
| `GET /articles?locale&query&limit&offset` | `articles` | ✅ |
| `GET /articles/:slug` | `articles.item` (GET) | ✅ |
| `POST /articles` | `articles` (POST) | ✅ |
| `PUT /articles/:articleId` | `articles.item` (PUT) | ✅ |
| `DELETE /articles/:articleId` | `articles.item` (DELETE) | ✅ |
| `GET /me/articles/deleted` | `me.deleted-articles` | ✅ |
| `POST /articles/:id/restore` | `articles.restore` | ✅ |
| `GET /articles/:slug/related` | `articles.related` | ✅ |

字段层面：客户端 `uploadBlog` 发送 `{title, contentBlocks, contentBlocksVersion: 0, publish, locale, tagIds}`，`updateBlog` 额外必带 `slug` 与 `publish`，删除后返回墓碑；`nowave_article_codec.dart` 产出的 v0 块（`id` + `image{src}` / `paragraph{text}`，封面取第一个图片块）与 `apps/api/src/domain/article.ts` 的 v0 规则一致。分页常量 `kBlogPageSize=10`、`kMaxSearchResults=50`、`_kListLimit=100`、`_kRelatedLimit=6` 都落在 `parsePagination` 的 1–100 与 `MAX_ARTICLE_OFFSET` 之内。

### 评论、点赞、标签、作者、媒体

| Flutter 调用 | 服务端路由 | 状态 |
|---|---|---|
| `GET /articles/:slug/comments` | `articles.comments` | ✅ |
| `POST /articles/:slug/comments`（带 `Idempotency-Key`）| `articles.comments` | ✅ |
| `PATCH /comments/:id`（修改自己的评论，[ADR 0031](../architecture/decisions/0031-comment-edits.md)）| `comments.item` (PATCH) | ✅ |
| `DELETE /comments/:id` | `comments.item` | ✅ |
| `GET /articles/:slug/like` | `articles.like` (GET) | ✅ |
| `PUT /articles/:slug/like` | `articles.like` (PUT) | ✅ |
| `GET /me/liked-articles` | `me.liked-articles` | ✅ |
| `POST /tags`、`GET /tags`、`GET /tags/:slug/articles` | `tags`、`tags.articles` | ✅ |
| `GET /authors/:userId`、`GET /authors/:userId/articles` | `authors.item`、`authors.articles` | ✅ |
| `POST`/`DELETE /users/:userId/follow` | `users.follow` | ✅（参数名是 `username`，实际按 UUID 解码，见 P5）|
| `POST /me/media`（原始字节）| `me.media` | ✅ |
| `GET /api/v1/media/:id` | `media.item` | ⚠️ P3 |

## 服务端有、客户端还没用到的能力

以下都不是缺口，只是 Flutter 客户端尚未消费：通知（`me/notifications*` —— 服务端已支持 `cursor` 向旧通知翻页，见 [通知收件箱分页](./notification-inbox-pagination.md)；Flutter 目前只请求最近一页）、会话与私信（`conversations*`）、分类（`categories*`）、标签/分类的写与删（`taxonomies`、`taxonomies.item`）、`GET /users` 与 `users/:id/followers|following`、`GET /me/articles`、`POST /me/email-verification`，以及 `auth` 的 `forgot-password` / `reset-password` / `verify-email`。

## 当前前端（apps/web-rr + packages/web-ui）的需求覆盖

两个前端只通过 `packages/web-http` 访问 17 个接口族：`me`、`me/feed`、`me/email-verification`、`me/media`、`me/notifications*`、`me/sessions*`、`me/following`、`me/followers`、`me/comments`、`articles*`、`articles/:slug/comments`、`articles/:slug/like`、`users/:userId/follow`、`authors/:userId`、`conversations*`（收件箱、会话、消息分页及发送）、`auth/*`、`mail`。全部已实现，**没有缺口**。唯一的共同注意事项是 P3。

**`mail`（账户邮件能力）已接入**（ADR 0073）：服务端新增 `GET /api/v1/mail`，公开回答 `{ enabled, provider, ready, reason }`——运维是否打开了开关、选了哪一种出口、**现在**真的能发信吗、不能的话为什么。共享行为在 `packages/web-http/src/mail.ts`（`handleMailCapabilityRequest`：只收 GET、不带会话、API 不可达或答案不可解析时一律回答"发不了"而不是"大概能发"），`apps/web-rr` 侧是 `/api/mail` 资源路由；三个恢复页与 `/account` 的 loader 读这个能力，而不是只读 `MAIL_ENABLED` 这个布尔值。

这一项是给**访客**用的：有了它，页面能在访客还没有账号时就说明"本站已启用邮件但发送服务还没配好"，而不是显示"请查收邮箱"然后什么都没有。

**`me/following`、`me/followers`、`me/comments`（我的互动）已接入**（ADR 0072）：服务端这三个端点**不接受账户 id**，账户来自已验证的会话——与 `me.feed` 同一条规则、同一个理由：读者自己的关系图只属于那个读者。共享行为在 `packages/web-http/src/interactions.ts`（`handleMyFollowGraphRequest` / `handleMyCommentsRequest`：只收 GET、locale/limit/cursor 在边缘校验、cookie 转 Bearer 转发），`apps/web-rr` 侧是三个资源路由。页面是 `/interactions` 与 `/en/interactions`，走和 `/account`、`/feed` 相同的私有页模式——loader 只决定渲染外壳还是跳登录，列表由浏览器带 cookie 取。

代理会带一个**钉住的账户**前置条件头（`x-expected-interaction-actor`），BFF 用**同一个**令牌对着 `/me` 核对；不匹配时回答 `409 ACCOUNT_CHANGED`，而不是把另一个账户的行显示出来。信箱那一套用的是同一个前置条件的另一个名字（`x-expected-messaging-actor`），两者现在共用 `packages/web-http/src/expected-actor.ts` 里的同一个实现。

`me.comments` 的每一行带着作品的 `articleSlug`、`articleTitle` 与 `articleStatus`：客户端能显示「这条评论在哪里」与「那篇作品还在不在」，不必为每一行再发一次请求。**作品被撤回时评论仍在，`articleStatus` 是 `deleted`**——撤回的是作品的公开地址，不是读者写的字。

**`conversations*`（私信）读写已接入**（#198）：共享行为在 `packages/web-http/src/messages.ts`。读侧提供收件箱、会话头和消息分页，写侧提供 `POST /conversations` 与 `POST /conversations/:id/messages`；会话 ID、分页参数、参与者及消息正文在边缘校验。页面为 `/messages` 与 `/messages/:id`，作者主页也提供预填收件人的入口。目前页面只发起一对一对话，API 和代理仍支持最多 20 个传入参与者。输入用户 ID 时需要核对：现有 API 不验证 ID 一定对应已存在的用户。

按 `docs/architecture/rest-idempotency.md`，两个写入都要求 `Idempotency-Key`。浏览器为一次意图生成随机键，代理只验证和透传；无论网络异常、401、服务端失败还是响应无法解析，同一正文及同一个键都被保留供重试。若编辑了尚未确认的请求，页面阻止带旧键提交新内容，提供恢复原内容或明确放弃请求的选择；409 也需要明确放弃后才能开始新的意图。API 对解析后的消息字段计算指纹，对会话的参与者集合排序后计算指纹，**不是**对原始 JSON 字节计算。代理拒绝未 trim 的正文，页面在首次发送前 trim。

待确认的键和内容目前只保存在打开的页面内，不写入本地存储；刷新或关闭页面后不会自动恢复。登录链接在新标签页打开以保留原页面，重试时应使用同一账户（API 的幂等键按账户隔离）；如离开页面前没有收到结果，应先检查会话，再决定是否重新发送。这不是跨页面重载的持久化重试保证。

浏览器调用 `/api/authoring/inbox*` 别名，确保 `/api/authoring` 范围的访问 Cookie 被带上，而不必每次都旋转 refresh token；原有 `/api/inbox*` 路径仍可用。私信写入和登录的同源检查支持可信 TLS 终止代理传入的 `X-Forwarded-Proto`；部署的边缘代理必须覆盖客户端提供的该头。

**`PUT /conversations/:id/read`（会话标已读）已接入**：成功加载非空线程后，读者可以明确点击「将全部标为已读」。接口不接受最后看到的消息游标，而是推进服务端的会话已读水位，因此未加载的历史消息及请求期间先于标记完成的消息也可能被标记；界面先解释这个范围，不在打开或翻页时自动标记。按钮单次在飞，只有 API 返回 `{data:true}` 才报告成功；401 提示新标签页登录原账户，403/404 和网络/异常响应各有提示且不清除草稿。失败不自动重试，因为下一次请求可能覆盖更多消息；返回收件箱时重新读取服务端的未读数，不做本地乐观归零。

**存储顺序与升级边界**（[#206](https://github.com/BrainEno/no-wave/issues/206)）：新写入使用会话内持久化消息序号与成员已读水位，而非比较时间戳。同一会话的发送和标记串行化：标记提交后写入的新消息即使同毫秒或时间戳更早，也会计入未读。消息分页和最后一条消息按持久化顺序；返回的 `createdAt` 仍是记录的时间，不保证严格递增。升级保留旧时间戳算法算出的已有未读数，无法事后判断旧的同时间戳漏计；旧记录不做猜测。API 仍是整段标记，并非只标记读者看到的消息；部署前必须执行[停写升级和迁移日志处理](../architecture/conversation-read-order.md)。

### 私信的一处 API 不对称，单独记下来

同一个「你不是这段会话的成员」的情况，两个端点给不同答案：

| 端点 | 非成员时 |
| --- | --- |
| `GET /conversations/:id` | `404 NOT_FOUND`（与「不存在」不可区分） |
| `GET /conversations/:id/messages` | `403 FORBIDDEN` |

404 那条是对的：会话 id 可被猜测时，成员身份不该可被探测出来。403 那条等于确认了「这个 id 确实是一段会话」——对一个已经拿到 id 的非成员透露了一比特本可以不给的信息。

代理**原样转发**这两者，不做归一。把 403 改写成 404 会让这个差异从任何读代码的人眼前消失，而真正该修它的地方是 API，不是代理。界面把两者都呈现为「找不到这段对话，或者你不在其中」，因为对读者来说这就是同一件事；但它不谎称 API 回了 404。

**`me/feed`（关注流）已接入**（#198）：共享行为在 `packages/web-http/src/feed.ts`（`handleFeedRequest`：只收 GET、locale/limit/offset 在边缘校验、cookie 转 Bearer 转发），`apps/web-rr` 侧是 `api.feed.ts`。页面是 `/feed` 与 `/en/feed`，走和 `/account` 相同的私有页模式——loader 只读 **session marker**（不带凭据、只回答「这个会话还能不能续」）来决定重定向到登录还是渲染外壳，列表本身由浏览器带 cookie 从 `/api/feed` 取。

这里最要紧的一组区分是**三个看起来一样的状态**：`401`（未登录，显示登录链接）、**空数组**（已登录但没关注人、或关注的人没新作品）、**读取失败**（显示重试，绝不能显示成空列表）。空列表是对读者「关注图」的断言，把它当成「读坏了」或反过来，都会让读者据此做错事。契约测试与组件守卫都专门钉住了这条，且 401 分支的断言写在分支体内部——早先一版把 `setState` 的搜索放在了全文范围内，匹配到了注释，于是代码坏掉时测试仍然通过。

**`users/:userId/follow`（关注）已接入**（#198）：共享行为在 `packages/web-http/src/follows.ts`（`handleUserFollowRequest`：只收 POST/DELETE、写请求的 exact-Origin 检查、目标 id/locale 形状校验、无 body 转发；`handleAuthorProfileRequest`：`GET /api/authors/:userId` 的读代理）。`apps/web-rr` 侧是两个资源路由，都必须在 `app/routes.ts` 里登记才生效。界面是 `AuthorFollow`，用在作者页名字下方。

关注与收藏有一处**接口形状不同**，值得记住原因：收藏在 API 里是一个 `PUT {liked}` 布尔状态，关注是一段**关系**（`POST` 建立、`DELETE` 解除）。代理照抄各自的形状，没有把关注改写成布尔接口——`docs/architecture/rest-idempotency.md` 已经记录两者都收敛，包装一层只会在 API 之外多出第二个定义。

作者页有一个容易漏掉的事实：它是服务端渲染的，而 `loadAuthorPage` 调用内容 API 时**不带 cookie**，所以 HTML 里的 `isFollowing` 对所有人都是 `false`——包括正在关注该作者的读者。计数是公开的、两种情况下都正确；布尔值只能由浏览器带着自己的 cookie 去 `GET /api/authors/:userId` 才知道。`AuthorFollow` 因此在拿到答案之前一直禁用按钮。

**`articles/:slug/like`（收藏）已接入**（#198）：共享行为在 `packages/web-http/src/likes.ts`（`handleArticleLikeRequest`：GET/PUT 方法限制、写请求的 exact-Origin 检查、slug/locale 形状校验、1 KiB 有界 body、`liked` 必须是真正的布尔值），`apps/web-rr` 侧只有 `app/routes/api.articles.$slug.like.ts` 一个薄绑定。界面是共享的 `ArticleLike`（`packages/web-ui`），放在正文结束之后、评论之前：乐观更新、失败回滚、未登录时给登录链接而不是报错、同一时刻只允许一个写请求在飞。

在此之前这个接口在表里是 ✅ 但**没有任何 Web 调用方**——一个只对"已经知道它存在"的客户端可用的能力，不算是发布过的功能。

**`me/sessions*`（多设备管理）已接入**：共享行为在 `packages/web-http/src/account.ts`（`handleAccountSessionsRequest` / `handleAccountSessionEndRequest` / `handleAccountOtherSessionsEndRequest`：方法、写请求的 exact-Origin 检查、id 形状校验、cookie 令牌转发），`apps/web-rr` 侧只有 `app/lib/account-proxy.ts` 里三个薄绑定和两个资源路由；界面在共享的 `AccountPanel`（`packages/web-ui`）里新增「登录的设备」一节：列出在线会话、标记「这台设备」、可逐台结束或一次结束其他全部。

## 缺口清单

### P1 登录状态下修改密码 —— 已实现（本轮）

`AUTH_ACTIONS` 原本只有 register/login/refresh/logout/forgot-password/reset-password/verify-email，缺少「已登录用户改密码」。数据层其实已经就绪：`setIdentityPassword` 与 `revokeIdentitySessions` 都在 identity 端口上。本轮补的是用例、路由与两端接线。（两者后来合并成一个端口方法 `replaceIdentityPassword`：改密与吊销必须在同一事务内完成，见 ADR 0018。）

- `PUT /api/v1/me/password`，body 恰为 `{currentPassword, newPassword}`；新密码按注册规则（≥12 字符），旧密码错误返回 `401`，body 多一个字段直接 `400`。
- **语义：改密码保留发起请求的那个会话，吊销账号的其他全部会话**，响应 `revokedSessions` 是被登出的设备数。重置密码（`auth/reset-password`）相反，吊销全部——因为它没有任何设备证明过什么。保留的那个会话由访问令牌的 `sid` 声明指认（`jti` 是令牌 id，每次刷新都会换，见 ADR 0018）。
- 限流：每账号 5 次 / 15 分钟，每来源地址 20 次 / 15 分钟。
- 新增端口方法 `findIdentityCredentials`：凭据单独取，账号记录（`findIdentityAccountByUserId`）里永远不带密码哈希。
- 前端：共享行为在 `packages/web-http/src/account.ts`（`handleAccountPasswordChangeRequest`：仅接受同源 PUT、4 KiB 有界 body、转发到 `api/v1/me/password`），两个框架各一个薄适配；「我的账户」页面新增修改密码表单，两个前端共用同一个 `AccountPanel`。这也是**邮件关闭时唯一能改密码的路径**——找回密码依赖邮件，而邮件默认关闭。

### P2 修改邮箱 —— 已实现（本轮）

`identity` 端口原先没有 `setIdentityEmail`，所以这一项既有接口缺口也有数据层缺口。现在补上了：

- `PUT /api/v1/me/email`，body 恰为 `{password, email}`：**必须提供当前密码**——谁掌握了邮箱，谁就掌握了这个账号的找回途径，所以仅有会话不能搬走它。
- 新邮箱按注册规则规范化（trim + 小写），唯一；被别的账号占用 → `409`。
- **改完之后地址变成「未验证」，但不强制重新验证，也不发邮件**：验证不 gate 任何功能（未验证照样登录、写作、发布），而邮件默认关闭，强制走邮箱等于把改地址变成一件做不到的事。想验证的话，账户页原有的「发送验证邮件」按钮照旧可用。
- **不吊销任何会话**：改地址不是换凭证，已登录的设备仍然是本人的设备。
- 请求当前已在使用的邮箱 → `200` 且验证状态不变（不是一次变更，不该让它丢掉已有的证明）。
- 限流：每账号 5 次 + 每来源地址 20 次 / 小时。
- 数据层：新增端口方法 `setIdentityEmail`，SQLite 用 `UPDATE OR IGNORE`（唯一索引裁决），PostgreSQL 用 `NOT EXISTS` 守卫 + 唯一违反兜底，并发下同一地址只有一个赢家。
- 前端：`handleAccountEmailChangeRequest` 在 `packages/web-http`，两个框架各一个薄适配；账户页新增「修改邮箱」表单，成功后直接用响应里的新地址刷新显示。

### P3 媒体 `src` 是应用相对路径 —— 不是缺陷，是语义

上传返回的 `src` 是 `/api/media/<id>`（`apps/api/src/application/media-assets.ts`），因为前端提供 `GET /api/media/:id` 转发到 API 的 `/api/v1/media/<id>`。所以 Web 用 `src` 是对的；直接访问 API 的 Flutter 需要自己拼 `/api/v1/media/<id>`，它也正是这么做的。**建议不要改 `src`**：`packages/web-ui/src/components/authoring/article-editor.tsx` 的正则只接受 `/api/media/<uuid>`，改动会破坏它以及已存内容。

**已在本轮解决**：API 现在直接应答 `GET /api/media/<id>`——它在路由解析之前被重写成 `/api/v1/media/<id>`，因此走的是同一个 handler、同一套方法限制（`405 allow: GET`）与同一套缓存头，不是第二份实现。这样直连 API 的客户端可以直接使用正文里的地址，而 `src` 的形状保持不变。语义本身写在 `apps/api/README.md` 的「Media addresses and the application-relative `src`」一节。

### P4 孤儿媒体回收 —— 运维项

`media-assets.ts` 里写明「孤儿清理是运维后续项」：没有删除接口、资源不可变、每次上传都是新 id，于是未被引用的上传会一直累积。需要决定回收策略（例如定时扫描未被任何 `contentBlocks` 引用的资产）。

### P5 同一路径位两种寻址 —— 文档 + 兼容性

`/articles/:x` 只有一个路径位：GET 取 slug（`decodeSlug`），PUT/DELETE 取文章 id（`decodeUserId`）。`authors.*` 与 `users.follow` 原先声明 `param("username")`，但那里从来不是用户名（系统里没有用户名字段），实际传的是用户 id——只是名字有误导性。

**已在本轮解决（命名 + 文档，不改行为）**：

- 路由表参数名改正：`users.follow`、`users.relationships`、`authors.item`、`authors.articles` 的 `username` → `userId`；`articles.item` 的 `slug` → `article`（这个位置承载两种标识符，`slug` 只对 GET 成立；`articles.like` / `comments` / `related` 全是 slug，名字保持 `slug`）。
- `apps/api/README.md` 新增「Path parameters: which identifier each method takes」表格，逐个路径位写明每个方法用哪种标识符。
- 顺带纠正上一轮描述里的一处不准确：`decodeUserId` **不校验 UUID 形状**，它只做路径段解码与边界检查（可解码、非空、≤300 字符、无首尾空白）——标识符是不透明字符串，形状不做校验，不认识的标识符由存储层回答 404。这一点已写进 README 与该函数自己的注释，避免后来者误以为它是一道校验。

### P6 观察项，不是缺口

- 注册/登录的按 IP 限流默认 20/小时，在运营商 NAT 后面可能误伤（e2e 已把该值调到 60）。
- 没有设备令牌接口；将来要做推送时再加。

## 下一步

只剩 **P4 孤儿媒体回收**：资产不可变、没有删除接口、每次上传都是新 id，所以没有被任何正文引用的上传会一直累积。需要你先定策略——定时扫描回收（运维脚本）还是给一个受控的删除接口——再决定实现。

P1 / P2 / P3 / P5 均已关闭，无需再排。
