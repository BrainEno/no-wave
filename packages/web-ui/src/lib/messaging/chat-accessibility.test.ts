import assert from "node:assert/strict";
import test from "node:test";
import {
  announceCommentAction,
  announceIncomingMessages,
  announceMessageWithdrawn,
  announceRelationshipChange,
} from "./chat-accessibility.ts";

test("accessibility live-region announcements render cleanly in zh-CN and en", () => {
  assert.equal(announceIncomingMessages(0, "zh-CN"), "");
  assert.equal(announceIncomingMessages(2, "zh-CN"), "收到 2 条新消息。");
  assert.equal(announceIncomingMessages(1, "en"), "1 new message received.");
  assert.equal(announceIncomingMessages(3, "en"), "3 new messages received.");
  assert.equal(announceMessageWithdrawn("zh-CN"), "已撤回一条消息。");
  assert.equal(announceMessageWithdrawn("en"), "Message withdrawn.");

  assert.equal(
    announceRelationshipChange({ displayName: "北岛", nextStatus: "mutual", locale: "zh-CN" }),
    "已与 北岛 互相关注。",
  );
  assert.equal(
    announceRelationshipChange({ displayName: "Bei Dao", nextStatus: "mutual", locale: "en" }),
    "You and Bei Dao now follow each other.",
  );
  assert.equal(announceCommentAction("copied-link", "zh-CN"), "评论直达链接已复制。");
  assert.equal(announceCommentAction("copied-link", "en"), "Comment link copied to clipboard.");
});
