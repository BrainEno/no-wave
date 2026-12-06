/**
 * The runtime inventory, and the declaration it guards.
 *
 * The inventory is only worth what its guard is worth: a declaration that
 * can drift away from the code is a comment with a table in it. These
 * tests hold the declaration to the code.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  driftedRoles,
  eventIsDeclared,
  fixedRoles,
  formatRuntimeInventory,
  formatRuntimeInventoryJson,
  inventoryProblems,
  RUNTIME_BEARING_ROLES,
  switchableRoles,
  type RuntimeBearingRole,
} from "./runtime-inventory.ts";
import { runInventory } from "../runtime-inventory.ts";

test("every runtime-bearing role is declared exactly once", () => {
  const ids = RUNTIME_BEARING_ROLES.map((role) => role.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(
    ids.length >= 5,
    "the repository has several runtime-bearing roles",
  );
});

test("the declaration has no problems of its own", () => {
  assert.deepEqual(inventoryProblems(), []);
});

test("the switchable roles are the ones a deployment chooses", () => {
  const switchable = switchableRoles().map((role) => role.id);
  assert.deepEqual(switchable, [
    "api",
    "api-sqlite",
    "notification-worker",
    "web",
  ]);
  const fixed = fixedRoles().map((role) => role.id);
  assert.ok(fixed.includes("web-dev-server"));
  assert.ok(fixed.includes("font-preparation"));
});

test("a fixed role says why it is fixed", () => {
  for (const role of fixedRoles()) {
    assert.equal(role.fixedRuntime, "node");
    assert.ok(
      role.reason && role.reason.length > 20,
      `${role.id} has a reason`,
    );
  }
});

test("a switchable role announces itself with an event that carries the runtime", () => {
  for (const role of switchableRoles()) {
    assert.ok(role.identityEvent, `${role.id} names its event`);
    assert.ok(
      role.identityFields.includes("runtime"),
      `${role.id} carries the runtime as a field`,
    );
  }
});

test("the event names are unique across the roles that announce themselves", () => {
  const events = switchableRoles().map((role) => role.identityEvent);
  assert.equal(new Set(events).size, events.length);
});

test("every declared event is still in the code that owns it", () => {
  assert.deepEqual(
    driftedRoles().map((role) => role.id),
    [],
  );
});

test("a role whose event was renamed is detected as drifted", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-inventory-"));
  const file = join(root, "role.ts");
  writeFileSync(file, 'writeLogLine("something_else", {});\n');
  const role: RuntimeBearingRole = {
    id: "example",
    name: "Example",
    entryPoint: "role.ts",
    policy: "switchable",
    identityEvent: "server_listening",
    identityFields: ["runtime"],
    declaredIn: "role.ts",
  };
  assert.equal(eventIsDeclared(role, root), false);
  assert.deepEqual(
    driftedRoles([role], root).map((entry) => entry.id),
    ["example"],
  );
});

test("a role whose declaring file is gone is detected as drifted", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-inventory-"));
  const role: RuntimeBearingRole = {
    id: "example",
    name: "Example",
    entryPoint: "role.ts",
    policy: "switchable",
    identityEvent: "server_listening",
    identityFields: ["runtime"],
    declaredIn: "missing.ts",
  };
  assert.equal(eventIsDeclared(role, root), false);
});

test("a role without an event has nothing to drift", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-inventory-"));
  const role: RuntimeBearingRole = {
    id: "example",
    name: "Example",
    entryPoint: "role.ts",
    policy: "fixed",
    fixedRuntime: "node",
    reason: "because it is not a service of this repository",
    identityFields: [],
  };
  assert.equal(eventIsDeclared(role, root), true);
});

test("a role that is fixed without a reason is refused", () => {
  const problems = inventoryProblems([
    {
      id: "example",
      name: "Example",
      entryPoint: "role.ts",
      policy: "fixed",
      fixedRuntime: "node",
      identityFields: [],
    },
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /does not say why/);
});

test("a role that is fixed without a runtime is refused", () => {
  const problems = inventoryProblems([
    {
      id: "example",
      name: "Example",
      entryPoint: "role.ts",
      policy: "fixed",
      reason: "a reason long enough to count",
      identityFields: [],
    },
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /which runtime it is fixed to/);
});

test("a switchable role with no runtime field is refused", () => {
  const problems = inventoryProblems([
    {
      id: "example",
      name: "Example",
      entryPoint: "role.ts",
      policy: "switchable",
      identityEvent: "example.started",
      identityFields: ["pid"],
      declaredIn: "role.ts",
    },
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /never a name/);
});

test("the readable inventory names every role", () => {
  const text = formatRuntimeInventory();
  for (const role of RUNTIME_BEARING_ROLES) {
    assert.ok(text.includes(role.name), `${role.id} is in the table`);
    assert.ok(text.includes(role.entryPoint), `${role.id} has its entry point`);
  }
  assert.match(text, /switchable \(RUNTIME=node\|bun\)/);
  assert.match(text, /fixed on node/);
});

test("the JSON inventory carries the same facts", () => {
  const parsed = JSON.parse(formatRuntimeInventoryJson()) as {
    roles: {
      id: string;
      policy: string;
      identityEvent: string | null;
      identityFields: string[];
    }[];
  };
  assert.equal(parsed.roles.length, RUNTIME_BEARING_ROLES.length);
  const api = parsed.roles.find((role) => role.id === "api");
  assert.ok(api);
  assert.equal(api.policy, "switchable");
  assert.equal(api.identityEvent, "api.runtime_identity");
  assert.ok(api.identityFields.includes("runtime"));
});

test("the command prints the inventory and succeeds", () => {
  const written: string[] = [];
  const errors: string[] = [];
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    );
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errors.push(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    );
    return true;
  }) as typeof process.stderr.write;
  try {
    assert.equal(runInventory([]), 0);
    assert.equal(runInventory(["--json"]), 0);
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  assert.equal(errors.length, 0);
  assert.ok(written.join("").includes("Runtime-bearing roles"));
});

test("the command refuses an unknown option", () => {
  const errors: string[] = [];
  const originalErr = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errors.push(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    );
    return true;
  }) as typeof process.stderr.write;
  try {
    assert.equal(runInventory(["--what"]), 2);
  } finally {
    process.stderr.write = originalErr;
  }
  assert.match(errors.join(""), /Unknown option "--what"/);
});
