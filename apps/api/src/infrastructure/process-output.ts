/**
 * A role's last words have to leave the process.
 *
 * A role that ends its process has to say its last words **first**. The
 * reason is the runtime, not the role: `process.exit()` ends the process
 * immediately, and whatever the runtime still had **buffered** goes with it.
 * A shutdown report that never reached the pipe is a shutdown nobody can
 * read — and the report is the only place where a role says that it
 * released the database, closed its listeners and finished on time.
 *
 * The truncation is not a theory. Measured on Node.js 24 and Bun 1.4.5: a
 * role that writes a few thousand log lines into a pipe whose reader is
 * slow, and then ends its process, **loses its last line** — the same way
 * under both runtimes, because both of them buffer a pipe write and both
 * of them drop the buffer when the process ends.
 *
 * So the role waits for its last write to leave before it ends.
 *
 * The wait is on the write's own callback, which is the runtime's own word
 * for "this line has left": a stream flushes in order, so the callback of
 * the last write fires only after everything written before it has left as
 * well. A timer would be a guess, and a guess that is too short loses the
 * line and one that is too long delays a shutdown that a supervisor is
 * already waiting for.
 *
 * The wait is bounded anyway. A pipe whose reader has gone away — or one
 * whose reader has stalled — can keep a write pending forever, and a role
 * that waits forever is worse than a role whose last line was lost: the
 * first one never ends, the second one ends without a word. The bound is
 * the caller's, because only the caller knows what its supervisor is
 * willing to wait for.
 */

/** How long a role waits for its last line when the caller names no bound. */
export const DEFAULT_FLUSH_BUDGET_MS = 2_000;

/** How much a stream has been given, and how much of it has left. */
interface StreamProgress {
  issued: number;
  completed: number;
  waiting: Array<() => void>;
}

/** The two streams a role speaks through, and the state of each. */
export interface OutputTracker {
  /** Write one line to the role's standard output. */
  write(line: string): void;
  /** Write one line to the role's standard error. */
  writeError(line: string): void;
  /** Wait until every line written so far has left the process. */
  flush(budgetMs?: number): Promise<void>;
}

/**
 * A tracker over a pair of streams.
 *
 * The streams are arguments rather than the process's own, so the tracker
 * can be given a stream that never drains — which is how a test proves that
 * the wait is bounded.
 */
export function createOutputTracker(
  output: NodeJS.WriteStream,
  error: NodeJS.WriteStream,
): OutputTracker {
  const streams = new WeakMap<NodeJS.WriteStream, StreamProgress>();
  const progress = (stream: NodeJS.WriteStream): StreamProgress => {
    let state = streams.get(stream);
    if (!state) {
      state = { issued: 0, completed: 0, waiting: [] };
      streams.set(stream, state);
    }
    return state;
  };
  const track = (stream: NodeJS.WriteStream, line: string): void => {
    const state = progress(stream);
    state.issued += 1;
    try {
      stream.write(line, () => {
        state.completed += 1;
        // The waiters are released only when the last line has left.
        if (state.completed < state.issued) return;
        const waiting = state.waiting.splice(0, state.waiting.length);
        for (const release of waiting) release();
      });
    } catch {
      // A stream that cannot be written to is a stream nobody is reading
      // from. The role still has to end, and the line is already lost.
      state.completed += 1;
    }
  };
  const flush = async (budgetMs = DEFAULT_FLUSH_BUDGET_MS): Promise<void> => {
    const waiting = [progress(output), progress(error)].filter(
      (state) => state.completed < state.issued,
    );
    if (!waiting.length) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const release = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(release, Math.max(0, budgetMs));
      timer.unref?.();
      for (const state of waiting) state.waiting.push(release);
    });
  };
  return {
    write: (line: string) => track(output, line),
    writeError: (line: string) => track(error, line),
    flush,
  };
}

/** The tracker the role speaks through. */
const tracker = createOutputTracker(process.stdout, process.stderr);

/** Write one line to the process's standard output. */
export function writeOutputLine(line: string): void {
  tracker.write(line);
}

/** Write one line to the process's standard error. */
export function writeErrorLine(line: string): void {
  tracker.writeError(line);
}

/**
 * Wait until every line written so far has left the process.
 *
 * The wait is bounded: a role that cannot end is worse than a role whose
 * last line was lost. The bound is the caller's own shutdown budget, so
 * the wait never outlives the supervisor that is waiting for the role.
 */
export async function flushOutput(
  budgetMs = DEFAULT_FLUSH_BUDGET_MS,
): Promise<void> {
  await tracker.flush(budgetMs);
}
