/**
 * Build-artifact bundle budget and lazy-chunk isolation gate (issue #444).
 *
 * Verifies two invariants on `apps/web-rr/build/client/assets/`:
 * 1. The root layout chunk (`root-*.js`) must NOT statically bundle GSAP
 *    scroll plugins (`ScrollSmoother` / `ScrollTrigger`), ensuring tool, auth,
 *    and reduced-motion routes do not pay the ~32 KiB gzip motion cost on load.
 * 2. Core entry chunks (`root-*.js`, `entry.client-*.js`) remain within
 *    explicit gzip byte budgets so bundle regressions are caught early.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

export type ChunkMeasurement = {
  file: string;
  rawBytes: number;
  gzipBytes: number;
};

export type BundleBudgetConfig = {
  /** Max gzip size in bytes for `root-*.js` (down from ~31+ KiB before #444). */
  maxRootGzipBytes: number;
  /** Max gzip size in bytes for `entry.client-*.js`. */
  maxEntryClientGzipBytes: number;
  /** Chunk name prefixes that must never be statically imported by `root-*.js`. */
  forbiddenStaticImports: readonly string[];
  /** Library implementation markers that indicate inlined GSAP/ScrollTrigger/ScrollSmoother code. */
  forbiddenInlinedMarkers: readonly string[];
};

export const DEFAULT_BUNDLE_BUDGET: BundleBudgetConfig = Object.freeze({
  maxRootGzipBytes: 18 * 1024,
  maxEntryClientGzipBytes: 80 * 1024,
  forbiddenStaticImports: Object.freeze([
    "gsap",
    "ScrollSmoother",
    "ScrollTrigger",
    "page-motion",
  ]),
  forbiddenInlinedMarkers: Object.freeze([
    "data-lag",
    "pin-spacer",
    "scroll-smoother",
    "normalizeScroll",
  ]),
});

export type BundleBudgetReport = {
  ok: boolean;
  assetsDir: string;
  root: ChunkMeasurement | null;
  entryClient: ChunkMeasurement | null;
  violations: string[];
};

function measureChunk(filePath: string, fileName: string): ChunkMeasurement {
  const bytes = readFileSync(filePath);
  const gzipped = gzipSync(bytes, { level: 9 });
  return {
    file: fileName,
    rawBytes: bytes.byteLength,
    gzipBytes: gzipped.byteLength,
  };
}

function findUniqueChunk(
  files: readonly string[],
  prefix: string,
): string | null {
  const matches = files.filter(
    (name) => name.startsWith(prefix) && name.endsWith(".js"),
  );
  return matches.length > 0 ? matches.sort()[0]! : null;
}

function hasStaticImportOf(source: string, moduleToken: string): boolean {
  const escaped = moduleToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match static ES imports (`import ... from "...token..."` or `import "...token..."`),
  // while allowing dynamic `import("./ScrollSmoother-....js")` calls.
  const pattern = new RegExp(
    `\\bimport\\s+(?:[^()\\n;]*?\\bfrom\\s*)?["'][^"']*${escaped}[^"']*["']`,
  );
  return pattern.test(source);
}

export function checkBundleBudget(
  assetsDir: string,
  config: BundleBudgetConfig = DEFAULT_BUNDLE_BUDGET,
): BundleBudgetReport {
  const violations: string[] = [];
  const entries = readdirSync(assetsDir).filter((name) => {
    try {
      return statSync(join(assetsDir, name)).isFile();
    } catch {
      return false;
    }
  });

  const rootFile = findUniqueChunk(entries, "root-");
  const entryClientFile = findUniqueChunk(entries, "entry.client-");

  let root: ChunkMeasurement | null = null;
  let entryClient: ChunkMeasurement | null = null;

  if (!rootFile) {
    violations.push(`Missing root-*.js chunk in ${assetsDir}`);
  } else {
    const fullPath = join(assetsDir, rootFile);
    root = measureChunk(fullPath, rootFile);
    const source = readFileSync(fullPath, "utf8");
    for (const token of config.forbiddenStaticImports) {
      if (hasStaticImportOf(source, token)) {
        violations.push(
          `Root chunk ${rootFile} statically imports forbidden chunk "${token}" (must be lazy-loaded)`,
        );
      }
    }
    for (const marker of config.forbiddenInlinedMarkers) {
      if (source.includes(marker)) {
        violations.push(
          `Root chunk ${rootFile} statically bundles forbidden marker "${marker}" (must be lazy-loaded)`,
        );
      }
    }
    if (root.gzipBytes > config.maxRootGzipBytes) {
      violations.push(
        `Root chunk ${rootFile} exceeds gzip budget: ${root.gzipBytes} B > ${config.maxRootGzipBytes} B`,
      );
    }
  }

  if (!entryClientFile) {
    violations.push(`Missing entry.client-*.js chunk in ${assetsDir}`);
  } else {
    entryClient = measureChunk(
      join(assetsDir, entryClientFile),
      entryClientFile,
    );
    if (entryClient.gzipBytes > config.maxEntryClientGzipBytes) {
      violations.push(
        `Entry chunk ${entryClientFile} exceeds gzip budget: ${entryClient.gzipBytes} B > ${config.maxEntryClientGzipBytes} B`,
      );
    }
  }

  return {
    ok: violations.length === 0,
    assetsDir,
    root,
    entryClient,
    violations,
  };
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} KiB (${bytes} B)`;
}

function main(): void {
  const assetsDir = resolve(
    process.argv[2] ??
      join(
        import.meta.dirname,
        "..",
        "apps",
        "web-rr",
        "build",
        "client",
        "assets",
      ),
  );
  const report = checkBundleBudget(assetsDir);
  if (report.root) {
    console.log(
      `root chunk: ${report.root.file} — raw ${formatBytes(report.root.rawBytes)}, gzip ${formatBytes(report.root.gzipBytes)}`,
    );
  }
  if (report.entryClient) {
    console.log(
      `entry.client chunk: ${report.entryClient.file} — raw ${formatBytes(report.entryClient.rawBytes)}, gzip ${formatBytes(report.entryClient.gzipBytes)}`,
    );
  }
  if (!report.ok) {
    for (const violation of report.violations) {
      console.error(`FAIL: ${violation}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log("Bundle budget & lazy-chunk isolation checks passed.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
