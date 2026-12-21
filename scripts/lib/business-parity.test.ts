/**
 * 业务对照的纯逻辑：测试。
 *
 * 这些测试断言的是**具体的差异**，不是「没有差异」。一份只会说「两边一样」
 * 的测试在比较逻辑写错时同样会变绿——它分不清「真的没有差异」与「比较逻辑
 * 把所有东西都当成一样」。
 *
 * **最要紧的一条**是「形状」那一组：它证明的是**内容不同不算差异、但形状不同
 * 一定算差异**。如果这一条反了，那份报告就等于什么都没说。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  checkExpectations,
  compareOutcomes,
  expandStep,
  outcomeShape,
  readPath,
  shapeOf,
  type ScenarioValues,
  type StepOutcome,
} from "./business-parity.ts";
import { buildInteractionScenario } from "./interaction-scenario.ts";

test("a captured value is substituted into the next step", () => {
  const step = {
    label: "follow",
    request: {
      method: "POST" as const,
      path: "/api/v1/users/{{readerId}}/follow",
      headers: { authorization: "Bearer {{token}}" },
    },
  };
  const expanded = expandStep(step, {
    readerId: "reader-1",
    token: "tok-1",
  } as ScenarioValues);
  assert.equal(expanded.path, "/api/v1/users/reader-1/follow");
  assert.equal(expanded.headers.authorization, "Bearer tok-1");
});

test("a reference to a value nobody captured is an error, not a request", () => {
  const step = {
    label: "follow",
    request: {
      method: "POST" as const,
      path: "/api/v1/users/{{readerId}}/follow",
    },
  };
  // The plan forgot to capture the id. Sending the request anyway would get an
  // answer that looks like a business difference but is really the script's
  // own mistake.
  assert.throws(() => expandStep(step, {}), /never captured/);
});

test("a placeholder inside the request body is substituted too", () => {
  const step = {
    label: "message",
    request: {
      method: "POST" as const,
      path: "/api/v1/conversations",
      body: { participantIds: ["{{readerId}}"], body: "to {{readerId}}" },
    },
  };
  const expanded = expandStep(step, { readerId: "reader-1" });
  assert.equal(
    expanded.body,
    JSON.stringify({ participantIds: ["reader-1"], body: "to reader-1" }),
  );
});

test("an expectation may name a captured value", () => {
  const step = {
    label: "read",
    request: { method: "GET" as const, path: "/x" },
    expect: { status: 200, equals: { "data.0.articleSlug": "{{slug}}" } },
  };
  const expanded = expandStep(step, { slug: "the-work" });
  assert.equal(expanded.expect?.equals?.["data.0.articleSlug"], "the-work");
});

test("a path walks objects and arrays", () => {
  const body = {
    data: [{ userId: "u1" }, { userId: "u2" }],
    meta: { total: 2 },
  };
  assert.equal(readPath(body, "data.0.userId"), "u1");
  assert.equal(readPath(body, "data.1.userId"), "u2");
  assert.equal(readPath(body, "meta.total"), 2);
  assert.equal(readPath(body, "data.9.userId"), undefined);
  assert.equal(readPath(body, "meta.total.deeper"), undefined);
});

test("the shape keeps what must match and drops what cannot", () => {
  const left = { data: [{ id: "a-1", following: true, count: 3 }] };
  const right = { data: [{ id: "b-2", following: true, count: 3 }] };
  // The ids differ, and that is not a behaviour difference.
  assert.deepEqual(shapeOf(left), shapeOf(right));
  // The count is a fact, and a different count is a difference.
  assert.notDeepEqual(
    shapeOf(left),
    shapeOf({ data: [{ id: "a-1", following: true, count: 4 }] }),
  );
  // A boolean that flipped is a difference.
  assert.notDeepEqual(
    shapeOf(left),
    shapeOf({ data: [{ id: "a-1", following: false, count: 3 }] }),
  );
});

test("the shape counts the rows, so a missing row is a difference", () => {
  assert.notDeepEqual(
    shapeOf({ data: [{ id: "a" }, { id: "b" }] }),
    shapeOf({ data: [{ id: "a" }] }),
  );
});

test("the shape does not depend on the order of the keys", () => {
  assert.deepEqual(shapeOf({ a: 1, b: 2 }), shapeOf({ b: 2, a: 1 }));
});

test("the shape tells an array from an object", () => {
  assert.notDeepEqual(shapeOf({ data: [] }), shapeOf({ data: {} }));
});

test("the shape of a number keeps its value, because a count is a fact", () => {
  // An unread count of 1 on one side and 0 on the other is the difference this
  // harness exists to catch. A number's value must survive.
  assert.deepEqual(shapeOf({ count: 3 }), { count: 3 });
  assert.notDeepEqual(shapeOf({ count: 3 }), shapeOf({ count: 0 }));
  // A number that became a string still shows, because the type is a fact too.
  assert.notDeepEqual(shapeOf({ count: 3 }), shapeOf({ count: "3" }));
});

test("the outcome shape carries the status", () => {
  const outcome: StepOutcome = {
    label: "read",
    status: 200,
    body: { data: [] },
    values: {},
    violations: [],
  };
  assert.equal(
    outcomeShape(outcome),
    outcomeShape({ ...outcome, status: 200 }),
  );
  assert.notEqual(
    outcomeShape(outcome),
    outcomeShape({ ...outcome, status: 500 }),
  );
});

test("an expectation that is not met is reported", () => {
  const violations = checkExpectations(
    {
      status: 200,
      has: ["data.id"],
      lacks: ["data.secret"],
      equals: { "data.isFollowing": true },
    },
    200,
    { data: { id: "u1", isFollowing: false, secret: "leaked" } },
  );
  assert.equal(violations.length, 2, violations.join("; "));
  assert.ok(violations.some((item) => item.includes("data.secret")));
  assert.ok(violations.some((item) => item.includes("data.isFollowing")));
});

test("a status that is not the expected one is reported", () => {
  const violations = checkExpectations({ status: 201 }, 200, {});
  assert.equal(violations.length, 1);
  assert.match(violations[0]!, /status was 200, expected 201/);
});

test("two runs that left the same state report no difference", () => {
  const left: StepOutcome[] = [
    {
      label: "read",
      status: 200,
      body: { data: [{ id: "a" }] },
      values: {},
      violations: [],
    },
  ];
  const right: StepOutcome[] = [
    {
      label: "read",
      status: 200,
      body: { data: [{ id: "b" }] },
      values: {},
      violations: [],
    },
  ];
  assert.deepEqual(compareOutcomes(left, right), []);
});

test("a step one run has and the other does not is a difference", () => {
  const left: StepOutcome[] = [
    { label: "read", status: 200, body: {}, values: {}, violations: [] },
  ];
  const right: StepOutcome[] = [];
  const differences = compareOutcomes(left, right);
  assert.equal(differences.length, 1);
  assert.match(differences[0]!, /node has it, bun does not/);
});

test("a step only the other run has is a difference too", () => {
  const left: StepOutcome[] = [];
  const right: StepOutcome[] = [
    { label: "read", status: 200, body: {}, values: {}, violations: [] },
  ];
  const differences = compareOutcomes(left, right);
  assert.equal(differences.length, 1);
  assert.match(differences[0]!, /bun has it, node does not/);
});

test("an unmet expectation is a difference even when the shapes match", () => {
  const left: StepOutcome[] = [
    {
      label: "read",
      status: 200,
      body: {},
      values: {},
      violations: ["unreadCount was 1"],
    },
  ];
  const right: StepOutcome[] = [
    { label: "read", status: 200, body: {}, values: {}, violations: [] },
  ];
  const differences = compareOutcomes(left, right);
  assert.equal(differences.length, 1);
  assert.match(differences[0]!, /expectations were not met/);
});

test("the scenario covers following, comments and private messages", () => {
  const steps = buildInteractionScenario({
    run: "test",
    title: "对照用的作品",
    comment: "评论",
    message: "私信",
  });
  const labels = steps.map((step) => step.label).join("\n");
  // The three capabilities the phase is about have to be in the scenario, in
  // the order a reader would meet them.
  assert.match(labels, /the author follows the reader/);
  assert.match(labels, /the reader comments on the work/);
  assert.match(labels, /the author sends a private message/);
  assert.match(labels, /the reader reads the comments they wrote/);
  assert.match(labels, /the reader marks the conversation read/);
  assert.match(labels, /the reader withdraws their comment/);
  assert.match(labels, /the author unfollows the reader/);
});

test("every step of the scenario expands without a captured value missing", () => {
  const steps = buildInteractionScenario({
    run: "test",
    title: "对照用的作品",
    comment: "评论",
    message: "私信",
  });
  // Walk the plan the way the runner does: the values table only grows.
  const values: Record<string, string> = { run: "test" };
  for (const step of steps) {
    const expanded = expandStep(step, values);
    for (const [name, path] of Object.entries(expanded.capture)) {
      // The runner fills the value from the answer; here the path is only
      // checked for being a path at all.
      assert.ok(path.length > 0, `${step.label} captures ${name} from nowhere`);
      values[name] = "value";
    }
  }
});

test("the scenario ends with the anonymous reader refused", () => {
  const steps = buildInteractionScenario({
    run: "test",
    title: "对照用的作品",
    comment: "评论",
    message: "私信",
  });
  const last = steps[steps.length - 1]!;
  assert.equal(last.expect?.status, 401);
  assert.equal(last.request.headers?.authorization, undefined);
});
