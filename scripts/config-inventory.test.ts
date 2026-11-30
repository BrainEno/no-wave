import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  scanConfiguration,
  scanConfigurationSource,
  type ConfigurationScope,
} from "./lib/config-scan.ts";

/**
 * The configuration inventory is the repository's answer to a question an
 * operator always ends up asking: *what can I set here?*
 *
 * The failure mode it guards against is quiet. A setting added to the code is
 * read by the process and by nothing else — not by `.env.example`, not by the
 * operations pages — so a deployment that needs it starts with an error the
 * documentation does not explain, and a setting that no longer exists stays in
 * the template forever, quietly implying that it does.
 *
 * The check reads the code and the page and holds them against each other:
 *
 *   - every environment name the applications read is in the inventory, in the
 *     scope it is read in;
 *   - every name in the inventory is really read, by the files it claims;
 *   - every runtime setting is in `.env.example`, and every name in
 *     `.env.example` is in the inventory;
 *   - every setting is mentioned in at least one other document, so the
 *     inventory points at the prose that explains it instead of replacing it.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const inventoryFile = join(
  root,
  "docs",
  "operations",
  "configuration-inventory.md",
);
const templateFile = join(root, ".env.example");

export type InventoryEntry = {
  readonly name: string;
  readonly scope: ConfigurationScope;
  readonly defaultValue: string;
  readonly required: string;
  readonly readers: readonly string[];
  readonly notes: string;
};

/**
 * Parse the inventory tables.
 *
 * A row is a table row whose first cell is a single backticked name; the
 * header rows and the separator rows are skipped by the same rule.
 */
export function parseInventory(markdown: string): InventoryEntry[] {
  const entries: InventoryEntry[] = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 6) continue;
    const name = cells[0]!.match(/^`([A-Z][A-Z0-9_]*)`$/);
    if (!name) continue;
    entries.push({
      name: name[1]!,
      scope: cells[1] as ConfigurationScope,
      defaultValue: cells[2]!,
      required: cells[3]!,
      readers:
        cells[4]!.length === 0
          ? []
          : cells[4]!
              .split(",")
              .map((reader) => reader.trim().replace(/^`|`$/g, "")),
      notes: cells[5]!,
    });
  }
  return entries;
}

/** The setting names `.env.example` offers, commented or not. */
export function parseTemplate(template: string): string[] {
  const names = new Set<string>();
  for (const line of template.split("\n")) {
    const match = line.match(/^\s*#?\s*([A-Z][A-Z0-9_]+)=/);
    if (match) names.add(match[1]!);
  }
  return [...names].sort();
}

/** Every Markdown document under `docs/`, excluding the inventory itself. */
function documentationFiles(): { file: string; content: string }[] {
  const files: { file: string; content: string }[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(join(root, directory), {
      withFileTypes: true,
    })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (
        entry.name.endsWith(".md") &&
        path !== "docs/operations/configuration-inventory.md"
      ) {
        files.push({
          file: path,
          content: readFileSync(join(root, path), "utf8"),
        });
      }
    }
  };
  walk("docs");
  return files;
}

const inventory = parseInventory(readFileSync(inventoryFile, "utf8"));
const template = parseTemplate(readFileSync(templateFile, "utf8"));
const scan = scanConfiguration(root);

test("the inventory lists every setting the applications read", () => {
  const declared = new Map(inventory.map((entry) => [entry.name, entry]));
  const missing: string[] = [];
  for (const [name, byScope] of scan.readers) {
    if (!byScope.has("runtime")) continue;
    const entry = declared.get(name);
    if (!entry) missing.push(name);
    else if (entry.scope !== "runtime")
      missing.push(`${name} (declared as ${entry.scope})`);
  }
  assert.deepEqual(
    missing,
    [],
    "settings the applications read but the inventory does not list as runtime",
  );
});

test("every setting in the inventory is read by the code, in the scope it claims", () => {
  const problems: string[] = [];
  for (const entry of inventory) {
    const byScope = scan.readers.get(entry.name);
    if (!byScope) {
      problems.push(`${entry.name} is not read anywhere`);
      continue;
    }
    if (!byScope.has(entry.scope)) {
      problems.push(`${entry.name} is not read in the ${entry.scope} scope`);
    }
  }
  assert.deepEqual(problems, []);
});

test("the inventory's reader list is the list the code has", () => {
  const problems: string[] = [];
  for (const entry of inventory) {
    const byScope = scan.readers.get(entry.name);
    const scanned = byScope ? [...(byScope.get(entry.scope) ?? [])].sort() : [];
    const declared = [...entry.readers].sort();
    if (scanned.join(",") !== declared.join(",")) {
      problems.push(
        `${entry.name}: inventory says ${declared.join(", ") || "nothing"}, code says ${scanned.join(", ") || "nothing"}`,
      );
    }
  }
  assert.deepEqual(problems, []);
});

test("every runtime setting is offered in .env.example", () => {
  const offered = new Set(template);
  const missing = inventory
    .filter((entry) => entry.scope === "runtime")
    .map((entry) => entry.name)
    .filter((name) => !offered.has(name));
  assert.deepEqual(
    missing,
    [],
    "runtime settings an operator cannot find in the template",
  );
});

test("every name in .env.example is in the inventory", () => {
  const declared = new Set(inventory.map((entry) => entry.name));
  const unknown = template.filter((name) => !declared.has(name));
  assert.deepEqual(
    unknown,
    [],
    "names the template offers that nothing explains",
  );
});

test("every setting is explained in at least one other document", () => {
  const documents = documentationFiles();
  const unexplained = inventory
    .map((entry) => entry.name)
    .filter(
      (name) => !documents.some((document) => document.content.includes(name)),
    );
  assert.deepEqual(
    unexplained,
    [],
    "settings the inventory lists but no other document mentions",
  );
});

test("the inventory has no duplicate names and no empty cells", () => {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const entry of inventory) {
    if (seen.has(entry.name)) duplicates.push(entry.name);
    seen.add(entry.name);
    assert.ok(entry.notes.length > 0, `${entry.name} has no note`);
    assert.ok(
      entry.defaultValue.length > 0,
      `${entry.name} has no default column`,
    );
    assert.ok(
      entry.required.length > 0,
      `${entry.name} has no required column`,
    );
    assert.ok(
      ["runtime", "tooling", "test"].includes(entry.scope),
      `${entry.name} has an unknown scope`,
    );
  }
  assert.deepEqual(duplicates, []);
});

test("the scanner reads names, and ignores comments and unrelated words", () => {
  const fixture = `
    // env.NOT_A_SETTING is mentioned in a comment.
    /* env.ALSO_NOT_A_SETTING */
    const direct = env.REAL_SETTING;
    const optional = process.env?.ANOTHER_SETTING;
    const bracketed = env["BRACKETED_SETTING"];
    const { DESTRUCTURED_SETTING } = env;
    const viaHelper = integerSetting(env, "HELPER_SETTING", 1, 0, 10);
    const notASetting = "SOME_STRING";
    function integerSetting(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
      const raw = env[name];
      return raw === undefined ? fallback : Number(raw);
    }
  `;
  assert.deepEqual(scanConfigurationSource(fixture), [
    "ANOTHER_SETTING",
    "BRACKETED_SETTING",
    "DESTRUCTURED_SETTING",
    "HELPER_SETTING",
    "REAL_SETTING",
  ]);
});
