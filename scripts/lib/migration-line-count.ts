/**
 * The line-counting primitives behind the runtime-migration audit.
 *
 * `docs/audit/runtime-migration-lines.ts` is the entry point that produces the
 * published numbers. It lives under `docs/`, which no TypeScript project
 * includes and no linter covers, so the counting rules themselves are pulled
 * out here where the compiler, the linter and the test runner can all reach
 * them.
 *
 * One rule matters more than the others and is the reason this module exists:
 * **a file the migration created must count as fully added.** `git diff` only
 * reports paths the index knows about, so a brand-new production file is
 * invisible to it until the file is committed. Counting straight from
 * `git diff --numstat` therefore made the published total depend on whether
 * the work had been committed yet — the same delivery scored two different
 * ways, and the lower number was the one that got published.
 */

/** The shape of a file's movement against the baseline commit. */
export interface LineMovement {
  /** Lines the migration added to the file. */
  added: number;
  /** Lines the migration deleted from the file. */
  deleted: number;
}

/** Runs a git command and returns its output. */
export type GitRunner = (args: string[]) => string;

/** Reads a file's text. */
export type SourceReader = (file: string) => string;

/**
 * Whether the baseline commit already contained the given path.
 *
 * A path the baseline never had is a file the migration created, which is the
 * case the counting rule has to get right.
 */
export function existsAtBase(
  file: string,
  base: string,
  git: GitRunner,
): boolean {
  try {
    git(["cat-file", "-e", `${base}:${file}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * How many lines the migration added to and removed from one file.
 *
 * Files the baseline already contained are measured by git's own diff. Files
 * the migration created are measured by their full length, because the diff
 * against the baseline cannot see a path that was not in the baseline at all.
 */
export function rawMovement(
  file: string,
  base: string,
  git: GitRunner,
  readSource: SourceReader,
): LineMovement {
  const output = git(["diff", "--numstat", base, "--", file]).trim();
  if (output) {
    const [added, deleted] = output.split("\t");
    return { added: Number(added), deleted: Number(deleted) };
  }
  if (!existsAtBase(file, base, git)) {
    // The whole file is new work. `split` yields a trailing empty element for
    // the final newline, which is not a line of the file.
    const lines = readSource(file).split("\n");
    const trailing = lines.length > 0 && lines[lines.length - 1] === "" ? 1 : 0;
    return { added: lines.length - trailing, deleted: 0 };
  }
  return { added: 0, deleted: 0 };
}

/**
 * The line numbers a file's diff touched.
 *
 * A file the migration created has every line touched. For a file the
 * baseline already had, the hunks of the diff name the lines that changed.
 */
export function changedLines(
  file: string,
  base: string,
  git: GitRunner,
  readSource: SourceReader,
): Set<number> {
  const changed = new Set<number>();
  let original = "";
  try {
    original = git(["show", `${base}:${file}`]);
  } catch {
    /* A file that did not exist at the baseline is entirely new. */
  }
  if (!original) {
    const lines = readSource(file).split("\n");
    const trailing = lines.length > 0 && lines[lines.length - 1] === "" ? 1 : 0;
    for (let n = 1; n <= lines.length - trailing; n++) changed.add(n);
    return changed;
  }
  const diff = git([
    "diff",
    "--unified=0",
    "--ignore-all-space",
    base,
    "--",
    file,
  ]);
  let line = 0;
  for (const row of diff.split("\n")) {
    const hunk = /^@@ .* \+(\d+)/.exec(row);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (row.startsWith("+++") || row.startsWith("---")) continue;
    if (row.startsWith("+")) {
      changed.add(line);
      line += 1;
    } else if (row.startsWith(" ")) line += 1;
  }
  return changed;
}
