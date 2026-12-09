import assert from "node:assert/strict";
import test from "node:test";

import {
  describeHazards,
  runtimeHazards,
  runtimeIsRefused,
} from "./runtime-hazards.ts";

test("Linux refuses nothing, because the defect is Windows-only", () => {
  for (const runtime of ["node", "bun"] as const) {
    assert.deepEqual(runtimeHazards({ runtime, platform: "linux" }), []);
  }
});

test("Windows refuses Bun for the SQLite close defect, and not Node.js", () => {
  const bun = runtimeHazards({ runtime: "bun", platform: "win32" });
  assert.equal(bun.length, 1);
  assert.equal(bun[0]!.id, "bun-windows-unvalidated");
  assert.match(bun[0]!.symptom, /EBUSY/);
  assert.match(bun[0]!.remedy, /Node\.js/);
  assert.match(bun[0]!.remedy, /PostgreSQL/);

  assert.deepEqual(runtimeHazards({ runtime: "node", platform: "win32" }), []);
});

test("the refusal answers the question a caller asks", () => {
  const refused = runtimeIsRefused({ runtime: "bun", platform: "win32" });
  assert.equal(refused.refused, true);
  assert.equal(refused.hazards.length, 1);

  const allowed = runtimeIsRefused({ runtime: "bun", platform: "linux" });
  assert.equal(allowed.refused, false);
  assert.deepEqual(allowed.hazards, []);
});

test("the sentence names the symptom before the way out", () => {
  const [line] = describeHazards(
    runtimeHazards({ runtime: "bun", platform: "win32" }),
  );
  assert.ok(line);
  assert.match(line, /EBUSY/);
  const symptomAt = line.indexOf("EBUSY");
  const remedyAt = line.indexOf("Node.js");
  assert.ok(symptomAt >= 0 && remedyAt > symptomAt);
});

test("nothing to refuse produces nothing to print", () => {
  assert.deepEqual(describeHazards([]), []);
});
