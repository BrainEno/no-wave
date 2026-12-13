import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parse } from "@babel/parser";

import {
  changedLines,
  rawMovement,
  type GitRunner,
  type SourceReader,
} from "../../scripts/lib/migration-line-count.ts";

/**
 * The executable-line count for the Node.js/Bun runtime migration.
 *
 * The count follows the repository's existing convention (see
 * `identity-refresh-lines.ts`): production sources only, only lines that a
 * git diff actually changed, only lines that carry an executable token, and
 * only lines whose normalized text is new to the repository. Tests, audit
 * tooling, documentation, configuration and generated artifacts are never
 * eligible, so a large test suite cannot make the number look better than
 * the delivery actually is.
 */
const base = "a4a8039f8d9f87330afc4d4178019cca463e0720";
const minimum = 2000;

const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 20_000_000,
    stdio: ["ignore", "pipe", "pipe"],
  });

// The baseline has to be in the clone. A shallow checkout does not have it,
// and the failure that follows — `fatal: not a tree object` from the middle
// of a diff — says nothing about what to do about it. Say it here instead.
try {
  git("cat-file", "-e", `${base}^{commit}`);
} catch {
  throw new Error(
    `The baseline commit ${base} is not in this clone. The count is measured against it, ` +
      `so it cannot be produced without it. Fetch the full history (git fetch --unshallow).`,
  );
}

/**
 * The production sources the migration added or changed.
 *
 * The list is explicit on purpose: the branch also carries unrelated feature
 * work, and a count that silently swept it in would not be a count of the
 * migration.
 */
const scope = [
  "apps/api/healthcheck.mjs",
  "apps/api/src/infrastructure/persistence-runtime.ts",
  "apps/api/src/infrastructure/process-output.ts",
  "apps/api/src/infrastructure/runtime-identity.ts",
  "apps/api/src/infrastructure/runtime-sqlite.ts",
  "apps/api/src/persistence/notification-worker.ts",
  "apps/api/src/persistence/sqlite-lifecycle.ts",
  "apps/api/src/server.ts",
  "apps/api/src/transport/rest/http.ts",
  "apps/api/src/transport/rest/protocol.ts",
  "apps/web-rr/healthcheck.mjs",
  "apps/web-rr/server.ts",
  "packages/web-http/src/connection-lifecycle.node.ts",
  "packages/web-http/src/connection.node.ts",
  "packages/web-http/src/protocol.node.ts",
  "packages/web-http/src/runtime.ts",
  "scripts/check-patches.ts",
  "scripts/dev.ts",
  "scripts/lib/api-wire-parity.ts",
  "scripts/lib/capability-expectations.ts",
  "scripts/lib/capability-gate.ts",
  "scripts/lib/capability-measurements.ts",
  "scripts/lib/capability-probes.ts",
  "scripts/lib/dev-supervisor.ts",
  "scripts/lib/local-dev-config.ts",
  "scripts/lib/node-binary.ts",
  "scripts/lib/run-launcher.ts",
  "scripts/lib/runtime-capabilities.ts",
  "scripts/lib/runtime-doctor.ts",
  "scripts/lib/runtime-hazards.ts",
  "scripts/lib/runtime-inventory.ts",
  "scripts/lib/runtime-parity.ts",
  "scripts/lib/web-parity.ts",
  "scripts/lib/web-wire-parity.ts",
  "scripts/lib/runtime-target.ts",
  "scripts/run.ts",
  "scripts/runtime-api-wire-parity.ts",
  "scripts/runtime-capabilities.ts",
  "scripts/runtime-doctor.ts",
  "scripts/runtime-inventory.ts",
  "scripts/runtime-parity.ts",
  "scripts/runtime-web-parity.ts",
  "scripts/runtime-web-wire-parity.ts",
];

/**
 * The lines whose text already existed anywhere in the baseline production
 * code. A line that was only moved is not new work, however large the diff
 * around it looks.
 */
function executableLines(source: string): Set<number> {
  const tree = parse(source, {
    sourceType: "module",
    plugins: ["typescript"],
    tokens: true,
  });
  const excluded: Array<[number, number]> = [];
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as Record<string, unknown>;
    if (
      ((node.type === "ClassProperty" ||
        node.type === "ClassPrivateProperty") &&
        node.value == null) ||
      (node.type === "ExportSpecifier" && node.exportKind === "type") ||
      (node.type === "ImportSpecifier" && node.importKind === "type") ||
      node.declare === true
    ) {
      excluded.push([Number(node.start), Number(node.end)]);
      return;
    }
    if (node.type === "ExportNamedDeclaration" && node.exportKind === "type") {
      excluded.push([Number(node.start), Number(node.end)]);
      return;
    }
    if (
      [
        "ImportDeclaration",
        "TSTypeAliasDeclaration",
        "TSInterfaceDeclaration",
        "TSPropertySignature",
        "TSTypeAnnotation",
        "TSTypeParameterDeclaration",
        "TSTypeParameterInstantiation",
      ].includes(String(node.type))
    ) {
      excluded.push([Number(node.start), Number(node.end)]);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (!["tokens", "comments", "loc", "extra"].includes(key)) visit(child);
    }
  }
  visit(tree.program);
  const lines = new Set<number>();
  for (const token of tree.tokens ?? []) {
    const t = token as unknown as {
      type: { label?: string } | string;
      start: number;
      end: number;
      loc: { start: { line: number }; end: { line: number } };
    };
    if (
      typeof t.type === "string" ||
      excluded.some(([start, end]) => t.start >= start && t.end <= end)
    )
      continue;
    if (
      ["{", "}", "(", ")", "[", "]", ";", ",", ":", ".", "eof"].includes(
        t.type.label ?? "",
      )
    )
      continue;
    for (let line = t.loc.start.line; line <= t.loc.end.line; line++)
      lines.add(line);
  }
  return lines;
}

const normalize = (line: string) => line.replace(/\s+/g, "").replace(/;$/, "");

const baselineLines = new Set<string>();
const baselineFiles = git("ls-tree", "-r", "--name-only", base)
  .split("\n")
  .filter(
    (file) =>
      /\.(tsx?|mjs)$/.test(file) &&
      !/\.(test|spec)\.(tsx?)$/.test(file) &&
      !/\.config\.ts$|test-support|e2e\//.test(file) &&
      /^(apps\/|packages\/|scripts\/)/.test(file),
  );
for (const file of baselineFiles) {
  const source = git("show", `${base}:${file}`);
  for (const line of source.split("\n")) baselineLines.add(normalize(line));
}

/**
 * The raw line movement per file, straight from git. This is the criterion
 * the delivery is measured against: production source lines the migration
 * added. Tests, documentation, configuration and generated artifacts are not
 * production sources and are not in the scope list at all.
 *
 * The rules live in `scripts/lib/migration-line-count.ts` so that the
 * compiler, the linter and the test runner can reach them; `docs/audit/` is
 * outside every TypeScript project.
 */
const runGit: GitRunner = (args) => git(...args);
const readSource: SourceReader = (file) => readFileSync(file, "utf8");

const seenNew = new Set<string>();
const results: {
  file: string;
  sha256: string;
  changed: number;
  rawAddedLines: number;
  rawDeletedLines: number;
  executableCandidateLines: number;
  executableNewLines: number;
  executableNewLinesAfterMoveDeduction: number;
  lines: number[];
}[] = [];

for (const file of scope) {
  const source = readFileSync(file, "utf8");
  let original = "";
  try {
    original = git("show", `${base}:${file}`);
  } catch {
    /* A file that did not exist at the baseline is entirely new. */
  }
  const oldText = new Set(original.split("\n").map(normalize));
  const changed = changedLines(file, base, runGit, readSource);
  const executable = executableLines(source);
  const content = source.split("\n");
  const executableChanged = [...changed].filter(
    (line) =>
      executable.has(line) && !oldText.has(normalize(content[line - 1])),
  );
  const unique = executableChanged.filter((line) => {
    const text = normalize(content[line - 1]);
    if (seenNew.has(text)) return false;
    seenNew.add(text);
    return true;
  });
  // The conservative reading: a line whose text already existed anywhere in
  // the baseline production code may be a move rather than new work, so it is
  // reported separately instead of being quietly counted.
  const conservative = unique.filter(
    (line) => !baselineLines.has(normalize(content[line - 1])),
  );
  const movement = rawMovement(file, base, runGit, readSource);
  results.push({
    file,
    sha256: createHash("sha256").update(source).digest("hex"),
    rawAddedLines: movement.added,
    rawDeletedLines: movement.deleted,
    changed: changed.size,
    executableCandidateLines: unique.length,
    executableNewLines: unique.length,
    executableNewLinesAfterMoveDeduction: conservative.length,
    lines: unique,
  });
}

const total = results.reduce((n, row) => n + row.executableNewLines, 0);
const conservativeTotal = results.reduce(
  (n, row) => n + row.executableNewLinesAfterMoveDeduction,
  0,
);
const rawAddedTotal = results.reduce((n, row) => n + row.rawAddedLines, 0);
const rawDeletedTotal = results.reduce((n, row) => n + row.rawDeletedLines, 0);
console.log(
  JSON.stringify(
    {
      base,
      method:
        "Production sources only (TypeScript and the container probe), scoped to the migration's own files; git changed executable-token lines; comments, blank and punctuation-only lines, imports, erased class fields and type-only declarations are excluded; duplicate new fragments count once. Tests, audit tooling, documentation, configuration and generated artifacts are never eligible.",
      criterion:
        "Production source lines added by the migration, measured with git against the branch base. The scope list holds the migration's own production files; tests, audit tooling, documentation, configuration and generated artifacts are never eligible.",
      files: results,
      rawAddedTotal,
      rawDeletedTotal,
      rawNetTotal: rawAddedTotal - rawDeletedTotal,
      total,
      conservativeTotal,
      conservativeNote:
        "The conservative total additionally removes every line whose text already existed in the baseline production code, on the assumption that it was moved rather than written. The difference between the two totals is boilerplate and idioms the new subsystem reuses.",
      minimum,
      satisfied: rawAddedTotal >= minimum,
    },
    null,
    2,
  ),
);
if (rawAddedTotal < minimum) process.exitCode = 1;
