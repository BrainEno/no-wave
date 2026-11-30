/**
 * The Web/API upstream contract gate.
 *
 *   pnpm contract:check
 *
 * The Web builds the API's paths itself, in a dozen modules, and the API
 * answers from one route table. This command reads the Web's source with an
 * AST scanner, resolves every path and method it builds, and matches them
 * against the API's `REST_ROUTES` — the table the dispatcher itself uses.
 *
 * It fails when the Web calls a path the API does not serve, calls a route
 * with a method it does not accept, leaves a path the scanner cannot read, or
 * lets the sitemap read a collection outside the four it is allowed to read.
 *
 * Nothing here starts a server and nothing talks to the database: the
 * contract is a property of two pieces of source, and source is enough.
 */
import {
  REPOSITORY_ROOT,
  UPSTREAM_SOURCE_ROOTS,
  collectCallArguments,
  contractViolations,
  namedUpstreamPaths,
  pathText,
  scanUpstream,
} from "./lib/upstream-contract.ts";

/** The collections the sitemap is allowed to read. */
const SITEMAP_COLLECTIONS = [
  "articles",
  "authors",
  "categories",
  "tags",
] as const;
const SITEMAP_CATALOG = "packages/web-ui/src/lib/sitemap-catalog.ts";

const scan = scanUpstream(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
const violations = contractViolations(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
const named = namedUpstreamPaths(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
const collections = [
  ...new Set(
    collectCallArguments(REPOSITORY_ROOT, SITEMAP_CATALOG, "page", 0).map(
      (entry) => entry.value,
    ),
  ),
].sort();
const allowed = [...SITEMAP_COLLECTIONS].sort();

for (const problem of scan.problems) {
  console.error(`  ✗ ${problem.file}:${problem.line}: ${problem.message}`);
}
for (const violation of violations) {
  console.error(
    `  ✗ ${violation.file}:${violation.line}: ${violation.message}`,
  );
}
for (const collection of collections) {
  if (allowed.includes(collection as (typeof allowed)[number])) continue;
  console.error(
    `  ✗ ${SITEMAP_CATALOG}: the sitemap reads "${collection}", which is not one of ${allowed.join(", ")}`,
  );
}

if (
  scan.problems.length > 0 ||
  violations.length > 0 ||
  collections.length === 0
) {
  console.error(
    `\n${scan.problems.length + violations.length} Web/API contract problem(s).`,
  );
  process.exitCode = 1;
} else {
  const operations = new Set(
    scan.calls.map((call) => `${call.method} ${pathText(call.path)}`),
  );
  console.log(
    `The Web's ${operations.size} upstream operations are routes the API serves, its ${named.length} named API paths are routes the API serves, and the sitemap reads ${collections.join(", ")}.`,
  );
}
