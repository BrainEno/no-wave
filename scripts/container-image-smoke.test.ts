/**
 * The container contract's plan is the same for both runtimes.
 *
 * The contract used to live in two hand-written shell blocks in the workflow,
 * and the Bun block was a **subset** of the Node one: the Bun container never
 * ran the shared HTTP contract, never measured a cold start and never went
 * through the stop/start wake cycle. Nothing failed, because nothing compared
 * the two.
 *
 * This file is that comparison. It asserts the property the deployment needs
 * — "the Bun container is held to the same contract as the Node one" — at the
 * cheapest layer available: the plan, before Docker exists.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  contractPlan,
  optionsFromEnvironment,
  parseRuntime,
  redactedFailureText,
  PASS_PORTS,
  type ContractStep,
  type ImageRuntime,
} from "./container-image-smoke.ts";
import { scanSource } from "./lib/source-scan.ts";

const scriptSource = await readFile(
  new URL("./container-image-smoke.ts", import.meta.url),
  "utf8",
);

const runtimeNames: ImageRuntime[] = ["node", "bun"];

function planFor(runtime: ImageRuntime): ContractStep[] {
  return contractPlan(
    runtime,
    optionsFromEnvironment({ CONTAINER_SMOKE_RUNTIME: runtime }),
  );
}

test("the runtime a pass runs under is named, and an unknown one is refused", () => {
  assert.equal(parseRuntime("node"), "node");
  assert.equal(parseRuntime("bun"), "bun");
  // A typo must be loud: "the image was asked for Bun" is the whole point of
  // the Bun pass, and a silent default would make the pass prove nothing.
  assert.throws(() => parseRuntime("Bun"), /node or bun/);
  assert.throws(() => parseRuntime("nodejs"), /node or bun/);
  assert.throws(() => parseRuntime(undefined), /node or bun/);
  assert.throws(() => parseRuntime(""), /node or bun/);
});

test("both runtimes run the same steps, in the same order", () => {
  const kinds = runtimeNames.map((runtime) =>
    planFor(runtime).map((step) => step.kind),
  );
  assert.deepEqual(
    kinds[0],
    kinds[1],
    "the Bun pass must not be a subset of the Node pass",
  );
  // The sequence is pinned as well: a reordering is a change of contract.
  assert.deepEqual(kinds[0], [
    "inspect-image",
    "inspect-image",
    "inspect-image",
    "migrate",
    "start",
    "start",
    "start",
    "contract",
    "wait-healthy",
    "runtime-identity",
    "runtime-identity",
    "wake",
    "contract",
    "stop-clean",
    "teardown",
  ]);
});

test("each pass checks that the containers report the runtime under test", () => {
  // `RUNTIME=bun` is a request to the image's entry point. If the entry
  // point fell back to Node, the whole contract would be met by the wrong
  // runtime and the Bun pass would prove nothing.
  for (const runtime of runtimeNames) {
    const identities = planFor(runtime).filter(
      (step): step is Extract<ContractStep, { kind: "runtime-identity" }> =>
        step.kind === "runtime-identity",
    );
    assert.deepEqual(
      identities.map((step) => step.name),
      ["api", "web"],
      `the ${runtime} pass must ask both serving roles which runtime they run under`,
    );
    for (const identity of identities) {
      assert.equal(
        identity.runtime,
        runtime,
        `the ${identity.name} container must be asked for ${runtime}`,
      );
    }
  }
});

test("the runtime under test reaches every container the plan starts", () => {
  for (const runtime of runtimeNames) {
    for (const step of planFor(runtime)) {
      if (step.kind === "start") {
        assert.equal(
          step.runtime,
          runtime,
          `the ${step.name} container must be started under ${runtime}`,
        );
      }
      if (step.kind === "migrate") {
        assert.equal(
          step.runtime,
          runtime,
          "the schema must be migrated by the image under the runtime under test",
        );
      }
    }
  }
});

test("the shared HTTP contract runs twice: after the start and after the wake cycle", () => {
  for (const runtime of runtimeNames) {
    const phases = planFor(runtime)
      .filter(
        (step): step is Extract<ContractStep, { kind: "contract" }> =>
          step.kind === "contract",
      )
      .map((step) => step.phase);
    assert.deepEqual(
      phases,
      ["after-start", "after-wake"],
      `the ${runtime} pass must meet the contract after the start and again after the wake cycle`,
    );
  }
});

test("the wake cycle cycles the roles a scaling host would cycle", () => {
  for (const runtime of runtimeNames) {
    const wake = planFor(runtime).find((step) => step.kind === "wake");
    assert.ok(wake, `the ${runtime} pass must exercise the wake cycle`);
    assert.deepEqual(wake.names, ["web", "worker"]);
  }
});

test("every role stops on SIGTERM with a clean exit code", () => {
  for (const runtime of runtimeNames) {
    const stop = planFor(runtime).find((step) => step.kind === "stop-clean");
    assert.ok(stop, `the ${runtime} pass must check the SIGTERM exit codes`);
    assert.deepEqual(stop.names, ["api", "worker", "web"]);
  }
});

test("every role's own health check has to reach healthy", () => {
  for (const runtime of runtimeNames) {
    const wait = planFor(runtime).find((step) => step.kind === "wait-healthy");
    assert.ok(wait, `the ${runtime} pass must wait for the health checks`);
    assert.deepEqual(wait.names, ["api", "worker", "web"]);
  }
});

test("the image's own metadata is checked before the contract runs", () => {
  for (const runtime of runtimeNames) {
    const inspections = planFor(runtime).filter(
      (step) => step.kind === "inspect-image",
    );
    assert.deepEqual(
      inspections.map((step) => step.expect),
      ["nonroot-user", "healthcheck-present", "healthcheck-present"],
      `the ${runtime} pass must check the nonroot user and both health checks`,
    );
  }
});

test("the two passes publish different ports, so one pass cannot break the other", () => {
  assert.notDeepEqual(PASS_PORTS.node, PASS_PORTS.bun);
  const nodePorts = new Set(Object.values(PASS_PORTS.node));
  for (const port of Object.values(PASS_PORTS.bun)) {
    assert.ok(
      !nodePorts.has(port),
      `the Bun pass must not reuse the Node pass's port ${port}`,
    );
  }
});

test("the Web tier reaches the API by its container port, not its published one", () => {
  // The two passes publish the API on different host ports; the Web container
  // talks to the API over the container network, where the port is the same.
  for (const runtime of runtimeNames) {
    const web = planFor(runtime).find(
      (step): step is Extract<ContractStep, { kind: "start" }> =>
        step.kind === "start" && step.role === "web",
    );
    assert.ok(web);
    assert.equal(web.apiBaseUrl, "http://api:4000");
  }
});

test("a failure text is masked before it can be written to a log", () => {
  // The pass takes its configuration from the environment, and the
  // environment holds the CI fixture secrets. A failure message can quote the
  // configuration — an image tag, a URL, a secret that a driver echoed back
  // — so the text has to be masked before it is written, or the log line
  // carries a secret with it.
  const secret = "container-image-ci-secret-0123456789abcdef";
  const masked = redactedFailureText(
    `docker run failed: AUTH_JWT_SECRET=${secret}`,
    [secret],
  );
  assert.ok(
    !masked.includes(secret),
    "the fixture secret must not survive into a log line",
  );
  assert.ok(
    masked.includes("<redacted>"),
    "a masked value has to say that it was masked",
  );
});

/**
 * The names a log line may carry without being redacted.
 *
 * `runtime` is one of two names, `coldStartMs` and `wakeMs` are durations the
 * pass measured, and `escaped` is a failure text that has been through the
 * redaction. Everything else the pass knows came from the environment.
 */
const LOGGED_NAMES = new Set(["runtime", "coldStartMs", "wakeMs", "escaped"]);

/** The argument of a call, and the offset it starts at. */
function argumentOf(
  code: string,
  open: number,
): { readonly text: string; readonly start: number } {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === "(") depth += 1;
    else if (code[index] === ")") {
      depth -= 1;
      if (depth === 0) {
        const raw = code.slice(open + 1, index);
        const leading = raw.length - raw.trimStart().length;
        return { text: raw.trim(), start: open + 1 + leading };
      }
    }
  }
  throw new Error("the call has no closing parenthesis");
}

test("no log line carries a value the environment gave the pass", () => {
  // The environment is where the secrets live, so a value the environment gave
  // may only reach the console through the redaction. This reads the shape of
  // the script rather than its behaviour, because the value that would leak
  // is the one a failing run would have produced.
  const scan = scanSource(scriptSource);
  const calls = [...scan.code.matchAll(/console\.(?:log|error)\s*\(/g)];
  assert.ok(calls.length > 0, "the script writes to the console");
  for (const call of calls) {
    const argument = argumentOf(scan.code, call.index + call[0].length - 1);
    // The redaction is the boundary: whatever it is handed, what comes back
    // is safe to write.
    if (/^redactedFailureText\(.*\)$/s.test(argument.text)) continue;
    // Anything else has to be a sentence the contract itself owns.
    assert.ok(
      argument.text.startsWith("`"),
      `a log line must be a redaction or a fixed sentence: ${argument.text}`,
    );
    const literal = scan.strings.find(
      (token) => token.start === argument.start,
    );
    assert.ok(literal, "the log line is a template literal");
    for (const part of literal.parts) {
      if (part.kind !== "hole") continue;
      for (const name of part.value.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []) {
        assert.ok(
          LOGGED_NAMES.has(name),
          `a log line must not carry ${name}: the environment gave it`,
        );
      }
    }
  }
});
