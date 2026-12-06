/**
 * The capability table: what the runtimes do differently, and the remedy.
 *
 * The table is the contract the runtime switch leans on, so it is checked
 * for *shape* rather than for one particular entry: every capability names
 * both runtimes, says what to do about the difference, and says where the
 * difference was measured. A capability without evidence is a guess.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  capabilityAnswer,
  capabilityIsUsable,
  type CapabilityId,
  runtimeCapability,
  runtimeCapabilityDifferences,
  runtimeCapabilityExceptions,
  runtimeTrustsSystemCertificates,
  runtimeWatchFlags,
  RUNTIME_CAPABILITIES,
} from "./runtime-capabilities.ts";

test("every capability names both runtimes, a remedy and its evidence", () => {
  for (const capability of RUNTIME_CAPABILITIES) {
    assert.ok(capability.title.length > 0, `${capability.id} has no title`);
    assert.ok(
      capability.node.detail.length > 0,
      `${capability.id} has no Node answer`,
    );
    assert.ok(
      capability.bun.detail.length > 0,
      `${capability.id} has no Bun answer`,
    );
    assert.ok(capability.remedy.length > 0, `${capability.id} has no remedy`);
    assert.ok(
      capability.evidence.length > 0,
      `${capability.id} has no evidence`,
    );
    for (const answer of [capability.node, capability.bun]) {
      assert.ok(
        ["supported", "ignored", "different", "unsupported"].includes(
          answer.support,
        ),
        `${capability.id} has an unknown support level`,
      );
    }
  }
});

test("the capabilities that are silently ignored are named as such", () => {
  // "Silently ignored" is the dangerous level: nothing fails, the behaviour
  // is simply wrong. Those two flags are the reason this repository has its
  // own launcher at all.
  const ignored = RUNTIME_CAPABILITIES.filter(
    (capability) =>
      capability.node.support === "ignored" ||
      capability.bun.support === "ignored",
  );
  assert.deepEqual(ignored.map((capability) => capability.id).sort(), [
    "env-file-if-exists",
    "use-system-ca",
  ]);
});

test("the watch flags are the ones the runtime actually has", () => {
  assert.deepEqual(
    [...runtimeWatchFlags("node")],
    ["--watch", "--watch-preserve-output"],
  );
  // Bun has no `--watch-preserve-output`: passing it fails the start.
  assert.deepEqual([...runtimeWatchFlags("bun")], ["--watch"]);
});

test("only Node.js trusts the system certificate store", () => {
  assert.equal(runtimeTrustsSystemCertificates("node"), true);
  assert.equal(runtimeTrustsSystemCertificates("bun"), false);
});

test("the SQLite driver answers under both runtimes, and the one difference is named", () => {
  // The persistence adapter has no runtime-specific branch. That is only true
  // because the two drivers agree on everything the adapter uses — and
  // because the one difference (`statement.close`) is never called.
  assert.equal(capabilityAnswer("node", "sqlite-driver").support, "supported");
  assert.equal(capabilityAnswer("bun", "sqlite-driver").support, "different");
  assert.match(
    capabilityAnswer("bun", "sqlite-driver").detail,
    /`statement\.close\(\)` does not exist/,
  );
  // The one combination that is refused outright rather than adapted to.
  assert.equal(
    capabilityAnswer("bun", "sqlite-close-under-windows").support,
    "unsupported",
  );
  assert.equal(
    capabilityAnswer("node", "sqlite-close-under-windows").support,
    "supported",
  );
  assert.match(
    capabilityAnswer("bun", "sqlite-close-under-windows").detail,
    /EBUSY/,
  );
});

test("the differences are the ones the repository has measured", () => {
  const differences = runtimeCapabilityDifferences().map(
    (capability) => capability.id,
  ) as CapabilityId[];
  for (const expected of [
    "env-file",
    "env-file-if-exists",
    "watch",
    "watch-preserve-output",
    "use-system-ca",
    "string-raw-non-ascii",
    "test-runner",
    "sqlite-close-under-windows",
  ] as CapabilityId[]) {
    assert.ok(
      differences.includes(expected),
      `${expected} is not listed as a difference`,
    );
  }
});

test("the exceptions of a runtime are the capabilities it cannot simply use", () => {
  const nodeExceptions = runtimeCapabilityExceptions("node").map(
    (capability) => capability.id,
  );
  const bunExceptions = runtimeCapabilityExceptions("bun").map(
    (capability) => capability.id,
  );
  assert.ok(nodeExceptions.includes("env-file"));
  assert.ok(bunExceptions.includes("use-system-ca"));
  assert.ok(bunExceptions.includes("watch-preserve-output"));
});

test("an unknown capability is an error, not an empty answer", () => {
  assert.throws(
    () => runtimeCapability("does-not-exist" as never),
    /Unknown runtime capability/,
  );
});

test("one runtime's answer can be read on its own", () => {
  assert.equal(
    capabilityAnswer("bun", "env-file-if-exists").support,
    "ignored",
  );
  assert.equal(
    capabilityAnswer("node", "env-file-if-exists").support,
    "supported",
  );
});
