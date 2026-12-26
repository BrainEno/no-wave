import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  REPOSITORY_ROOT,
  UPSTREAM_SOURCE_ROOTS,
  collectCallArguments,
  contractViolations,
  describePath,
  exportedStringArray,
  matchRestRoute,
  matchRestRouteShapes,
  namedUpstreamPaths,
  parsePathText,
  pathsFromPattern,
  pathText,
  scanUpstream,
  type UpstreamCall,
} from "./lib/upstream-contract.ts";
import { REST_ROUTES } from "../apps/api/src/transport/rest/routes.ts";

/**
 * The Web/API upstream contract gate.
 *
 * The Web builds the API's paths itself, in a dozen modules, and the API
 * answers from one route table. These tests are the gate between them:
 *
 * - the fixture pins what the scanner reads, so a change that loses a shape
 *   fails here rather than in front of a reader;
 * - the repository scan proves every path the Web builds is a route the API
 *   serves, with a method that route accepts;
 * - the coverage list proves the paths that are easy to forget are still
 *   there — a scanner that quietly stopped reading the comment thread would
 *   otherwise look like a scanner with nothing to complain about.
 */

const FIXTURE_DIRECTORY = "scripts/fixtures/upstream-contract";
const VIOLATION_FIXTURE_DIRECTORY =
  "scripts/fixtures/upstream-contract-violations";
const SITEMAP_CATALOG = "packages/web-ui/src/lib/sitemap-catalog.ts";

/** The collections the sitemap is allowed to read. */
const SITEMAP_COLLECTIONS = [
  "articles",
  "authors",
  "categories",
  "tags",
] as const;

type ExpectedCall = {
  file: string;
  line: number;
  method: string;
  segments: string[];
  query: string;
};

type ExpectedProblem = { file: string; line: number; message: string };
type ExpectedNamed = { file: string; line: number; path: string };

function expectation(): {
  calls: ExpectedCall[];
  problems: ExpectedProblem[];
  named: ExpectedNamed[];
} {
  return JSON.parse(
    readFileSync(
      join(REPOSITORY_ROOT, FIXTURE_DIRECTORY, "expected.json"),
      "utf8",
    ),
  ) as {
    calls: ExpectedCall[];
    problems: ExpectedProblem[];
    named: ExpectedNamed[];
  };
}

function describe(call: UpstreamCall): ExpectedCall {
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

function operations(calls: readonly UpstreamCall[]): Set<string> {
  return new Set(calls.map((call) => `${call.method} ${pathText(call.path)}`));
}

test("the fixture pins what the scanner reads from a Web source", () => {
  const directory = join(REPOSITORY_ROOT, FIXTURE_DIRECTORY);
  const scan = scanUpstream(directory, [""]);
  const found = {
    calls: scan.calls.map(describe),
    problems: scan.problems.map((problem) => ({
      file: problem.file,
      line: problem.line,
      message: problem.message,
    })),
    named: namedUpstreamPaths(directory, [""]).map((named) => ({
      file: named.file,
      line: named.line,
      path: pathText(named.path),
    })),
  };
  assert.deepEqual(found, expectation());
});

test("a query-only suffix is not a path segment", () => {
  const scan = scanUpstream(join(REPOSITORY_ROOT, FIXTURE_DIRECTORY), [""]);
  const media = scan.calls.filter((call) =>
    pathText(call.path).startsWith("api/v1/me/media"),
  );
  assert.ok(media.length >= 2, "the fixture must exercise the media suffix");
  for (const call of media) {
    assert.deepEqual(
      describePath(call.path).segments.map((segment) => segment[1]),
      ["api", "v1", "me", "media"],
      "the suffix must not become a path segment",
    );
  }
  const queries = media.map((call) => describePath(call.path).query.kind);
  assert.deepEqual([...new Set(queries)].sort(), ["keys", "none"]);
});

test("the scanner reads the Web's own source without leaving a path unread", () => {
  const scan = scanUpstream(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
  assert.deepEqual(
    scan.problems.map(
      (problem) => `${problem.file}:${problem.line} ${problem.message}`,
    ),
    [],
  );
  assert.ok(scan.calls.length > 50, "the scan found suspiciously few calls");
});

test("every path the Web builds is a route the API serves", () => {
  assert.deepEqual(
    contractViolations(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS).map(
      (violation) => `${violation.file}:${violation.line} ${violation.message}`,
    ),
    [],
  );
});

test("the gate rejects what the API does not serve", () => {
  // A gate that reports nothing would also pass the test above. This fixture
  // is the other half: the calls it holds must each be reported.
  const violations = contractViolations(
    join(REPOSITORY_ROOT, VIOLATION_FIXTURE_DIRECTORY),
    [""],
  );
  assert.deepEqual(
    violations.map((violation) => violation.message),
    [
      "GET api/v1/articles/slug/commentz is not a route the API serves",
      "POST api/v1/me is not a method of me (the API allows GET)",
      "POST api/v1/auth/register-all is not a route the API serves",
      "api/v1/me/articles/archived is named here, but the API does not serve it",
    ],
  );
});

test("a wrapper that carries a path onward is not a call of its own", () => {
  const scan = scanUpstream(
    join(REPOSITORY_ROOT, VIOLATION_FIXTURE_DIRECTORY),
    [""],
  );
  assert.deepEqual(
    scan.calls.map((call) => pathText(call.path)),
    ["api/v1/articles/slug/commentz", "api/v1/me", "api/v1/auth/register-all"],
    "the re-dispatched wrapper must not be read as a fourth call",
  );
});

test("the pattern reader understands the shapes the Web uses", () => {
  const read = (pattern: string): string[] =>
    pathsFromPattern(pattern).map(pathText);
  assert.deepEqual(
    read(String.raw`^api\/v1\/(?:authors|categories|tags)\/[^/?]+\/articles$`),
    [
      "api/v1/authors/{value}/articles",
      "api/v1/categories/{value}/articles",
      "api/v1/tags/{value}/articles",
    ],
  );
  assert.deepEqual(read(String.raw`^api\/v1\/articles\/([^/]+)\/comments$`), [
    "api/v1/articles/{value}/comments",
  ]);
  assert.deepEqual(read(String.raw`^api\/v1\/me\/(articles|feed)$`), [
    "api/v1/me/articles",
    "api/v1/me/feed",
  ]);
  // A pattern the reader does not understand is skipped, not guessed at.
  assert.deepEqual(read(String.raw`^api\/v1\/me\/[a-z]{2,4}$`), []);
  // The Web's own URL is not the API's.
  assert.deepEqual(read(String.raw`^\/api\/v1\/me$`), []);
});

test("every API path the Web names is a route the API serves", () => {
  // The Web's policy modules compare API paths to decide how a request is
  // handled. Those comparisons are a second list of API paths, and a list
  // nothing checks is a list that rots.
  const named = namedUpstreamPaths(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
  assert.ok(named.length > 20, "the scan found suspiciously few named paths");
  assert.deepEqual(
    named
      .filter((entry) => matchRestRouteShapes(entry.path).length === 0)
      .map((entry) => `${entry.file}:${entry.line} ${pathText(entry.path)}`),
    [],
  );
});

test("the route table is the API's own, and the scan reaches it", () => {
  // The count is a tripwire: it changes when a route is added or removed, and
  // a change to it has to be looked at rather than absorbed. It was 62 before
  // the moderation surface (ADR 0026) added its eight routes, and 75 after
  // the messaging semantics (ADR 0070) added their five: withdrawing a
  // message, the block list, one block, the receiving preferences and the
  // account's own deactivation — and the account lifecycle audit (ADR 0071)
  // added the operator's read of it. The account's own interaction lists
  // (ADR 0072) added three more: who this account follows, who follows it,
  // and the comments it wrote. The account-mail capability (ADR 0073) added
  // one more: what this deployment can do about account mail.
  // Editorial submissions desk (Round 11) added ten authenticated routes.
  // Creator writing trust, revisions & originality rights (Round 14) added five routes.
  assert.equal(REST_ROUTES.length, 117);
  const scan = scanUpstream(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
  const matched = new Set<string>();
  for (const call of scan.calls) {
    const match = matchRestRoute(call.path, call.method);
    assert.equal(
      match.kind,
      "matched",
      `${call.method} ${pathText(call.path)}`,
    );
    if (match.kind === "matched") matched.add(match.id);
  }
  assert.ok(matched.size >= 30, `only ${matched.size} routes were reached`);
});

test("the paths that are easy to forget are still scanned", () => {
  const scan = scanUpstream(REPOSITORY_ROOT, UPSTREAM_SOURCE_ROOTS);
  const found = operations(scan.calls);
  const required = [
    "GET api/v1/articles/{slug}/comments?<dynamic>",
    "POST api/v1/articles/{slug}/comments?<dynamic>",
    "PATCH api/v1/comments/{params.id}?locale",
    "GET api/v1/conversations?limit",
    "POST api/v1/conversations",
    "GET api/v1/conversations/{conversationId}",
    "GET api/v1/conversations/{conversationId}/messages?limit",
    "GET api/v1/conversations/{conversationId}/messages?limit&before",
    "POST api/v1/conversations/{conversationId}/messages",
    "PUT api/v1/conversations/{conversationId}/read",
    "POST api/v1/auth/{action}",
    "POST api/v1/auth/refresh",
    "GET api/v1/me/notifications?<dynamic>",
    "GET api/v1/me/notifications/unread-count",
    "POST api/v1/me/notifications/read-all",
    "PUT api/v1/me/notifications/{id}/read",
    "GET api/v1/me/media",
    "POST api/v1/me/media",
    "DELETE api/v1/me/media/{id}",
    "GET api/v1/me/feed?locale&limit&offset",
    "POST api/v1/users/{targetUserId}/follow?locale",
    "DELETE api/v1/users/{targetUserId}/follow?locale",
    "GET api/v1/articles/{slug}/like?locale",
    "PUT api/v1/articles/{slug}/like?locale",
    "POST api/v1/articles/{slug}/views?locale",
  ];
  for (const operation of required) {
    assert.ok(found.has(operation), `the scan did not find ${operation}`);
  }
});

test("the sitemap reads only the four controlled collections", () => {
  const arguments_ = collectCallArguments(
    REPOSITORY_ROOT,
    SITEMAP_CATALOG,
    "page",
    0,
  );
  const collections = [
    ...new Set(arguments_.map((entry) => entry.value)),
  ].sort();
  assert.deepEqual(collections, [...SITEMAP_COLLECTIONS].sort());
});

test("the sitemap's collections are routes the API serves", () => {
  for (const collection of SITEMAP_COLLECTIONS) {
    const match = matchRestRoute(parsePathText(`api/v1/${collection}`), "GET");
    assert.equal(match.kind, "matched", collection);
  }
});

test("the Web's auth actions are the ones the route allows", () => {
  const route = REST_ROUTES.find((entry) => entry.id === "auth");
  assert.ok(route, "the auth route is missing from the table");
  const allowed = route.segments
    .flatMap((segment) =>
      segment.kind === "param" && segment.values ? [...segment.values] : [],
    )
    .sort();
  const actions = [
    ...(exportedStringArray(
      REPOSITORY_ROOT,
      "packages/web-http/src/auth.ts",
      "AUTH_ACTIONS",
    ) ?? []),
    ...(exportedStringArray(
      REPOSITORY_ROOT,
      "packages/web-http/src/auth.ts",
      "IDENTITY_ACTIONS",
    ) ?? []),
  ].sort();
  assert.ok(actions.length > 0, "the Web's auth actions could not be read");
  assert.deepEqual(
    actions,
    allowed,
    "the Web's auth actions and the API's route disagree",
  );
});

test("the scanner reads the API's own route table, not a copy of it", () => {
  const source = readFileSync(
    join(REPOSITORY_ROOT, "scripts/lib/upstream-contract.ts"),
    "utf8",
  );
  assert.ok(
    source.includes('from "@babel/parser"'),
    "the scanner must parse the Web's source",
  );
  assert.ok(
    source.includes("apps/api/src/transport/rest/routes.ts"),
    "the scanner must read the API's own route table",
  );
});
