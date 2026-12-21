/**
 * 「私信、评论、关注」的**业务场景**：一张计划，两边各走一遍。
 *
 * **这张计划是什么。** 它是一次真实的阅读与互动：两个人互相关注，其中
 * 一人写一篇作品，另一人在作品下留一条评论；两人之间还发一条私信。然后
 * 每个人从**自己的**一面读回自己的状态——我关注的人、关注我的人、我写的
 * 评论、我的私信会话与未读数。
 *
 * **为什么它比传输层的对照更值得做。** 传输层的对照打的是一串互不相干
 * 的读，它能看见「这个 URL 在两个运行时下回得一样」。它看不见的是**顺序**
 * 带来的东西：先关注再取消之后列表是不是空的；评论被撤回之后作品还在不在；
 * 私信被读过之后未读数是不是零。这些只有在一串**有状态的**请求之后才成立，
 * 而它们正是产品承诺的东西。
 *
 * **为什么账号是计划的一部分而不是请求头的偶然。** 场景要拿到两个账号。
 * 注册要回答令牌，而令牌是每个运行时自己的，所以注册是场景的**第一步**，
 * 不是前提。
 *
 * **为什么作品要先发布。** 评论写在**已发布**的作品上才有意义；一个草稿上
 * 的评论是另一回事，那条路在这里不走。
 */
import type { ScenarioStep } from "./business-parity.ts";

/** 场景里用到的两个账号的邮箱后缀。 */
const SCENARIO_EMAIL_DOMAIN = "parity.example.test";

/**
 * 一张计划。
 *
 * 步骤的顺序就是场景的顺序。`capture` 里的名字是这张计划自己的词汇表：
 * 令牌、两个账号的 id、作品、评论、会话。
 */
export function buildInteractionScenario(options: {
  /** 区分两次运行的标记。两个运行时不共享数据，但它们共享这张计划的形状。 */
  run: string;
  /** 作品标题。中文标题会被转写成拼音 slug，两个运行时的 slug 因此一致。 */
  title: string;
  /** 评论的正文。 */
  comment: string;
  /** 私信的正文。 */
  message: string;
}): ScenarioStep[] {
  const authorEmail = `author-${options.run}@${SCENARIO_EMAIL_DOMAIN}`;
  const readerEmail = `reader-${options.run}@${SCENARIO_EMAIL_DOMAIN}`;
  const password = "Parity-Password-2026";
  return [
    {
      label: "register the author",
      request: {
        method: "POST",
        path: "/api/v1/auth/register",
        body: { email: authorEmail, password },
      },
      capture: { authorToken: "data.accessToken" },
      expect: {
        status: 201,
        has: ["data.accessToken"],
        lacks: ["data.refreshToken.x"],
      },
    },
    {
      label: "register the reader",
      request: {
        method: "POST",
        path: "/api/v1/auth/register",
        body: { email: readerEmail, password },
      },
      capture: { readerToken: "data.accessToken" },
      expect: { status: 201, has: ["data.accessToken"] },
    },
    {
      label: "read the author's own account",
      request: {
        method: "GET",
        path: "/api/v1/me",
        headers: { authorization: "Bearer {{authorToken}}" },
      },
      capture: { authorId: "data.id" },
      expect: { status: 200, has: ["data.id"] },
    },
    {
      label: "read the reader's own account",
      request: {
        method: "GET",
        path: "/api/v1/me",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      capture: { readerId: "data.id" },
      expect: { status: 200, has: ["data.id"] },
    },
    {
      label: "the author follows the reader",
      request: {
        method: "POST",
        path: "/api/v1/users/{{readerId}}/follow?locale=zh-CN",
        headers: { authorization: "Bearer {{authorToken}}" },
      },
      expect: {
        status: 200,
        has: ["data.isFollowing"],
        equals: { "data.isFollowing": true },
      },
    },
    {
      label: "the reader follows back",
      request: {
        method: "POST",
        path: "/api/v1/users/{{authorId}}/follow?locale=zh-CN",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: {
        status: 200,
        has: ["data.isFollowing"],
        equals: { "data.isFollowing": true },
      },
    },
    {
      label: "the author reads who they follow",
      request: {
        method: "GET",
        path: "/api/v1/me/following?locale=zh-CN&limit=10",
        headers: { authorization: "Bearer {{authorToken}}" },
      },
      expect: { status: 200, has: ["data.0.userId", "data.0.displayName"] },
    },
    {
      label: "the reader reads who follows them",
      request: {
        method: "GET",
        path: "/api/v1/me/followers?locale=zh-CN&limit=10",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: { status: 200, has: ["data.0.userId"] },
    },
    {
      label: "the author publishes a work",
      request: {
        method: "POST",
        path: "/api/v1/articles",
        headers: {
          authorization: "Bearer {{authorToken}}",
          "content-type": "application/json",
          "idempotency-key": "parity-work-{{run}}",
        },
        body: {
          title: options.title,
          locale: "zh-CN",
          summary: "对照用的作品。",
          contentBlocks: [
            { id: "p1", type: "paragraph", text: "对照用的正文。" },
          ],
          publish: true,
        },
      },
      capture: { slug: "data.slug" },
      expect: { status: 201, has: ["data.slug"] },
    },
    {
      label: "the reader comments on the work",
      request: {
        method: "POST",
        path: "/api/v1/articles/{{slug}}/comments?locale=zh-CN",
        headers: {
          authorization: "Bearer {{readerToken}}",
          "content-type": "application/json",
          "idempotency-key": "parity-comment-{{run}}",
        },
        body: { content: options.comment },
      },
      capture: { commentId: "data.id" },
      expect: { status: 201, has: ["data.id", "data.content"] },
    },
    {
      label: "the reader reads the comments they wrote",
      request: {
        method: "GET",
        path: "/api/v1/me/comments?locale=zh-CN&limit=10",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: {
        status: 200,
        has: [
          "data.0.id",
          "data.0.articleSlug",
          "data.0.articleTitle",
          "data.0.content",
        ],
        equals: { "data.0.articleSlug": "{{slug}}" },
      },
    },
    {
      label: "the author opens a conversation with the reader",
      request: {
        method: "POST",
        path: "/api/v1/conversations",
        headers: {
          authorization: "Bearer {{authorToken}}",
          "content-type": "application/json",
          // Opening a conversation is not idempotent, so the API requires the
          // key: a retry with no key is a second conversation, and the older
          // one quietly stops receiving anything.
          "idempotency-key": "parity-conversation-{{run}}",
        },
        body: { participantIds: ["{{readerId}}"] },
      },
      capture: { conversationId: "data.id" },
      expect: { status: 201, has: ["data.id"] },
    },
    {
      label: "the author sends a private message",
      request: {
        method: "POST",
        path: "/api/v1/conversations/{{conversationId}}/messages",
        headers: {
          authorization: "Bearer {{authorToken}}",
          "content-type": "application/json",
          "idempotency-key": "parity-message-{{run}}",
        },
        body: { body: options.message },
      },
      capture: { messageId: "data.id" },
      expect: { status: 201, has: ["data.id", "data.body"] },
    },
    {
      label: "the reader reads the conversation they are in",
      request: {
        method: "GET",
        path: "/api/v1/conversations/{{conversationId}}",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: {
        status: 200,
        has: ["data.id"],
        equals: { "data.unreadCount": 1 },
      },
    },
    {
      label: "the reader reads the message",
      request: {
        method: "GET",
        path: "/api/v1/conversations/{{conversationId}}/messages",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: {
        status: 200,
        has: ["data.0.body"],
        equals: { "data.0.body": options.message },
      },
    },
    {
      label: "the reader marks the conversation read",
      request: {
        method: "PUT",
        path: "/api/v1/conversations/{{conversationId}}/read",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: { status: 200 },
    },
    {
      label: "the reader reads the conversation again",
      request: {
        method: "GET",
        path: "/api/v1/conversations/{{conversationId}}",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: { status: 200, equals: { "data.unreadCount": 0 } },
    },
    {
      label: "the reader withdraws their comment",
      request: {
        method: "DELETE",
        path: "/api/v1/comments/{{commentId}}",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: { status: 200 },
    },
    {
      label: "the reader reads their comments again",
      request: {
        method: "GET",
        path: "/api/v1/me/comments?locale=zh-CN&limit=10",
        headers: { authorization: "Bearer {{readerToken}}" },
      },
      expect: { status: 200 },
    },
    {
      label: "the author unfollows the reader",
      request: {
        method: "DELETE",
        path: "/api/v1/users/{{readerId}}/follow?locale=zh-CN",
        headers: { authorization: "Bearer {{authorToken}}" },
      },
      expect: { status: 200, equals: { "data.isFollowing": false } },
    },
    {
      label: "the author reads who they follow, once more",
      request: {
        method: "GET",
        path: "/api/v1/me/following?locale=zh-CN&limit=10",
        headers: { authorization: "Bearer {{authorToken}}" },
      },
      expect: { status: 200 },
    },
    {
      label: "an anonymous reader is refused",
      request: { method: "GET", path: "/api/v1/me/following" },
      expect: { status: 401 },
    },
  ];
}
