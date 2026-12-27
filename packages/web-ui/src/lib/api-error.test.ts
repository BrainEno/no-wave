import assert from "node:assert/strict";
import test from "node:test";

import { apiErrorCode, apiErrorMessage, friendlyErrorMessage } from "./api-error.ts";

/**
 * What a form shows when the API refuses.
 *
 * The contract this pins is the seam between the two sides: the API answers
 * with a stable code and a generic English sentence, and the page turns known
 * codes into natural sentences in the reader's own language.
 */

const TAKEN = { error: { code: "EMAIL_TAKEN", message: "The email address is already registered." } };
const INVALID_CREDS = { error: { code: "UNAUTHENTICATED", message: "The credentials are invalid." } };
const BAD_INPUT = { error: { code: "BAD_USER_INPUT", message: "The request input is invalid." } };
const VERSION_CONFLICT = { error: { code: "ARTICLE_VERSION_CONFLICT", message: "The work changed. Reload it before saving again." } };

test("a taken address is named in the language of the page", () => {
  assert.equal(apiErrorMessage(TAKEN, "zh-CN"), "这个邮箱已经注册过了，直接登录即可。");
  assert.equal(apiErrorMessage(TAKEN, "en"), "That address already has an account. Sign in instead.");
});

test("known domain error codes are translated into natural reader-facing copy", () => {
  assert.equal(apiErrorMessage(INVALID_CREDS, "zh-CN", undefined, { context: "auth" }), "邮箱或密码不正确，请检查输入后重试。");
  assert.equal(apiErrorMessage(INVALID_CREDS, "en", undefined, { context: "auth" }), "Incorrect email or password. Please check your details and try again.");
  assert.equal(apiErrorMessage(INVALID_CREDS, "zh-CN"), "登录状态已过期，请重新登录后再试。");
  assert.equal(apiErrorMessage(INVALID_CREDS, "en"), "Your session has expired. Please sign in again.");
  assert.equal(apiErrorMessage(BAD_INPUT, "zh-CN"), "输入内容格式有误，请检查填写的信息后再试。");
  assert.equal(apiErrorMessage(VERSION_CONFLICT, "zh-CN"), "这篇作品已在其他地方更新过，请先刷新页面查看最新内容后再保存。");
  assert.equal(
    apiErrorMessage({ error: { code: "CONFLICT", message: "The request conflicts with the current resource state." } }, "zh-CN"),
    "当前状态已发生变化，请刷新页面后重试。",
  );
});

test("a code the page does not know keeps the server's own words", () => {
  const payload = { error: { code: "CUSTOM_UNMAPPED_REASON", message: "A custom upstream clue." } };
  assert.equal(apiErrorMessage(payload, "zh-CN"), "A custom upstream clue.");
  assert.equal(apiErrorMessage(payload, "en"), "A custom upstream clue.");
});

test("a body with nothing usable in it falls back to the caller's sentence", () => {
  assert.equal(apiErrorMessage(null, "zh-CN", "请求失败，请稍后重试。"), "请求失败，请稍后重试。");
  assert.equal(apiErrorMessage({}, "zh-CN", "请求失败，请稍后重试。"), "请求失败，请稍后重试。");
  assert.equal(apiErrorMessage({ error: {} }, "zh-CN", "请求失败，请稍后重试。"), "请求失败，请稍后重试。");
  assert.equal(apiErrorMessage("<html>", "zh-CN", "请求失败，请稍后重试。"), "请求失败，请稍后重试。");
  assert.equal(apiErrorMessage(null, "zh-CN"), "请求失败，请稍后重试。");
  assert.equal(apiErrorMessage(null, "en"), "The request failed. Try again in a moment.");
});

test("the code survives a payload that is not an error body at all", () => {
  assert.equal(apiErrorCode(TAKEN), "EMAIL_TAKEN");
  assert.equal(apiErrorCode({ error: { code: 409 } }), "");
  assert.equal(apiErrorCode({ error: null }), "");
  assert.equal(apiErrorCode({ data: {} }), "");
  assert.equal(apiErrorCode(null), "");
});

test("friendlyErrorMessage translates raw browser network errors into localized copy", () => {
  assert.equal(friendlyErrorMessage(new TypeError("Failed to fetch"), "zh-CN"), "网络连接暂时中断，请检查网络后重试。");
  assert.equal(friendlyErrorMessage(new TypeError("Load failed"), "en"), "Network connection failed. Please check your connection and try again.");
  assert.equal(friendlyErrorMessage(new Error("邮箱或密码不正确，请检查输入后重试。"), "zh-CN"), "邮箱或密码不正确，请检查输入后重试。");
  assert.equal(friendlyErrorMessage("unexpected", "zh-CN", "操作失败。"), "操作失败。");
});
