/**
 * Which runtime is this API process running under.
 *
 * The API runs under Node.js and under Bun from the same sources. An operator
 * reading a log has no way to tell them apart: both answer the same
 * endpoints, both log the same event names, and both write the same
 * `User-Agent`-shaped headers. That is a problem for exactly the questions a
 * log is asked — "which runtime served this request", "is the fleet on the
 * runtime we think it is" — so the process states its runtime once, at
 * startup, in a structured event.
 *
 * The event's **name** is the same under both runtimes
 * (`api.runtime_identity`) and only its fields differ. That is deliberate:
 * the runtime parity check compares the *names and counts* of the structured
 * events two runtimes emit, so a runtime-dependent event name would be
 * reported as a behavioural difference when nothing had changed. The runtime
 * is a **field** here, never a name.
 *
 * The same reason keeps the runtime out of the HTTP responses: the parity
 * check compares response bodies as well, and a body that named its runtime
 * would differ by construction.
 */

/** The runtimes the API can be started under. */
export type ApiRuntime = "node" | "bun";

/** What the process knows about the runtime it runs under. */
export type RuntimeIdentity = {
  /** Which runtime this is. */
  readonly runtime: ApiRuntime;
  /** The runtime's own version string. */
  readonly version: string;
  /** The binary that started the process. */
  readonly execPath: string;
};

/**
 * The versions a process reports.
 *
 * `process.versions` carries an index signature, so a runtime that adds a
 * version of its own — Bun's `bun` — is readable without a cast and without
 * the type pretending to know which runtimes exist.
 */
export type RuntimeVersions = Readonly<Record<string, string | undefined>>;

/**
 * Read the identity of the running process.
 *
 * Bun reports `process.versions.bun` and Node does not define the property
 * at all, so the check is "is it a non-empty string". An empty string is not
 * a version, and treating it as one would report a runtime that is not
 * there.
 */
export function describeRuntimeIdentity({
  versions = process.versions,
  execPath = process.execPath,
}: {
  readonly versions?: RuntimeVersions;
  readonly execPath?: string;
} = {}): RuntimeIdentity {
  if (typeof versions.bun === "string" && versions.bun.length > 0) {
    return { runtime: "bun", version: versions.bun, execPath };
  }
  return { runtime: "node", version: versions.node ?? "unknown", execPath };
}

/**
 * The structured startup event that names the runtime.
 *
 * `execPath` is included because "Bun" alone does not say *which* Bun: a
 * machine can hold several. It is a local path of the process that is
 * already running, not a secret and not a network location.
 */
export type RuntimeIdentityLogEvent = {
  readonly event: "api.runtime_identity";
  readonly level: "info";
  readonly runtime: ApiRuntime;
  readonly runtimeVersion: string;
  readonly runtimePath: string;
  readonly message: string;
};

export function runtimeIdentityLogEvent(
  identity: RuntimeIdentity,
): RuntimeIdentityLogEvent {
  return {
    event: "api.runtime_identity",
    level: "info",
    runtime: identity.runtime,
    runtimeVersion: identity.version,
    runtimePath: identity.execPath,
    message:
      identity.runtime === "bun"
        ? "This API process runs under Bun. The SQLite adapter and the HTTP surface are the same code as under Node.js; the differences between the two runtimes are listed in docs/architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md."
        : "This API process runs under Node.js. The SQLite adapter and the HTTP surface are the same code as under Bun; the differences between the two runtimes are listed in docs/architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md.",
  };
}

/**
 * The log fields that state the runtime.
 *
 * They are named after the runtime, not after Node.js: a field called `node`
 * that carries Bun's emulated Node version is exactly the confusion the
 * identity event exists to remove.
 */
export function runtimeIdentityFields(
  identity: RuntimeIdentity = describeRuntimeIdentity(),
): {
  readonly runtime: ApiRuntime;
  readonly runtimeVersion: string;
  readonly runtimePath: string;
  readonly nodeCompatVersion: string;
} {
  return {
    runtime: identity.runtime,
    runtimeVersion: identity.version,
    runtimePath: identity.execPath,
    // The Node.js version this runtime *emulates*, which is not the same
    // thing as the runtime's own version and is labelled as such.
    nodeCompatVersion: process.version,
  };
}
