#!/usr/bin/env node
/**
 * Publish the Windows capability report where it can be read.
 *
 * **Why this is a program and not a shell pipeline.** The report used to
 * travel through three channels — the log, the job summary and a
 * pull-request comment — and each channel was written by its own
 * PowerShell step. Two of those steps failed for a reason that had
 * nothing to do with the capabilities: a fence written as three
 * backticks inside a double-quoted PowerShell string escapes its own
 * closing quote, so the script did not parse and the step failed before
 * it ran a single command. The report was then lost exactly when it was
 * needed, and the person reading the failure had nothing to read.
 *
 * Writing the report in **one** program takes the quoting out of the
 * picture: the text is built here, where it can be tested, and posted
 * through the REST API with the request the platform expects.
 *
 * **What the program does.**
 *
 *   - reads the gate's JSON report and the test run's output from disk;
 *   - writes the report to the job summary, which the run page renders;
 *   - posts the report to the pull request, where it can be read
 *     through the ordinary API — the channel that does not depend on
 *     the artifact storage;
 *   - prints the report to the log.
 *
 * **It never fails the job.** The report is the job's evidence, and a
 * job that cannot report is a job that has to fail loudly instead. The
 * exit code of the gate itself is what decides the job, and this
 * program only reports on it.
 *
 * **The comment is updated, not repeated.** Every run of the job writes
 * the same marker into the same comment, so a pull request does not
 * collect one comment per push.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

/**
 * The marker that identifies the comment this program owns.
 *
 * It is an HTML comment, so it does not show up in the rendered
 * comment, and it is what the program looks for when it decides
 * whether to create a comment or to replace the one it wrote before.
 */
export const REPORT_MARKER = "<!-- no-wave-windows-capability-report -->";

/**
 * The largest comment the platform accepts.
 *
 * A comment longer than this is rejected, and a rejected comment is a
 * report that was never delivered — so the body is cut to fit, and the
 * cut says that it was cut.
 */
export const MAX_COMMENT_LENGTH = 60_000;

/** The parts the report is made of. */
export type ReportParts = {
  /** The exit code of the gate, or null when it did not run. */
  readonly gateExitCode: string | null;
  /** The gate's JSON report. */
  readonly gateReport: string;
  /** The exit code of the gate's own tests, or null. */
  readonly testExitCode: string | null;
  /** What the gate's own tests printed. */
  readonly testOutput: string;
};

/**
 * The marker that says the output was cut.
 *
 * Its length is fixed, so that the text around it can be given a
 * budget that is met exactly.
 */
const CUT_MARKER = "\n... the middle of this output was left out ...\n";

/**
 * Cut a text to a length, keeping its beginning and its end.
 *
 * The beginning says what was run and the end says what failed, so
 * both are kept and the middle — which is the part that repeats — is
 * what goes. The cut says that it happened, because a silently
 * shortened output reads like a short output.
 */
export function clip(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  if (limit <= CUT_MARKER.length + 2) {
    // There is no room for a marker: the end is kept, because that is
    // where the failures are.
    return text.slice(text.length - limit);
  }
  const room = limit - CUT_MARKER.length;
  const head = Math.floor(room * 0.4);
  const tail = room - head;
  return `${text.slice(0, head)}${CUT_MARKER}${text.slice(text.length - tail)}`;
}

/**
 * The report as the comment's body.
 *
 * The body always carries the **exit codes** first: a reader who only
 * looks at the first lines still learns whether the gate passed, and
 * the detail follows.
 */
export function buildReportBody(parts: ReportParts): string {
  const head = [
    REPORT_MARKER,
    "## Capability report (Windows)",
    "",
    `- gate exit code: \`${parts.gateExitCode ?? "not run"}\``,
    `- the gate's own tests exit code: \`${parts.testExitCode ?? "not run"}\``,
    "",
    "### The capability report",
    "",
    "```json",
    parts.gateReport.trim() || "(the report was not produced)",
    "```",
    "",
  ].join("\n");
  const testsHeading = "### The gate's own tests\n\n```\n";
  const testsTail = "\n```\n";
  const room =
    MAX_COMMENT_LENGTH - head.length - testsHeading.length - testsTail.length;
  const output = clip(
    parts.testOutput.trim() || "(the tests produced no output)",
    room,
  );
  return `${head}${testsHeading}${output}${testsTail}`;
}

/**
 * Read a file, or say that it is not there.
 *
 * A report that is missing is not an error here: the job may have
 * failed before it wrote one, and the report has to be able to say so.
 */
function readIfPresent(path: string): string {
  if (!existsSync(path)) return "";
  try {
    // A byte-order mark would make the JSON unparseable, and a
    // PowerShell redirection can write one.
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
}

/** One comment on the pull request, as the API returns it. */
type Comment = {
  readonly id: number;
  readonly body: string | null;
};

/**
 * Ask the API something, and hand back what it said.
 *
 * The error carries the status and the answer, because a posting that
 * failed has to be diagnosable from the log alone.
 */
async function request(
  url: string,
  method: string,
  headers: Readonly<Record<string, string>>,
  payload: unknown,
): Promise<string> {
  const response = await fetch(url, {
    method,
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `${method} ${url} answered ${response.status}: ${text.slice(0, 300)}`,
    );
  }
  return text;
}

/**
 * Post the report to the pull request.
 *
 * The comment this program wrote before is **replaced** rather than
 * followed by another one, so a pull request does not collect a
 * comment per push.
 */
export async function postReport(input: {
  readonly api: string;
  readonly repository: string;
  readonly number: string;
  readonly token: string;
  readonly body: string;
}): Promise<void> {
  const headers = {
    Authorization: `Bearer ${input.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const commentsUrl = `${input.api}/repos/${input.repository}/issues/${input.number}/comments`;
  const listed = await request(
    `${commentsUrl}?per_page=100`,
    "GET",
    headers,
    undefined,
  );
  let comments: Comment[] = [];
  try {
    const parsed: unknown = JSON.parse(listed);
    if (Array.isArray(parsed)) comments = parsed as Comment[];
  } catch {
    // A list that cannot be parsed is an empty list: the report is
    // posted as a new comment instead.
    comments = [];
  }
  const existing = comments.find(
    (comment) =>
      typeof comment.body === "string" && comment.body.includes(REPORT_MARKER),
  );
  if (existing) {
    await request(
      `${input.api}/repos/${input.repository}/issues/comments/${existing.id}`,
      "PATCH",
      headers,
      { body: input.body },
    );
    return;
  }
  await request(commentsUrl, "POST", headers, { body: input.body });
}

/**
 * The capabilities that did not hold, as the platform's own annotations.
 *
 * A failure nobody can read is a failure nobody can act on, and the
 * channels that carry a report are exactly the ones that have been
 * failing: the log and the artifact storage both answer with an EOF,
 * and the pull-request comment needs a pull-request event — the job also
 * runs on a push, where there is no number to comment on.
 *
 * The **annotations** are the one channel that answers through the
 * ordinary API, so the report is written there as well: one annotation
 * per capability that did not hold, naming what was measured and what
 * was expected.
 */
export function buildAnnotations(gateReport: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(gateReport);
  } catch {
    return [];
  }
  const outcomes = (parsed as { outcomes?: unknown }).outcomes;
  if (!Array.isArray(outcomes)) return [];
  const annotations: string[] = [];
  for (const outcome of outcomes) {
    const row = outcome as {
      capability?: unknown;
      status?: unknown;
      reason?: unknown;
      node?: unknown;
      bun?: unknown;
    };
    if (row.status !== "fail") continue;
    const measured = (value: unknown): string => {
      if (!value || typeof value !== "object") return "(not measured)";
      const entries = Object.entries(value as Record<string, unknown>);
      if (!entries.length) return "(not measured)";
      return entries
        .map(([name, item]) => `${name}=${String(item)}`)
        .join(", ");
    };
    annotations.push(
      `the capability "${String(row.capability)}" did not hold on Windows` +
        ` — node: ${measured(row.node)}; bun: ${measured(row.bun)}` +
        (row.reason ? `; reason: ${String(row.reason)}` : ""),
    );
  }
  return annotations;
}

/**
 * The report, as this program publishes it.
 *
 * The exit code is always zero: the program reports on the job, and
 * the job's own result is decided by the exit codes of the gate.
 */
async function main(): Promise<number> {
  const environment = process.env;
  const gateReport = readIfPresent(
    environment["CAPABILITY_REPORT_FILE"] ?? "capability-report.json",
  );
  const body = buildReportBody({
    gateExitCode: environment["GATE_EXIT_CODE"] ?? null,
    gateReport,
    testExitCode: environment["TEST_EXIT_CODE"] ?? null,
    testOutput: readIfPresent(
      environment["CAPABILITY_TEST_OUTPUT_FILE"] ?? "windows-test-output.txt",
    ),
  });
  // The job summary: rendered on the run page, and not stored in the
  // artifact storage that has been returning EOF.
  const summary = environment["GITHUB_STEP_SUMMARY"];
  if (summary) {
    try {
      appendFileSync(summary, `${body}\n`);
    } catch (failure) {
      process.stdout.write(
        `the summary was not written: ${(failure as Error).message}\n`,
      );
    }
  }
  // The log.
  process.stdout.write(`${body}\n`);
  // The annotations: the one channel that answers through the ordinary
  // API when the log and the artifact storage do not.
  for (const annotation of buildAnnotations(gateReport)) {
    process.stdout.write(`::error::${annotation}\n`);
  }
  const repository = environment["GITHUB_REPOSITORY"] ?? "";
  const number =
    environment["PR_NUMBER"] ?? environment["GITHUB_PR_NUMBER"] ?? "";
  const token = environment["GITHUB_TOKEN"] ?? environment["GH_TOKEN"] ?? "";
  if (!repository || !number || !token) {
    process.stdout.write(
      "the report was not posted: the repository, the pull request number " +
        "or the token is missing.\n",
    );
    return 0;
  }
  try {
    await postReport({
      api: environment["GITHUB_API_URL"] ?? "https://api.github.com",
      repository,
      number,
      token,
      body,
    });
    process.stdout.write("the report was posted on the pull request.\n");
  } catch (failure) {
    process.stdout.write(
      `the report was not posted: ${(failure as Error).message}\n`,
    );
  }
  return 0;
}

// Whether this file is the program that was started.
//
// The answer comes from `import.meta.main`, which the runtime computes
// from the same path it was given, rather than from comparing two
// strings. A comparison of `process.argv[1]` with the module's own URL
// is **case-sensitive**, and a Windows path is not.
if (import.meta.main) {
  process.exitCode = await main();
}
