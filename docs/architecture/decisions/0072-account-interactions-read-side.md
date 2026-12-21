# ADR 0072: 账户互动的读侧——我关注的人、关注我的人、我写的评论

- Status: Accepted
- Implementation: Done — `apps/api/src/domain/interactions.ts` 词汇与上限、`apps/api/src/application/persistence-ports.ts` 的 `listMyComments` 端口、SQLite 与 PostgreSQL 两个适配器、`apps/api/src/transport/rest/routes/interactions.ts` 的三个 GET handler、OpenAPI 的 `me.following` / `me.followers` / `me.comments` 操作、`packages/web-http` 的 BFF 代理与 `packages/web-ui` 的 `/interactions` 页面均已按本 ADR 实现；行为一致性由 `apps/api/src/transport/rest/interactions.integration.test.ts` 在两个 provider 上把门，页面解析规则由 `packages/web-ui/src/lib/interaction-lists.test.ts` 把门，页面的四种状态由 `packages/web-ui/src/lib/interactions-view.test.ts` 把门，BFF 契约由 `packages/web-http/test/interactions.test.ts` 把门，Node 与 Bun 的业务对照由 `scripts/runtime-business-parity.ts` 把门（CI 的 `bun-pilot` 作业在 SQLite 与 PostgreSQL 两条腿上各跑一次）。
- Date: 2026-12-20
- 关联：[ADR 0024](0024-authors-are-a-directory-not-a-side-effect-of-works.md)、[ADR 0026](0026-moderation-reports-and-appeals.md)、[ADR 0070](0070-production-messaging-semantics.md)

## 上下文

三条能力一直都在，但**读侧是缺的**：

- **关注**。写入侧（`POST` / `DELETE /api/v1/users/:userId/follow`）存在了很久，
  读别人的关注关系（`GET /api/v1/users/:userId/{relation}`）也存在。缺的是
  **自己的那一张图**：读者可以关注别人，可以看某一个人的关注者，却永远问不出
  「我关注了谁」——除非他已经知道对方的 id。
- **评论**。评论在它所属的作品上是可读的。但读者**自己写的**评论没有一张列表
  去找到它：想去改一句、想去撤一句，都得先记得那句话在哪一篇作品下，而那篇
  作品可能早就不去看了。
- **私信**。会话列表与消息历史都在。但「我的往来」这件事在产品上仍然散在三处：
  关注在作者页、评论在作品页、私信在信箱页。

缺口的共同点是**同一个账户的三面**没有聚到一处。读者要回答的问题是
「谁在读我，我又读了谁」，而这个问题的答案被拆散在三个页面里。

有三个约束必须在设计开始时写清楚：

- **账户是服务器的答案，不是调用方的参数。** 如果「我的关注」是一个带 id 的
  端点，那么知道 id 就能问别人的图——而关注关系是私密的。这条约束决定了
  这三个端点**不接受任何 id**：账户来自已验证的会话。
- **列表的上限必须在领域层，不只在传输层。** 传输层限了、存储层没限的列表，
  是**意外**被限住的列表；换一个入口（未来的导出、未来的内部调用）它就
  变成无界的。上下限与游标的形状属于领域词汇。
- **两个 provider 必须给出一致的可观察行为。** SQLite 与 PostgreSQL 的排序
  与游标语义一旦不同，同一个页面在两个部署上就会读出不同的顺序。这不是
  「尽量一致」，是硬门禁。

## 决策

### §1 三个端点，账户来自会话

```
GET /api/v1/me/following   我关注的人
GET /api/v1/me/followers   关注我的人
GET /api/v1/me/comments    我写的评论
```

三个端点都**不接受账户 id**。调用方的身份来自已验证的会话，这与 `me.feed`
同一条规则、同一个理由：读者自己的关系图只属于那个读者。

未认证的调用在列表被计算之前就被拒绝（`401`）。这与「你关注 nobody」是两种
不同的陈述，客户端对这两种陈述的动作是不同的。

### §2 关注图与公开目录读同一份资料

`me.following` 与 `me.followers` 返回的是**资料投影**，与
`GET /api/v1/users/:userId/{relation}` 同一形状：`userId`、`displayName`、
`bio`、`followerCount`、`followingCount`、`isFollowing`。

`isFollowing` 的含义在两个方向上**不同**，这是必须说清楚的一件事：

- 在 `me.following` 里，`isFollowing` 恒为 `true`——这些就是视图关注的人。
- 在 `me.followers` 里，`isFollowing` 是视图**对**这一位关注者的状态，也就是
  「我有没有回关他」。

两边的行都由同一个函数投影，所以两个答案不会漂移：一个读者如果看到
「我关注的人」和「关注我的人」两种形状，他无从判断哪一个是对的。

被**暂缓**（ADR 0026 §4）的资料与评论在这里与在公开目录里一样被遮蔽：列表
说「它存在」，不说「它是什么」。

### §3 评论是**我的**列表，作品随行

`me.comments` 按**新到旧**排序，游标是这条 API 里所有「新到旧」列表共用的那种：
一个毫秒时间戳加一个用来打破平局的 id。

每一行带着它所属作品的 **`articleSlug`、`articleTitle` 与 `articleStatus`**。
这三样一起走，客户端就能显示「这条评论在哪里」以及「那篇作品还在不在」，
而不必为每一行再发一次请求。

**作品被撤回时，评论仍在，状态变成 `deleted`。** 撤回的是作品的公开地址，
不是读者写的字；把评论一起带走是**删除别人的东西**，而读者没有这个权利。
这是这个列表与作品删除之间的那条边界，两种 provider 上都必须一致。

### §4 上限与游标属于领域词汇

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `FOLLOW_GRAPH_LIMIT_DEFAULT` | 50 | 一页关注图的默认条数 |
| `FOLLOW_GRAPH_LIMIT_MAX` | 100 | 一页关注图的上限 |
| `MY_COMMENTS_LIMIT_DEFAULT` | 20 | 一页我的评论的默认条数 |
| `MY_COMMENTS_LIMIT_MAX` | 100 | 一页我的评论的上限 |

词汇放在 `apps/api/src/domain/interactions.ts`，因为同一套词在传输层、应用层
与 Web 上指的是同一件事；放在传输层会让同一个事实有三份定义。

同一套词也被**公开的**关注关系路由共用
（`GET /api/v1/users/:userId/{relation}`）：路由表里那两个字面量、那个上限、
以及「这个词在不在词汇表里」的判断，都是同一处定义。公开路由读到的关系名
是**调用方拼出来的**，所以它要显式拒绝词汇表之外的名字——一个不认识的关系名
若落到「当成 following」那一边，回答的就是关于**别人的关注者**的问题。

游标在**传输层**就被校验：游标是排序键的一半，不完整的另一半只会在数据库里
失败，而调用方的笔误不是服务器的错误（`400`，不是 `500`）。游标本身**不是**
这里定义的：它是这条 API 里所有「新到旧」列表共用的那一个
（`apps/api/src/domain/cursor.ts`），同一个排序键有两份定义就是有两样东西
要各自跟上。

### §5 Web 上它是一页，因为读者要的是一张图

`/interactions`（与 `/en/interactions`）一页三段：我关注的人、关注我的人、
我写的评论。三段**一起读**，因为它们是一页：一个读者打开它要的是整幅图，
而三次各自落地的往返会显示三个不同时刻。

页面**不是**用数据做服务端渲染的：页面外壳拿不到访问令牌（它在 `/` 之下的
`HttpOnly` cookie 里）。因此 loader 只判断「有没有会话」，列表在浏览器里用
自己的 cookie 取——与信箱、关注流同一套切分，同一个理由。

**账户是被钉住的，不是被假定的。** 页面用信箱那一套隐私租约：它写下这一页
是为哪个账户打开的，BFF 用**同一个**令牌对着 `/me` 核对。不匹配时回答
`409 ACCOUNT_CHANGED`，而不是把另一个账户的行显示出来。

**四种说法，四种样子。** 页面上看起来一样的四种陈述，只有一种在某个时刻
是真的：

| 状态 | 服务器的回答 | 页面说什么 |
| --- | --- | --- |
| 未登录 | `401` | 去登录 |
| 空列表 | `200` + 空数组 | 你还没有关注任何人／还没写过评论 |
| 读取失败 | `5xx`，或读不出列表 | 读坏了，可以重试 |
| 账户变更 | `409 ACCOUNT_CHANGED` | 登录的账户已经变了 |

后两种最容易混。**读坏了**若被说成「你什么都没关注」，那是**关于读者自己
关系的一句谎话**——他会去找一个明明在那里的人。**账户变更**两者都不是：
读是成功的，行只是已经属于别人了，把它说成「读取失败」会把读者送进一个
永远不会成功的重试循环。

`409` 只有在**身体**说是 `ACCOUNT_CHANGED` 时才算账户变更：`409` 也是
「版本冲突」的回答，而冲突是该告诉读者另一件事。

### §6 关注与评论的写仍然只有一处

`me.following` 里的「取消关注」按钮走的是 `DELETE /api/v1/users/:userId/follow`
——**唯一**写关注的地方。页面不发明第二个动词。评论的撤回走
`DELETE /api/v1/comments/:id`，同样只此一处。

按钮的动词是从**这一行自己的状态**算出来的，不是「把手上有的反过来」：在一份
过期的读上算出来的「反过来」会取关掉一个刚关注上的人。行只有在服务器
确认之后才从列表里移除——一次乐观的移除若被服务器拒绝，读者看到的就是一份
不属于他的列表。

## 影响

**新增**

- `apps/api/src/domain/interactions.ts` — 词汇与上限。
- `apps/api/src/application/persistence-ports.ts` — `listMyComments` 端口与
  `StoredMyComment`。
- `apps/api/src/persistence/{sqlite,postgres}-engagement-store.ts` — 两个
  适配器的实现（deleted 状态、locale 回退标题、新到旧游标）。
- `apps/api/src/transport/rest/routes/interactions.ts` — 三个 handler。
- `packages/web-http/src/interactions.ts` 与 `packages/web-http/src/expected-actor.ts`
  — BFF 代理与抽出的「钉住的账户」前置条件（信箱那一套复用它）。
- `packages/web-ui/src/lib/interaction-lists.ts` 与
  `packages/web-ui/src/components/public/interactions-view.tsx` — 纯解析逻辑
  与页面视图。

**改变**

- `apps/api/src/transport/rest/routes.ts` 与 `routes/index.ts` — 路由登记。
- `apps/api/src/transport/rest/openapi/{operations,schemas}.ts` 与
  `docs/api/openapi.json` — 契约。
- `packages/web-http/src/{comments,messages,index}.ts` — 评论撤回代理；
  信箱改用共享的钉住账户前置条件。
- `apps/web-rr/app/routes.ts` — 页面与三条 BFF 路由。
- `packages/web-ui/src/lib/{ui-copy,locale-navigation}.ts`、
  `packages/web-ui/src/components/chrome/site-chrome.tsx`、
  `packages/web-ui/src/styles/globals.css` — 文案、导航与样式。

**不变**

- 关注的写入语义、评论的写入语义、私信的写入语义一概不变。这一轮只补读侧
  与界面，不重新定义任何一种写。
- 关注与评论的**公开**读侧（`GET /api/v1/users/:userId/{relation}` 与作品下的
  评论列表）不变。

## 验证

- `apps/api/src/transport/rest/interactions.integration.test.ts` — 两个 provider
  上的契约：未认证被拒、两张图互相吻合、评论只出现在作者自己的列表里、
  新到旧与游标、作品被撤回后评论仍在、取消关注后两边都空。
- `packages/web-http/test/interactions.test.ts` — BFF 契约：路径与游标透传、
  错误游标在本地被拒、签名退出拿到的是 API 自己的 `401` 而不是空列表、
  跨源撤回被本地拒绝、撤回是**不带请求体**的 `DELETE`。
- `packages/web-ui/src/lib/interaction-lists.test.ts` — 页面解析规则：没有 id 的
  行被丢掉、**整页都坏掉**是一次「读坏了」而不是「你什么都没有」、摘录有界、
  地址被转义。
- `packages/web-ui/src/lib/interactions-view.test.ts` — 页面的四种说法各自是
  各自的分支：未登录不是空列表、账户变更不是读取失败、读坏了可以重试、
  空列表是空列表。
- `scripts/runtime-business-parity.ts` — **业务**对照：Node 与 Bun 各起一个
  真的 API 进程，各走一遍「关注 → 评论 → 私信 → 读回 → 撤回 → 取消关注」的
  场景，比对两边留下的**状态**（形状与场景自己的断言），而不是比对字节。
  传输层的对照（`scripts/runtime-parity.ts`）打的是互不相干的读，看不见
  「顺序」带来的东西；这一条是补上它的。
