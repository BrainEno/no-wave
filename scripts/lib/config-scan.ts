/**
 * Where the runtime reads its configuration.
 *
 * The API, the Web server and the shared browser proxy all read their
 * settings from the process environment. Nothing in the repository records
 * *which* names those are, so a setting can be added to the code, used in
 * production and be missing from `.env.example` and from the operations
 * documentation at the same time — and nothing fails.
 *
 * This module finds the names by reading the source. It is the input to
 * `docs/operations/configuration-inventory.md`, and the check that keeps the
 * inventory, the template and the code honest.
 *
 * The analysis has two parts. A *direct* read is `env.NAME`,
 * `process.env.NAME`, `env["NAME"]` or a destructuring of `env`. An
 * *indirect* read is a literal argument to a helper that looks the name up in
 * the environment, such as `integerSetting(env, "NAME", …)`. The helpers are
 * found by their own shape — they index an environment object with one of
 * their parameters — so the list of helpers does not have to be maintained by
 * hand.
 */
import { readFileSync, readdirSync, type Dirent } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { scanSource } from "./source-scan.ts";

/** The source trees the deployed applications read their environment from. */
export const CONFIGURATION_ROOTS: readonly string[] = [
  "apps/api/src",
  "apps/web-rr",
  "packages/web-http/src",
  "packages/web-ui/src",
];

/**
 * The source trees the repository's own tooling reads its environment from.
 *
 * The development scripts (`pnpm dev`, `pnpm setup:local`, `pnpm stack:check`)
 * run beside the applications and take their own settings — a Web port that
 * differs from the API's, a bounded recovery deadline. They are configuration
 * too, and a setting that only the tooling reads is a gap in the template just
 * as much as one only the API reads.
 */
export const TOOLING_ROOTS: readonly string[] = ["scripts"];

/**
 * The fixtures the integration suites read their environment from.
 *
 * A PostgreSQL integration run needs a database URL that the deployed
 * applications never read; it belongs to the test scope, not to the runtime.
 */
export const TEST_ROOTS: readonly string[] = [
  "apps/api/src/persistence/test-support",
];

/** Directories that hold tests or fixtures rather than runtime code. */
const EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  "test",
  "tests",
  "test-support",
  "build",
  "dist",
  ".react-router",
  "coverage",
]);

export type EnvironmentRead = {
  /** The setting name, as the runtime spells it. */
  readonly name: string;
  /** The file that reads it, relative to the repository root. */
  readonly file: string;
  /** The 1-based line of the read. */
  readonly line: number;
  /** Which tree the reading code lives in. */
  readonly scope: ConfigurationScope;
};

/** Where a setting is read from. */
export type ConfigurationScope = "runtime" | "tooling" | "test";

/** Every environment variable the runtime reads, with the places it reads it. */
export type ConfigurationScan = {
  /** Setting name to the files that read it, per scope. */
  readonly readers: ReadonlyMap<
    string,
    ReadonlyMap<ConfigurationScope, ReadonlySet<string>>
  >;
  /** Every read, in file order. */
  readonly reads: readonly EnvironmentRead[];
};

function listSourceFiles(
  root: string,
  directory: string,
  files: string[],
): void {
  const absolute = join(root, directory);
  let entries: Dirent[];
  try {
    entries = readdirSync(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
      listSourceFiles(root, join(directory, entry.name), files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx"))
      continue;
    files.push(join(directory, entry.name));
  }
}

/** Every runtime source file the configuration scan reads. */
export function configurationSourceFiles(
  root: string,
): { file: string; scope: ConfigurationScope }[] {
  const files: { file: string; scope: ConfigurationScope }[] = [];
  for (const directory of CONFIGURATION_ROOTS) {
    const found: string[] = [];
    listSourceFiles(root, directory, found);
    for (const file of found) files.push({ file, scope: "runtime" });
  }
  for (const directory of TOOLING_ROOTS) {
    const found: string[] = [];
    listSourceFiles(root, directory, found);
    for (const file of found) files.push({ file, scope: "tooling" });
  }
  for (const directory of TEST_ROOTS) {
    const found: string[] = [];
    listSourceFiles(root, directory, found);
    for (const file of found) files.push({ file, scope: "test" });
  }
  return files.sort((left, right) => left.file.localeCompare(right.file));
}

/**
 * Split a call's arguments at the commas that separate them.
 *
 * Returns the raw source of each argument with its offset, so a caller can
 * tell a string literal from an expression.
 */
export function callArguments(
  source: string,
  open: number,
): { start: number; end: number }[] {
  const argumentsList: { start: number; end: number }[] = [];
  let depth = 0;
  let start = open + 1;
  let index = open + 1;
  while (index < source.length) {
    const character = source[index]!;
    if (character === "(" || character === "[" || character === "{") depth += 1;
    else if (character === ")" || character === "]" || character === "}") {
      if (depth === 0) {
        argumentsList.push({ start, end: index });
        return argumentsList;
      }
      depth -= 1;
    } else if (character === "," && depth === 0) {
      argumentsList.push({ start, end: index });
      start = index + 1;
    } else if (character === '"' || character === "'" || character === "`") {
      const quote = character;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === quote) break;
        index += 1;
      }
    }
    index += 1;
  }
  argumentsList.push({ start, end: source.length });
  return argumentsList;
}

type FunctionDeclaration = {
  name: string;
  parameters: string[];
  /** Offset of the body, when the declaration has one. */
  bodyStart: number;
};

function parameterNames(parameters: string): string[] {
  return parameters
    .split(",")
    .map((parameter) => parameter.trim().split(/[:=]/)[0]!.trim())
    .filter((parameter) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(parameter));
}

/**
 * The functions declared in a file, with their parameter lists.
 *
 * Only the parameter list matters: it tells the scan which argument of a call
 * names the environment variable.
 */
export function functionDeclarations(code: string): FunctionDeclaration[] {
  const found: FunctionDeclaration[] = [];
  const declaration =
    /\b(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/g;
  for (const match of code.matchAll(declaration)) {
    found.push({
      name: match[1]!,
      parameters: parameterNames(match[2]!),
      bodyStart: match.index + match[0].length,
    });
  }
  const arrow =
    /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(([^)]*)\)\s*(?::[^=]*)?=>/g;
  for (const match of code.matchAll(arrow)) {
    found.push({
      name: match[1]!,
      parameters: parameterNames(match[2]!),
      bodyStart: match.index + match[0].length,
    });
  }
  return found;
}

/**
 * The body of a function.
 *
 * A block body is found by brace matching — the masked source has string
 * contents blanked, so braces inside literals cannot confuse the count. An
 * expression body (an arrow function that returns a call) ends at the
 * statement's semicolon.
 */
function functionBody(
  code: string,
  from: number,
): { text: string; start: number } {
  let index = from;
  while (index < code.length && /\s/.test(code[index]!)) index += 1;
  if (code[index] !== "{") {
    const end = code.indexOf(";", index);
    return {
      text: code.slice(index, end === -1 ? code.length : end),
      start: index,
    };
  }
  let depth = 0;
  for (; index < code.length; index += 1) {
    const character = code[index]!;
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0)
        return { text: code.slice(index, index + 1), start: index };
    }
  }
  return { text: code.slice(index), start: index };
}

function lineOfOffset(source: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === "\n") line += 1;
  }
  return line;
}

type ScannedFile = {
  file: string;
  source: string;
  code: string;
  scope: ConfigurationScope;
};

/**
 * The helpers that read a name out of the environment, and the argument
 * position the name occupies.
 *
 * A helper is recognised by its shape: it indexes an environment object with
 * one of its own parameters (`const raw = env[name]`). A helper that only
 * forwards to another helper is recognised by delegation.
 */
function resolveAccessors(files: ScannedFile[]): Map<string, Set<number>> {
  const accessors = new Map<string, Set<number>>();
  const remember = (name: string, index: number): boolean => {
    const existing = accessors.get(name);
    if (!existing) {
      accessors.set(name, new Set([index]));
      return true;
    }
    if (existing.has(index)) return false;
    existing.add(index);
    return true;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const file of files) {
      for (const declaration of functionDeclarations(file.code)) {
        const body = functionBody(file.code, declaration.bodyStart);
        if (body.text === "") continue;

        const indexed =
          /\b(?:process\.)?env\??\[\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\]/g;
        for (const match of body.text.matchAll(indexed)) {
          const position = declaration.parameters.indexOf(match[1]!);
          if (position === -1) continue;
          if (remember(declaration.name, position)) changed = true;
        }

        // A helper that forwards its own parameter to another helper is one
        // too: `const setting = (name, …) => integerSetting(env, name, …)`.
        for (const [helper, indexes] of accessors) {
          const call = new RegExp(`\\b${helper}\\s*\\(`, "g");
          for (const usage of body.text.matchAll(call)) {
            const open = body.start + usage.index + usage[0].length - 1;
            const argumentsList = callArguments(file.source, open);
            for (const index of indexes) {
              const argument = argumentsList[index];
              if (!argument) continue;
              const trimmed = file.source
                .slice(argument.start, argument.end)
                .trim();
              const position = declaration.parameters.indexOf(trimmed);
              if (position === -1) continue;
              if (remember(declaration.name, position)) changed = true;
            }
          }
        }
      }
    }
  }
  return accessors;
}

/**
 * Read the environment names a single file uses.
 */
function readsInFile(
  file: ScannedFile,
  byStart: ReadonlyMap<number, { start: number; text: string }>,
  accessors: ReadonlyMap<string, ReadonlySet<number>>,
): EnvironmentRead[] {
  const { code, source } = file;
  const reads: EnvironmentRead[] = [];
  const add = (name: string, offset: number): void => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return;
    reads.push({
      name,
      file: file.file,
      line: lineOfOffset(source, offset),
      scope: file.scope,
    });
  };

  // `env.NAME`, `env?.NAME`, `process.env.NAME`. The lookbehind keeps
  // `import.meta.env.PROD` — a bundler flag, not a setting — out of the list.
  const direct = /(?<![.\w])(?:process\.)?env\??\.([A-Z][A-Z0-9_]*)/g;
  for (const match of code.matchAll(direct)) add(match[1]!, match.index);

  // `env["NAME"]`, `process.env["NAME"]`.
  const bracketed = /(?<![.\w])(?:process\.)?env\??\[\s*(['"])/g;
  for (const match of code.matchAll(bracketed)) {
    const quoteOffset = match.index + match[0].length - 1;
    const token = byStart.get(quoteOffset);
    if (token) add(token.text, token.start);
  }

  // `const { NAME } = env`.
  const destructured = /\{([^{}]*)\}\s*=\s*(?:process\.)?env\b/g;
  for (const match of code.matchAll(destructured)) {
    for (const part of match[1]!.split(",")) {
      const name = part.split(":")[0]!.trim();
      if (/^[A-Z][A-Z0-9_]*$/.test(name)) add(name, match.index);
    }
  }

  // An operations credential name is a setting too, even though it reaches the
  // environment through an options object.
  const credential = /credentialName\s*:\s*(['"])/g;
  for (const match of code.matchAll(credential)) {
    const quoteOffset = match.index + match[0].length - 1;
    const token = byStart.get(quoteOffset);
    if (token) add(token.text, token.start);
  }

  // A literal argument to a helper that reads the environment.
  for (const [helper, indexes] of accessors) {
    const call = new RegExp(`\\b${helper}\\s*\\(`, "g");
    for (const usage of code.matchAll(call)) {
      const open = usage.index + usage[0].length - 1;
      const argumentsList = callArguments(source, open);
      for (const index of indexes) {
        const argument = argumentsList[index];
        if (!argument) continue;
        const raw = source.slice(argument.start, argument.end);
        const token = byStart.get(
          argument.start + (raw.length - raw.trimStart().length),
        );
        // Only a string literal names a setting. A bare identifier is a
        // constant or a variable, and reading it as a name would report
        // `DEFAULT_MAINTENANCE_MAX_PASSES` as a setting.
        if (token) add(token.text, token.start);
      }
    }
  }

  return reads;
}

/**
 * The environment names one source file reads.
 *
 * Exposed so the check can prove the analysis on a fixture instead of on the
 * repository: a comment that looks like a read, a helper that looks the name
 * up, a name in a string that is not a setting.
 */
export function scanConfigurationSource(source: string): string[] {
  const scan = scanSource(source);
  const file: ScannedFile = {
    file: "<fixture>",
    source,
    code: scan.code,
    scope: "runtime",
  };
  const accessors = resolveAccessors([file]);
  const names = readsInFile(
    file,
    scan.byStart as ReadonlyMap<number, { start: number; text: string }>,
    accessors,
  ).map((read) => read.name);
  return [...new Set(names)].sort();
}

/**
 * Scan every runtime source file for the environment names it reads.
 */
export function scanConfiguration(root: string): ConfigurationScan {
  const files: ScannedFile[] = [];
  const literalMaps: ReadonlyMap<number, { start: number; text: string }>[] =
    [];
  for (const entry of configurationSourceFiles(root)) {
    const source = readFileSync(join(root, entry.file), "utf8");
    const scan = scanSource(source);
    files.push({
      file: entry.file,
      source,
      code: scan.code,
      scope: entry.scope,
    });
    literalMaps.push(
      scan.byStart as ReadonlyMap<number, { start: number; text: string }>,
    );
  }

  const accessors = resolveAccessors(files);
  const readers = new Map<string, Map<ConfigurationScope, Set<string>>>();
  const reads: EnvironmentRead[] = [];
  files.forEach((file, index) => {
    for (const read of readsInFile(file, literalMaps[index]!, accessors)) {
      reads.push(read);
      let byScope = readers.get(read.name);
      if (!byScope) {
        byScope = new Map();
        readers.set(read.name, byScope);
      }
      const existing = byScope.get(read.scope);
      if (existing) existing.add(file.file);
      else byScope.set(read.scope, new Set([file.file]));
    }
  });
  return { readers, reads };
}

/** The repository-relative path of a file, for a finding message. */
export function repositoryPath(root: string, file: string): string {
  return resolve(root, file).split("\\").join("/");
}

/** The directory a repository-relative file lives in. */
export function repositoryDirectory(file: string): string {
  return dirname(file).split("\\").join("/");
}
