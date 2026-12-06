/**
 * What runs where, under which runtime, and how it says so.
 *
 * The previous phase made the runtime a *declared* choice: every service
 * says which runtime it runs under, and the switch is one option. That
 * declaration lived in prose — in the launcher's code, in each service's
 * startup log, in the deployment files — and prose drifts.
 *
 * This module is the declaration, in one place, in a form a program can
 * check. It says, for every process in this repository that runs under a
 * runtime:
 *
 * - which role it is, and where its entry point is;
 * - whether the runtime is **switchable** or **fixed**, and, when it is
 *   fixed, *why* — a fixed role without a reason is an accident waiting to
 *   be discovered;
 * - the **event name** the role uses to announce itself, and the **fields**
 *   that event carries, so that "the runtime is a field, never a name" is
 *   checkable rather than a convention.
 *
 * The inventory is checked against the code by
 * `scripts/lib/runtime-inventory.test.ts`: a role that renames its event, or
 * a role that appears without being declared, fails the guard.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repositoryRoot } from "./local-dev-config.ts";

/**
 * How a role's runtime is decided.
 *
 * `switchable` means the deployment chooses, per instance, with `RUNTIME`.
 * `fixed` means the role runs under one runtime for a stated reason.
 */
export type RuntimePolicy = "switchable" | "fixed";

/** One process in this repository that runs under a runtime. */
export type RuntimeBearingRole = {
  /** A stable identifier, used by the guards and by the documents. */
  readonly id: string;
  /** The role's name in prose. */
  readonly name: string;
  /** The file that starts the role, relative to the repository root. */
  readonly entryPoint: string;
  /** Whether the deployment chooses the runtime. */
  readonly policy: RuntimePolicy;
  /** The runtime a `fixed` role is pinned to. */
  readonly fixedRuntime?: "node" | "bun";
  /** Why the role is fixed. Required for a `fixed` role. */
  readonly reason?: string;
  /**
   * The structured event the role announces itself with.
   *
   * A role that has no event does not announce itself: the fixed roles are
   * not services of this repository, they are processes that happen to run
   * under a runtime this repository chose.
   */
  readonly identityEvent?: string;
  /** The fields that event carries. */
  readonly identityFields: readonly string[];
  /** The file that declares the event's name, for the guard to check. */
  readonly declaredIn?: string;
};

/**
 * Every runtime-bearing role in this repository.
 *
 * The order is the order a reader meets them in: the API first, because it
 * is the service everything else talks to.
 */
export const RUNTIME_BEARING_ROLES: readonly RuntimeBearingRole[] = [
  {
    id: "api",
    name: "The HTTP API",
    entryPoint: "apps/api/src/server.ts",
    policy: "switchable",
    identityEvent: "api.runtime_identity",
    identityFields: ["runtime", "runtimeVersion", "runtimePath"],
    declaredIn: "apps/api/src/infrastructure/runtime-identity.ts",
  },
  {
    id: "api-sqlite",
    name: "The API's SQLite adapter",
    entryPoint: "apps/api/src/persistence/sqlite-lifecycle.ts",
    policy: "switchable",
    identityEvent: "api.sqlite_runtime",
    identityFields: ["runtime", "platform", "usable", "missingCapabilities"],
    declaredIn: "apps/api/src/infrastructure/runtime-sqlite.ts",
  },
  {
    id: "notification-worker",
    name: "The notification worker",
    entryPoint: "apps/api/src/persistence/notification-worker.ts",
    policy: "switchable",
    identityEvent: "worker_started",
    identityFields: ["runtime", "runtimeVersion", "runtimePath"],
    declaredIn: "apps/api/src/persistence/notification-worker.ts",
  },
  {
    id: "web",
    name: "The Web server",
    entryPoint: "apps/web-rr/server.ts",
    policy: "switchable",
    identityEvent: "server_listening",
    identityFields: [
      "runtime",
      "runtimeVersion",
      "runtimePath",
      "nodeCompatVersion",
    ],
    declaredIn: "apps/web-rr/server.ts",
  },
  {
    id: "web-dev-server",
    name: "The Web development server",
    entryPoint: "apps/web-rr/vite.config.ts",
    policy: "fixed",
    fixedRuntime: "node",
    reason:
      "It is a Vite process, not a service of this repository; Vite's plugin host is a Node.js API.",
    identityFields: [],
  },
  {
    id: "font-preparation",
    name: "Font preparation",
    entryPoint: "scripts/fonts/generate.ts",
    policy: "fixed",
    fixedRuntime: "node",
    reason:
      "Bun ignores `--use-system-ca`, and a cold font cache must trust the upstream hosts it downloads from.",
    identityFields: [],
  },
];

/** The roles whose runtime the deployment chooses. */
export function switchableRoles(): readonly RuntimeBearingRole[] {
  return RUNTIME_BEARING_ROLES.filter((role) => role.policy === "switchable");
}

/** The roles that are pinned to one runtime. */
export function fixedRoles(): readonly RuntimeBearingRole[] {
  return RUNTIME_BEARING_ROLES.filter((role) => role.policy === "fixed");
}

/**
 * The problems the inventory has with itself.
 *
 * The declarations are only worth anything if they are internally
 * consistent, so the checks live next to the data rather than in a test
 * alone: a role that is fixed without a reason is refused by both.
 */
export function inventoryProblems(
  roles: readonly RuntimeBearingRole[] = RUNTIME_BEARING_ROLES,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const role of roles) {
    if (seen.has(role.id)) {
      problems.push(`The role "${role.id}" is declared twice.`);
    }
    seen.add(role.id);
    if (role.policy === "fixed") {
      if (!role.fixedRuntime) {
        problems.push(
          `The role "${role.id}" is fixed but does not say which runtime it is fixed to.`,
        );
      }
      if (!role.reason || role.reason.length === 0) {
        problems.push(
          `The role "${role.id}" is fixed but does not say why. A fixed role without a reason is an accident waiting to happen.`,
        );
      }
    }
    if (role.policy === "switchable") {
      if (!role.identityEvent) {
        problems.push(
          `The role "${role.id}" is switchable but does not name the event it announces itself with.`,
        );
      }
      if (!role.declaredIn) {
        problems.push(
          `The role "${role.id}" is switchable but does not say which file declares its event.`,
        );
      }
    }
    if (
      !role.identityFields.includes("runtime") &&
      role.policy === "switchable"
    ) {
      problems.push(
        `The role "${role.id}" is switchable but its event carries no "runtime" field. The runtime must be a field, never a name.`,
      );
    }
  }
  return problems;
}

/**
 * Whether the code still declares the event the inventory names.
 *
 * The check is textual on purpose: it asks "does the file that owns this
 * event still contain this event name?", which is the question a rename
 * would break. It is not a type-level check because the event names are
 * string literals in log payloads, and a type cannot keep a log payload's
 * name honest.
 */
export function eventIsDeclared(
  role: RuntimeBearingRole,
  root: string = repositoryRoot,
): boolean {
  // A role without an event has nothing to declare.
  if (!role.identityEvent || !role.declaredIn) return true;
  const file = join(root, role.declaredIn);
  let contents: string;
  try {
    contents = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  // The name is looked for bare rather than quoted: the event reaches the
  // log in more than one shape — a string literal in one service, a bare
  // token in another — and the question here is "does this file still know
  // this event", not "how is it spelled".
  return contents.includes(role.identityEvent);
}

/**
 * The roles whose declared event is not in the code any more.
 *
 * An empty result is the healthy result.
 */
export function driftedRoles(
  roles: readonly RuntimeBearingRole[] = RUNTIME_BEARING_ROLES,
  root: string = repositoryRoot,
): readonly RuntimeBearingRole[] {
  return roles.filter((role) => !eventIsDeclared(role, root));
}

/**
 * The inventory as text.
 *
 * The table is read in a terminal, so it is aligned on plain spaces and
 * carries no box drawing: the same content is read by a person and by a
 * script, and the script has the JSON form.
 */
export function formatRuntimeInventory(
  roles: readonly RuntimeBearingRole[] = RUNTIME_BEARING_ROLES,
): string {
  const lines: string[] = [];
  lines.push("Runtime-bearing roles");
  lines.push("====================");
  lines.push("");
  for (const role of roles) {
    const runtime =
      role.policy === "switchable"
        ? "switchable (RUNTIME=node|bun)"
        : `fixed on ${role.fixedRuntime}`;
    lines.push(`${role.name} — ${runtime}`);
    lines.push(`    entry point   ${role.entryPoint}`);
    if (role.identityEvent) {
      lines.push(`    announces     ${role.identityEvent}`);
    }
    if (role.identityFields.length > 0) {
      lines.push(`    fields        ${role.identityFields.join(", ")}`);
    }
    if (role.reason) lines.push(`    because       ${role.reason}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

/** The inventory as JSON, for the callers that are not a person. */
export function formatRuntimeInventoryJson(
  roles: readonly RuntimeBearingRole[] = RUNTIME_BEARING_ROLES,
): string {
  return JSON.stringify(
    {
      roles: roles.map((role) => ({
        id: role.id,
        name: role.name,
        entryPoint: role.entryPoint,
        policy: role.policy,
        fixedRuntime: role.fixedRuntime ?? null,
        reason: role.reason ?? null,
        identityEvent: role.identityEvent ?? null,
        identityFields: role.identityFields,
        declaredIn: role.declaredIn ?? null,
      })),
    },
    null,
    2,
  );
}
