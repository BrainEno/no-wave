/**
 * Regenerate the upstream-contract fixture's expected reading.
 *
 *   node scripts/regenerate-upstream-fixture.ts
 *
 * The fixture is a pinned artifact: `scripts/fixtures/upstream-contract/` holds
 * a small Web-shaped source, and `expected.json` records what the scanner
 * reads from it, line by line. When the fixture or the scanner changes, this
 * command rewrites the record; the diff in `expected.json` is then reviewed
 * like any other change.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  REPOSITORY_ROOT,
  describePath,
  namedUpstreamPaths,
  pathText,
  scanUpstream,
  type UpstreamCall,
} from "./lib/upstream-contract.ts";

const FIXTURE_DIRECTORY = "scripts/fixtures/upstream-contract";

function describe(call: UpstreamCall): Record<string, unknown> {
  const path = describePath(call.path);
  return {
    file: call.file,
    line: call.line,
    method: call.method,
    segments: path.segments.map((segment) => segment.join(":")),
    query:
      path.query.kind === "keys"
        ? path.query.keys.join(",")
        : path.query.kind === "none"
          ? "none"
          : "dynamic",
  };
}

const scan = scanUpstream(join(REPOSITORY_ROOT, FIXTURE_DIRECTORY), [""]);
const record = {
  calls: scan.calls.map(describe),
  problems: scan.problems.map((problem) => ({
    file: problem.file,
    line: problem.line,
    message: problem.message,
  })),
  named: namedUpstreamPaths(join(REPOSITORY_ROOT, FIXTURE_DIRECTORY), [""]).map(
    (named) => ({
      file: named.file,
      line: named.line,
      path: pathText(named.path),
    }),
  ),
};
const target = join(REPOSITORY_ROOT, FIXTURE_DIRECTORY, "expected.json");
writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`, "utf8");
console.log(
  `Wrote ${record.calls.length} call(s), ${record.named.length} named path(s) and ${record.problems.length} problem(s) to ${target}.`,
);
