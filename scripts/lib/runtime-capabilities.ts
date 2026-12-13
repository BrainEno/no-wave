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
  | "unknown-flag"
  | "watch"
  | "watch-exit"
  | "watch-preserve-output"
  | "use-system-ca"
  | "sqlite-driver"
  | "sqlite-close-under-windows"
  | "string-raw-non-ascii"
  | "connection-reuse"
  | "test-runner";

/** How a runtime treats one capability. */
export type CapabilitySupport =
  "supported" | "ignored" | "different" | "unsupported";

/** One runtime's answer for one capability. */
export type CapabilityAnswer = {
  /** The level of support. */
  readonly support: CapabilitySupport;
  /**
   * What the runtime does, in a form two runtimes can be **compared** by.
   *
   * The prose below is for a reader; this is for the program. Two
   * runtimes differ when they **do** different things, and two sentences
   * can differ while the behaviour does not — on Windows, Bun's `--watch`
   * restart and Node's are the same thing (a new process) and their
   * sentences are not. Deciding "is this a difference?" by comparing
   * prose would report a difference that is not there, so the behaviour
   * has a name of its own.
   */
  readonly behaviour: string;
  /** What the runtime does, in one sentence. */
  readonly detail: string;
  /**
   * What the answer is on Windows, when the platform answers differently.
   *
   * A runtime's behaviour is not the same everywhere, and a table that
   * says only one of the two answers is a table that is wrong on one of
   * them. Bun's `--watch` restart is the case in point: on POSIX it
   * replaces the running process (the same process id), and on Windows it
   * cannot — there is no `execve` there — so it starts a new one.
   */
  readonly onWindows?: {
    /** The level of support there. */
    readonly support: CapabilitySupport;
    /** What it does there, in a form two runtimes can be compared by. */
    readonly behaviour: string;
    /** What the runtime does there, in one sentence. */
    readonly detail: string;
  };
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
        behaviour: "refuses-a-missing-env-file",
        detail:
          "`--env-file` loads the file and refuses to start when it is missing (exit code 9).",
      },
      bun: {
        support: "different",
        behaviour: "tolerates-a-missing-env-file",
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
        behaviour: "loads-the-file-when-it-is-there",
        detail:
          "`--env-file-if-exists` loads the file when it is there and continues when it is not.",
      },
      bun: {
        support: "ignored",
        behaviour: "runs-the-file-as-the-program",
        detail:
          "`--env-file-if-exists` is not a flag Bun knows: it skips it, and the file the flag names is then taken for the program to run — so an environment file ends the process with a `ReferenceError` that names the file.",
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
        behaviour: "restarts-in-a-new-process",
        detail: "`--watch` re-runs the entry point when its sources change.",
      },
      bun: {
        support: "different",
        behaviour: "restarts-in-the-same-process",
        detail:
          "`--watch` watches the same files and re-runs the entry point for the same reasons, but on POSIX it re-runs it **in the process that was already running** — so everything that process holds survives the restart. Node starts a new process instead, and the old one goes away with everything in it.",
        onWindows: {
          support: "supported",
          behaviour: "restarts-in-a-new-process",
          detail:
            "Windows has no `execve`, so Bun cannot replace the running process: it terminates it and the watcher's parent starts **a new** one. The restart therefore happens in a new process here, exactly as it does under Node.js — and there is no difference to know about.",
        },
      },
      remedy:
        "The local development supervisor owns restarts for both runtimes: it monitors the readiness endpoint and re-launches a crashed role, so the difference never reaches the developer's terminal.",
      evidence:
        "ADR 0060 (`pnpm dev` remained a Node tool for this reason). Measured by `pnpm runtime:capabilities`: the trigger set is the same; on POSIX the process the restart happens in is not. Bun's own source explains the split — `reload_process` calls `execve` on Unix and terminates the process on Windows.",
    },
    {
      id: "watch-exit",
      title: "Ending a watched program that has finished its work",
      node: {
        support: "supported",
        behaviour: "ends-the-program-process",
        detail:
          "`--watch` runs the program in a process of its own, so a program whose work is done and whose event loop drains ends that process. The watcher waits for that end before it runs the program again, so an asynchronous shutdown finishes.",
      },
      bun: {
        support: "different",
        behaviour: "keeps-the-program-process-alive",
        detail:
          "On POSIX `--watch` runs the program **in the watcher's own process**, so the watcher's file handle keeps the event loop alive: a program that has finished its work stays alive until it ends its process itself. The watcher also does not wait for the program to finish: it replaces the running process, and a shutdown that needs more than one turn is cut short.",
        onWindows: {
          support: "different",
          behaviour: "keeps-the-program-process-alive",
          detail:
            "Windows has no `execve`, so Bun cannot replace the running process: it terminates it and the watcher's parent starts **a new** one. The watched program still does not end by itself there — its own `exit` marker never appears, exactly as on POSIX — so the difference between the two runtimes is the same one there. What the platform adds is that **a signal cannot be delivered to another process on Windows**: `SIGTERM` terminates the program outright, so a watched program never gets to finish a shutdown under either runtime, and neither watcher waits for one.",
        },
      },
      remedy:
        "A role that has released everything it held ends its own process. The API role does it in its terminate path (`apps/api/src/server.ts`); the notification worker does it after its cleanup (`apps/api/src/persistence/notification-worker.ts`). Under Bun the watcher's file handle would otherwise keep the role alive after a clean shutdown, and the local development chain would have to kill it. A role's cleanup is asynchronous, so a watcher that does not wait for it cuts it short: the shutdown report of a **reload** is therefore lost under Bun, while the report of a real shutdown — the one a supervisor asked for — is complete.",
      evidence:
        "ADR 0060; measured by `pnpm runtime:capabilities`: the watched program's own `exit` handler runs under Node.js and does not run under Bun until the program ends itself, and only Node.js's watcher gives the program the time to finish an asynchronous shutdown.",
    },
    {
      id: "watch-preserve-output",
      title: "Keeping a watched program's output",
      node: {
        support: "supported",
        behaviour: "keeps-the-output-across-restarts",
        detail:
          "`--watch-preserve-output` keeps the output of the watched process across restarts.",
      },
      bun: {
        support: "ignored",
        behaviour: "accepts-the-flag-and-ignores-it",
        detail:
          "The flag is accepted, because Bun accepts every flag it is given; it is not understood.",
      },
      remedy:
        "The watch flags are chosen per runtime: Node gets `--watch --watch-preserve-output`, Bun gets `--watch` alone.",
      evidence: "ADR 0060; the local development chain under Bun.",
    },
    {
      id: "unknown-flag",
      title: "Refusing a flag the runtime does not know",
      node: {
        support: "different",
        behaviour: "refuses-an-unknown-flag",
        detail:
          "An unknown flag stops the program with `bad option` and exit code 9.",
      },
      bun: {
        support: "ignored",
        behaviour: "accepts-an-unknown-flag",
        detail:
          "Every flag is accepted and the ones it does not know are skipped, so a typo in a flag name is not noticed.",
      },
      remedy:
        "A flag this repository does not recognise is a typo, and a typo should stop the program. The runtimes disagree about that, so the repository never passes a flag it has not verified itself — every flag it uses is named in `scripts/lib/runtime-capabilities.ts` with the runtime that accepts it, and `pnpm runtime:capabilities` measures whether the runtime still accepts it.",
      evidence:
        "Measured by `pnpm runtime:capabilities`. This is the difference that made the `watch-preserve-output` entry wrong: an accepted flag says nothing about whether it was understood.",
    },
    {
      id: "use-system-ca",
      title: "Trusting the system certificate store",
      node: {
        support: "supported",
        behaviour: "trusts-the-system-certificates",
        detail:
          "`--use-system-ca` makes TLS trust the operating system's certificate store.",
      },
      bun: {
        support: "ignored",
        behaviour: "accepts-the-flag-and-ignores-it",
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
        behaviour: "has-statement-close",
        detail:
          "`node:sqlite` is available; from Node 24.15 it is a Release Candidate (Stability 1.2), before that experimental. A prepared statement can also be released on its own with `statement.close()`.",
      },
      bun: {
        support: "different",
        behaviour: "has-no-statement-close",
        detail:
          "`node:sqlite` answers the same way for prepares, bindings, error codes, rollbacks and big integers — but `statement.close()` does not exist, so a statement can only be released by closing the database.",
      },
      remedy:
        "The persistence adapter never calls `statement.close()`; it lets the database finalize its statements. The API measures the driver's surface at startup (`api.sqlite_runtime`) and refuses the one broken combination it knows about: Bun on Windows, where the database's file stays locked while a statement is alive.",
      evidence:
        "Measured under Node.js 24.23.0 and Bun 1.4.5 on the same machine: the instance surface, the statement surface, `ERR_SQLITE_ERROR`, the double-close `ERR_INVALID_STATE`, rollback semantics and the bigint `ERR_OUT_OF_RANGE` are identical; `StatementSync.close()` exists only under Node.js. ADR 0061; audit §BUN-06.",
    },
    {
      id: "sqlite-close-under-windows",
      title: "Releasing a SQLite database's file on Windows",
      node: {
        support: "supported",
        behaviour: "releases-the-file",
        detail:
          "`close()` releases the database and its file, even while a statement is still prepared; a second close reports `ERR_INVALID_STATE`.",
      },
      bun: {
        support: "supported",
        behaviour: "releases-the-file",
        detail:
          "`close()` releases the database and its file, even while a statement is still prepared; a second close reports `ERR_INVALID_STATE`.",
      },
      remedy:
        "The repository refuses Bun on Windows for the API anyway, as a **policy** rather than a workaround: the defect that made it unsafe (bun#40001) is fixed and measured, and the refusal stays until this repository's own data layer has been run under Bun on Windows. The API measures its driver at startup, so a driver that regresses is caught with evidence rather than with a remembered platform rule. Every close goes through one helper that translates a failure into a sentence instead of a bare `EBUSY`.",
      evidence:
        "Reported defect (oven-sh/bun#40001), against Bun 1.4.0; measured on the Windows runner under Bun 1.4.5, which releases the file. Not measurable on Linux, where an open file can still be removed, so the question has no answer there. Measured by `pnpm runtime:capabilities`. ADR 0061; ADR 0065; audit §BUN-06.",
    },
    {
      id: "string-raw-non-ascii",
      title: "`String.raw` with non-ASCII text",
      node: {
        support: "supported",
        behaviour: "keeps-the-characters",
        detail: "`String.raw` keeps the characters as written.",
      },
      bun: {
        support: "different",
        behaviour: "escapes-them",
        detail:
          "`String.raw` turns non-ASCII characters into literal `\\uXXXX` text; plain template literals are unaffected.",
      },
      remedy:
        "Production code contains no non-ASCII text inside `String.raw`. The one fixture that did was rewritten to spell the escape out, which yields byte-identical output under both runtimes.",
      evidence:
        "Upstream issue oven-sh/bun#8745; fixed only in 1.4.6-canary at the time of writing.",
    },
    {
      id: "connection-reuse",
      title: "Reusing a connection after the server closed it",
      node: {
        support: "supported",
        behaviour: "retries-a-broken-connection",
        detail:
          "`fetch` recovers from a pooled connection that the server closed: the request is retried on a fresh connection, so the failure does not reach the caller.",
      },
      bun: {
        support: "supported",
        behaviour: "retries-a-broken-connection",
        detail:
          "`fetch` recovers the same way: the request is retried on a fresh connection, so the failure does not reach the caller.",
      },
      remedy:
        "The server never closes a connection it promised to keep. A response whose request body was left unread carries `Connection: close` and says so, so no client pools a connection that is about to die. The comparison is measured on a raw socket by `pnpm runtime:web-parity`.",
      evidence:
        "ADR 0062; audit §F.2.2 (measured on the Bun of that day: seven Web tests failed under Bun with `ECONNRESET` and passed under Node). **Measured again on every run**: Bun 1.4.5 recovers too, so the difference this entry described is gone and the gate says so rather than leaving a stale claim in the table.",
    },
    {
      id: "test-runner",
      title: "The test runner",
      node: {
        support: "different",
        behaviour: "one-process-per-file",
        detail:
          "`node --test` gives every file its own process and has no default timeout.",
      },
      bun: {
        support: "different",
        behaviour: "one-process-for-all-files",
        detail:
          "`bun test` runs every file in one process unless `--isolate` is given, so a global one file sets is still there in the next one; it also times a single test out after five seconds.",
      },
      remedy:
        "The Bun runner restores Node's isolation with `--isolate` and raises the timeout to 120 seconds, because the repository has slow paths. No assertion is weakened, and the same files run under both runners.",
      evidence:
        "ADR 0060 §T3 (`scripts/lib/bun-test.ts`). Measured by `pnpm runtime:capabilities`.",
    },
  ],
);

/** One capability, by identity. */
export function runtimeCapability(id: CapabilityId): RuntimeCapability {
  const capability = RUNTIME_CAPABILITIES.find((entry) => entry.id === id);
  if (!capability) throw new Error(`Unknown runtime capability "${id}".`);
  return capability;
}

/**
 * One runtime's answer for one capability, **on this platform**.
 *
 * The platform is a parameter so that both answers can be tested on
 * either machine: a test that ran only on the platform it was written on
 * would never notice that the other platform answers differently.
 */
export function capabilityAnswer(
  id: RuntimeId,
  capability: CapabilityId,
  platform: NodeJS.Platform | "other" = process.platform,
): CapabilityAnswer {
  const answer = runtimeCapability(capability)[id];
  if (platform === "win32" && answer.onWindows) {
    return {
      support: answer.onWindows.support,
      behaviour: answer.onWindows.behaviour,
      detail: answer.onWindows.detail,
    };
  }
  return answer;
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
  platform: NodeJS.Platform | "other" = process.platform,
): readonly RuntimeCapability[] {
  return RUNTIME_CAPABILITIES.filter(
    (capability) =>
      capabilityAnswer(id, capability.id, platform).support !== "supported",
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
export function runtimeCapabilityDifferences(
  platform: NodeJS.Platform | "other" = process.platform,
): readonly RuntimeCapability[] {
  return RUNTIME_CAPABILITIES.filter((capability) => {
    const node = capabilityAnswer("node", capability.id, platform);
    const bun = capabilityAnswer("bun", capability.id, platform);
    return node.support !== bun.support || node.behaviour !== bun.behaviour;
  });
}

/**
 * The capabilities the local development chain had to adapt to.
 *
 * Most differences are handled *by the tools* and never reach the developer:
 * the launcher decides about env files, the supervisor owns restarts, the
 * watch flags are chosen per runtime. Printing all of them would be noise.
 * These are the ones that changed what the chain itself does, so they
 * are the ones the chain says out loud.
 */
export const LOCAL_CHAIN_CAPABILITIES: readonly CapabilityId[] = Object.freeze([
  "watch-preserve-output",
  "watch-exit",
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
