import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "@babel/parser";

import {
  REST_ROUTES,
  type RestRoute,
} from "../../apps/api/src/transport/rest/routes.ts";

/**
 * The Web/API upstream contract scanner.
 *
 * The Web does not talk to the API from one place. Each proxy helper builds
 * its own upstream path — `api/v1/articles/{slug}/comments`, `api/v1/me/feed`,
 * `api/v1/imports/notion/jobs` — and the API answers from its own route table.
 * Those two are separate pieces of text that have to agree, and until now
 * nothing made them agree: a renamed route or a mistyped path stayed invisible
 * until a page failed in front of a reader.
 *
 * This module closes that gap. It reads the Web's own source with a Babel AST
 * scanner, resolves every path expression to an explicit model, and matches
 * that model against `REST_ROUTES` — the API's only route table, imported
 * rather than copied, because a second list of routes would be a second thing
 * to keep honest and the whole point of the gate is that there is one.
 *
 * Two rules shape the model:
 *
 * - A slash-bound dynamic segment and a query-only suffix are different
 *   things. `api/v1/articles/{slug}` addresses one article; a suffix appended
 *   to `api/v1/me/media` addresses the media library. The scanner never
 *   guesses which one a trailing dynamic value is: it reads the delimiter in
 *   the source text, and a value whose position cannot be classified is
 *   reported rather than assumed.
 * - Nothing is inferred from a name. A path is only accepted when the source
 *   says so, and a path the scanner cannot read is a problem to fix, not a
 *   path to skip.
 */

export const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The Web sources that may construct an API path. */
export const UPSTREAM_SOURCE_ROOTS: readonly string[] = [
  "packages/web-http/src",
  "packages/web-ui/src",
  "apps/web-rr/app",
];

/** The prefix every API path carries. */
export const API_PREFIX: readonly string[] = ["api", "v1"];

/** One slash-bound segment of an API path. */
export type PathSegment =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "dynamic"; readonly name: string };

/**
 * The query string, modelled apart from the segments.
 *
 * `none` means the path carries no query at all; `keys` means the parameter
 * names are known; `dynamic` means the query is assembled at runtime and its
 * names are not knowable from the source.
 */
export type QueryModel =
  | { readonly kind: "none" }
  | { readonly kind: "keys"; readonly keys: readonly string[] }
  | { readonly kind: "dynamic" };

/**
 * A resolved upstream path.
 *
 * `segments` holds the slash-bound path only. The query lives in `query`, so
 * a consumer can never mistake a query-only suffix for a path segment.
 */
export type UpstreamPath = {
  readonly segments: readonly PathSegment[];
  readonly query: QueryModel;
};

/** One upstream call the Web makes, with the path and method it uses. */
export type UpstreamCall = {
  readonly file: string;
  readonly line: number;
  readonly callee: string;
  readonly method: string;
  readonly path: UpstreamPath;
};

/** A path expression the scanner could not read. */
export type ScanProblem = {
  readonly file: string;
  readonly line: number;
  readonly message: string;
};

/** The result of one scan: what the Web calls, and what could not be read. */
export type UpstreamScan = {
  readonly calls: readonly UpstreamCall[];
  readonly problems: readonly ScanProblem[];
};

/** How a modelled path relates to the API's route table. */
export type RouteMatch =
  | { readonly kind: "matched"; readonly id: string }
  | {
      readonly kind: "method_not_allowed";
      readonly id: string;
      readonly allow: readonly string[];
    }
  | { readonly kind: "unmatched" };

/** Render a path for a message: `api/v1/articles/{slug}/comments`. */
export function pathText(path: UpstreamPath): string {
  const segments = path.segments.map((segment) =>
    segment.kind === "literal" ? segment.value : `{${segment.name}}`,
  );
  const base = segments.join("/");
  if (path.query.kind === "none") return base;
  if (path.query.kind === "keys") return `${base}?${path.query.keys.join("&")}`;
  return `${base}?<dynamic>`;
}

/**
 * A path in a form a test can compare: every segment, and the query apart
 * from them.
 */
export type DescribedPath = {
  readonly segments: readonly (readonly [string, string])[];
  readonly query:
    | { readonly kind: "none" }
    | { readonly kind: "keys"; readonly keys: readonly string[] }
    | { readonly kind: "dynamic" };
};

/** Describe a modelled path for a report or a checked-in expectation. */
export function describePath(path: UpstreamPath): DescribedPath {
  return {
    segments: path.segments.map((segment) =>
      segment.kind === "literal"
        ? (["literal", segment.value] as const)
        : (["dynamic", segment.name] as const),
    ),
    query:
      path.query.kind === "none"
        ? { kind: "none" }
        : path.query.kind === "keys"
          ? { kind: "keys", keys: [...path.query.keys] }
          : { kind: "dynamic" },
  };
}

/**
 * Parse a literal path text into the model.
 *
 * `{name}` marks a whole dynamic segment. Used for the route table and for
 * the fixtures; the scanner builds the model from source instead.
 */
export function parsePathText(text: string): UpstreamPath {
  const question = text.indexOf("?");
  const pathname = question === -1 ? text : text.slice(0, question);
  const query = question === -1 ? "" : text.slice(question + 1);
  const segments: PathSegment[] = [];
  for (const part of pathname.split("/")) {
    if (part === "") continue;
    const dynamic = /^\{([A-Za-z0-9_]+)\}$/.exec(part);
    segments.push(
      dynamic
        ? { kind: "dynamic", name: dynamic[1]! }
        : { kind: "literal", value: part },
    );
  }
  if (query === "") return { segments, query: { kind: "none" } };
  const keys = query
    .split("&")
    .filter((pair) => pair.length > 0)
    .map((pair) => pair.split("=", 1)[0]!);
  return { segments, query: { kind: "keys", keys } };
}

/**
 * The routes whose shape a modelled path matches, whatever methods they
 * allow.
 *
 * The table is the API's own, imported from `apps/api/src/transport/rest/`.
 * A literal segment must equal the route's literal; a dynamic segment fills a
 * route parameter, and where the route restricts the parameter's values a
 * literal segment has to be one of them.
 *
 * The shape is matched apart from the method: a path that names a route is a
 * route, and whether a caller may use that method is a separate question. A
 * named path — a comparison or a pattern rather than a request — carries no
 * method at all.
 */
export function matchRestRouteShapes(
  path: UpstreamPath,
  routes: readonly RestRoute[] = REST_ROUTES,
): RestRoute[] {
  const segments = path.segments;
  if (segments.length < API_PREFIX.length) return [];
  for (let index = 0; index < API_PREFIX.length; index += 1) {
    const segment = segments[index]!;
    if (segment.kind !== "literal" || segment.value !== API_PREFIX[index]!) {
      return [];
    }
  }
  const rest = segments.slice(API_PREFIX.length);
  if (rest.length === 0) return [];
  const found: RestRoute[] = [];
  for (const route of routes) {
    if (route.segments.length !== rest.length) continue;
    let matched = true;
    for (let index = 0; index < route.segments.length; index += 1) {
      const pattern = route.segments[index]!;
      const value = rest[index]!;
      if (pattern.kind === "literal") {
        if (value.kind !== "literal" || value.value !== pattern.value) {
          matched = false;
          break;
        }
        continue;
      }
      if (
        value.kind === "literal" &&
        pattern.values &&
        !pattern.values.includes(value.value)
      ) {
        matched = false;
        break;
      }
    }
    if (matched) found.push(route);
  }
  return found;
}

/**
 * Match a modelled path and a method against the API's route table.
 *
 * A path the API does not serve is unmatched; a path it serves but not with
 * that method names the route and the methods it does allow.
 */
export function matchRestRoute(
  path: UpstreamPath,
  method: string,
  routes: readonly RestRoute[] = REST_ROUTES,
): RouteMatch {
  const shapes = matchRestRouteShapes(path, routes);
  for (const route of shapes) {
    const methods = route.methods as readonly string[];
    if (!methods.includes(method)) {
      return { kind: "method_not_allowed", id: route.id, allow: methods };
    }
    return { kind: "matched", id: route.id };
  }
  return { kind: "unmatched" };
}

/* -------------------------------------------------------------------------- *
 * Named paths
 * -------------------------------------------------------------------------- */

/** The prefix every API path literal carries. */
const API_LITERAL_PREFIX = "api/v1/";

/**
 * An API path the Web names in its source without calling it.
 *
 * A comparison, a constant or a pattern is not a request, but it is still a
 * claim about the API. If the route is renamed, the Web stops recognising
 * the path — quietly, because the code that recognises it is not the code
 * that called it.
 */
export type NamedPath = {
  readonly file: string;
  readonly line: number;
  readonly path: UpstreamPath;
};

/**
 * The API path a string literal names, if it names a whole one.
 *
 * A literal that ends at a slash is a fragment — the path continues in the
 * next piece of a concatenation — and a literal that begins with a slash is
 * the Web's own URL rather than the API's.
 */
export function pathFromLiteral(text: string): UpstreamPath | null {
  if (!text.startsWith(API_LITERAL_PREFIX)) return null;
  if (text.endsWith("/")) return null;
  const path = parsePathText(text);
  if (path.segments.length <= API_PREFIX.length) return null;
  return path;
}

/**
 * Split a pattern into its segments.
 *
 * A slash inside a character class is part of the segment, not a separator:
 * `[^/?]+` is one segment that stands for any value, not two.
 */
function splitPatternSegments(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inClass = false;
  for (const character of text) {
    if (character === "[") inClass = true;
    else if (character === "]") inClass = false;
    if (character === "/" && !inClass) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts;
}

/**
 * Whether a pattern segment stands for any value.
 *
 * The spellings the Web uses are a character class on its own — `[^/?]+` — or
 * the same class inside a capture group — `([^/]+)`, `([0-9a-f-]{36})`. A
 * group that chooses between values is not one of them.
 */
function isAnyValueSegment(part: string): boolean {
  const group = /^\((.*)\)$/.exec(part);
  const inner = group ? group[1]! : part;
  if (inner.includes("|") || inner.startsWith("?:")) return false;
  return /^\[[^\]]+\](?:\+|\*|\{\d+\})?$/.test(inner);
}

/** One segment of a pattern: a fixed value, a set of them, or any value. */
type PatternSegment =
  | { readonly kind: "literal"; readonly values: readonly string[] }
  | { readonly kind: "dynamic" };

/**
 * The API paths a regular expression names.
 *
 * Only the shapes the Web actually uses are understood: a literal prefix, a
 * group of alternatives, and a segment that stands for any value. A pattern
 * with anything else in it is skipped rather than guessed at — a wrong guess
 * would report a route the API does serve.
 */
export function pathsFromPattern(pattern: string): UpstreamPath[] {
  const source = pattern.replace(/\\\//g, "/");
  if (!source.startsWith("^api/v1/")) return [];
  let body = source.slice(1);
  if (body.endsWith("$")) body = body.slice(0, -1);
  const segments: PatternSegment[] = [];
  for (const part of splitPatternSegments(body)) {
    if (isAnyValueSegment(part)) {
      segments.push({ kind: "dynamic" });
      continue;
    }
    const group = /^\((?:\?:)?([^)]*)\)$/.exec(part);
    if (group) {
      segments.push({ kind: "literal", values: group[1]!.split("|") });
      continue;
    }
    if (!/^[A-Za-z0-9._~-]+$/.test(part)) return [];
    segments.push({ kind: "literal", values: [part] });
  }
  let paths: PathSegment[][] = [[]];
  for (const segment of segments) {
    const next: PathSegment[][] = [];
    for (const prefix of paths) {
      if (segment.kind === "dynamic") {
        next.push([...prefix, { kind: "dynamic", name: "value" }]);
        continue;
      }
      for (const value of segment.values) {
        next.push([...prefix, { kind: "literal", value }]);
      }
    }
    paths = next;
  }
  return paths.map((segments) => ({ segments, query: { kind: "none" } }));
}

/**
 * The API paths the Web names without calling them.
 *
 * The Web's own policy modules compare API paths to decide how a request is
 * handled — which collections may stream, which are buffered whole. Those
 * comparisons are a second list of API paths, and a list that nothing checks
 * is a list that rots.
 */
export function namedUpstreamPaths(
  root: string,
  roots: readonly string[] = UPSTREAM_SOURCE_ROOTS,
): NamedPath[] {
  const registry: Registry = {
    root,
    roots,
    models: new Map(),
    functionScopes: new Map(),
  };
  const found: NamedPath[] = [];
  for (const file of upstreamSourceFiles(root, roots)) {
    const model = loadModel(registry, file);
    if (!model) continue;
    walk(model.program, model.root, registry.functionScopes, (node) => {
      const paths: UpstreamPath[] = [];
      if (node.type === "StringLiteral") {
        const value = stringAt(node, "value");
        if (value === null) return;
        const path = pathFromLiteral(value);
        if (path) paths.push(path);
      } else if (node.type === "RegExpLiteral") {
        const pattern = stringAt(node, "pattern");
        if (pattern === null) return;
        paths.push(...pathsFromPattern(pattern));
      } else {
        return;
      }
      const line = lineOf(node);
      for (const path of paths) {
        found.push({ file, line, path });
      }
    });
  }
  return found;
}

/* -------------------------------------------------------------------------- *
 * Source model
 * -------------------------------------------------------------------------- */

type AstNode = { type: string } & Record<string, unknown>;

function asNode(value: unknown): AstNode | null {
  if (value === null || typeof value !== "object") return null;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" ? (value as AstNode) : null;
}

function nodeAt(node: AstNode, key: string): AstNode | null {
  return asNode(node[key]);
}

function nodesAt(node: AstNode, key: string): AstNode[] {
  const value = node[key];
  if (!Array.isArray(value)) return [];
  const found: AstNode[] = [];
  for (const item of value) {
    const child = asNode(item);
    if (child) found.push(child);
  }
  return found;
}

function stringAt(node: AstNode, key: string): string | null {
  const value = node[key];
  return typeof value === "string" ? value : null;
}

/** The expression inside a type wrapper. */
function unwrapExpression(node: AstNode | null): AstNode | null {
  let current = node;
  while (
    current &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "ParenthesizedExpression")
  ) {
    current = nodeAt(current, "expression");
  }
  return current;
}

/** The literal text of a template chunk. */
function templateText(quasi: AstNode): string | null {
  const value = quasi["value"];
  if (value === null || typeof value !== "object") return null;
  const record = value as { cooked?: unknown; raw?: unknown };
  if (typeof record.cooked === "string") return record.cooked;
  if (typeof record.raw === "string") return record.raw;
  return null;
}

/** The source line a node starts on, or 0 when the parser did not say. */
function lineOf(node: AstNode): number {
  const loc = node.loc;
  if (loc === null || typeof loc !== "object") return 0;
  const start = (loc as { start?: unknown }).start;
  if (start === null || typeof start !== "object") return 0;
  const line = (start as { line?: unknown }).line;
  return typeof line === "number" ? line : 0;
}

const METADATA_KEYS = new Set([
  "loc",
  "start",
  "end",
  "extra",
  "range",
  "tokens",
  "comments",
  "leadingComments",
  "trailingComments",
  "innerComments",
  "errors",
]);

function childNodes(node: AstNode): AstNode[] {
  const found: AstNode[] = [];
  for (const key of Object.keys(node)) {
    if (METADATA_KEYS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        const child = asNode(item);
        if (child) found.push(child);
      }
      continue;
    }
    const child = asNode(value);
    if (child) found.push(child);
  }
  return found;
}

type Binding =
  | {
      readonly kind: "value";
      readonly init: AstNode | null;
      readonly scope: Scope;
    }
  | { readonly kind: "function"; readonly fn: AstNode; readonly scope: Scope }
  | {
      readonly kind: "parameter";
      readonly index: number;
      readonly owner: AstNode;
      readonly scope: Scope;
    }
  | {
      readonly kind: "import";
      readonly module: string;
      readonly imported: string;
      readonly scope: Scope;
    }
  | { readonly kind: "external" };

type Scope = {
  readonly parent: Scope | null;
  readonly bindings: Map<string, Binding>;
};

type CallSite = { readonly args: readonly AstNode[]; readonly scope: Scope };

type FileModel = {
  readonly file: string;
  readonly absolute: string;
  readonly source: string;
  readonly program: AstNode;
  readonly root: Scope;
  readonly callSites: Map<AstNode, CallSite[]>;
};

/**
 * Everything one scan shares.
 *
 * The function scopes live here rather than in a file, because a function
 * defined in one module is called from another and the scanner has to be
 * able to follow the call.
 */
type Registry = {
  readonly root: string;
  readonly roots: readonly string[];
  readonly models: Map<string, FileModel>;
  readonly functionScopes: Map<AstNode, Scope>;
};

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ObjectMethod",
  "ClassMethod",
  "ClassPrivateMethod",
]);

function lookup(scope: Scope, name: string): Binding | null {
  let current: Scope | null = scope;
  while (current) {
    const binding = current.bindings.get(name);
    if (binding) return binding;
    current = current.parent;
  }
  return null;
}

function parameterName(param: AstNode): string | null {
  if (param.type === "Identifier") return stringAt(param, "name");
  if (param.type === "AssignmentPattern") {
    const left = nodeAt(param, "left");
    return left ? parameterName(left) : null;
  }
  if (param.type === "RestElement") {
    const argument = nodeAt(param, "argument");
    return argument ? parameterName(argument) : null;
  }
  return null;
}

function collectDeclarations(
  statements: readonly AstNode[],
  scope: Scope,
): void {
  for (const statement of statements) collectDeclaration(statement, scope);
}

function collectDeclaration(node: AstNode, scope: Scope): void {
  switch (node.type) {
    case "VariableDeclaration": {
      for (const declarator of nodesAt(node, "declarations")) {
        const id = nodeAt(declarator, "id");
        if (!id || id.type !== "Identifier") continue;
        const name = stringAt(id, "name");
        if (!name) continue;
        scope.bindings.set(name, {
          kind: "value",
          init: nodeAt(declarator, "init"),
          scope,
        });
      }
      return;
    }
    case "FunctionDeclaration": {
      const id = nodeAt(node, "id");
      const name = id ? stringAt(id, "name") : null;
      if (name) scope.bindings.set(name, { kind: "function", fn: node, scope });
      return;
    }
    case "ImportDeclaration": {
      if (stringAt(node, "importKind") === "type") return;
      const source = nodeAt(node, "source");
      const module = source ? stringAt(source, "value") : null;
      if (!module) return;
      for (const specifier of nodesAt(node, "specifiers")) {
        if (specifier.type !== "ImportSpecifier") continue;
        if (stringAt(specifier, "importKind") === "type") continue;
        const imported = nodeAt(specifier, "imported");
        const local = nodeAt(specifier, "local");
        const importedName = imported
          ? (stringAt(imported, "name") ?? stringAt(imported, "value"))
          : null;
        const localName = local ? stringAt(local, "name") : null;
        if (!importedName || !localName) continue;
        scope.bindings.set(localName, {
          kind: "import",
          module,
          imported: importedName,
          scope,
        });
      }
      return;
    }
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration": {
      const declaration = nodeAt(node, "declaration");
      if (declaration) {
        collectDeclaration(declaration, scope);
        return;
      }
      for (const specifier of nodesAt(node, "specifiers")) {
        const local = nodeAt(specifier, "local");
        const exported = nodeAt(specifier, "exported");
        const localName = local ? stringAt(local, "name") : null;
        const exportedName = exported
          ? (stringAt(exported, "name") ?? stringAt(exported, "value"))
          : null;
        if (!localName || !exportedName) continue;
        const binding = scope.bindings.get(localName);
        if (binding) scope.bindings.set(exportedName, binding);
      }
      return;
    }
    case "BlockStatement": {
      collectDeclarations(nodesAt(node, "body"), scope);
      return;
    }
    case "IfStatement": {
      const consequent = nodeAt(node, "consequent");
      const alternate = nodeAt(node, "alternate");
      if (consequent) collectDeclaration(consequent, scope);
      if (alternate) collectDeclaration(alternate, scope);
      return;
    }
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "WhileStatement":
    case "DoWhileStatement":
    case "LabeledStatement": {
      const body = nodeAt(node, "body");
      if (body) collectDeclaration(body, scope);
      return;
    }
    case "TryStatement": {
      const block = nodeAt(node, "block");
      if (block) collectDeclaration(block, scope);
      const handler = nodeAt(node, "handler");
      const handlerBody = handler ? nodeAt(handler, "body") : null;
      if (handlerBody) collectDeclaration(handlerBody, scope);
      const finalizer = nodeAt(node, "finalizer");
      if (finalizer) collectDeclaration(finalizer, scope);
      return;
    }
    case "SwitchStatement": {
      for (const switchCase of nodesAt(node, "cases")) {
        collectDeclarations(nodesAt(switchCase, "consequent"), scope);
      }
      return;
    }
    default:
      return;
  }
}

function createFunctionScope(fn: AstNode, parent: Scope): Scope {
  const scope: Scope = { parent, bindings: new Map() };
  const params = nodesAt(fn, "params");
  params.forEach((param, index) => {
    const name = parameterName(param);
    if (!name) return;
    scope.bindings.set(name, { kind: "parameter", index, owner: fn, scope });
  });
  const body = nodeAt(fn, "body");
  if (body?.type === "BlockStatement") {
    collectDeclarations(nodesAt(body, "body"), scope);
  }
  return scope;
}

function prepareScopes(
  node: AstNode,
  scope: Scope,
  functionScopes: Map<AstNode, Scope>,
): void {
  let current = scope;
  if (FUNCTION_TYPES.has(node.type)) {
    current = createFunctionScope(node, scope);
    functionScopes.set(node, current);
  }
  for (const child of childNodes(node)) {
    prepareScopes(child, current, functionScopes);
  }
}

function walk(
  node: AstNode,
  scope: Scope,
  functionScopes: Map<AstNode, Scope>,
  visit: (node: AstNode, scope: Scope) => void,
): void {
  visit(node, scope);
  const next = functionScopes.get(node) ?? scope;
  for (const child of childNodes(node)) {
    walk(child, next, functionScopes, visit);
  }
}

function collectReturns(fn: AstNode): AstNode[] {
  const found: AstNode[] = [];
  const body = nodeAt(fn, "body");
  if (!body) return found;
  const visit = (node: AstNode): void => {
    if (node.type === "ReturnStatement") {
      found.push(node);
      return;
    }
    if (FUNCTION_TYPES.has(node.type)) return;
    for (const child of childNodes(node)) visit(child);
  };
  for (const child of childNodes(body)) visit(child);
  return found;
}

function buildFileModel(
  file: string,
  absolute: string,
  source: string,
  registry: Registry,
): FileModel {
  const plugins = file.endsWith(".tsx")
    ? (["typescript", "jsx"] as const)
    : (["typescript"] as const);
  const tree = parse(source, {
    sourceType: "module",
    plugins: plugins as never,
  });
  const program = tree.program as unknown as AstNode;
  const root: Scope = { parent: null, bindings: new Map() };
  collectDeclarations(nodesAt(program, "body"), root);
  prepareScopes(program, root, registry.functionScopes);
  const callSites = new Map<AstNode, CallSite[]>();
  walk(program, root, registry.functionScopes, (node, scope) => {
    if (node.type !== "CallExpression") return;
    const callee = nodeAt(node, "callee");
    if (callee?.type !== "Identifier") return;
    const name = stringAt(callee, "name");
    if (!name) return;
    const binding = lookup(scope, name);
    if (binding?.kind !== "function") return;
    const sites = callSites.get(binding.fn) ?? [];
    sites.push({ args: nodesAt(node, "arguments"), scope });
    callSites.set(binding.fn, sites);
  });
  return { file, absolute, source, program, root, callSites };
}

function loadModel(registry: Registry, file: string): FileModel | null {
  const cached = registry.models.get(file);
  if (cached) return cached;
  const absolute = join(registry.root, file);
  if (!existsSync(absolute)) return null;
  let source: string;
  try {
    source = readFileSync(absolute, "utf8");
  } catch {
    return null;
  }
  let model: FileModel;
  try {
    model = buildFileModel(file, absolute, source, registry);
  } catch {
    return null;
  }
  registry.models.set(file, model);
  return model;
}

/* -------------------------------------------------------------------------- *
 * Path expression resolution
 * -------------------------------------------------------------------------- */

/** A resolved piece of a path: literal text, or a value the source left open. */
type Token =
  | { readonly kind: "text"; readonly value: string }
  | {
      readonly kind: "hole";
      readonly name: string;
      readonly prefixes: readonly string[];
    };

type Context = {
  readonly registry: Registry;
  readonly model: FileModel;
  readonly depth: number;
};

/** Functions that only wrap a path; the path is one of their arguments. */
const URL_BUILDERS = new Map<string, number>([
  ["apiUrl", 1],
  ["buildApiUrl", 1],
]);

/** Functions that pass a value through unchanged. */
const TRANSPARENT_FUNCTIONS = new Set(["String"]);

const MAX_DEPTH = 24;

function holeName(expression: AstNode): string {
  if (expression.type === "Identifier") {
    return stringAt(expression, "name") ?? "value";
  }
  if (expression.type === "MemberExpression") {
    const property = nodeAt(expression, "property");
    const object = nodeAt(expression, "object");
    const propertyName = property
      ? (stringAt(property, "name") ?? stringAt(property, "value"))
      : null;
    const objectName = object ? holeName(object) : null;
    if (propertyName && objectName) return `${objectName}.${propertyName}`;
    return propertyName ?? objectName ?? "value";
  }
  if (expression.type === "CallExpression") {
    const callee = nodeAt(expression, "callee");
    if (callee?.type === "Identifier") {
      const calleeName = stringAt(callee, "name") ?? "value";
      if (calleeName === "encodeURIComponent" || calleeName === "encodeURI") {
        const first = nodesAt(expression, "arguments")[0];
        return first ? holeName(first) : calleeName;
      }
      return calleeName;
    }
    if (callee?.type === "MemberExpression") {
      const property = nodeAt(callee, "property");
      return property ? (stringAt(property, "name") ?? "value") : "value";
    }
  }
  return "value";
}

/** A value the scanner could not read, kept as a hole the model must place. */
function opaque(node: AstNode, scope: Scope, context: Context): Token {
  return {
    kind: "hole",
    name: holeName(node),
    prefixes: prefixesOf(node, scope, context),
  };
}

/** The literal texts an expression's value could begin with. */
function prefixesOf(node: AstNode, scope: Scope, context: Context): string[] {
  switch (node.type) {
    case "StringLiteral": {
      const value = stringAt(node, "value");
      return value === null ? [] : [value.slice(0, 32)];
    }
    case "TemplateLiteral": {
      const first = nodesAt(node, "quasis")[0];
      const cooked = first ? templateText(first) : null;
      return cooked === null ? [] : [cooked.slice(0, 32)];
    }
    case "BinaryExpression": {
      const left = nodeAt(node, "left");
      return left ? prefixesOf(left, scope, context) : [];
    }
    case "ConditionalExpression": {
      const consequent = nodeAt(node, "consequent");
      const alternate = nodeAt(node, "alternate");
      const first = consequent ? prefixesOf(consequent, scope, context) : [];
      const second = alternate ? prefixesOf(alternate, scope, context) : [];
      return [...new Set([...first, ...second])];
    }
    case "Identifier": {
      const name = stringAt(node, "name");
      const binding = name ? lookup(scope, name) : null;
      if (binding?.kind === "value" && binding.init) {
        return prefixesOf(binding.init, binding.scope, context);
      }
      return [];
    }
    default:
      return [];
  }
}

/**
 * The function an import names, when it is one of the Web's own modules.
 *
 * Only relative imports inside the scanned sources are followed: a package
 * dependency is somebody else's code and is not this gate's business.
 */
function resolveImportedFunction(
  binding: Extract<Binding, { kind: "import" }>,
  context: Context,
): Extract<Binding, { kind: "function" }> | null {
  const module = binding.module;
  if (!module.startsWith("./") && !module.startsWith("../")) return null;
  const base = join(dirname(context.model.file), module);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (
      !context.registry.roots.some((root) => candidate.startsWith(`${root}/`))
    ) {
      continue;
    }
    const model = loadModel(context.registry, candidate);
    if (!model) continue;
    const target = model.root.bindings.get(binding.imported);
    if (target && target.kind === "function") return target;
  }
  return null;
}

function resolveParameter(
  binding: Extract<Binding, { kind: "parameter" }>,
  context: Context,
): Token[][] | null {
  // Only the calls in the file that defines the function are followed. A
  // parameter of another module's function is bound by the call that reaches
  // it, not by every call anywhere.
  const sites = context.model.callSites.get(binding.owner);
  if (!sites || sites.length === 0) return null;
  const alternatives: Token[][] = [];
  for (const site of sites) {
    const argument = site.args[binding.index];
    if (!argument) continue;
    const resolved = resolveTokens(argument, site.scope, {
      ...context,
      depth: context.depth + 1,
    });
    if (resolved) alternatives.push(...resolved);
  }
  return alternatives.length > 0 ? alternatives : null;
}

function resolveFunctionCall(
  binding: Extract<Binding, { kind: "function" }>,
  args: readonly AstNode[],
  callerScope: Scope,
  context: Context,
): Token[][] | null {
  const base = context.registry.functionScopes.get(binding.fn);
  if (!base) return null;
  const scope: Scope = { parent: base.parent, bindings: new Map() };
  for (const [name, entry] of base.bindings) {
    if (entry.kind === "parameter" || entry.kind === "external") {
      scope.bindings.set(name, entry);
      continue;
    }
    scope.bindings.set(name, { ...entry, scope });
  }
  const params = nodesAt(binding.fn, "params");
  params.forEach((param, index) => {
    const name = parameterName(param);
    if (!name) return;
    const argument = args[index];
    scope.bindings.set(name, {
      kind: "value",
      init: argument ?? null,
      scope: callerScope,
    });
  });
  const alternatives: Token[][] = [];
  for (const statement of collectReturns(binding.fn)) {
    const argument = nodeAt(statement, "argument");
    if (!argument) continue;
    const resolved = resolveTokens(argument, scope, {
      ...context,
      depth: context.depth + 1,
    });
    if (resolved) alternatives.push(...resolved);
  }
  return alternatives.length > 0 ? alternatives : null;
}

/**
 * Resolve a path expression into the tokens it is made of.
 *
 * Each result is one way the expression can evaluate. A conditional yields one
 * result per branch, so a caller that chooses between two paths is checked
 * against both.
 */
function resolveTokens(
  node: AstNode,
  scope: Scope,
  context: Context,
): Token[][] | null {
  if (context.depth > MAX_DEPTH) return null;
  switch (node.type) {
    case "StringLiteral": {
      const value = stringAt(node, "value");
      return value === null ? null : [[{ kind: "text", value }]];
    }
    case "TemplateLiteral": {
      const quasis = nodesAt(node, "quasis");
      const expressions = nodesAt(node, "expressions");
      // A template can hold a value the source leaves open, or a value the
      // source chooses between. Both are kept: the first becomes a hole the
      // model has to place, the second becomes one result per branch.
      let alternatives: Token[][] = [[]];
      for (let index = 0; index < quasis.length; index += 1) {
        const quasi = quasis[index]!;
        const cooked = templateText(quasi);
        if (cooked !== null) {
          const literal = { kind: "text", value: cooked } as const;
          alternatives = alternatives.map((tokens) => [...tokens, literal]);
        }
        const expression = expressions[index];
        if (!expression) continue;
        const resolved = resolveTokens(expression, scope, {
          ...context,
          depth: context.depth + 1,
        });
        if (resolved && resolved.length > 0) {
          const expanded: Token[][] = [];
          for (const base of alternatives) {
            for (const option of resolved) expanded.push([...base, ...option]);
          }
          alternatives = expanded;
          continue;
        }
        const hole = opaque(expression, scope, context);
        alternatives = alternatives.map((tokens) => [...tokens, hole]);
      }
      return alternatives;
    }
    case "BinaryExpression": {
      if (stringAt(node, "operator") !== "+") return null;
      const left = nodeAt(node, "left");
      const right = nodeAt(node, "right");
      if (!left || !right) return null;
      // A side the scanner cannot read is a value, not a failure: it becomes a
      // hole the model has to place.
      const leftAlternatives = resolveTokens(left, scope, context) ?? [
        [opaque(left, scope, context)],
      ];
      const rightAlternatives = resolveTokens(right, scope, context) ?? [
        [opaque(right, scope, context)],
      ];
      const combined: Token[][] = [];
      for (const first of leftAlternatives) {
        for (const second of rightAlternatives) {
          combined.push([...first, ...second]);
        }
      }
      return combined;
    }
    case "ConditionalExpression": {
      const consequent = nodeAt(node, "consequent");
      const alternate = nodeAt(node, "alternate");
      if (!consequent || !alternate) return null;
      const first = resolveTokens(consequent, scope, context);
      const second = resolveTokens(alternate, scope, context);
      if (!first || !second) return null;
      return [...first, ...second];
    }
    case "Identifier": {
      const name = stringAt(node, "name");
      if (!name) return null;
      const binding = lookup(scope, name);
      if (!binding) return null;
      if (binding.kind === "value") {
        if (!binding.init) return null;
        return resolveTokens(binding.init, binding.scope, {
          ...context,
          depth: context.depth + 1,
        });
      }
      if (binding.kind === "parameter") {
        return resolveParameter(binding, context);
      }
      return null;
    }
    case "CallExpression": {
      const callee = nodeAt(node, "callee");
      if (!callee) return null;
      const args = nodesAt(node, "arguments");
      if (callee.type === "Identifier") {
        const name = stringAt(callee, "name");
        if (!name) return null;
        // A URL builder is read for the path it carries, not for its body.
        const builder = URL_BUILDERS.get(name);
        if (builder !== undefined) {
          const argument = args[builder];
          return argument
            ? resolveTokens(argument, scope, {
                ...context,
                depth: context.depth + 1,
              })
            : null;
        }
        if (TRANSPARENT_FUNCTIONS.has(name)) {
          const argument = args[0];
          return argument
            ? resolveTokens(argument, scope, {
                ...context,
                depth: context.depth + 1,
              })
            : null;
        }
        const binding = lookup(scope, name);
        if (binding?.kind === "function") {
          return resolveFunctionCall(binding, args, scope, context);
        }
        if (binding?.kind === "import") {
          // The boundary helpers are read at their call sites; following their
          // bodies would only restate the same operation from the inside.
          if (BOUNDARY_HELPERS.has(name)) return null;
          const imported = resolveImportedFunction(binding, context);
          if (!imported) return null;
          return resolveFunctionCall(imported, args, scope, context);
        }
        return null;
      }
      if (callee.type === "MemberExpression") {
        const property = nodeAt(callee, "property");
        const propertyName = property ? stringAt(property, "name") : null;
        if (propertyName === "toString") {
          const object = nodeAt(callee, "object");
          return object
            ? resolveTokens(object, scope, {
                ...context,
                depth: context.depth + 1,
              })
            : null;
        }
        return null;
      }
      return null;
    }
    case "NewExpression": {
      const callee = nodeAt(node, "callee");
      if (callee?.type !== "Identifier" || stringAt(callee, "name") !== "URL") {
        return null;
      }
      const argument = nodesAt(node, "arguments")[0];
      return argument
        ? resolveTokens(argument, scope, {
            ...context,
            depth: context.depth + 1,
          })
        : null;
    }
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
    case "TSInstantiationExpression":
    case "ParenthesizedExpression": {
      const expression = nodeAt(node, "expression");
      return expression
        ? resolveTokens(expression, scope, {
            ...context,
            depth: context.depth + 1,
          })
        : null;
    }
    case "AwaitExpression": {
      const argument = nodeAt(node, "argument");
      return argument
        ? resolveTokens(argument, scope, {
            ...context,
            depth: context.depth + 1,
          })
        : null;
    }
    default:
      return null;
  }
}

/* -------------------------------------------------------------------------- *
 * From tokens to a modelled path
 * -------------------------------------------------------------------------- */

/**
 * What a path expression turned out to be.
 *
 * `not-api` is a path for something else — the Web's own browser routes, an
 * unrelated service — and is not the gate's business. `unreadable` is an API
 * path the scanner could not place, which is a problem to fix.
 */
type PathOutcome =
  | { readonly kind: "path"; readonly path: UpstreamPath }
  | { readonly kind: "not-api" }
  | { readonly kind: "unreadable" };

/** The literal text a path starts with, holes left out. */
function leadingText(tokens: readonly Token[]): string {
  let text = "";
  for (const token of tokens) {
    if (token.kind !== "text") continue;
    text += token.value;
    if (text.includes("/")) break;
  }
  return text;
}

/**
 * Turn tokens into the path model.
 *
 * The query delimiter is read from the text, never guessed from the tail: a
 * hole that sits where neither a slash nor a query delimiter can explain it is
 * a hole the scanner refuses to place, and the path is reported as unreadable
 * rather than modelled as something plausible.
 */
function modelFromTokens(tokens: readonly Token[]): PathOutcome {
  const pathTokens: Token[] = [];
  const queryTokens: Token[] = [];
  let inQuery = false;
  let text = "";
  let unreadable = false;
  for (const token of tokens) {
    if (token.kind === "text") {
      if (inQuery) {
        queryTokens.push(token);
        continue;
      }
      const question = token.value.indexOf("?");
      if (question === -1) {
        pathTokens.push(token);
        text += token.value;
        continue;
      }
      pathTokens.push({ kind: "text", value: token.value.slice(0, question) });
      text += token.value.slice(0, question);
      inQuery = true;
      const rest = token.value.slice(question + 1);
      if (rest.length > 0) queryTokens.push({ kind: "text", value: rest });
      continue;
    }
    if (inQuery) {
      queryTokens.push(token);
      continue;
    }
    const last = text.slice(-1);
    if (last === "/" || last === "") {
      pathTokens.push(token);
      continue;
    }
    // A value that is not a whole segment: it can only be a query suffix if
    // the source says its value starts with the delimiter.
    if (token.prefixes.some((prefix) => prefix.startsWith("?"))) {
      inQuery = true;
      queryTokens.push(token);
      continue;
    }
    unreadable = true;
    break;
  }

  const leading = leadingText(pathTokens).replace(/^\/+/, "");
  const isApi = leading === "api/v1" || leading.startsWith("api/v1/");
  if (!isApi) return { kind: "not-api" };
  if (unreadable) return { kind: "unreadable" };

  const segments = segmentsFromTokens(pathTokens);
  if (segments === null) return { kind: "unreadable" };
  return {
    kind: "path",
    path: { segments, query: queryFromTokens(queryTokens) },
  };
}

function segmentsFromTokens(tokens: readonly Token[]): PathSegment[] | null {
  const segments: PathSegment[] = [];
  let text = "";
  let hole: string | null = null;
  const finish = (): boolean => {
    if (hole !== null && text.length > 0) return false;
    if (hole !== null) {
      segments.push({ kind: "dynamic", name: hole });
    } else if (text.length > 0) {
      segments.push({ kind: "literal", value: text });
    }
    text = "";
    hole = null;
    return true;
  };
  for (const token of tokens) {
    if (token.kind === "text") {
      const parts = token.value.split("/");
      for (let index = 0; index < parts.length; index += 1) {
        text += parts[index]!;
        if (index < parts.length - 1 && !finish()) return null;
      }
      continue;
    }
    if (hole !== null || text.length > 0) return null;
    hole = token.name;
  }
  if (!finish()) return null;
  if (segments.length === 0) return null;
  if (segments[0]!.kind !== "literal" || segments[0]!.value !== "api") {
    return null;
  }
  if (segments[1]?.kind !== "literal" || segments[1]!.value !== "v1") {
    return null;
  }
  return segments;
}

function queryFromTokens(tokens: readonly Token[]): QueryModel {
  if (tokens.length === 0) return { kind: "none" };
  let shape = "";
  let holes = 0;
  for (const token of tokens) {
    if (token.kind === "text") {
      shape += token.value;
      continue;
    }
    shape += `\u0000${holes}\u0000`;
    holes += 1;
  }
  const keys: string[] = [];
  for (const pair of shape.split("&")) {
    if (pair.length === 0) continue;
    const separator = pair.indexOf("=");
    const key = separator === -1 ? pair : pair.slice(0, separator);
    if (/\u0000\d+\u0000/.test(key)) return { kind: "dynamic" };
    keys.push(key);
  }
  if (keys.length === 0) return { kind: "dynamic" };
  return { kind: "keys", keys };
}

/* -------------------------------------------------------------------------- *
 * Boundary calls
 * -------------------------------------------------------------------------- */

type MethodRule =
  | { readonly kind: "argument"; readonly index: number }
  | { readonly kind: "fixed"; readonly method: string }
  | {
      readonly kind: "init";
      readonly index: number;
      readonly fallback: string | null;
    };

type Boundary = {
  readonly callee: string;
  readonly pathIndex: number;
  readonly method: MethodRule;
  /**
   * Whether an unreadable path here is a problem.
   *
   * The named forwarders exist to hand a path to the API, so a path they
   * cannot show is a gap in the contract. A generic name like `request` is
   * used for other things too, and the coverage check is what keeps it
   * honest.
   */
  readonly reports: boolean;
};

/**
 * The calls that carry a path and a method across the Web/API boundary.
 *
 * These are call *shapes* — which argument holds the path, and where the
 * method comes from — not a list of routes. The routes live in the API's table.
 */
const IDENTIFIER_BOUNDARIES: readonly Boundary[] = [
  {
    callee: "forwardAuthoringRequest",
    pathIndex: 1,
    method: { kind: "argument", index: 2 },
    reports: true,
  },
  {
    callee: "forwardViewerRead",
    pathIndex: 1,
    method: { kind: "fixed", method: "GET" },
    reports: true,
  },
  {
    callee: "forwardNotification",
    pathIndex: 1,
    method: { kind: "argument", index: 2 },
    reports: true,
  },
  {
    callee: "callAuthApi",
    pathIndex: 1,
    method: { kind: "fixed", method: "POST" },
    reports: true,
  },
  {
    callee: "callApi",
    pathIndex: 2,
    method: { kind: "argument", index: 3 },
    reports: true,
  },
  {
    callee: "request",
    pathIndex: 0,
    method: { kind: "init", index: 1, fallback: "GET" },
    reports: false,
  },
];

/** The helpers whose own call sites already carry the path and the method. */
const BOUNDARY_HELPERS = new Set(
  IDENTIFIER_BOUNDARIES.map((boundary) => boundary.callee),
);

/** The transport methods that put a path and a method on the wire. */
const SINK_MEMBERS = new Set([
  "request",
  "readCollection",
  "openCollection",
  "openStream",
]);

function methodOfInit(argument: AstNode | null, scope: Scope): string | null {
  if (!argument) return null;
  let object: AstNode | null =
    argument.type === "ObjectExpression" ? argument : null;
  if (!object && argument.type === "Identifier") {
    const name = stringAt(argument, "name");
    const binding = name ? lookup(scope, name) : null;
    if (binding?.kind === "value" && binding.init) {
      object = binding.init.type === "ObjectExpression" ? binding.init : null;
    }
  }
  if (!object) return null;
  for (const property of nodesAt(object, "properties")) {
    if (property.type !== "ObjectProperty") continue;
    const key = nodeAt(property, "key");
    const name = key ? (stringAt(key, "name") ?? stringAt(key, "value")) : null;
    if (name !== "method") continue;
    const value = nodeAt(property, "value");
    if (!value || value.type !== "StringLiteral") return null;
    return stringAt(value, "value");
  }
  return null;
}

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * The verbs a helper was given.
 *
 * A handler that answers with one of the verbs it was handed — `methodOf(request,
 * ["POST", "DELETE"])` — forwards one of them, so the operation is recorded
 * once per verb rather than left unreadable.
 */
function allowedVerbs(call: AstNode): string[] | null {
  const verbs: string[] = [];
  for (const argument of nodesAt(call, "arguments")) {
    if (argument.type !== "ArrayExpression") continue;
    const found: string[] = [];
    for (const element of nodesAt(argument, "elements")) {
      if (element.type !== "StringLiteral") {
        found.length = 0;
        break;
      }
      const value = stringAt(element, "value");
      if (value === null || !HTTP_METHODS.has(value)) {
        found.length = 0;
        break;
      }
      found.push(value);
    }
    if (found.length > 0) verbs.push(...found);
  }
  return verbs.length > 0 ? [...new Set(verbs)] : null;
}

/** The methods a method expression can stand for. */
function methodAlternatives(
  expression: AstNode,
  scope: Scope,
  context: Context,
): string[] | null {
  if (expression.type === "StringLiteral") {
    const value = stringAt(expression, "value");
    return value === null ? null : [value];
  }
  if (expression.type === "ConditionalExpression") {
    const consequent = nodeAt(expression, "consequent");
    const alternate = nodeAt(expression, "alternate");
    const first = consequent
      ? methodAlternatives(consequent, scope, context)
      : null;
    const second = alternate
      ? methodAlternatives(alternate, scope, context)
      : null;
    const found = [...(first ?? []), ...(second ?? [])];
    return found.length > 0 ? [...new Set(found)] : null;
  }
  if (expression.type === "Identifier") {
    const name = stringAt(expression, "name");
    if (!name) return null;
    const binding = lookup(scope, name);
    if (!binding) return null;
    if (binding.kind === "value") {
      if (!binding.init) return null;
      return methodAlternatives(binding.init, binding.scope, context);
    }
    if (binding.kind === "parameter") {
      const sites = context.model.callSites.get(binding.owner);
      if (!sites) return null;
      const found: string[] = [];
      for (const site of sites) {
        const argument = site.args[binding.index];
        if (!argument) continue;
        const resolved = methodAlternatives(argument, site.scope, {
          ...context,
          depth: context.depth + 1,
        });
        if (resolved) found.push(...resolved);
      }
      return found.length > 0 ? [...new Set(found)] : null;
    }
    return null;
  }
  if (expression.type === "CallExpression") {
    const verbs = allowedVerbs(expression);
    if (verbs) return verbs;
    // A helper that answers with one of the verbs, chosen by the request.
    const callee = nodeAt(expression, "callee");
    if (callee?.type !== "Identifier") return null;
    const name = stringAt(callee, "name");
    const binding = name ? lookup(scope, name) : null;
    if (binding?.kind !== "function") return null;
    const body = context.registry.functionScopes.get(binding.fn);
    if (!body) return null;
    const found: string[] = [];
    for (const statement of collectReturns(binding.fn)) {
      const argument = nodeAt(statement, "argument");
      if (!argument) continue;
      const resolved = methodAlternatives(argument, body, {
        ...context,
        depth: context.depth + 1,
      });
      if (resolved) found.push(...resolved);
    }
    return found.length > 0 ? [...new Set(found)] : null;
  }
  return null;
}

function resolveMethod(
  rule: MethodRule,
  args: readonly AstNode[],
  scope: Scope,
  context: Context,
): string[] | null {
  if (rule.kind === "fixed") return [rule.method];
  if (rule.kind === "argument") {
    const argument = args[rule.index];
    if (!argument) return null;
    return methodAlternatives(argument, scope, context);
  }
  const found = methodOfInit(args[rule.index] ?? null, scope);
  if (found) return [found];
  return rule.fallback ? [rule.fallback] : null;
}

/* -------------------------------------------------------------------------- *
 * Scanning
 * -------------------------------------------------------------------------- */

const EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  "build",
  "dist",
  "coverage",
  ".react-router",
]);

function isScannableFile(file: string): boolean {
  if (!/\.tsx?$/.test(file)) return false;
  if (/\.(?:test|spec)\.tsx?$/.test(file)) return false;
  if (/(?:^|\/)(?:test|tests|__tests__|fixtures)\//.test(file)) return false;
  return true;
}

function listSourceFiles(
  root: string,
  directory: string,
  files: string[],
): void {
  const absolute = join(root, directory);
  if (!existsSync(absolute)) return;
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
      listSourceFiles(root, path, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!isScannableFile(path)) continue;
    files.push(path);
  }
}

/** Every Web source file the scanner reads. */
export function upstreamSourceFiles(
  root: string,
  roots: readonly string[] = UPSTREAM_SOURCE_ROOTS,
): string[] {
  const files: string[] = [];
  for (const directory of roots) listSourceFiles(root, directory, files);
  return [...new Set(files)].sort();
}

/** One boundary call, before its path is resolved. */
type BoundaryCall = {
  readonly file: string;
  readonly line: number;
  readonly callee: string;
  readonly pathArgument: AstNode | null;
  readonly args: readonly AstNode[];
  readonly scope: Scope;
  readonly context: Context;
  readonly boundary: Boundary | null;
};

/**
 * Whether an expression is the enclosing function's own parameter.
 *
 * Such a call is a re-dispatch: the operation was already decided where the
 * function was called, and the wrapper only carries it onward. Reading it
 * again here would attribute the path to the wrapper instead of to the code
 * that chose it.
 */
function isParameterReference(expression: AstNode, scope: Scope): boolean {
  if (expression.type !== "Identifier") return false;
  const name = stringAt(expression, "name");
  if (!name) return false;
  return lookup(scope, name)?.kind === "parameter";
}

function boundaryCalls(model: FileModel, registry: Registry): BoundaryCall[] {
  const calls: BoundaryCall[] = [];
  const context: Context = { registry, model, depth: 0 };
  walk(model.program, model.root, registry.functionScopes, (node, scope) => {
    if (node.type !== "CallExpression") return;
    const callee = nodeAt(node, "callee");
    if (!callee) return;
    const args = nodesAt(node, "arguments");
    const line = lineOf(node);
    if (callee.type === "Identifier") {
      const name = stringAt(callee, "name");
      if (!name) return;
      const boundary =
        IDENTIFIER_BOUNDARIES.find((item) => item.callee === name) ?? null;
      if (!boundary) return;
      const pathArgument = args[boundary.pathIndex] ?? null;
      if (pathArgument && isParameterReference(pathArgument, scope)) return;
      calls.push({
        file: model.file,
        line,
        callee: name,
        pathArgument,
        args,
        scope,
        context,
        boundary,
      });
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const property = nodeAt(callee, "property");
    const name = property ? stringAt(property, "name") : null;
    if (!name || !SINK_MEMBERS.has(name)) return;
    calls.push({
      file: model.file,
      line,
      callee: name,
      pathArgument: args[0] ?? null,
      args,
      scope,
      context,
      boundary: null,
    });
  });
  return calls;
}

/**
 * Scan the Web sources for the API paths they call.
 *
 * Every path and method the scanner can read is returned; a path expression it
 * cannot read is returned as a problem instead of being dropped.
 */
export function scanUpstream(
  root: string,
  roots: readonly string[] = UPSTREAM_SOURCE_ROOTS,
): UpstreamScan {
  const registry: Registry = {
    root,
    roots,
    models: new Map(),
    functionScopes: new Map(),
  };
  const calls: UpstreamCall[] = [];
  const problems: ScanProblem[] = [];
  for (const file of upstreamSourceFiles(root, roots)) {
    const model = loadModel(registry, file);
    if (!model) {
      problems.push({
        file,
        line: 0,
        message: "the file could not be parsed",
      });
      continue;
    }
    for (const call of boundaryCalls(model, registry)) {
      if (!call.pathArgument) continue;
      const resolved = resolveTokens(
        call.pathArgument,
        call.scope,
        call.context,
      );
      if (!resolved) {
        if (call.boundary?.reports) {
          problems.push({
            file: call.file,
            line: call.line,
            message: "the path of this call could not be read",
          });
        }
        continue;
      }
      const paths: UpstreamPath[] = [];
      let unreadable = false;
      for (const tokens of resolved) {
        const outcome = modelFromTokens(tokens);
        if (outcome.kind === "not-api") continue;
        if (outcome.kind === "unreadable") {
          unreadable = true;
          continue;
        }
        paths.push(outcome.path);
      }
      if (unreadable) {
        problems.push({
          file: call.file,
          line: call.line,
          message: "the path of this call could not be read",
        });
        continue;
      }
      if (paths.length === 0) continue;
      const methods = call.boundary
        ? resolveMethod(
            call.boundary.method,
            call.args,
            call.scope,
            call.context,
          )
        : (() => {
            const found = methodOfInit(call.args[1] ?? null, call.scope);
            return found ? [found] : null;
          })();
      if (!methods) {
        if (call.boundary?.reports) {
          problems.push({
            file: call.file,
            line: call.line,
            message: `the method of this ${call.callee} call could not be read`,
          });
        }
        continue;
      }
      for (const path of paths) {
        for (const method of methods) {
          calls.push({
            file: call.file,
            line: call.line,
            callee: call.callee,
            method,
            path,
          });
        }
      }
    }
  }
  return { calls, problems };
}

/** One contract problem: the Web calls something the API does not serve. */
export type ContractViolation = {
  readonly file: string;
  readonly line: number;
  readonly message: string;
};

/**
 * The gate: every upstream call the Web makes must be a route the API serves,
 * with a method that route accepts.
 *
 * The paths the Web names without calling them are checked too. A comparison
 * in a policy module is a claim about the API, and a claim that is never
 * checked is a claim that rots: when the route is renamed, the Web stops
 * recognising the path and nothing says so.
 */
export function contractViolations(
  root: string,
  roots: readonly string[] = UPSTREAM_SOURCE_ROOTS,
): ContractViolation[] {
  const violations: ContractViolation[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();
  for (const call of scanUpstream(root, roots).calls) {
    const match = matchRestRoute(call.path, call.method);
    if (match.kind === "matched") continue;
    const key = `${call.file}:${call.line}:${call.method}:${pathText(call.path)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reported.add(pathText(call.path));
    const message =
      match.kind === "method_not_allowed"
        ? `${call.method} ${pathText(call.path)} is not a method of ${match.id} (the API allows ${match.allow.join(", ")})`
        : `${call.method} ${pathText(call.path)} is not a route the API serves`;
    violations.push({ file: call.file, line: call.line, message });
  }
  for (const named of namedUpstreamPaths(root, roots)) {
    const shapes = matchRestRouteShapes(named.path);
    if (shapes.length > 0) continue;
    const text = pathText(named.path);
    if (reported.has(text)) continue;
    const key = `${named.file}:${named.line}:${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    violations.push({
      file: named.file,
      line: named.line,
      message: `${text} is named here, but the API does not serve it`,
    });
  }
  return violations;
}

/**
 * The string literals of an exported constant array, read from the source.
 *
 * The Web's own lists — the auth actions it accepts, the locales it reads in
 * — are read here rather than imported, so a test can compare them with the
 * API's table without pulling a browser module into a Node program.
 */
export function exportedStringArray(
  root: string,
  file: string,
  name: string,
): string[] | null {
  const absolute = join(root, file);
  if (!existsSync(absolute)) return null;
  let source: string;
  try {
    source = readFileSync(absolute, "utf8");
  } catch {
    return null;
  }
  let program: AstNode;
  try {
    const plugins = file.endsWith(".tsx")
      ? (["typescript", "jsx"] as const)
      : (["typescript"] as const);
    const tree = parse(source, {
      sourceType: "module",
      plugins: plugins as never,
    });
    program = tree.program as unknown as AstNode;
  } catch {
    return null;
  }
  for (const statement of nodesAt(program, "body")) {
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declaration = nodeAt(statement, "declaration");
    if (!declaration || declaration.type !== "VariableDeclaration") continue;
    for (const declarator of nodesAt(declaration, "declarations")) {
      const id = nodeAt(declarator, "id");
      if (!id || stringAt(id, "name") !== name) continue;
      const init = unwrapExpression(nodeAt(declarator, "init"));
      if (!init || init.type !== "ArrayExpression") return null;
      const values: string[] = [];
      for (const element of nodesAt(init, "elements")) {
        if (element.type !== "StringLiteral") return null;
        const value = stringAt(element, "value");
        if (value === null) return null;
        values.push(value);
      }
      return values;
    }
  }
  return null;
}

/**
 * The literal values passed to a call, across every call site in a file.
 *
 * Used for the controlled collections the sitemap may read: the scanner
 * follows the call into the function that makes the request, so the set is
 * the one the source actually uses.
 */
export function collectCallArguments(
  root: string,
  file: string,
  callee: string,
  argumentIndex: number,
): { value: string; line: number }[] {
  const registry: Registry = {
    root,
    roots: [file.replace(/\/[^/]+$/, "")],
    models: new Map(),
    functionScopes: new Map(),
  };
  const model = loadModel(registry, file);
  if (!model) return [];
  const context: Context = { registry, model, depth: 0 };
  const found: { value: string; line: number }[] = [];
  walk(model.program, model.root, registry.functionScopes, (node, scope) => {
    if (node.type !== "CallExpression") return;
    const identifier = nodeAt(node, "callee");
    if (identifier?.type !== "Identifier") return;
    if (stringAt(identifier, "name") !== callee) return;
    const argument = nodesAt(node, "arguments")[argumentIndex];
    if (!argument) return;
    const resolved = resolveTokens(argument, scope, context);
    if (!resolved) return;
    for (const tokens of resolved) {
      if (tokens.length !== 1 || tokens[0]!.kind !== "text") continue;
      found.push({
        value: tokens[0]!.kind === "text" ? tokens[0]!.value : "",
        line: lineOf(node),
      });
    }
  });
  return found;
}
