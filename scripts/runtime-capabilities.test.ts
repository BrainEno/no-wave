/**
 * The capability gate's command.
 *
 * The command is what a person runs when a claim in the table has drifted,
 * so what matters is that it **fails** when it should and says which
 * capability drifted. The measurement itself is tested elsewhere; this is
 * about the options, the report and the exit code.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  formatReport,
  parseCapabilityArguments,
  runtimeBinaries,
  type Report,
} from "./runtime-capabilities.ts";

test("the command asks for a machine-readable report when it is told to", () => {
  assert.deepEqual(parseCapabilityArguments(["--json"]), {
    json: true,
    only: undefined,
  });
  assert.deepEqual(parseCapabilityArguments([]), {
    json: false,
    only: undefined,
  });
});

test("the command measures one capability when it is asked to", () => {
  assert.deepEqual(parseCapabilityArguments(["--only", "watch"]), {
    json: false,
    only: "watch",
  });
  assert.deepEqual(parseCapabilityArguments(["--json", "--only", "watch"]), {
    json: true,
    only: "watch",
  });
});

test("an option the command does not know is an error, not a shrug", () => {
  const parsed = parseCapabilityArguments(["--nope"]);
  assert.ok(parsed.error, "an unknown option was accepted");
  assert.match(parsed.error ?? "", /Unknown option/);
});

test("asking for a capability without naming one is an error", () => {
  const parsed = parseCapabilityArguments(["--only"]);
  assert.ok(parsed.error, "a missing capability name was accepted");
  assert.match(parsed.error ?? "", /needs a capability name/);
});

test("the report says what was compared and what could not be measured", () => {
  const report: Report = {
    skipped: false,
    skipReason: null,
    compared: ["watch", "env-file"],
    unmeasurable: [
      {
        capability: "sqlite-close-under-windows",
        reason: "the probe cannot be measured on linux.",
      },
    ],
    differences: [],
    observations: [],
  };
  const text = formatReport(report);
  assert.match(text, /compared\s+2 capabilities/);
  assert.match(text, /not here\s+sqlite-close-under-windows/);
});

test("the report says plainly when the two runtimes agree", () => {
  const report: Report = {
    skipped: false,
    skipReason: null,
    compared: ["watch"],
    unmeasurable: [],
    differences: [],
    observations: [],
  };
  assert.match(
    formatReport(report),
    /behave the way the repository says they do/,
  );
});

test("the report names every difference it found", () => {
  const report: Report = {
    skipped: false,
    skipReason: null,
    compared: ["watch"],
    unmeasurable: [],
    differences: [
      {
        capability: "watch",
        kind: "expected-value",
        runtime: "bun",
        name: "restartedInANewProcess",
        expected: true,
        actual: false,
        message:
          'bun was expected to produce true for "restartedInANewProcess", and produced false.',
      },
    ],
    observations: [],
  };
  const text = formatReport(report);
  assert.match(text, /no longer behave the way the repository says/);
  assert.match(text, /restartedInANewProcess/);
  assert.match(text, /expected to produce true/);
});

test("a skipped report says why it was skipped", () => {
  const report: Report = {
    skipped: true,
    skipReason: "Bun is not installed.",
    compared: [],
    unmeasurable: [],
    differences: [],
    observations: [],
  };
  assert.match(formatReport(report), /Bun is not installed/);
});

test("the runtimes are looked for where they can be found", () => {
  // The search path is injected rather than taken from the environment,
  // so the test does not depend on what is installed — and does not fail
  // under Bun, where this process is not Node.js at all.
  const directory = mkdtempSync(join(tmpdir(), "no-wave-capability-test-"));
  const nodeBinary = join(directory, "node");
  writeFileSync(nodeBinary, "#!/bin/sh\nexit 0\n");
  chmodSync(nodeBinary, 0o755);
  const binaries = runtimeBinaries({
    environment: {
      PATH: directory,
      HOME: directory,
    },
    searchPath: directory,
  });
  assert.equal(binaries.length, 2);
  assert.deepEqual(binaries.map((entry) => entry.id).sort(), ["bun", "node"]);
  for (const entry of binaries) {
    assert.ok(
      entry.binary === null || entry.binary.length > 0,
      "a binary entry does not say where it is",
    );
    assert.ok(
      entry.reason === null || entry.reason.length > 0,
      "a missing binary does not say why",
    );
  }
  // Bun is not in that directory, so the entry says why it is missing
  // rather than pretending it was found.
  const bun = binaries.find((entry) => entry.id === "bun");
  assert.equal(bun?.binary, null);
  assert.match(bun?.reason ?? "", /not installed/);
});
