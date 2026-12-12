/**
 * The Cloudflare deployment shape, and the check that keeps it true.
 *
 * This file describes how the application would run on Cloudflare Containers:
 * two served roles behind one thin Worker, and one scheduled drain. It is a
 * **shape**, not a deployment. Nothing here starts a container, opens an
 * account, or touches DNS, and no platform manifest is committed — ADR 0029
 * deleted the last one precisely because it described an architecture nobody
 * had run, and a file that only describes an unrun architecture is the same
 * failure with a new name.
 *
 * What the file does is make the shape **checkable**. Every fact the shape
 * states about this repository — the port the API listens on, the path its
 * readiness probe answers, the prefix the API gates its routes on, the
 * environment names the tiers read — is compared against the repository's own
 * sources. A shape that stops matching the code fails the check instead of
 * quietly describing a deployment that cannot work. The check is a test
 * (`cloudflare-deployment-shape.test.ts`), so the guard runs in CI.
 *
 * Two facts are not derivable from the repository, so they are recorded here as
 * decisions and argued in ADR 0067:
 *
 *   1. **The database path is a direct Neon connection, not Hyperdrive.**
 *      Hyperdrive is a Worker binding, and a container cannot use one:
 *      cloudflare/containers#97 carries Cloudflare's own answer — "hyperdrive
 *      from inside a container isn't supported currently" — and a January 2026
 *      report in the same thread still could not resolve the generated
 *      `*.hyperdrive.local` name. The API container therefore opens its own
 *      TLS connection to Neon's pooled endpoint, exactly as it does on every
 *      other host. The repository's `DATABASE_URL` already means "the pooled
 *      URL", so no new variable and no new code are involved.
 *
 *   2. **Only the API container has outbound internet.** The Web tier reaches
 *      the API through the Worker — a container can call its own Worker over
 *      an outbound intercept — so the Web container needs no route to the
 *      public internet at all.
 *
 * The routing rule is deliberately one prefix rather than a list. The API
 * answers `/api/v1…` and also `/api/media/:id`; the **Web tier answers
 * `/api/media/:id` too**, with the shared caching and ETag rules the browser
 * sees. On a single-origin deployment the browser's media request must keep
 * reaching the Web tier, so the Worker gives the API exactly its versioned
 * prefix and everything else to the Web. A rule that sent `/api/media/*` to the
 * API would answer the same path with different headers — a silent difference
 * in what a reader downloads.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The roles the public Worker routes to. */
export type RoutedRole = "api" | "web";

/** Every process a Cloudflare deployment runs, including the scheduled one. */
export type DeploymentRole = RoutedRole | "notification-worker";

/**
 * The provisioned sizes Cloudflare offers.
 *
 * `lite` is 1/16 of a vCPU and 256 MiB — enough to answer a health probe and
 * nothing else. `basic` is 1/4 of a vCPU and 1 GiB, which is the smallest size
 * that runs this API: the image loads `sharp`, so the process wants more than
 * a quarter of a gigabyte of memory to itself.
 */
export type CloudflareInstanceType =
  "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";

/** How a role comes and goes. */
export type RoleLifecycle = "served" | "scheduled";

export type ContainerRoleShape = {
  readonly role: DeploymentRole;
  /** The image this repository already builds and the CI already proves. */
  readonly dockerfile: string;
  /** The port the process listens on inside the container. */
  readonly port: number;
  /** The path a probe answers on that port. */
  readonly readinessPath: string;
  /** Whether the container may reach the public internet. */
  readonly enableInternet: boolean;
  /** The provisioned size. */
  readonly instanceType: CloudflareInstanceType;
  /** Whether the Worker routes requests to it or a schedule runs it. */
  readonly lifecycle: RoleLifecycle;
  /**
   * How long the instance may sit idle before Cloudflare stops it, or `null`
   * when the role is started and stopped by a schedule and therefore has no
   * idle window of its own.
   */
  readonly inactivityTimeoutMs: number | null;
  /**
   * The environment the role needs, by name. Values never appear here: a
   * secret belongs in the platform's own store, not in this repository.
   */
  readonly environment: readonly string[];
};

/** How the container reaches the database. */
export type DatabasePath = {
  /**
   * `direct-neon-pooled` — the container opens its own connection to Neon's
   * pooled endpoint, using the same `DATABASE_URL` every other host uses.
   */
  readonly path: "direct-neon-pooled";
  /**
   * Whether a Hyperdrive binding serves this path. It does not: Hyperdrive is
   * a Worker binding, and a container cannot use one
   * (cloudflare/containers#97).
   */
  readonly hyperdrive: false;
};

export type CloudflareShape = {
  /**
   * Whether this shape is live. It is not: no account exists, no manifest is
   * committed and nothing has been deployed. The zero-cost path stays the
   * mainline; this is the prepared alternative.
   */
  readonly enabled: false;
  /** The one path prefix the Worker gives to the API tier. */
  readonly apiRoutePrefix: string;
  /** How a container reaches the database. */
  readonly database: DatabasePath;
  /** Every role, by name. */
  readonly roles: Readonly<Record<DeploymentRole, ContainerRoleShape>>;
};

export const CLOUDFLARE_SHAPE: CloudflareShape = Object.freeze({
  enabled: false,
  apiRoutePrefix: "/api/v1",
  database: Object.freeze({ path: "direct-neon-pooled", hyperdrive: false }),
  roles: Object.freeze({
    api: Object.freeze({
      role: "api",
      dockerfile: "apps/api/Dockerfile",
      port: 4000,
      readinessPath: "/ready",
      enableInternet: true,
      instanceType: "basic",
      lifecycle: "served",
      inactivityTimeoutMs: 10 * 60 * 1000,
      environment: Object.freeze([
        "DATABASE_PROVIDER",
        "DATABASE_URL",
        "AUTH_JWT_SECRET",
        "AUTH_JWT_ISSUER",
        "AUTH_JWT_AUDIENCE",
        "SITE_URL",
        "BFF_CLIENT_ADDRESS_SECRET",
      ]),
    }),
    web: Object.freeze({
      role: "web",
      dockerfile: "apps/web-rr/Dockerfile",
      port: 3100,
      readinessPath: "/healthz",
      enableInternet: false,
      instanceType: "basic",
      lifecycle: "served",
      inactivityTimeoutMs: 10 * 60 * 1000,
      environment: Object.freeze(["SITE_URL", "API_BASE_URL"]),
    }),
    "notification-worker": Object.freeze({
      role: "notification-worker",
      dockerfile: "apps/api/Dockerfile",
      port: 4001,
      readinessPath: "/ready",
      enableInternet: true,
      // The drain runs once and exits, but it still loads the whole API image
      // — including `sharp` — so it gets the same size as the API rather than
      // the 256 MiB instance.
      instanceType: "basic",
      lifecycle: "scheduled",
      inactivityTimeoutMs: null,
      environment: Object.freeze([
        "DATABASE_PROVIDER",
        "DATABASE_URL",
        "AUTH_JWT_SECRET",
      ]),
    }),
  }),
});

/**
 * Which role answers a path.
 *
 * One prefix, exactly as the shape says: the API's versioned public prefix and
 * nothing else. The media alias the API also answers (`/api/media/:id`) is
 * **not** in here, because the Web tier serves that same path for the browser
 * and the two answers do not carry the same headers.
 */
export function routeTarget(
  pathname: string,
  shape: CloudflareShape = CLOUDFLARE_SHAPE,
): RoutedRole {
  const prefix = shape.apiRoutePrefix;
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
    ? "api"
    : "web";
}

/** The repository's own texts the shape is compared against. */
export type ShapeSources = {
  readonly apiDockerfile: string;
  readonly webDockerfile: string;
  readonly apiHealthcheck: string;
  readonly webHealthcheck: string;
  readonly apiRestHandler: string;
  readonly apiServer: string;
  readonly webRouteTable: string;
  readonly webRuntime: string;
  readonly apiPersistenceRuntime: string;
  /** Platform manifests found in the repository. There must be none. */
  readonly manifestPaths: readonly string[];
};

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "build",
  "dist",
  "coverage",
  ".react-router",
  ".arena",
  "data",
  ".cache",
]);

/** The file names a platform manifest would have. */
export const PLATFORM_MANIFEST_NAMES = Object.freeze([
  "wrangler.toml",
  "wrangler.json",
  "wrangler.jsonc",
  "cloudflare.config.ts",
  "cloudflare.config.js",
]);

/**
 * Find the platform manifests in the repository.
 *
 * The walk is bounded by the same directory names the test discovery skips, so
 * it does not wander into `node_modules`. The result is a list, not a boolean:
 * the check reports the file it found, because "a manifest exists" is only
 * actionable with its path.
 */
export function findPlatformManifests(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        walk(path);
      } else if (
        entry.isFile() &&
        PLATFORM_MANIFEST_NAMES.includes(entry.name)
      ) {
        found.push(path.slice(root.length + 1));
      }
    }
  };
  walk(root);
  return found.sort();
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Read the repository's own texts. A missing file reads as empty, and the
 * checks then fail — which is the right answer for a moved file. */
export function readShapeSources(root: string): ShapeSources {
  return {
    apiDockerfile: readText(join(root, "apps/api/Dockerfile")),
    webDockerfile: readText(join(root, "apps/web-rr/Dockerfile")),
    apiHealthcheck: readText(join(root, "apps/api/healthcheck.mjs")),
    webHealthcheck: readText(join(root, "apps/web-rr/healthcheck.mjs")),
    apiRestHandler: readText(
      join(root, "apps/api/src/transport/rest/handler.ts"),
    ),
    apiServer: readText(join(root, "apps/api/src/server.ts")),
    webRouteTable: readText(join(root, "apps/web-rr/app/routes.ts")),
    webRuntime: readText(join(root, "apps/web-rr/app/lib/runtime.ts")),
    apiPersistenceRuntime: readText(
      join(root, "apps/api/src/infrastructure/persistence-runtime.ts"),
    ),
    manifestPaths: findPlatformManifests(root),
  };
}

export type ShapeCheck = {
  readonly id: string;
  readonly ok: boolean;
  readonly detail: string;
};

/** The port an image's own `ENV PORT` names. */
function imagePort(dockerfile: string): number | undefined {
  const match = /^ENV PORT=(\d+)\s*$/m.exec(dockerfile);
  return match ? Number(match[1]) : undefined;
}

/** The ports an image's `EXPOSE` line publishes. */
function exposedPorts(dockerfile: string): number[] {
  const match = /^EXPOSE (.+)$/m.exec(dockerfile);
  if (!match) return [];
  return match[1]!
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value));
}

/** The path a probe file fetches on its own port. */
function probedPath(probe: string): string | undefined {
  const match = /`http:\/\/127\.0\.0\.1:\$\{port\}(\/[^`]*)`/.exec(probe);
  return match?.[1];
}

/** The prefix the REST handler gates its routes on. */
function gatedRoutePrefix(handler: string): string | undefined {
  const match =
    /url\.pathname !== "([^"]+)" && !url\.pathname\.startsWith\("\1\/"\)/.exec(
      handler,
    );
  return match?.[1];
}

/** The path prefix of the API's media alias, e.g. `/api/media`. */
function mediaAliasPrefix(handler: string): string | undefined {
  const match = /MEDIA_APPLICATION_PATH = \/\^\\\/api\\\/([a-z0-9]+)/.exec(
    handler,
  );
  return match ? `/api/${match[1]}` : undefined;
}

/** Every `api/…` route the Web tier serves. */
function webApiRoutes(routeTable: string): string[] {
  const routes: string[] = [];
  const pattern = /route\(\s*"([^"]+)"/g;
  for (const match of routeTable.matchAll(pattern)) {
    const path = match[1]!;
    if (path.startsWith("api/")) routes.push(`/${path}`);
  }
  return routes;
}

/**
 * Compare the shape against the repository.
 *
 * Every check is a fact that can be wrong, and each one names the file it was
 * read from, so a failure says where to look instead of only what broke.
 */
export function checkShape(
  sources: ShapeSources,
  shape: CloudflareShape = CLOUDFLARE_SHAPE,
): ShapeCheck[] {
  const checks: ShapeCheck[] = [];
  const api = shape.roles.api;
  const web = shape.roles.web;
  const worker = shape.roles["notification-worker"];

  const apiPort = imagePort(sources.apiDockerfile);
  checks.push({
    id: "api-container-port",
    ok:
      apiPort === api.port &&
      exposedPorts(sources.apiDockerfile).includes(api.port),
    detail: `apps/api/Dockerfile sets PORT=${apiPort ?? "?"} and exposes ${exposedPorts(sources.apiDockerfile).join(", ") || "nothing"}; the shape says ${api.port}.`,
  });

  const webPort = imagePort(sources.webDockerfile);
  checks.push({
    id: "web-container-port",
    ok:
      webPort === web.port &&
      exposedPorts(sources.webDockerfile).includes(web.port),
    detail: `apps/web-rr/Dockerfile sets PORT=${webPort ?? "?"} and exposes ${exposedPorts(sources.webDockerfile).join(", ") || "nothing"}; the shape says ${web.port}.`,
  });

  const apiProbe = probedPath(sources.apiHealthcheck);
  checks.push({
    id: "api-readiness-probe",
    ok: apiProbe === api.readinessPath,
    detail: `apps/api/healthcheck.mjs probes ${apiProbe ?? "nothing"}; the shape says ${api.readinessPath}.`,
  });

  // The Durable Object forwards traffic only after the readiness path answers
  // 200. That is only a safe wait if the API can also say "not yet" — and it
  // must, because the database may still be waking up when the container
  // starts. An API that answered 200 unconditionally would let the edge
  // forward requests to a process whose database is not there yet.
  const canRefuseReadiness =
    /pathname === "\/ready"[\s\S]{0,240}?200 : 503/.test(sources.apiServer);
  checks.push({
    id: "api-readiness-can-refuse",
    ok: canRefuseReadiness,
    detail: canRefuseReadiness
      ? "apps/api/src/server.ts answers /ready with 503 while the database is not ready."
      : "apps/api/src/server.ts no longer refuses /ready with 503; a readiness wait would forward traffic too early.",
  });

  const webProbe = probedPath(sources.webHealthcheck);
  checks.push({
    id: "web-readiness-probe",
    ok: webProbe === web.readinessPath,
    detail: `apps/web-rr/healthcheck.mjs probes ${webProbe ?? "nothing"}; the shape says ${web.readinessPath}.`,
  });

  const gated = gatedRoutePrefix(sources.apiRestHandler);
  checks.push({
    id: "api-route-prefix",
    ok: gated === shape.apiRoutePrefix,
    detail: `apps/api/src/transport/rest/handler.ts gates on ${gated ?? "no prefix"}; the shape says ${shape.apiRoutePrefix}.`,
  });

  const apiRoutes = webApiRoutes(sources.webRouteTable);
  const shadowed = apiRoutes.filter(
    (path) => routeTarget(path, shape) !== "web",
  );
  checks.push({
    id: "web-api-routes-stay-on-the-web",
    ok: apiRoutes.length > 0 && shadowed.length === 0,
    detail:
      shadowed.length === 0
        ? `The Web tier's ${apiRoutes.length} /api routes all stay on the Web tier.`
        : `The Web tier serves ${shadowed.join(", ")}, which the shape would send to the API tier.`,
  });

  const alias = mediaAliasPrefix(sources.apiRestHandler);
  const aliasIsWeb =
    alias === undefined || routeTarget(`${alias}/probe`, shape) === "web";
  checks.push({
    id: "media-alias-stays-on-the-web",
    ok: aliasIsWeb,
    detail:
      alias === undefined
        ? "apps/api/src/transport/rest/handler.ts has no media alias to check."
        : `The API also answers ${alias}/:id; the shape routes it to ${routeTarget(`${alias}/probe`, shape)}.`,
  });

  const webReadsApiBaseUrl = sources.webRuntime.includes("API_BASE_URL");
  checks.push({
    id: "web-api-origin-variable",
    ok: webReadsApiBaseUrl && web.environment.includes("API_BASE_URL"),
    detail: `apps/web-rr/app/lib/runtime.ts reads API_BASE_URL: ${webReadsApiBaseUrl}; the Web role's environment: ${web.environment.join(", ")}.`,
  });

  const apiReadsDatabaseUrl =
    sources.apiPersistenceRuntime.includes("DATABASE_URL");
  checks.push({
    id: "api-database-variable",
    ok: apiReadsDatabaseUrl && api.environment.includes("DATABASE_URL"),
    detail: `apps/api/src/infrastructure/persistence-runtime.ts reads DATABASE_URL: ${apiReadsDatabaseUrl}; the API role's environment: ${api.environment.join(", ")}.`,
  });

  checks.push({
    id: "policy-database-path",
    ok:
      shape.database.path === "direct-neon-pooled" &&
      shape.database.hyperdrive === false,
    detail: `The container's database path is ${shape.database.path}; Hyperdrive serves it: ${shape.database.hyperdrive}.`,
  });

  checks.push({
    id: "policy-container-internet",
    ok:
      api.enableInternet === true &&
      web.enableInternet === false &&
      worker.enableInternet === true,
    detail: `Outbound internet: API ${api.enableInternet}, Web ${web.enableInternet}, worker ${worker.enableInternet}.`,
  });

  checks.push({
    id: "policy-not-enabled",
    ok: shape.enabled === false,
    detail: `The shape is ${shape.enabled ? "enabled" : "prepared but not enabled"}.`,
  });

  checks.push({
    id: "no-platform-manifest",
    ok: sources.manifestPaths.length === 0,
    detail:
      sources.manifestPaths.length === 0
        ? "The repository ships no Cloudflare manifest (ADR 0029)."
        : `The repository ships ${sources.manifestPaths.join(", ")}; a manifest needs a deployment that proves it (ADR 0029).`,
  });

  return checks;
}

/** Every check failed. */
export function failedChecks(checks: readonly ShapeCheck[]): ShapeCheck[] {
  return checks.filter((check) => !check.ok);
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (
      statSync(entry).isFile() &&
      import.meta.url === new URL(`file://${entry}`).href
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  const root = process.cwd();
  const checks = checkShape(readShapeSources(root));
  for (const check of checks) {
    console.log(`${check.ok ? "ok  " : "FAIL"} ${check.id}: ${check.detail}`);
  }
  const failures = failedChecks(checks);
  console.log(
    failures.length === 0
      ? `The Cloudflare shape matches the repository (${checks.length} checks).`
      : `${failures.length} of ${checks.length} checks failed.`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
}
