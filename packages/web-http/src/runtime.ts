/**
 * Which runtime this Web process is running under.
 *
 * The Web tier runs under Node.js and under Bun from the same sources, and
 * the two are hard to tell apart from the outside: the same routes answer,
 * the same events are logged, and the same headers are sent. An operator
 * reading a log has no way to tell them apart, and the log that *claims* a
 * runtime has to be right.
 *
 * That is why this module exists. The Web server used to log
 * `node: process.version`, and under Bun `process.version` is Bun's
 * **emulated** Node version (`v26.3.0` while Bun itself was 1.4.5) — a log
 * line that confidently named the wrong runtime. The runtime is now read
 * from the versions the process actually reports.
 *
 * The runtime is a **field**, never an event name: the parity check compares
 * the names and counts of the structured events two runtimes emit, so a
 * runtime-dependent event name would be reported as a behavioural difference
 * when nothing had changed.
 */

/** The runtimes the Web tier can be started under. */
export type WebRuntime = "node" | "bun";

/** What the process knows about the runtime it runs under. */
export type WebRuntimeIdentity = {
  /** Which runtime this is. */
  readonly runtime: WebRuntime;
  /** The runtime's own version string. */
  readonly version: string;
  /** The binary that started the process. */
  readonly execPath: string;
};

/**
 * The versions a process reports.
 *
 * `process.versions` carries an index signature, so a runtime that adds a
 * version of its own — Bun's `bun` — is readable without a cast.
 */
export type RuntimeVersions = Readonly<Record<string, string | undefined>>;

/**
 * Read the identity of the running process.
 *
 * Bun reports `process.versions.bun`; Node does not define the property at
 * all, so the check is "is it a non-empty string". An empty string is not a
 * version, and treating it as one would name a runtime that is not there.
 */
export function describeRuntimeIdentity({
  versions = process.versions,
  execPath = process.execPath,
}: {
  readonly versions?: RuntimeVersions;
  readonly execPath?: string;
} = {}): WebRuntimeIdentity {
  if (typeof versions.bun === "string" && versions.bun.length > 0) {
    return { runtime: "bun", version: versions.bun, execPath };
  }
  return { runtime: "node", version: versions.node ?? "unknown", execPath };
}

/**
 * The log fields that state the runtime.
 *
 * They are named after the runtime, not after Node.js: a field called
 * `node` that carries Bun's emulated version is exactly the confusion this
 * module exists to remove. The old `node` field is kept alongside, because
 * a log consumer that reads it today must not break — but it is labelled
 * for what it is.
 */
export function runtimeIdentityFields(
  identity: WebRuntimeIdentity = describeRuntimeIdentity(),
): {
  readonly runtime: WebRuntime;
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
