import assert from "node:assert/strict";
import test from "node:test";

import {
  describeRuntimeIdentity,
  runtimeIdentityFields,
} from "../src/runtime.ts";

test("the runtime is read from the versions the process reports", () => {
  assert.deepEqual(
    describeRuntimeIdentity({ versions: { bun: "1.4.5" }, execPath: "/b/bun" }),
    { runtime: "bun", version: "1.4.5", execPath: "/b/bun" },
  );
  assert.deepEqual(
    describeRuntimeIdentity({
      versions: { node: "v24.23.0" },
      execPath: "/n/node",
    }),
    { runtime: "node", version: "v24.23.0", execPath: "/n/node" },
  );
});

test("an empty version string is not a runtime", () => {
  // Bun defines the property; an empty string is not a version, and
  // reporting it would name a runtime that is not there.
  assert.equal(
    describeRuntimeIdentity({ versions: { bun: "" } }).runtime,
    "node",
  );
});

test("a runtime that reports no version at all is still named", () => {
  assert.equal(describeRuntimeIdentity({ versions: {} }).runtime, "node");
  assert.equal(describeRuntimeIdentity({ versions: {} }).version, "unknown");
});

test("the log fields name the runtime instead of implying Node.js", () => {
  const fields = runtimeIdentityFields({
    runtime: "bun",
    version: "1.4.5",
    execPath: "/b/bun",
  });
  assert.equal(fields.runtime, "bun");
  assert.equal(fields.runtimeVersion, "1.4.5");
  assert.equal(fields.runtimePath, "/b/bun");
  // The emulated Node.js version is kept, but labelled: under Bun it is
  // v26.x while Bun itself is 1.4.5, and a field called `node` carrying
  // that number is how a log ends up naming the wrong runtime.
  assert.equal(typeof fields.nodeCompatVersion, "string");
  assert.ok(fields.nodeCompatVersion.length > 0);
  assert.equal("node" in fields, false);
});

test("the fields of the running process are readable", () => {
  const fields = runtimeIdentityFields();
  assert.ok(["node", "bun"].includes(fields.runtime));
  assert.ok(fields.runtimeVersion.length > 0);
  assert.ok(fields.runtimePath.length > 0);
});
