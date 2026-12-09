import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { Script } from "node:vm";
import { resolveConfig } from "prettier";

const require = createRequire(import.meta.url);
const stylelintRequire = createRequire(require.resolve("stylelint"));
const webRequire = createRequire(
  new URL("../apps/web-rr/package.json", import.meta.url),
);
const viteRequire = createRequire(webRequire.resolve("vite"));
const sorted = (files: string[]) =>
  files.map((file) => file.replace(/\\/g, "/")).sort();

test("real tinyglobby and fdir consumers preserve discovery, exclusions and dotfiles", async () => {
  const root = await mkdtemp(join(tmpdir(), "no-wave-glob-walkers-"));
  try {
    const files = [
      "src/a/index.ts",
      "src/a/index.test.ts",
      "src/b/view.tsx",
      "src/b/view.css",
      "src/.secret/private.ts",
      "space [demo]/中文.ts",
    ];
    for (const file of files) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), "fixture\n");
    }
    const tinyGlob = viteRequire("tinyglobby") as {
      glob(
        patterns: string[],
        options: Record<string, unknown>,
      ): Promise<string[]>;
      globSync(patterns: string[], options: Record<string, unknown>): string[];
    };
    const patterns = ["src/**/*.{ts,tsx}", "!**/*.test.ts"];
    const expected = ["src/a/index.ts", "src/b/view.tsx"];
    assert.deepEqual(
      sorted(await tinyGlob.glob(patterns, { cwd: root })),
      expected,
    );
    assert.deepEqual(
      sorted(tinyGlob.globSync(patterns, { cwd: root })),
      expected,
    );
    const withDots = ["src/.secret/private.ts", ...expected];
    assert.deepEqual(
      sorted(tinyGlob.globSync(patterns, { cwd: root, dot: true })),
      withDots,
    );
    assert.deepEqual(sorted(tinyGlob.globSync(["src/a"], { cwd: root })), [
      "src/a/index.test.ts",
      "src/a/index.ts",
    ]);
    assert.deepEqual(
      tinyGlob.globSync(["space \\[demo\\]/*.ts"], { cwd: root }),
      ["space [demo]/中文.ts"],
    );

    const fdirRequire = createRequire(viteRequire.resolve("tinyglobby"));
    type Crawler = { crawl(root: string): { sync(): string[] } };
    const { fdir: Fdir } = fdirRequire("fdir") as {
      fdir: new () => {
        withRelativePaths(): {
          glob(pattern: string): Crawler;
          globWithOptions(
            patterns: string[],
            options: { dot: boolean },
          ): Crawler;
        };
      };
    };
    // fdir deliberately defaults to dot:true, unlike the other two walkers.
    assert.deepEqual(
      sorted(
        new Fdir().withRelativePaths().glob("src/**/*.ts").crawl(root).sync(),
      ),
      ["src/.secret/private.ts", "src/a/index.test.ts", "src/a/index.ts"],
    );
    assert.deepEqual(
      sorted(
        new Fdir()
          .withRelativePaths()
          .globWithOptions(["src/**/*.ts"], { dot: false })
          .crawl(root)
          .sync(),
      ),
      ["src/a/index.test.ts", "src/a/index.ts"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Stylelint's file discovery, ignore lists and basename overrides run on the non-recursive engine", async () => {
  // Stylelint 18 walks with tinyglobby and matches ignoreFiles / overrides with
  // `picomatch` directly; both resolve to @no-wave/glob-match through the override.
  assert.equal(
    stylelintRequire.resolve("picomatch"),
    require.resolve("@no-wave/glob-match"),
  );
  const root = await mkdtemp(join(tmpdir(), "no-wave-glob-stylelint-"));
  try {
    for (const file of [
      "src/a/view.css",
      "src/a/view.test.css",
      "src/b/skip.css",
      "src/.hidden/x.css",
      "space [demo]/中文.css",
    ]) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), "a { color: red; }\n");
    }
    type Result = { source: string; ignored?: boolean; warnings: unknown[] };
    const { default: stylelint } = (await import("stylelint")) as {
      default: {
        lint(options: Record<string, unknown>): Promise<{ results: Result[] }>;
      };
    };
    const lint = async (options: Record<string, unknown>) =>
      (
        await stylelint.lint({
          cwd: root,
          allowEmptyInput: true,
          config: { rules: {} },
          ...options,
        })
      ).results.filter((result) => result.ignored !== true);
    const seen = (results: Result[]) =>
      sorted(results.map((result) => relative(root, result.source)));

    assert.deepEqual(
      seen(
        await lint({ files: ["**/*.css"], ignorePattern: ["**/*.test.css"] }),
      ),
      ["space [demo]/中文.css", "src/a/view.css", "src/b/skip.css"],
    );
    assert.deepEqual(
      seen(await lint({ files: ["src/**/*.css", "!src/b/**"] })),
      ["src/a/view.css", "src/a/view.test.css"],
    );
    assert.deepEqual(seen(await lint({ files: ["space \\[demo\\]/*.css"] })), [
      "space [demo]/中文.css",
    ]);
    assert.deepEqual(
      seen(
        await lint({
          files: ["src/**/*.css"],
          config: { rules: {}, ignoreFiles: ["**/skip.css", "**/*.test.css"] },
        }),
      ),
      ["src/a/view.css"],
    );
    const overridden = await lint({
      files: ["src/**/*.css"],
      config: {
        rules: {},
        overrides: [{ files: "skip.css", rules: { "color-named": "never" } }],
      },
    });
    assert.deepEqual(
      overridden
        .map((result) => [
          relative(root, result.source).replace(/\\/g, "/"),
          result.warnings.length,
        ])
        .sort(),
      [
        ["src/a/view.css", 0],
        ["src/a/view.test.css", 0],
        ["src/b/skip.css", 1],
      ],
      "a basename override reaches the nested file and only it",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Prettier's bundled matcher executes the non-recursive engine for config overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "no-wave-glob-prettier-"));
  const engineRequire = createRequire(
    require.resolve("@no-wave/glob-match/package.json"),
  );
  const { Minimatch } = engineRequire("minimatch") as {
    Minimatch: {
      prototype: { match(input: string, partial?: boolean): boolean };
    };
  };
  const original = Minimatch.prototype.match;
  let calls = 0;
  Minimatch.prototype.match = function (
    input: string,
    partial?: boolean,
  ): boolean {
    calls++;
    return original.call(this, input, partial);
  };
  try {
    const config = join(root, ".prettierrc.json");
    await writeFile(
      config,
      JSON.stringify({
        tabWidth: 2,
        overrides: [
          {
            files: "{apps,packages}/**/*.ts",
            excludeFiles: "**/*.test.ts",
            options: { tabWidth: 6 },
          },
        ],
      }),
    );
    const options = { config, editorconfig: false, useCache: false };
    assert.equal(
      (await resolveConfig(join(root, "apps/api/index.ts"), options))?.tabWidth,
      6,
    );
    assert.equal(
      (await resolveConfig(join(root, "apps/api/index.test.ts"), options))
        ?.tabWidth,
      2,
    );
    assert.ok(
      calls > 0,
      "changing the lockfile alone must not leave Prettier's bundled compiler active",
    );
  } finally {
    Minimatch.prototype.match = original;
    await rm(root, { recursive: true, force: true });
  }
});

test("bundled compilers have no references outside their inactive definitions", async () => {
  const playwrightRequire = createRequire(require.resolve("@playwright/test"));
  for (const [bundle, prefix] of [
    [
      join(
        dirname(playwrightRequire.resolve("playwright")),
        "lib/matchers/expect.js",
      ),
      "// node_modules/picomatch/",
    ],
    [
      join(dirname(require.resolve("prettier")), "index.mjs"),
      "// node_modules/micromatch/node_modules/picomatch/",
    ],
  ]) {
    const source = await readFile(bundle!, "utf8");
    const start = source.indexOf(`${prefix}lib/constants.js`);
    const end = source.indexOf(`${prefix}index.js`, start);
    assert.ok(
      start >= 0 && end > start,
      "review this guard when updating the upstream bundle layout",
    );
    const definitions = source.slice(start, end);
    const callers = source.slice(0, start) + source.slice(end);
    // Utilities have fixed-source path regexes and Prettier reuses them. The
    // legacy parser and compiler themselves must have no external references.
    const initializers = [
      ...definitions.matchAll(
        /\/lib\/(?:parse|picomatch)\.js\nvar (require_\w+) = __commonJS/g,
      ),
    ];
    assert.equal(
      initializers.length,
      2,
      "both legacy compiler entrypoints must be checked",
    );
    for (const initializer of initializers)
      assert.doesNotMatch(callers, new RegExp(`\\b${initializer[1]}\\b`));
    assert.match(
      callers,
      /module2?\.exports = (?:__)?require\("@no-wave\/glob-match"\)/,
    );
  }
});

test("Playwright's actual bundled helpers execute the replacement for ordered and all-negative globs", async () => {
  const playwrightRequire = createRequire(require.resolve("@playwright/test"));
  const bundle = join(
    dirname(playwrightRequire.resolve("playwright")),
    "lib/matchers/expect.js",
  );
  const source = await readFile(bundle, "utf8");
  type BundledHelpers = {
    globsToMatcher(globs: string[]): (input: string) => boolean;
    formatPath(
      line: string,
      config: { rootDir: string; testMatch: string[] },
    ): string;
  };
  const instance = { exports: {} as BundledHelpers };
  // These Jest helpers are internal, not Playwright public exports. Execute
  // the installed bundle unchanged, adding only an isolated export probe; do
  // not modify the installed module or substitute a mock implementation.
  const execute = new Script(
    `(function(exports,require,module,__filename,__dirname){\n${source}\nmodule.exports={globsToMatcher:require_build7().globsToMatcher,formatPath:require_build8().formatPath};\n})`,
    { filename: bundle },
  ).runInThisContext() as (
    exports: BundledHelpers,
    require: NodeJS.Require,
    module: typeof instance,
    filename: string,
    directory: string,
  ) => void;
  const engineRequire = createRequire(
    require.resolve("@no-wave/glob-match/package.json"),
  );
  const { Minimatch } = engineRequire("minimatch") as {
    Minimatch: {
      prototype: { match(input: string, partial?: boolean): boolean };
    };
  };
  const original = Minimatch.prototype.match;
  let calls = 0;
  Minimatch.prototype.match = function (
    input: string,
    partial?: boolean,
  ): boolean {
    calls++;
    return original.call(this, input, partial);
  };
  try {
    execute(
      instance.exports,
      createRequire(bundle),
      instance,
      bundle,
      dirname(bundle),
    );
    const { globsToMatcher, formatPath } = instance.exports;
    const ordered = globsToMatcher(["**/*.ts", "!**/*.test.ts"]);
    assert.equal(ordered("src/index.ts"), true);
    assert.equal(ordered("src/index.test.ts"), false);
    assert.equal(ordered("src/index.css"), false);
    assert.equal(
      ordered("src/.private.ts"),
      true,
      "Jest deliberately defaults to dot:true",
    );
    const negativeOnly = globsToMatcher(["!**/*.test.ts"]);
    assert.equal(negativeOnly("src/index.ts"), true);
    assert.equal(negativeOnly("src/index.test.ts"), false);
    assert.equal(
      globsToMatcher(["!**/*.test.ts", "**/*.ts"])("src/index.test.ts"),
      true,
    );
    assert.ok(
      calls > 0,
      "the actual bundled glob helper must call the new engine",
    );
    const beforeFormat = calls;
    assert.match(
      formatPath("    at example (/fixture/src/index.test.ts:1:2)", {
        rootDir: "/fixture",
        testMatch: ["**/*.test.ts"],
      }),
      /src\/index\.test\.ts/,
    );
    assert.ok(
      calls > beforeFormat,
      "the second bundled caller must also use the replacement",
    );
  } finally {
    Minimatch.prototype.match = original;
  }
});

test("knip's glob walker runs on the non-recursive engine, with no regular-expression source", async () => {
  // `globster` is knip's own file walker. It used to ask `picomatch` for a
  // regular-expression source and concatenate the patterns into one
  // backtracking regular expression. This repository resolves `picomatch` to
  // `@no-wave/glob-match`, whose `makeRe` returns a predicate and refuses to
  // produce a source — so the walker matches the patterns one by one instead.
  //
  // The test walks a real directory through the real walker: the point is
  // not that the patch exists, but that the walker still finds the files and
  // still refuses the ones it should.
  const root = await mkdtemp(join(tmpdir(), "no-wave-glob-globster-"));
  try {
    for (const file of [
      "src/a/index.ts",
      "src/a/index.test.ts",
      "src/b/view.tsx",
      ".secret/private.ts",
    ]) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), "export {};\n");
    }
    // `globster` is knip's own dependency, so it is resolved from knip's
    // entry point rather than from the repository root.
    const knipRequire = createRequire(require.resolve("knip"));
    const globsterEntry = knipRequire.resolve("globster");
    assert.ok(globsterEntry, "knip must still walk files with globster");
    const { GlobWalker } = (await import(
      pathToFileURL(globsterEntry).href
    )) as {
      GlobWalker: new () => {
        globSync(
          patterns: string[],
          options: { cwd: string; dot?: boolean },
        ): Set<string>;
      };
    };
    const walker = new GlobWalker();
    // The walker answers with paths relative to the directory it was given.
    const found = [...walker.globSync(["**/*.ts"], { cwd: root })]
      .map((entry) => entry.replace(/\\/g, "/"))
      .sort();
    assert.deepEqual(found, ["src/a/index.test.ts", "src/a/index.ts"]);
    // The hidden directory stays hidden: a glob that does not ask for dot
    // files does not get them.
    const withDot = [...walker.globSync(["**/*.ts"], { cwd: root, dot: true })]
      .map((entry) => entry.replace(/\\/g, "/"))
      .sort();
    assert.deepEqual(withDot, [
      ".secret/private.ts",
      "src/a/index.test.ts",
      "src/a/index.ts",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
