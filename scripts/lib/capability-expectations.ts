/**
 * What the repository says the two runtimes do.
 *
 * **Why this is separate from the measurement.** The measurement
 * (`scripts/lib/capability-measurements.ts`) asks the runtimes; this module
 * states what we answered last time, and the gate compares the two. Keeping
 * them apart is the whole point: a table that is written by the same code
 * that measures it can only ever agree with itself.
 *
 * **What an expectation is.** For one capability, the values each runtime
 * is expected to produce, and — the part that matters — whether the two
 * runtimes are expected to **differ**. A capability whose expectation says
 * "the same" is a capability where a difference would be a defect; one
 * whose expectation says "different" is a difference the repository knows
 * about and has a remedy for.
 *
 * **Every measured value has to be named here.** The gate reports a value
 * that no expectation mentions as an **extra value**: a probe that
 * measures something nobody wrote down is a claim nobody is checking, and
 * the whole point of this table is that every claim in it is checked. The
 * same holds in the other direction — a value named here that a runtime
 * does not measure is a **missing value**, and that is a failure too.
 *
 * **What happens when the runtimes change.** The gate reports the
 * difference by name and by value. Someone then decides: either the
 * expectation is out of date and is rewritten (with the reasoning), or the
 * repository has a new defect and the remedy has to be written. Neither
 * happens by accident, and neither happens silently.
 */
import type { RuntimeId } from "./runtime-target.ts";

/** One measured value, and what it is expected to be. */
export type ExpectedValue = {
  /** The name of the measured value. */
  readonly name: string;
  /** The value the runtime is expected to produce. */
  readonly value: string | number | boolean | null;
};

/** What one runtime is expected to do. */
type RuntimeExpectation = {
  /** Which runtime. */
  readonly runtime: RuntimeId;
  /** The values it is expected to produce. */
  readonly values: readonly ExpectedValue[];
};

/**
 * What both runtimes are expected to do about one capability, **on one
 * platform**.
 *
 * The platform is part of the expectation because a runtime's behaviour is
 * not the same everywhere. Bun's `--watch` restart is the clearest case:
 * on POSIX it replaces the running process with a new image of the same
 * program (**the same process id**), while on Windows it cannot — there
 * is no `execve` there — so the process is terminated and the watcher's
 * parent starts **a new one**. The capability is the same; the answer
 * is not.
 */
export type PlatformExpectation = {
  /** The capability. */
  readonly capability: string;
  /** Whether the two runtimes are expected to behave the same here. */
  readonly sameAcrossRuntimes: boolean;
  /** What Node.js is expected to do here. */
  readonly node: readonly ExpectedValue[];
  /** What Bun is expected to do here. */
  readonly bun: readonly ExpectedValue[];
};

/**
 * What both runtimes are expected to do about one capability.
 */
export type CapabilityExpectation = {
  /** The capability. */
  readonly capability: string;
  /** A sentence saying what the capability is. */
  readonly title: string;
  /**
   * Whether the two runtimes are expected to behave the same.
   *
   * This is the load-bearing field. An expectation that says the runtimes
   * differ is a **known** difference with a remedy; one that says they
   * agree is a claim that a difference would be a **defect**. The gate
   * checks the claim either way: when it says "the same", **every**
   * measured value has to match across the two runtimes, and one that does
   * not is reported as a difference nobody planned for.
   *
   * When it says "different", each runtime is still checked against its
   * own values, and any value that is **not** named for both runtimes is
   * still compared across them — so a value that appears in one runtime
   * and not the other is caught even though a difference is expected.
   */
  readonly sameAcrossRuntimes: boolean;
  /** What Node.js is expected to do. */
  readonly node: readonly ExpectedValue[];
  /** What Bun is expected to do. */
  readonly bun: readonly ExpectedValue[];
  /**
   * What is expected on Windows, where the platform answers differently.
   *
   * It **replaces** the general expectation on that platform, wholesale:
   * every value both runtimes are expected to produce has to be named
   * again. A Windows expectation that forgot a value would then read as
   * a value nobody expected — a loud failure rather than a quiet pass.
   */
  readonly windows?: PlatformExpectation;
  /** What the repository does about the difference. */
  readonly remedy: string;
  /** Where the behaviour was measured. */
  readonly evidence: string;
};

/**
 * The expectation that applies on this platform.
 *
 * The general expectation is the one every platform gets, except on
 * Windows when the capability says what Windows answers. The platform
 * is a parameter so that both answers can be tested on either machine.
 */
export function expectationForPlatform(
  expectation: CapabilityExpectation,
  platform: NodeJS.Platform,
): PlatformExpectation {
  if (platform === "win32" && expectation.windows) {
    return expectation.windows;
  }
  return {
    capability: expectation.capability,
    sameAcrossRuntimes: expectation.sameAcrossRuntimes,
    node: expectation.node,
    bun: expectation.bun,
  };
}

/**
 * The expectations.
 *
 * The order is the order a reader meets the differences in: configuration
 * first, then process supervision, then trust, then the code that runs.
 */
export const CAPABILITY_EXPECTATIONS: readonly CapabilityExpectation[] =
  Object.freeze([
    {
      capability: "env-file",
      title: "Loading an environment file",
      // Node refuses a missing file; Bun loads what is there and says
      // nothing about the rest. A known difference with a remedy.
      sameAcrossRuntimes: false,
      node: [
        { name: "exitCode", value: 9 },
        { name: "started", value: false },
        { name: "reportedMissingFile", value: true },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "started", value: true },
        { name: "reportedMissingFile", value: false },
      ],
      remedy:
        "The launcher decides which env files exist and hands only those to the runtime, so the two runtimes agree on the outcome even though they disagree on the missing-file case.",
      evidence:
        "ADR 0060 (`scripts/run.ts`); audit §F.2.4. Measured by `pnpm runtime:capabilities`.",
    },
    {
      capability: "env-file-if-exists",
      title: "The optional environment file flag",
      sameAcrossRuntimes: false,
      node: [
        { name: "exitCode", value: 0 },
        { name: "loaded", value: true },
        { name: "ranTheFileAsTheProgram", value: false },
      ],
      bun: [
        // Bun does not know this flag. It skips it, and the file it names
        // is then taken for the program to run — so an environment file
        // ends the process with a `ReferenceError` that names the file.
        // "Ignored" is not the same as "harmless".
        { name: "exitCode", value: 1 },
        { name: "loaded", value: false },
        { name: "ranTheFileAsTheProgram", value: true },
      ],
      remedy:
        "No script in this repository uses that spelling. The launcher's own option is `--nw-env-file`, a name no runtime claims, so a missing file can never be skipped in silence.",
      evidence:
        "ADR 0060; audit §F.2.4. Measured by `pnpm runtime:capabilities`.",
    },
    {
      capability: "unknown-flag",
      title: "Refusing a flag the runtime does not know",
      sameAcrossRuntimes: false,
      node: [
        { name: "exitCode", value: 9 },
        { name: "started", value: false },
        { name: "reportedBadOption", value: true },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "started", value: true },
        { name: "reportedBadOption", value: false },
      ],
      remedy:
        "A flag this repository does not recognise is a typo, and a typo should stop the program. The runtimes disagree about that, so the repository never passes a flag it has not verified itself — every flag it uses is listed in `scripts/lib/runtime-target.ts` with the runtime that accepts it.",
      evidence:
        "Measured by `pnpm runtime:capabilities`. This is the difference that made the `watch-preserve-output` entry below wrong: Bun accepts every flag, so an accepted flag says nothing about whether it was understood.",
    },
    {
      capability: "watch",
      title: "Restarting a watched program",
      // The two runtimes watch the same files and both pick the new source
      // up, but they restart in different **processes**: Node starts a new
      // one, Bun re-runs in the process that was already running.
      sameAcrossRuntimes: false,
      node: [
        { name: "ranAgain", value: true },
        // Node runs the program again in a **new** process, so everything
        // the old process held is gone with it.
        { name: "restartedInANewProcess", value: true },
        { name: "restartedWithTheNewValue", value: true },
      ],
      bun: [
        { name: "ranAgain", value: true },
        // Bun runs the program again in the process that was already
        // running: the trigger set is the same, but everything that
        // process holds survives the restart.
        { name: "restartedInANewProcess", value: false },
        { name: "restartedWithTheNewValue", value: true },
      ],
      // **On Windows the answer is different, and the difference is
      // Bun's own design.** Bun's hot reload replaces the running
      // process with a new image of the same program — `execve` — which
      // keeps the process id. Windows has no `execve`: there, Bun
      // terminates the process with a magic exit code and the watcher's
      // parent starts a **new** one. So on Windows both runtimes restart
      // in a new process, and there is **no difference** to know about.
      windows: {
        capability: "watch",
        sameAcrossRuntimes: true,
        node: [
          { name: "ranAgain", value: true },
          { name: "restartedInANewProcess", value: true },
          { name: "restartedWithTheNewValue", value: true },
        ],
        bun: [
          { name: "ranAgain", value: true },
          // The restart happens in a new process here, because there is
          // no way to replace the running one.
          { name: "restartedInANewProcess", value: true },
          { name: "restartedWithTheNewValue", value: true },
        ],
      },
      remedy:
        "The local development supervisor owns restarts for both runtimes: it monitors the readiness endpoint and re-launches a crashed role, so the difference never reaches the developer's terminal.",
      evidence:
        "ADR 0060 (`pnpm dev` remained a Node tool for this reason). Measured by `pnpm runtime:capabilities`: the two runtimes watch the same files, and the difference is **which process** the restart happens in — on POSIX. Bun's own source explains the platform split: `reload_process` calls `execve` on Unix and terminates the process on Windows, where the watcher's parent starts a new one.",
    },
    {
      capability: "watch-exit",
      title: "Ending a watched program that has finished its work",
      // The two runtimes answer **differently** here, and the difference
      // is about the program's own process: Node.js runs the watched
      // program in a process of its own, so a program whose work is done
      // ends that process; Bun runs it in the watcher's own process on
      // POSIX, so the watcher's file handle keeps it alive.
      sameAcrossRuntimes: false,
      node: [
        { name: "ranTheProgram", value: true },
        // The program's own `exit` handler runs: the program ended by
        // itself once its work was done.
        { name: "endedOnItsOwn", value: true },
        // And the watcher still runs it again when the source changes.
        { name: "reloadedAfterTheChange", value: true },
        // The watcher waits for the program to finish its shutdown before
        // it runs it again, so an asynchronous cleanup completes.
        { name: "waitedForTheProgramToEnd", value: true },
      ],
      bun: [
        { name: "ranTheProgram", value: true },
        // The program does **not** end by itself: the watcher's file
        // handle keeps the event loop alive, so the role has to end its
        // own process.
        { name: "endedOnItsOwn", value: false },
        // A program that ends its own process is still reloaded when the
        // source changes — that is what makes the remedy usable.
        { name: "reloadedAfterTheChange", value: true },
        // The watcher does **not** wait for the program to finish its
        // shutdown: it replaces the running process, and a cleanup that
        // needs more than one turn is cut short.
        { name: "waitedForTheProgramToEnd", value: false },
      ],
      // **On Windows the difference is still there, and the platform adds
      // one of its own.** Windows has no `execve`, so Bun cannot replace
      // the running process: it terminates it and the watcher's parent
      // starts a **new** one. The watched program still does not end by
      // itself there — its own `exit` marker never appears, exactly as
      // on POSIX — so the difference between the two runtimes is the same
      // one there.
      //
      // What the platform adds is that **a signal cannot be delivered to
      // another process on Windows.** `SIGTERM` there terminates the
      // process outright, so a watched program never gets to finish a
      // shutdown under either runtime, and neither watcher waits for
      // one. Node's watcher waits on POSIX, where the signal can be
      // delivered and the program can take its time.
      windows: {
        capability: "watch-exit",
        sameAcrossRuntimes: false,
        node: [
          { name: "ranTheProgram", value: true },
          { name: "endedOnItsOwn", value: true },
          { name: "reloadedAfterTheChange", value: true },
          // The program is terminated outright, so it never finishes a
          // shutdown and the watcher never waits for one.
          { name: "waitedForTheProgramToEnd", value: false },
        ],
        bun: [
          { name: "ranTheProgram", value: true },
          // The program does not end by itself here either, exactly as
          // it does on POSIX: it is still running when the source
          // changes.
          { name: "endedOnItsOwn", value: false },
          { name: "reloadedAfterTheChange", value: true },
          { name: "waitedForTheProgramToEnd", value: false },
        ],
      },
      remedy:
        "A role that has released everything it held ends its own process. The API role does it in its terminate path (`apps/api/src/server.ts`); the notification worker does it after its cleanup (`apps/api/src/persistence/notification-worker.ts`). Under Bun the watcher's file handle would otherwise keep the role alive after a clean shutdown, and the local development chain would have to kill it — on POSIX and on Windows alike. A role's cleanup is asynchronous, so a watcher that does not wait for it cuts it short: the shutdown report of a **reload** is therefore lost under Bun, while the report of a real shutdown — the one a supervisor asked for — is complete.",
      evidence:
        "ADR 0060; measured by `pnpm runtime:capabilities`: the watched program's own `exit` handler runs under Node.js and does not run under Bun until the program ends itself, and only Node.js's watcher gives the program the time to finish an asynchronous shutdown. The Windows answers were **measured** by the Windows CI job, not assumed: there the watcher cannot deliver a signal to another process, so neither runtime waits for a shutdown.",
    },
    {
      capability: "test-runner",
      title: "The test runner",
      sameAcrossRuntimes: false,
      node: [
        { name: "exitCode", value: 0 },
        // The runner has to **reach** the second file. Without this value,
        // a runner that ran no file at all would report "no leak" — the
        // same answer Node is expected to give — and the gate would pass
        // on a runner that does not work.
        { name: "reachedTheSecondFile", value: true },
        // Node runs every file in its own process, so a global one file
        // sets is gone by the time the next file runs.
        { name: "globalLeakedIntoTheNextFile", value: false },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "reachedTheSecondFile", value: true },
        // Bun runs every file in one process, so the global is still there
        // — which is the whole reason the repository passes `--isolate`.
        { name: "globalLeakedIntoTheNextFile", value: true },
      ],
      remedy:
        "The Bun runner restores Node's isolation with `--isolate` and raises the timeout to 120 seconds, because the repository has slow paths. No assertion is weakened, and the same files run under both runners.",
      evidence:
        "ADR 0060 §T3 (`scripts/lib/bun-test.ts`). Measured by `pnpm runtime:capabilities`.",
    },
    {
      capability: "watch-preserve-output",
      title: "Keeping a watched program's output",
      // The two runtimes behave the **same** here: both accept the flag
      // and both then fail on the missing file. The difference the table
      // used to describe was not a difference at all.
      sameAcrossRuntimes: true,
      node: [
        { name: "exitCode", value: 1 },
        { name: "refusedTheFlag", value: false },
        { name: "failedOnTheFile", value: true },
      ],
      bun: [
        { name: "exitCode", value: 1 },
        { name: "refusedTheFlag", value: false },
        { name: "failedOnTheFile", value: true },
      ],
      remedy:
        "The watch flags are chosen per runtime: Node gets `--watch --watch-preserve-output`, Bun gets `--watch` alone. The flag is accepted by both runtimes — Bun accepts every flag — so acceptance is not evidence that it was understood, and the repository asks for the behaviour only from the runtime that implements it.",
      evidence:
        "ADR 0060; the local development chain under Bun. Measured by `pnpm runtime:capabilities`.",
    },
    {
      capability: "use-system-ca",
      title: "Trusting the system certificate store",
      // Both runtimes accept the flag on the command line and both run the
      // program. The difference the table describes is about what Bun does
      // with it **afterwards**, which this probe does not measure — so the
      // two runtimes are expected to agree on everything this capability
      // does measure.
      sameAcrossRuntimes: true,
      node: [
        { name: "exitCode", value: 0 },
        { name: "started", value: true },
        { name: "refusedTheFlag", value: false },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "started", value: true },
        { name: "refusedTheFlag", value: false },
      ],
      remedy:
        "Font preparation runs under Node even when the rest of the stack runs under Bun, because it downloads from upstream hosts that need the system store. The flag is also passed on the command line rather than through `NODE_OPTIONS`, which Bun ignores as well.",
      evidence:
        "ADR 0060 §T1; audit §J.7 (5). Measured by `pnpm runtime:capabilities`.",
    },
    {
      capability: "string-raw-non-ascii",
      title: "`String.raw` with non-ASCII text",
      sameAcrossRuntimes: false,
      node: [
        { name: "exitCode", value: 0 },
        { name: "answered", value: true },
        { name: "rawKeepsTheCharacters", value: true },
        { name: "rawBecomesEscapeText", value: false },
        { name: "plainKeepsTheCharacters", value: true },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "answered", value: true },
        { name: "rawKeepsTheCharacters", value: false },
        { name: "rawBecomesEscapeText", value: true },
        { name: "plainKeepsTheCharacters", value: true },
      ],
      remedy:
        "No production source may put non-ASCII text inside `String.raw`. `pnpm runtime:capabilities` proves the difference is still there, and `scripts/lib/runtime-source-guard.ts` proves the repository does not rely on it.",
      evidence:
        "Upstream issue oven-sh/bun#8745. Measured by `pnpm runtime:capabilities` on every run, so a fix upstream shows up as a difference rather than as a stale claim.",
    },
    {
      capability: "sqlite-driver",
      title: "The SQLite driver",
      // The table used to record one difference here: Node.js had
      // `StatementSync.close()` and Bun did not. Node.js 24.19 removed the
      // method, so the two runtimes now offer the same surface and there is
      // nothing left to allow them to differ on. Saying `true` here is what
      // makes the next divergence — a runtime adding the method back, or
      // dropping something else — fail as an unexpected difference instead
      // of passing as a known one.
      sameAcrossRuntimes: true,
      node: [
        { name: "exitCode", value: 0 },
        { name: "surfaceRead", value: true },
        { name: "databaseExec", value: true },
        { name: "statementRun", value: true },
        { name: "statementClose", value: false },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "surfaceRead", value: true },
        { name: "databaseExec", value: true },
        { name: "statementRun", value: true },
        // Bun's `StatementSync` never had `close()`, and Node.js removed it
        // in 24.19.
        { name: "statementClose", value: false },
      ],
      remedy:
        "The persistence adapter never calls `statement.close()`; it lets the database finalize its statements. The API measures the driver's surface at startup (`api.sqlite_runtime`) and refuses the one broken combination it knows about: Bun on Windows, where closing a database with a live statement leaves the file locked.",
      evidence:
        "ADR 0061; audit §BUN-06, §J.4h correction three. Measured by `pnpm runtime:capabilities`.",
    },
    {
      capability: "connection-reuse",
      title: "Reusing a connection after the server closed it",
      // The two runtimes answer the same way. The difference this entry
      // used to describe is **gone** in Bun 1.4.5, and saying "the same"
      // here is what makes the gate watch for it coming back.
      sameAcrossRuntimes: true,
      node: [
        { name: "exitCode", value: 0 },
        { name: "answered", value: true },
        { name: "secondRequestAnswered", value: true },
        { name: "secondRequestFailedWith", value: null },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "answered", value: true },
        { name: "secondRequestAnswered", value: true },
        { name: "secondRequestFailedWith", value: null },
      ],
      remedy:
        "The server never closes a connection it promised to keep. A response whose request body was left unread carries `Connection: close` and says so, so no client pools a connection that is about to die. The two runtimes answer the same way once the server keeps its promise, and the connection-level comparison in `pnpm runtime:web-wire-parity` is what proves it.",
      evidence:
        "ADR 0062; audit §F.2.2. Measured by `pnpm runtime:capabilities` on every run: the difference this entry used to describe is **gone** in Bun 1.4.5, and the gate says so rather than leaving a stale claim in the table.",
    },
    {
      capability: "sqlite-close-under-windows",
      title: "Releasing a SQLite database's file on Windows",
      // The two runtimes answer the **same** way here.
      //
      // This entry used to say they differed: the reported defect
      // (oven-sh/bun#40001) was that Bun's `close()` left the database's
      // file locked while a statement was still alive, so removing the
      // directory failed with `EBUSY`. The Windows job measured it, and
      // the defect no longer reproduces: Bun 1.4.5 releases the file, and
      // so does Node.js.
      //
      // Saying "the same" is what makes the gate watch for the defect
      // coming **back** — the same way the `watch-preserve-output` entry
      // watches a difference that has already been fixed.
      sameAcrossRuntimes: true,
      node: [
        { name: "exitCode", value: 0 },
        // The close itself does not fail. Node.js closes through
        // `sqlite3_close_v2`, which never reports a busy connection — so
        // "the close threw" says nothing about the defect either way.
        { name: "closeError", value: null },
        // What the defect was about: the **file**. On Windows an open
        // file cannot be removed, so the directory cannot be removed
        // either — and that is the symptom the defect was reported
        // with. The outcome is `released`, `busy` (the reported defect),
        // `failed` (something nobody has looked at) or `unknown` (not
        // measured).
        { name: "releasedKind", value: "released" },
      ],
      bun: [
        { name: "exitCode", value: 0 },
        { name: "closeError", value: null },
        // Measured on the Windows runner under Bun 1.4.5: the file is
        // released. If a future Bun leaves it locked again, this value
        // changes and the gate says so.
        { name: "releasedKind", value: "released" },
      ],
      remedy:
        "The repository's own answer to the defect was to refuse the combination: the API measures its driver at startup and **refuses to start** under Bun on Windows, naming the two ways out — run under Node.js, or use PostgreSQL (`DATABASE_PROVIDER=postgres`). That refusal was written against the defect, and the defect no longer reproduces; it is kept as a **policy** until this repository's data layer has been run under Bun on Windows. Every close goes through one helper that translates a failure into a sentence instead of a bare `EBUSY`.",
      evidence:
        "Reported defect (oven-sh/bun#40001), against Bun 1.4.0. Measured by `pnpm runtime:capabilities` on the Windows runner under Bun 1.4.5: the file is released, and the driver holds no handle on it after the close. The probe only measures this on Windows — on POSIX an open file can be removed, so the question has no answer there — and on any other platform the gate reports the capability as **skipped** rather than as passed.",
    },
  ]);

/**
 * The expectation for one capability.
 *
 * A capability with no expectation is a defect in this module, so the
 * lookup raises rather than returning nothing.
 */
export function capabilityExpectation(
  capability: string,
): CapabilityExpectation {
  const expectation = CAPABILITY_EXPECTATIONS.find(
    (entry) => entry.capability === capability,
  );
  if (!expectation) {
    throw new Error(`No expectation covers the capability "${capability}".`);
  }
  return expectation;
}
