import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const workflow = readFileSync(
  new URL(".github/workflows/ci.yml", root),
  "utf8",
);

test("CI covers PRs, main and explicit Arena pre-PR verification branches", () => {
  const triggers = workflow.slice(
    workflow.indexOf("on:"),
    workflow.indexOf("concurrency:"),
  );
  assert.match(triggers, /push:\s*\n\s*branches: \["main", "arena\/\*\*"\]/);
  assert.match(triggers, /pull_request:\s*\n\s*branches: \["main"\]/);
  assert.equal(
    (triggers.match(/\*\*/g) ?? []).length,
    1,
    "only the explicit Arena namespace may use a wildcard",
  );
});

test("PR runs cancel only older runs in their own PR group", () => {
  const concurrency = workflow.slice(
    workflow.indexOf("concurrency:"),
    workflow.indexOf("permissions:"),
  );
  assert.match(
    concurrency,
    /group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/,
  );
  assert.match(
    concurrency,
    /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
  );
});

test("there is one documented required CI gate, not an incomplete second pipeline", () => {
  assert.equal(existsSync(new URL(".gitlab-ci.yml", root)), false);
  const readme = readFileSync(new URL("README.md", root), "utf8");
  assert.match(readme, /only supported CI pipeline/);
  for (const job of [
    "verify",
    "postgres-integration",
    "local-dev-chain",
    "bun-dev-chain",
    "bun-pilot",
    "react-router-prototype",
    "portable-stack",
    "container-image",
    "e2e",
    "full-local-suite",
    "windows-capabilities",
  ]) {
    assert.match(workflow, new RegExp(`^  ${job}:`, "m"), `missing job ${job}`);
    const gate = workflow.slice(workflow.indexOf("  required-checks:"));
    assert.match(
      gate,
      new RegExp(`^      - ${job}$`, "m"),
      `gate must depend on ${job}`,
    );
  }
});

test("the required verify job audits all locked dependencies at high severity", () => {
  const verify = workflow.slice(
    workflow.indexOf("  verify:"),
    workflow.indexOf("  postgres-integration:"),
  );
  const install = verify.indexOf("pnpm install --frozen-lockfile");
  const audit = verify.indexOf("pnpm audit --audit-level high");
  assert.ok(install >= 0 && audit > install);
  const line =
    verify.split("\n").find((entry) => entry.includes("pnpm audit")) ?? "";
  assert.doesNotMatch(line, /--prod|--no-optional|\|\||continue-on-error/);
  const gate = workflow.slice(workflow.indexOf("  required-checks:"));
  assert.match(gate, /needs\.verify\.result/);
  assert.match(gate, /\"\$VERIFY_RESULT\"/);
});

test("the Windows capability gate is inside the one gate, and its result is checked", () => {
  // The capability table is measured **on Windows** as well as on POSIX,
  // and a difference only Windows can see is a difference nobody wrote
  // down until the job said so. The Windows expectations were once wrong
  // about it, and the gate reported the difference — but the report could
  // not be read, so the wrong expectation survived.
  //
  // The job is therefore inside the one gate, and its **result** is read:
  // a job listed under `needs` but absent from the check would report as
  // success by absence, which is the failure mode the gate exists to
  // prevent.
  const gate = workflow.slice(workflow.indexOf("  required-checks:"));
  assert.match(gate, /^      - windows-capabilities$/m);
  assert.match(gate, /needs\.windows-capabilities\.result/);
  assert.match(gate, /\"\$WINDOWS_CAPABILITIES_RESULT\"/);
  // And the check itself: the job has to fail when the gate did, and the
  // failure has to be **readable**, so the report is written as an
  // annotation as well as to the log.
  const job = workflow.slice(
    workflow.indexOf("  windows-capabilities:"),
    workflow.indexOf("  required-checks:"),
  );
  assert.match(job, /::error::|capability-report\.ts/);
  assert.match(job, /GATE_EXIT_CODE/);
});

test("the verify job gates unused dependencies with knip and publishes the full report", () => {
  const verify = workflow.slice(
    workflow.indexOf("  verify:"),
    workflow.indexOf("  postgres-integration:"),
  );
  const gate = verify.indexOf("pnpm knip:deps");
  assert.ok(gate >= 0, "verify must run the knip dependency gate");
  // knip loads apps/web-rr/vite.config.ts, which prepares the fonts, so the
  // gate has to run after the restore and before the build it mirrors.
  assert.ok(gate > verify.indexOf("pnpm fonts:check"));
  assert.ok(gate < verify.indexOf("pnpm build"));
  assert.match(verify, /pnpm --silent knip:report[\s\S]*GITHUB_STEP_SUMMARY/);
  const reportScript = (
    JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
      scripts: Record<string, string>;
    }
  ).scripts["knip:report"];
  assert.match(
    reportScript ?? "",
    /--no-exit-code/,
    "the full report must stay informational, not a second gate",
  );
  const manifest = JSON.parse(
    readFileSync(new URL("package.json", root), "utf8"),
  ) as { devDependencies: Record<string, string> };
  assert.match(
    manifest.devDependencies.knip ?? "",
    /^\d+\.\d+\.\d+$/,
    "knip is pinned to an exact version like the other tooling",
  );
  assert.equal(existsSync(new URL("knip.jsonc", root)), true);
});

test("CodeQL covers the same pre-PR Arena branches with explicit minimal permissions", () => {
  const codeql = readFileSync(
    new URL(".github/workflows/codeql.yml", root),
    "utf8",
  );
  assert.match(codeql, /pull_request:\s*\n\s*branches: \["main"\]/);
  assert.match(codeql, /push:\s*\n\s*branches: \["main", "arena\/\*\*"\]/);
  assert.match(codeql, /contents: read/);
  assert.match(codeql, /security-events: write/);
  assert.match(codeql, /github\/codeql-action\/init@[0-9a-f]{40}\s+#\s+v4/);
  assert.match(codeql, /github\/codeql-action\/analyze@[0-9a-f]{40}\s+#\s+v4/);
  assert.match(codeql, /languages: javascript-typescript/);
  assert.doesNotMatch(codeql, /pull_request_target|continue-on-error/);
});

test("Dependabot groups weekly workspace and action updates", () => {
  const config = readFileSync(new URL(".github/dependabot.yml", root), "utf8");
  assert.match(config, /package-ecosystem: npm/);
  assert.match(config, /package-ecosystem: github-actions/);
  assert.equal((config.match(/interval: weekly/g) ?? []).length, 2);
  assert.equal((config.match(/patterns:\s*\n\s*- "\*"/g) ?? []).length, 2);
});

test("the security policy does not invite public vulnerability disclosure", () => {
  const policy = readFileSync(new URL("SECURITY.md", root), "utf8");
  assert.match(policy, /do not put exploit details/i);
  assert.match(policy, /private vulnerability reporting/i);
  assert.match(policy, /does not enable it/i);
  assert.match(policy, /No response or remediation timeline is promised/i);
});

test("repository publishes the Apache 2.0 license and links it from both READMEs", () => {
  const license = readFileSync(new URL("LICENSE", root), "utf8");
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(
    license,
    /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/,
  );
  assert.match(license, /END OF TERMS AND CONDITIONS/);
  for (const name of ["README.md", "README.zh-CN.md"]) {
    const readme = readFileSync(new URL(name, root), "utf8");
    assert.match(
      readme,
      /\]\(LICENSE\)/,
      `${name} must link to the repository license`,
    );
    assert.match(readme, /Apache License(?:, Version)? 2\.0/);
  }
});

test("the Bun gate runs the Web group, so a Web-only incompatibility cannot hide", () => {
  // The `web` group was **missing** from the Bun gate for a whole round, and
  // seven real failures lived in it the entire time: nothing ran those files
  // under Bun, so nothing reported them. The group is the Web tier's
  // transport behaviour, which is exactly where the two runtimes differ.
  const job = workflow.slice(
    workflow.indexOf("  bun-pilot:"),
    workflow.indexOf("^  [a-z-]+:$", workflow.indexOf("  bun-pilot:") + 20),
  );
  assert.ok(job.length > 0, "the bun-pilot job must exist");
  assert.match(job, /bun scripts\/test-bun\.ts web\b/);
  // And the side-by-side comparison of the Web tier's two runtimes.
  assert.match(job, /runtime:web-parity/);
});

test("the Bun gate compares the business layer under both runtimes", () => {
  // The other comparisons in this job compare **answers**: the same request
  // into two processes, and the two replies have to match. That cannot see a
  // bug where both runtimes answer correctly but leave the database in a
  // different shape — a write that lands under one runtime and not the
  // other, or a withdrawal that hides the row under one and not the other.
  // The business layer is where such a bug lives, so it has to be compared
  // where it lives: by reading the state back after the whole scenario.
  //
  // Both providers, because the two providers have to agree on the same
  // semantics — the withdrawn comment, the withdrawn work, the cursor — and
  // the only way to see that is to run the identical scenario against both.
  const job = workflow.slice(
    workflow.indexOf("  bun-pilot:"),
    workflow.indexOf("^  [a-z-]+:$", workflow.indexOf("  bun-pilot:") + 20),
  );
  assert.ok(job.length > 0, "the bun-pilot job must exist");
  assert.match(job, /pnpm runtime:business-parity\s*$/m);
  assert.match(job, /pnpm runtime:business-parity --provider=postgres/);
  // And the comparison itself has to exist as a command, not only as a
  // step: a step that names a script nobody wrote fails at run time, in
  // the job that was supposed to prove the two runtimes agree.
  const manifest = JSON.parse(
    readFileSync(new URL("package.json", root), "utf8"),
  ) as { scripts: Record<string, string> };
  assert.equal(
    manifest.scripts["runtime:business-parity"],
    "node scripts/runtime-business-parity.ts",
  );
});

test("the Bun install path is a gate of its own", () => {
  // Bun is a **second package manager** here, not only a second runtime. The
  // claim is only worth something if something checks it, and the three
  // failure modes are all silent: a tree without the patches looks complete,
  // a stale `bun.lock` installs a different tree, and a resolution that
  // moved pnpm's lockfile would mean the two managers no longer describe
  // the same thing.
  const job = workflow.slice(
    workflow.indexOf("  bun-install:"),
    workflow.indexOf("^  [a-z-]+:$", workflow.indexOf("  bun-install:") + 20),
  );
  assert.ok(job.length > 0, "the bun-install job must exist");
  assert.match(job, /oven-sh\/setup-bun/);
  // The install from the committed lockfile.
  assert.match(job, /bun install --frozen-lockfile/);
  // The lockfile is in step with the manifests.
  assert.match(job, /pnpm bun:check/);
  // And the patches are really in the tree Bun installed.
  assert.match(job, /pnpm patches:check/);
  // The gate is a merge blocker, not a report.
  assert.match(workflow, /- bun-install/);
});

test("the local development chain under Bun is a gate of its own", () => {
  // The tests under Bun are not the same thing as the chain under Bun: the
  // tests start a role directly, and the chain starts it through a
  // watcher. The watcher's process model is where the two runtimes differ
  // most sharply — Bun runs the program in the watcher's own process — so
  // the chain has to be run, not only the tests.
  const job = workflow.slice(
    workflow.indexOf("  bun-dev-chain:"),
    workflow.indexOf("^  [a-z-]+:$", workflow.indexOf("  bun-dev-chain:") + 20),
  );
  assert.ok(job.length > 0, "the bun-dev-chain job must exist");
  assert.match(job, /oven-sh\/setup-bun/);
  // The documented developer command, with the runtime switched.
  assert.match(job, /pnpm dev --runtime bun --check --exit/);
  assert.match(job, /pnpm dev --runtime bun --api-only --check --exit/);
  // Both providers, the same two the Node chain job runs.
  assert.match(job, /provider: \[sqlite, postgres\]/);
});

test("the Bun gates are merge blockers, and so is the Node gate", () => {
  // The Bun gates used to sit outside the merge gate: a Bun upgrade must
  // not be able to block a merge, and the Node suite was the gate. That
  // reasoning ran out on 2026-12-04. The **development chain** under Bun
  // was not covered by any gate at all, and the difference it hid — a role
  // that outlives its own shutdown, because Bun's watcher runs the program
  // in the watcher's own process — reached a developer's terminal before
  // anything failed. A runtime that serves the product is a runtime whose
  // behaviour is a gate.
  const gate = workflow.slice(workflow.indexOf("  required-checks:"));
  assert.match(
    gate,
    /^      - bun-pilot$/m,
    "the Bun pilot has to be part of the gate",
  );
  assert.match(
    gate,
    /^      - bun-dev-chain$/m,
    "the development chain under Bun has to be part of the gate",
  );
  assert.match(
    gate,
    /^      - bun-install$/m,
    "the Bun install path has to be part of the gate",
  );
  assert.match(gate, /^      - verify$/m);
});

test("every job that runs the root group checks out the full history", () => {
  // The root group checks the published audit count against the commit the
  // migration started from, and that commit is not in a shallow clone. The
  // check steps aside when the history is missing — so a checkout that lost
  // its history would switch the guard off **without failing anything**.
  //
  // A guard that can be switched off by accident is not a guard, so the
  // history requirement is itself checked here.
  for (const job of ["verify", "bun-pilot", "full-local-suite"]) {
    const start = workflow.indexOf(`  ${job}:`);
    assert.ok(start >= 0, `the ${job} job must exist`);
    const end = workflow.indexOf("\n  [a-z-]+:\n", start + 1);
    const body = workflow.slice(start, end < 0 ? workflow.length : end);
    assert.match(
      body,
      /fetch-depth: 0/,
      `the ${job} job runs the root group and needs the full history`,
    );
  }
});

test("security reporting guidance is reachable from the main README", () => {
  const readme = readFileSync(new URL("README.md", root), "utf8");
  const policy = readFileSync(new URL("SECURITY.md", root), "utf8");
  assert.match(readme, /\]\(SECURITY\.md\)/);
  assert.match(policy, /security\/advisories\/new/);
  assert.match(policy, /do not publish the\s+vulnerability/i);
});
