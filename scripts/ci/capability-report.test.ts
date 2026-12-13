/**
 * The report the Windows job publishes.
 *
 * The report is the job's only evidence, and the job's failures have
 * to be diagnosable **without** the log: the artifact storage that
 * holds the log and the artifacts has been returning EOF for every
 * attempt to read them, so a failure nobody can read is a failure
 * nobody can act on.
 *
 * These tests cover the parts that can go wrong quietly:
 *
 *   1. a body that carries the exit codes, so a reader who looks at
 *      the first lines still learns whether the gate passed;
 *   2. a body that fits, however much the test run printed — a
 *      comment the platform rejects is a report that was never sent;
 *   3. a cut that keeps the **end** of a long output, because that is
 *      where the failures are;
 *   4. a marker that identifies the comment, so a second run replaces
 *      the first one's comment instead of adding another.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAnnotations,
  buildReportBody,
  clip,
  MAX_COMMENT_LENGTH,
  REPORT_MARKER,
} from "./capability-report.ts";

test("the report carries both exit codes and the report itself", () => {
  const body = buildReportBody({
    gateExitCode: "1",
    gateReport: '{"satisfied":false}',
    testExitCode: "0",
    testOutput: "all good",
  });
  assert.match(body, /gate exit code: `1`/);
  assert.match(body, /the gate's own tests exit code: `0`/);
  assert.match(body, /\{"satisfied":false\}/);
  assert.match(body, /all good/);
  // The marker is what the next run looks for.
  assert.match(
    body,
    new RegExp(REPORT_MARKER.replace(/[-[\]{}()*+?.\\^$|]/g, "\\$&")),
  );
});

test("a report that was not produced says so", () => {
  const body = buildReportBody({
    gateExitCode: null,
    gateReport: "",
    testExitCode: null,
    testOutput: "",
  });
  assert.match(body, /gate exit code: `not run`/);
  assert.match(body, /the report was not produced/);
  assert.match(body, /the tests produced no output/);
});

test("a body longer than the platform accepts is cut to fit", () => {
  const body = buildReportBody({
    gateExitCode: "1",
    gateReport: "{}",
    testExitCode: "1",
    testOutput: "x".repeat(MAX_COMMENT_LENGTH * 2),
  });
  assert.ok(
    body.length <= MAX_COMMENT_LENGTH,
    `the body is ${body.length} characters long`,
  );
  // The cut says that it happened: a silently shortened output reads
  // like a short output.
  assert.match(body, /the middle of this output was left out/);
});

test("a cut keeps the end of the output, because that is where the failures are", () => {
  const output = `${"a".repeat(400)}THE FAILURE`;
  const clipped = clip(output, 200);
  assert.ok(clipped.length <= 200);
  assert.match(clipped, /THE FAILURE/);
  assert.match(clipped, /the middle of this output was left out/);
});

test("a text that already fits is not touched", () => {
  assert.equal(clip("short", 60), "short");
  assert.equal(clip("", 60), "");
  assert.equal(clip("anything", 0), "");
});

test("a capability that did not hold is written as an annotation, with what was measured", () => {
  // The log and the artifact storage answer with an EOF, and the
  // pull-request comment needs a pull-request event. The annotations are
  // the channel that answers through the ordinary API, so a failure has
  // to carry its own evidence there.
  const annotations = buildAnnotations(
    JSON.stringify({
      outcomes: [
        {
          capability: "watch-exit",
          status: "fail",
          reason: null,
          node: { ranTheProgram: true, endedOnItsOwn: true },
          bun: { ranTheProgram: true, endedOnItsOwn: false },
        },
        { capability: "watch", status: "pass", node: {}, bun: {} },
      ],
    }),
  );
  assert.equal(
    annotations.length,
    1,
    "only the capability that failed is reported",
  );
  assert.match(annotations[0]!, /watch-exit/);
  assert.match(annotations[0]!, /endedOnItsOwn=true/);
  assert.match(annotations[0]!, /endedOnItsOwn=false/);
});

test("a report that cannot be read produces no annotation rather than a wrong one", () => {
  assert.deepEqual(buildAnnotations("not json at all"), []);
  assert.deepEqual(buildAnnotations(""), []);
  assert.deepEqual(
    buildAnnotations(JSON.stringify({ outcomes: "not a list" })),
    [],
  );
});
