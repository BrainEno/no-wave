/**
 * What each runtime can and cannot do, as measured rather than assumed.
 *
 * A runtime switch is only honest if the code that switches knows where the
 * two runtimes differ. This module is that knowledge, in one table, with the
 * remedy attached to every difference.
 *
 * Two rules govern the table:
 *
 *   - **Every entry is measured.** The `evidence` field names the document or
 *     the command that established the behaviour. Nothing here is a guess
 *     about a future release, and an entry that cannot be measured is not an
 *     entry.
 *   - **A difference is a fact, not a defect.** "Bun ignores `--use-system-ca`"
 *     is not a bug in Bun; it is a fact the font preparation has to plan for.
 *     The `remedy` field says what this repository does about it.
 *
 * The support levels are deliberately few:
 *
 *   - `supported`  — the runtime does what the name promises.
 *   - `ignored`    — the runtime accepts the flag and does nothing, **without
 *                    saying so**. The dangerous level: nothing fails, the
 *                    behaviour is simply wrong.
 *   - `different`  — the runtime does something, but not the same thing.
 *   - `unsupported`— the runtime refuses the flag.
 */
import type { RuntimeId } from "./runtime-target.ts";

/** The capabilities this repository depends on. */
export type CapabilityId =
  | "env-file"
  | "env-file-if-exists"
  | "watch"
  | "watch-preserve-output"
  | "use-system-ca"
  | "sqlite-driver"
  | "string-raw-non-ascii"
  | "test-runner";

/** How a runtime treats one capability. */
export type CapabilitySupport =
  "supported" | "ignored" | "different" | "unsupported";

/** One runtime's answer for one capability. */
export type CapabilityAnswer = {
  /** The level of support. */
  readonly support: CapabilitySupport;
  /** What the runtime does, in one sentence. */
  readonly detail: string;
};

/** One capability, as both runtimes answer it. */
export type RuntimeCapability = {
  /** The capability's identity. */
  readonly id: CapabilityId;
  /** A short title for reports. */
  readonly title: string;
  /** Node.js's answer. */
  readonly node: CapabilityAnswer;
  /** Bun's answer. */
  readonly bun: CapabilityAnswer;
  /** What this repository does about the difference. */
  readonly remedy: string;
  /** Where the behaviour was measured. */
  readonly evidence: string;
};

/**
 * The table.
 *
 * The order is the order a reader meets the differences in: configuration
 * first, then process supervision, then trust, then the code that runs.
 */
export const RUNTIME_CAPABILITIES: readonly RuntimeCapability[] = Object.freeze(
  [
    {
      id: "env-file",
      title: "Loading an environment file",
      node: {
        support: "different",
        detail:
          "`--env-file` loads the file and refuses to start when it is missing (exit code 9).",
      },
      bun: {
        support: "different",
        detail:
          "`--env-file` loads the file and tolerates a missing one without a word.",
      },
      remedy:
        "The launcher decides which env files exist and hands only those to the runtime, so the two runtimes agree on the outcome even though they disagree on the missing-file case.",
      evidence: "ADR 0060 (`scripts/run.ts`); audit §F.2.4.",
    },
    {
      id: "env-file-if-exists",
      title: "The optional environment file flag",
      node: {
        support: "supported",
        detail:
          "`--env-file-if-exists` loads the file when it is there and continues when it is not.",
      },
      bun: {
        support: "ignored",
        detail:
          "`--env-file-if-exists` is accepted and silently ignored: nothing is loaded and nothing is reported.",
      },
      remedy:
        "No script in this repository uses that spelling. The launcher's own option is `--nw-env-file`, a name no runtime claims, so a missing file can never be skipped in silence.",
      evidence:
        "ADR 0060; audit §F.2.4 (measured: the flag loads nothing under Bun).",
    },
    {
      id: "watch",
      title: "Restarting a watched program",
      node: {
        support: "supported",
        detail: "`--watch` re-runs the entry point when its sources change.",
      },
      bun: {
        support: "different",
        detail:
          "`--watch` also re-runs the entry point, but its trigger set and its restart behaviour differ from Node's.",
      },
      remedy:
        "The local development supervisor owns restarts for both runtimes: it monitors the readiness endpoint and re-launches a crashed role, so the difference never reaches the developer's terminal.",
      evidence: "ADR 0060 (`pnpm dev` remained a Node tool for this reason).",
    },
    {
      id: "watch-preserve-output",
      title: "Keeping a watched program's output",
      node: {
        support: "supported",
        detail:
          "`--watch-preserve-output` keeps the output of the watched process across restarts.",
      },
      bun: {
        support: "unsupported",
        detail: "The flag does not exist; passing it fails the start.",
      },
      remedy:
        "The watch flags are chosen per runtime: Node gets `--watch --watch-preserve-output`, Bun gets `--watch` alone.",
      evidence: "ADR 0060; the local development chain under Bun.",
    },
    {
      id: "use-system-ca",
      title: "Trusting the system certificate store",
      node: {
        support: "supported",
        detail:
          "`--use-system-ca` makes TLS trust the operating system's certificate store.",
      },
      bun: {
        support: "ignored",
        detail:
          "The flag is accepted and silently ignored: TLS keeps its own trust store.",
      },
      remedy:
        "Font preparation runs under Node even when the rest of the stack runs under Bun, because it downloads from upstream hosts that need the system store. The flag is also passed on the command line rather than through `NODE_OPTIONS`, which Bun ignores as well.",
      evidence: "ADR 0060 §T1; audit §J.7 (5).",
    },
    {
      id: "sqlite-driver",
      title: "The SQLite driver",
      node: {
        support: "supported",
        detail:
          "`node:sqlite` is available; from Node 24.15 it is a Release Candidate (Stability 1.2), before that experimental.",
      },
      bun: {
        support: "supported",
        detail:
          "`node:sqlite` is implemented with the same surface, so the same adapter code runs unchanged.",
      },
      remedy:
        "The persistence adapter needs no runtime-specific branch, and the API logs which runtime it is running under so an operator can see it.",
      evidence:
        "Measured under Bun 1.4.5: `node:sqlite` prepares, binds, inserts and selects identically.",
    },
    {
      id: "string-raw-non-ascii",
      title: "`String.raw` with non-ASCII text",
      node: {
        support: "supported",
        detail: "`String.raw` keeps the characters as written.",
      },
      bun: {
        support: "different",
        detail:
          "`String.raw` turns non-ASCII characters into literal `\\uXXXX` text; plain template literals are unaffected.",
      },
      remedy:
        "Production code contains no non-ASCII text inside `String.raw`. The one fixture that did was rewritten to spell the escape out, which yields byte-identical output under both runtimes.",
      evidence:
        "Upstream issue oven-sh/bun#8745; fixed only in 1.4.6-canary at the time of writing.",
    },
    {
      id: "test-runner",
      title: "The test runner",
      node: {
        support: "different",
        detail:
          "`node --test` gives every file its own process and has no default timeout.",
      },
      bun: {
        support: "different",
        detail:
          "`bun test` runs every file in one process unless `--isolate` is given, and times a single test out after five seconds.",
      },
      remedy:
        "The Bun runner restores Node's isolation with `--isolate` and raises the timeout to 120 seconds, because the repository has slow paths. No assertion is weakened, and the same files run under both runners.",
      evidence: "ADR 0060 §T3 (`scripts/lib/bun-test.ts`).",
    },
  ],
);

/** One capability, by identity. */
export function runtimeCapability(id: CapabilityId): RuntimeCapability {
  const capability = RUNTIME_CAPABILITIES.find((entry) => entry.id === id);
  if (!capability) throw new Error(`Unknown runtime capability "${id}".`);
  return capability;
}

/** One runtime's answer for one capability. */
export function capabilityAnswer(
  id: RuntimeId,
  capability: CapabilityId,
): CapabilityAnswer {
  return runtimeCapability(capability)[id];
}

/** Whether a runtime treats a capability the way this repository needs. */
export function capabilityIsUsable(
  id: RuntimeId,
  capability: CapabilityId,
): boolean {
  return capabilityAnswer(id, capability).support === "supported";
}

/**
 * The capabilities that are not plain `supported` for a runtime, with the
 * remedy for each.
 *
 * This is what the development chain turns into warnings: the differences
 * that change what the user has to do.
 */
export function runtimeCapabilityExceptions(
  id: RuntimeId,
): readonly RuntimeCapability[] {
  return RUNTIME_CAPABILITIES.filter(
    (capability) => capability[id].support !== "supported",
  );
}

/**
 * The capabilities the two runtimes answer differently.
 *
 * This is a property of the *pair*, not of one runtime: the env file flag is
 * "different" for both of them, because they differ from each other. The
 * development chain warns about what one runtime cannot do; the doctor shows
 * the pair, side by side.
 */
export function runtimeCapabilityDifferences(): readonly RuntimeCapability[] {
  return RUNTIME_CAPABILITIES.filter(
    (capability) =>
      capability.node.support !== capability.bun.support ||
      capability.node.detail !== capability.bun.detail,
  );
}

/**
 * The capabilities the local development chain had to adapt to.
 *
 * Most differences are handled *by the tools* and never reach the developer:
 * the launcher decides about env files, the supervisor owns restarts, the
 * watch flags are chosen per runtime. Printing all of them would be noise.
 * These two are the ones that changed what the chain itself does, so they
 * are the ones the chain says out loud.
 */
export const LOCAL_CHAIN_CAPABILITIES: readonly CapabilityId[] = Object.freeze([
  "watch-preserve-output",
  "use-system-ca",
]);

/**
 * The notes the local development chain prints for a runtime.
 *
 * One line per capability the chain had to adapt to, and nothing for the
 * ones the chain handles silently.
 */
export function runtimeChainNotes(id: RuntimeId): readonly string[] {
  return LOCAL_CHAIN_CAPABILITIES.map((capability) => {
    const entry = runtimeCapability(capability);
    return `${entry.title}: ${entry[id].detail} -> ${entry.remedy}`;
  });
}

/**
 * The watch flags a runtime accepts.
 *
 * Node keeps the output of the watched process across restarts; Bun has no
 * such flag, and passing one fails the start.
 */
export function runtimeWatchFlags(id: RuntimeId): readonly string[] {
  return id === "node" ? ["--watch", "--watch-preserve-output"] : ["--watch"];
}

/**
 * Whether a runtime can be trusted with the system certificate store.
 *
 * Font preparation downloads from upstream hosts and therefore needs Node
 * even when everything else runs under Bun.
 */
export function runtimeTrustsSystemCertificates(id: RuntimeId): boolean {
  return capabilityAnswer(id, "use-system-ca").support === "supported";
}
