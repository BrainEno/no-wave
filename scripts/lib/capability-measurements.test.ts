/**
 * The measurements: what each probe asks, and what it makes of the answer.
 *
 * The probes are checked against a **fake runtime** — a runner that answers
 * with a prepared answer instead of starting a process. That is what makes
 * the probes testable: the question "does this probe read the program's
 * output, or does it decide by itself?" can only be answered if the
 * program's output can be changed.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  CAPABILITY_PROBES,
  capabilityProbe,
  measureCapability,
  probedCapabilities,
} from "./capability-measurements.ts";
import {
  probeDirectory,
  type ProbeObservation,
  type ProbeRun,
  type ProbeRunner,
  type ProbeSession,
  type ProbeSessionRunner,
} from "./capability-probes.ts";

/**
 * A runner that answers every call with the same prepared answer.
 *
 * The answer is what the "runtime" printed, so a probe that reads the
 * output sees it and a probe that decides by itself does not.
 */
function answeringRunner(answer: Partial<ProbeRun>): ProbeRunner {
  return async () => ({
    code: answer.code ?? 0,
    stdout: answer.stdout ?? "",
    stderr: answer.stderr ?? "",
  });
}

/** A session that says what it was told to say and can be stopped. */
function answeringSession(stdout: string): ProbeSession {
  return {
    stdout: () => stdout,
    stderr: () => "",
    stop: async () => {},
  };
}

type MeasurementInput = Parameters<typeof measureCapability>[0];

/**
 * The inputs a measurement needs, with the capability named.
 *
 * The capability is an argument rather than a field of the overrides, so
 * the helper's return type stays a complete measurement input and a call
 * site cannot leave it out.
 */
function measurementFor(
  capability: string,
  overrides: Partial<Omit<MeasurementInput, "capability">> = {},
): MeasurementInput {
  return {
    capability,
    runtime: "node",
    binary: "/usr/bin/node",
    directory: probeDirectory(),
    run: answeringRunner({}),
    session: (async () => answeringSession("")) as ProbeSessionRunner,
    // The probes that wait for a runtime to notice a change are given a
    // short wait here: the test is about what the probe *measures*, not
    // about how long a watcher takes to notice a file.
    waitMs: 200,
    ...overrides,
  };
}

test("every probe names a capability and asks a question", () => {
  for (const probe of CAPABILITY_PROBES) {
    assert.ok(probe.capability.length > 0, "a probe has no capability");
    assert.ok(probe.question.length > 0, `${probe.capability} asks nothing`);
  }
});

test("every capability in the table has a probe", () => {
  // The table is the contract; a capability with no probe is a claim
  // nobody checks, which is the whole thing this gate exists to stop.
  const probed = new Set(CAPABILITY_PROBES.map((probe) => probe.capability));
  for (const expected of [
    "env-file",
    "env-file-if-exists",
    "unknown-flag",
    "watch",
    "watch-preserve-output",
    "use-system-ca",
    "sqlite-driver",
    "string-raw-non-ascii",
    "connection-reuse",
    "test-runner",
  ]) {
    assert.ok(probed.has(expected), `no probe measures "${expected}"`);
  }
});

test("no two probes measure the same capability", () => {
  const seen = new Set<string>();
  for (const probe of CAPABILITY_PROBES) {
    assert.equal(
      seen.has(probe.capability),
      false,
      `"${probe.capability}" is measured twice`,
    );
    seen.add(probe.capability);
  }
});

test("looking up a probe that does not exist is an error, not a shrug", () => {
  assert.throws(
    () => capabilityProbe("no-such-capability"),
    /No probe measures the capability/,
  );
});

test("the probed capabilities are listed in the order they are measured", () => {
  assert.deepEqual(
    probedCapabilities(),
    CAPABILITY_PROBES.map((probe) => probe.capability),
  );
});

test("the missing environment file is measured by what the runtime did", async () => {
  const observation = await measureCapability(
    measurementFor("env-file", {
      run: answeringRunner({
        code: 9,
        stdout: "",
        stderr: "node: bad option: --env-file",
      }),
    }),
  );
  assert.equal(observation.capability, "env-file");
  assert.equal(observation.runtime, "node");
  assert.equal(observation.values["exitCode"], 9);
  assert.equal(observation.values["started"], false);
});

test("a runtime that loads the environment file says so", async () => {
  const observation = await measureCapability(
    measurementFor("env-file", {
      run: answeringRunner({ code: 0, stdout: "started\n" }),
    }),
  );
  assert.equal(observation.values["exitCode"], 0);
  assert.equal(observation.values["started"], true);
});

test("the optional environment file is measured for more than being loaded", async () => {
  // "Ignored" and "took the file for the program to run" are different
  // failures, and only the second one can end the process.
  const observation = await measureCapability(
    measurementFor("env-file-if-exists", {
      run: answeringRunner({
        code: 1,
        stdout: "",
        stderr:
          "1 | # no-wave-capability-env-file\nerror: Syntax Error\n" +
          "    at /tmp/probe/present.env:1:1",
      }),
    }),
  );
  assert.equal(observation.values["loaded"], false);
  assert.equal(observation.values["ranTheFileAsTheProgram"], true);
});

test("an unknown flag is measured by whether the program started at all", async () => {
  const refused = await measureCapability(
    measurementFor("unknown-flag", {
      run: answeringRunner({
        code: 9,
        stdout: "",
        stderr: "node: bad option: --no-wave-capability-unknown-flag",
      }),
    }),
  );
  assert.equal(refused.values["started"], false);
  assert.equal(refused.values["reportedBadOption"], true);

  const accepted = await measureCapability(
    measurementFor("unknown-flag", {
      run: answeringRunner({ code: 0, stdout: "started\n" }),
    }),
  );
  assert.equal(accepted.values["started"], true);
  assert.equal(accepted.values["reportedBadOption"], false);
});

test("the connection reuse probe asks whether the second request was answered", async () => {
  const answered = await measureCapability(
    measurementFor("connection-reuse", {
      run: answeringRunner({
        code: 0,
        stdout: JSON.stringify({ second: "answered" }),
      }),
    }),
  );
  assert.equal(answered.values["secondRequestAnswered"], true);
  assert.equal(answered.values["secondRequestFailedWith"], null);

  const failed = await measureCapability(
    measurementFor("connection-reuse", {
      run: answeringRunner({
        code: 0,
        stdout: JSON.stringify({ second: "ECONNRESET" }),
      }),
    }),
  );
  assert.equal(failed.values["secondRequestAnswered"], false);
  assert.equal(failed.values["secondRequestFailedWith"], "ECONNRESET");
});

test("a probe whose program printed nothing says so rather than guessing", async () => {
  const observation = await measureCapability(
    measurementFor("connection-reuse", {
      run: answeringRunner({ code: 0, stdout: "not json at all" }),
    }),
  );
  assert.equal(observation.values["secondRequestAnswered"], false);
  assert.equal(observation.values["secondRequestFailedWith"], "unknown");
});

test("the test runner probe measures whether a global reached the next file", async () => {
  const observation = await measureCapability(
    measurementFor("test-runner", {
      run: answeringRunner({ code: 0, stdout: "" }),
    }),
  );
  // Nothing was written, so nothing leaked — which is different from a
  // run that never reached the second file.
  assert.equal(observation.values["globalLeakedIntoTheNextFile"], false);
});

test("the watcher probe reports which process the restart happened in", async () => {
  const observation = await measureCapability(
    measurementFor("watch", {
      session: (async () => answeringSession("")) as ProbeSessionRunner,
    }),
  );
  assert.equal(observation.values["ranAgain"], false);
  assert.equal(observation.values["restartedInANewProcess"], false);
  assert.equal(observation.values["firstProcessId"], null);
  assert.equal(observation.values["secondProcessId"], null);
});

test("a capability that cannot be measured on this platform says so", () => {
  const probe = capabilityProbe("sqlite-close-under-windows");
  assert.equal(probe.measurable("win32"), true);
  assert.equal(probe.measurable("linux"), false);
});

test("the measurement carries the capability and the runtime it came from", async () => {
  const observation: ProbeObservation = await measureCapability(
    measurementFor("use-system-ca"),
  );
  assert.equal(observation.capability, "use-system-ca");
  assert.equal(observation.runtime, "node");
  assert.equal(typeof observation.values, "object");
});
