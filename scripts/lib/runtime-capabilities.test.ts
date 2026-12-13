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

import { probedCapabilities } from "./capability-measurements.ts";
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
  // is simply wrong. Every one of them is measured by
  // `pnpm runtime:capabilities`, so the list here and the list the gate
  // checks are the same list.
  const ignored = RUNTIME_CAPABILITIES.filter(
    (capability) =>
      capability.node.support === "ignored" ||
      capability.bun.support === "ignored",
  );
  assert.deepEqual(ignored.map((capability) => capability.id).sort(), [
    "env-file-if-exists",
    "unknown-flag",
    "use-system-ca",
    "watch-preserve-output",
  ]);
});

test("the watch flags are the ones the runtime actually has", () => {
  assert.deepEqual(
    [...runtimeWatchFlags("node")],
    ["--watch", "--watch-preserve-output"],
  );
  // Bun accepts `--watch-preserve-output` — it accepts every flag it is
  // given — but it does not understand it, so the repository does not
  // pass it. See the `watch-preserve-output` capability.
  assert.deepEqual([...runtimeWatchFlags("bun")], ["--watch"]);
});

test("every capability in the table is measured by a probe", () => {
  // A capability with no probe is a claim nobody checks, which is the
  // thing this gate exists to prevent.
  const probed = new Set(probedCapabilities());
  for (const capability of RUNTIME_CAPABILITIES) {
    assert.ok(
      probed.has(capability.id),
      `no probe measures the capability "${capability.id}"`,
    );
  }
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
  // The close of a database with a live statement used to be a
  // difference: the driver left the file locked on Windows. The defect
  // is fixed (Bun 1.4.5, measured on the Windows runner), so the two
  // runtimes answer the **same** way and the entry is no longer a
  // difference. The assertion is here so that a regression — the file
  // staying locked again — cannot pass unnoticed.
  assert.equal(
    capabilityAnswer("bun", "sqlite-close-under-windows").support,
    "supported",
  );
  assert.equal(
    capabilityAnswer("node", "sqlite-close-under-windows").support,
    "supported",
  );
  assert.equal(
    capabilityAnswer("bun", "sqlite-close-under-windows").detail,
    capabilityAnswer("node", "sqlite-close-under-windows").detail,
    "the two runtimes no longer differ here",
  );
});

test("the answers are the platform's, and both are asked about", () => {
  // Bun's `--watch` restart is the case that needs this: on POSIX it
  // replaces the running process (the same process id), and on Windows
  // it cannot — there is no `execve` there — so it starts a new one.
  // A table that says only one of the two answers is wrong on one of
  // the two platforms.
  assert.equal(
    capabilityAnswer("bun", "watch", "linux").behaviour,
    "restarts-in-the-same-process",
  );
  assert.equal(
    capabilityAnswer("bun", "watch", "win32").behaviour,
    "restarts-in-a-new-process",
  );
  assert.equal(
    capabilityAnswer("node", "watch", "win32").behaviour,
    "restarts-in-a-new-process",
  );
  // On Windows the two runtimes therefore do the **same thing**, and the
  // table must not report a difference there.
  assert.ok(
    runtimeCapabilityDifferences("linux").some(
      (capability) => capability.id === "watch",
    ),
    "on POSIX the restart happens in a different process",
  );
  assert.equal(
    runtimeCapabilityDifferences("win32").some(
      (capability) => capability.id === "watch",
    ),
    false,
    "on Windows both runtimes start a new process",
  );
});

test("a watched program ends its own process under Node.js and not under Bun", () => {
  // The difference that made the notification worker outlive its own
  // shutdown under Bun: the watched program stays alive until the source
  // changes, because the watcher keeps it. Node runs the program in a
  // process of its own, so it ends when its work is done.
  //
  // The difference is **not** a POSIX one: Bun's watcher keeps the
  // program alive on Windows too, even though it restarts it in a new
  // process there. What Windows changes is the other half — a signal
  // cannot be delivered to another process there, so a watched program
  // never gets to finish a shutdown under either runtime.
  assert.equal(
    capabilityAnswer("node", "watch-exit", "linux").behaviour,
    "ends-the-program-process",
  );
  assert.equal(
    capabilityAnswer("bun", "watch-exit", "linux").behaviour,
    "keeps-the-program-process-alive",
  );
  assert.equal(
    capabilityAnswer("bun", "watch-exit", "win32").behaviour,
    "keeps-the-program-process-alive",
  );
  assert.ok(
    runtimeCapabilityDifferences("linux").some(
      (capability) => capability.id === "watch-exit",
    ),
    "on POSIX a watched program does not end by itself under Bun",
  );
  assert.ok(
    runtimeCapabilityDifferences("win32").some(
      (capability) => capability.id === "watch-exit",
    ),
    "on Windows a watched program does not end by itself under Bun either",
  );
});

test("a difference is a difference of behaviour, not of wording", () => {
  // Two sentences can differ while the behaviour does not. The table
  // carries a name for what each runtime **does**, and that is what the
  // difference is decided by — otherwise a difference that is not there
  // would be reported, and one that is there could be missed.
  for (const capability of RUNTIME_CAPABILITIES) {
    for (const runtime of ["node", "bun"] as const) {
      const answer = capabilityAnswer(runtime, capability.id, "linux");
      assert.ok(
        answer.behaviour.length > 0,
        `${capability.id}/${runtime} has no behaviour`,
      );
    }
  }
});

test("the differences are the ones the repository has measured", () => {
  // The general answer — the one every platform gets unless it says
  // otherwise. Windows answers `watch` the same way under both runtimes,
  // so that platform's list is asked about separately.
  const differences = runtimeCapabilityDifferences("linux").map(
    (capability) => capability.id,
  ) as CapabilityId[];
  for (const expected of [
    "env-file",
    "env-file-if-exists",
    "watch",
    "watch-exit",
    "watch-preserve-output",
    "use-system-ca",
    "string-raw-non-ascii",
    "test-runner",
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
