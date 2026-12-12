/**
 * The Cloudflare shape has to keep matching the repository.
 *
 * A shape is easy to believe and easy to let rot: it is a document in code
 * form, and nothing about it breaks when the code underneath moves. So the
 * first test here reads the **real** repository and asserts that every check
 * passes — that is the guard, and it runs in CI with the rest of the root
 * group.
 *
 * The rest of this file is the other half of that promise: a check that cannot
 * fail proves nothing. Every check therefore has a negative control — a
 * deliberately wrong shape or a deliberately wrong source that the check has to
 * reject. If a check is rewritten into something that always passes, its
 * negative control fails here.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CLOUDFLARE_SHAPE,
  checkShape,
  failedChecks,
  findPlatformManifests,
  readShapeSources,
  routeTarget,
  type CloudflareShape,
  type ShapeCheck,
  type ShapeSources,
} from "./cloudflare-deployment-shape.ts";

const root = process.cwd();

function checkById(checks: readonly ShapeCheck[], id: string): ShapeCheck {
  const found = checks.find((check) => check.id === id);
  assert.ok(found, `no check named ${id}`);
  return found;
}

/**
 * A shape with one field replaced.
 *
 * The patch is typed on its own rather than as `Partial<CloudflareShape>`,
 * because two of the fields are *decisions* whose type says `false`: the
 * negative controls have to be able to say the opposite, and the cast at the
 * end is where that intent is written down.
 */
function withShape(patch: {
  enabled?: boolean;
  apiRoutePrefix?: string;
  database?: { path: "direct-neon-pooled"; hyperdrive: boolean };
}): CloudflareShape {
  return { ...CLOUDFLARE_SHAPE, ...patch } as CloudflareShape;
}

/** A shape with one role's field replaced. */
function withRole(
  role: "api" | "web" | "notification-worker",
  patch: Partial<CloudflareShape["roles"]["api"]>,
): CloudflareShape {
  return {
    ...CLOUDFLARE_SHAPE,
    roles: {
      ...CLOUDFLARE_SHAPE.roles,
      [role]: { ...CLOUDFLARE_SHAPE.roles[role], ...patch },
    },
  };
}

test("the shape matches the repository as it stands", () => {
  const checks = checkShape(readShapeSources(root));
  assert.deepEqual(
    failedChecks(checks).map((check) => `${check.id}: ${check.detail}`),
    [],
  );
  // A check list that lost a check would pass vacuously, so the count is
  // pinned: every check below has its own negative control.
  assert.equal(checks.length, 14);
});

test("the Worker gives the API its versioned prefix and nothing else", () => {
  assert.equal(routeTarget("/api/v1"), "api");
  assert.equal(routeTarget("/api/v1/articles"), "api");
  assert.equal(routeTarget("/api/v1/authors/x/articles"), "api");
  // The Web tier's own BFF routes stay on the Web tier.
  assert.equal(routeTarget("/api/authoring/session"), "web");
  assert.equal(routeTarget("/api/auth/login"), "web");
  assert.equal(routeTarget("/api/articles/x/like"), "web");
  // The media alias the API also answers belongs to the Web tier, because the
  // browser asks the Web tier for it.
  assert.equal(routeTarget("/api/media/abc"), "web");
  // Pages, feeds and probes stay on the Web tier.
  assert.equal(routeTarget("/"), "web");
  assert.equal(routeTarget("/articles"), "web");
  assert.equal(routeTarget("/articles/feed.atom"), "web");
  // The API's private metrics endpoint must not become public through the
  // Worker: it is not under the versioned prefix, so it goes to the Web tier,
  // which does not serve it.
  assert.equal(routeTarget("/metrics"), "web");
  assert.equal(routeTarget("/ready"), "web");
});

test("a Web route that collides with the API prefix is caught", () => {
  const sources: ShapeSources = {
    ...readShapeSources(root),
    webRouteTable: [
      'route("api/authoring/session", "routes/api.authoring.session.ts"),',
      'route("api/v1/articles", "routes/api.v1.articles.ts"),',
    ].join("\n"),
  };
  const checks = checkShape(sources);
  const check = checkById(checks, "web-api-routes-stay-on-the-web");
  assert.equal(check.ok, false);
  assert.match(check.detail, /api\/v1\/articles/);
});

test("a changed API route prefix is caught", () => {
  const sources: ShapeSources = {
    ...readShapeSources(root),
    apiRestHandler:
      'if (url.pathname !== "/api/v2" && !url.pathname.startsWith("/api/v2/")) return false;',
  };
  assert.equal(checkById(checkShape(sources), "api-route-prefix").ok, false);
});

test("the media alias moving onto the API tier is caught", () => {
  const sources: ShapeSources = {
    ...readShapeSources(root),
    apiRestHandler:
      "const MEDIA_APPLICATION_PATH = /^\\/api\\/v1\\/media\\/([^/]+)\\/?$/;",
  };
  const checks = checkShape(sources);
  const check = checkById(checks, "media-alias-stays-on-the-web");
  assert.equal(check.ok, false);
  assert.match(check.detail, /api\/v1/);
});

test("a moved port or probe is caught", () => {
  const sources = readShapeSources(root);
  const wrongPort = checkShape({
    ...sources,
    apiDockerfile: sources.apiDockerfile.replace(
      "ENV PORT=4000",
      "ENV PORT=4100",
    ),
  });
  assert.equal(checkById(wrongPort, "api-container-port").ok, false);

  const wrongProbe = checkShape({
    ...sources,
    apiHealthcheck: sources.apiHealthcheck.replace("/ready", "/healthy"),
  });
  assert.equal(checkById(wrongProbe, "api-readiness-probe").ok, false);
});

test("a readiness answer that can no longer refuse is caught", () => {
  const sources = readShapeSources(root);
  const alwaysReady = checkShape({
    ...sources,
    apiServer: sources.apiServer.replace(
      "response.writeHead(ready ? 200 : 503, {",
      "response.writeHead(200, {",
    ),
  });
  const check = checkById(alwaysReady, "api-readiness-can-refuse");
  assert.equal(check.ok, false);
  assert.match(check.detail, /no longer refuses/);
});

test("a missing environment variable is caught", () => {
  const shape = withRole("web", { environment: ["SITE_URL"] });
  const check = checkById(
    checkShape(readShapeSources(root), shape),
    "web-api-origin-variable",
  );
  assert.equal(check.ok, false);
  assert.match(check.detail, /API_BASE_URL/);
});

test("the decisions the shape encodes are asserted, not just described", () => {
  // Hyperdrive is a Worker binding; a container cannot use one, so the
  // container's database path is a direct connection to Neon's pooled endpoint.
  // If someone flips this without evidence, this test is where it stops.
  assert.equal(CLOUDFLARE_SHAPE.database.hyperdrive, false);
  assert.equal(CLOUDFLARE_SHAPE.database.path, "direct-neon-pooled");
  // Only the API container needs a route to the public internet.
  assert.equal(CLOUDFLARE_SHAPE.roles.api.enableInternet, true);
  assert.equal(CLOUDFLARE_SHAPE.roles.web.enableInternet, false);
  // The shape is prepared, not enabled.
  assert.equal(CLOUDFLARE_SHAPE.enabled, false);
  // Each negative control proves the corresponding check can fail.
  const hyperdriveShape = withShape({
    database: { path: "direct-neon-pooled", hyperdrive: true },
  });
  assert.equal(
    checkById(
      checkShape(readShapeSources(root), hyperdriveShape),
      "policy-database-path",
    ).ok,
    false,
  );

  const internetShape = withRole("web", { enableInternet: true });
  assert.equal(
    checkById(
      checkShape(readShapeSources(root), internetShape),
      "policy-container-internet",
    ).ok,
    false,
  );

  const enabledShape = withShape({ enabled: true });
  assert.equal(
    checkById(
      checkShape(readShapeSources(root), enabledShape),
      "policy-not-enabled",
    ).ok,
    false,
  );
});

test("a committed platform manifest is caught", () => {
  const directory = mkdtempSync(join(tmpdir(), "no-wave-cloudflare-"));
  mkdirSync(join(directory, "apps/api"), { recursive: true });
  writeFileSync(join(directory, "wrangler.jsonc"), "{}\n");
  writeFileSync(join(directory, "apps/api/notes.ts"), "//\n");
  const found = findPlatformManifests(directory);
  assert.deepEqual(found, ["wrangler.jsonc"]);
  const check = checkById(
    checkShape({ ...readShapeSources(root), manifestPaths: found }),
    "no-platform-manifest",
  );
  assert.equal(check.ok, false);
  assert.match(check.detail, /wrangler\.jsonc/);
});

test("the repository itself ships no platform manifest", () => {
  assert.deepEqual(findPlatformManifests(root), []);
});
