/**
 * `pnpm runtime:inventory` — what runs where, under which runtime.
 *
 * The runtime became a declared choice in the previous phase. This command
 * prints the declaration, and `--json` prints it in the form a script reads.
 *
 * The command also **checks** the declaration: a role whose event name is
 * no longer in the code it names has drifted, and the command says so and
 * exits non-zero. A declaration nobody checks is a comment.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  driftedRoles,
  formatRuntimeInventory,
  formatRuntimeInventoryJson,
  inventoryProblems,
  RUNTIME_BEARING_ROLES,
} from "./lib/runtime-inventory.ts";

/** Run the inventory and return the exit code. */
export function runInventory(argv: readonly string[]): number {
  const json = argv.includes("--json");
  for (const argument of argv) {
    if (argument !== "--json") {
      process.stderr.write(`error   Unknown option "${argument}".\n`);
      return 2;
    }
  }
  const problems = inventoryProblems();
  const drifted = driftedRoles();
  process.stdout.write(
    `${json ? formatRuntimeInventoryJson() : formatRuntimeInventory()}\n`,
  );
  if (problems.length > 0) {
    for (const problem of problems)
      process.stderr.write(`error   ${problem}\n`);
    return 1;
  }
  if (drifted.length > 0) {
    for (const role of drifted) {
      process.stderr.write(
        `error   The role "${role.id}" says it announces itself with "${role.identityEvent}", but ${role.declaredIn} does not contain that name any more.\n`,
      );
    }
    return 1;
  }
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runInventory(process.argv.slice(2));
}
