# Web/API upstream contract check

Status: active

The Web builds the API's paths itself, in a dozen modules; the API answers from
one route table. Nothing in the type system keeps the two in step: a renamed
route or a changed method is a runtime 404 for a reader, not a compile error.

This check closes that gap. It reads the Web's source with an AST scanner,
resolves every path and method the Web builds, and matches them against the
API's `REST_ROUTES` — the same table the dispatcher uses. It runs in about two
seconds, needs no database, no server and no network, and it fails loudly.

```bash
pnpm contract:check
```

## What it checks

- **Every path the Web builds is a route the API serves.** A path the Web
  invents, or one that no longer exists, is a violation.
- **Every method is one the route accepts.** `POST` where the API serves `GET`
  is a violation.
- **Every API path the Web names without calling it is a route the API
  serves.** The Web's policy modules compare API paths to decide how a
  request is handled — which collections may stream, which are buffered
  whole. Those comparisons are a second list of API paths, and a list that
  nothing checks is a list that rots: when the route is renamed, the Web
  stops recognising the path and nothing says so.
- **No path is left unread.** If the scanner cannot resolve a path — a
  computed segment it does not understand, a suffix it cannot classify — it
  reports it instead of silently skipping it. A scanner that quietly stopped
  reading the comment thread would otherwise look like a scanner with nothing
  to complain about.
- **The sitemap reads only its four collections.** `articles`, `authors`,
  `categories` and `tags`. The sitemap walks the API's collections from the
  server, so an uncontrolled collection there would put unbounded data on the
  public internet.

## What it reads

| Source | What it contributes |
| --- | --- |
| [`packages/web-http/src`](../../packages/web-http/src) | The BFF's upstream routes: comments, media, follows, likes, feed, curate, catalogue, auth, session refresh, messaging and notification transports. |
| [`packages/web-ui/src/lib`](../../packages/web-ui/src/lib) | The browser transports and the direct-to-API collection reads. |
| [`apps/api/src/transport/rest/routes.ts`](../../apps/api/src/transport/rest/routes.ts) | The route table. 62 routes, and the only source of truth for what the API serves. |

The scanner follows imports across modules, so a path builder in one file and
the call in another are read as one path. It understands:

- literal paths and template paths;
- dynamic segments, which are matched as the route's own parameters rather
  than compared literally;
- query strings, which are recorded as query keys and never as path segments;
- branches that produce different paths from the same call site;
- a local helper that returns one path or a list of alternative paths;
- a method helper that returns one verb or several alternatives;
- a re-dispatch to an already-resolved operation, which is not a new call;
- a path the source only names — a comparison, a constant, a pattern — which
  is a claim about the API rather than a request.

## The fixtures

`scripts/fixtures/upstream-contract/` holds a small Web-shaped source with
every shape the scanner claims to understand, plus a source with a path it
cannot read. `scripts/upstream-contract.test.ts` compares the scanner's
reading of that fixture against `expected.json`, so a change that loses a
shape fails in the repository rather than in front of a reader.

`scripts/fixtures/upstream-contract-violations/` holds the other half: the
calls and the named paths the gate has to reject. A gate that reports
nothing would also pass "the Web's source has no violation", so the
rejection side needs its own evidence.

`expected.json` records line numbers, so the fixture is excluded from
Prettier (`.prettierignore`) — a formatter must not move the lines it
describes. After changing the fixture or the scanner, regenerate the record
and review the diff:

```bash
pnpm contract:fixture
```

## The tests

`scripts/upstream-contract.test.ts` holds the contract itself:

- the fixture's reading is pinned;
- the repository scan leaves no path unread;
- every scanned path is a route the API serves, with a method it accepts;
- every API path the Web names is a route the API serves;
- the gate rejects a path the API does not serve, a method the route does not
  accept, and an action outside the fixed set the auth route allows;
- the route table is the API's own, and the scan reaches a wide share of it;
- the paths that are easy to forget — the comment thread, conversations,
  notifications, media, feed, follows, likes and views — are still scanned;
- the sitemap reads only its four collections, and the API serves them;
- the Web's auth actions are exactly the ones the API's auth route allows.

The test is discovered by the ordinary root suite (`pnpm test`), so it runs in
CI without a separate step.

## What it does not check

- **Authorization.** That a caller may perform a call is the route handler's
  job, covered by the API's own tests.
- **Response shapes.** The OpenAPI document describes the bodies; this check
  describes the paths and the methods.
- **The Web server's own routes.** `apps/web-rr/app/routes.ts` is a separate
  table, checked by its own smoke run (`pnpm test:routes`).
- **Runtime configuration.** That is the
  [configuration inventory](configuration-inventory.md).
- **The API's own routes.** The table is read, not judged: a route nothing
  calls is a product question, not a contract violation.

## Current baseline

At the time of writing the scan reads 111 call sites, 75 distinct operations
and 46 named API paths, with no unread paths and no violations.

```bash
pnpm contract:check
# The Web's 75 upstream operations are routes the API serves, its 46 named API paths are routes the API serves, and the sitemap reads articles, authors, categories, tags.
```

A change that adds a route to the API but not to the Web is fine. A change
that adds a call in the Web without a route in the API fails this check.
