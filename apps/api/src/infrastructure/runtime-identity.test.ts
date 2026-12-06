/**
 * The API's own statement of which runtime it runs under.
 *
 * Two things are worth proving here. The first is obvious: a process under
 * Bun says so, and a process under Node.js says so. The second is the one
 * that matters for the runtime parity check: **the event's name is the same
 * under both runtimes**, because the parity check compares the names and
 * counts of the structured events, and a runtime-dependent event name would
 * be reported as a behavioural difference when nothing had changed.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  describeRuntimeIdentity,
  runtimeIdentityLogEvent,
} from "./runtime-identity.ts";

test("a process under Bun says so", () => {
  const identity = describeRuntimeIdentity({
    versions: { bun: "1.4.5", node: "24.23.0" },
    execPath: "/opt/bun/bin/bun",
  });
  assert.equal(identity.runtime, "bun");
  assert.equal(identity.version, "1.4.5");
  assert.equal(identity.execPath, "/opt/bun/bin/bun");
});

test("a process under Node.js says so", () => {
  const identity = describeRuntimeIdentity({
    versions: { node: "v24.23.0" },
    execPath: "/usr/local/bin/node",
  });
  assert.equal(identity.runtime, "node");
  assert.equal(identity.version, "v24.23.0");
});

test("an empty version is not a version", () => {
  const identity = describeRuntimeIdentity({ versions: { bun: "", node: "v24.23.0" } });
  assert.equal(identity.runtime, "node");
});

test("a runtime without a version is still named", () => {
  const identity = describeRuntimeIdentity({ versions: {}, execPath: "/usr/local/bin/node" });
  assert.equal(identity.runtime, "node");
  assert.equal(identity.version, "unknown");
});

test("the startup event names the runtime and keeps its name stable", () => {
  const bun = runtimeIdentityLogEvent(
    describeRuntimeIdentity({ versions: { bun: "1.4.5" }, execPath: "/opt/bun/bin/bun" }),
  );
  const node = runtimeIdentityLogEvent(
    describeRuntimeIdentity({ versions: { node: "v24.23.0" }, execPath: "/usr/local/bin/node" }),
  );
  // The name is the same; only the fields differ. The parity check compares
  // event names, so a runtime-dependent name would be a false difference.
  assert.equal(bun.event, node.event);
  assert.equal(bun.event, "api.runtime_identity");
  assert.equal(bun.runtime, "bun");
  assert.equal(node.runtime, "node");
  assert.equal(bun.runtimeVersion, "1.4.5");
  assert.equal(bun.runtimePath, "/opt/bun/bin/bun");
});

test("the event carries no secret and no unbounded value", () => {
  const event = runtimeIdentityLogEvent(
    describeRuntimeIdentity({ versions: { bun: "1.4.5" }, execPath: "/opt/bun/bin/bun" }),
  );
  assert.deepEqual(Object.keys(event).sort(), [
    "event",
    "level",
    "message",
    "runtime",
    "runtimePath",
    "runtimeVersion",
  ]);
  for (const value of Object.values(event)) {
    assert.equal(typeof value, "string");
    assert.ok((value as string).length < 4096);
  }
});
