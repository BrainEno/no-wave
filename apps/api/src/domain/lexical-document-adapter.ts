import { ArticleInputError } from "./errors.ts";
import { isRecord, validateArticleBlocks, validateArticleContentBlocksVersion } from "./article.ts";

/** A Lexical node as it arrives: untyped JSON that this adapter must prove. */
type LexNode = Record<string, unknown>;
/** An inline run in application form. */
export type InlineRun = { text: string; marks?: string[]; href?: string };
/** Any block this adapter emits: the id is assigned later, in `assignBlockIds`. */
type ParsedBlock = ParsedTextBlock | ParsedListBlock | ParsedCodeBlock | ParsedImageBlock;

const TEXT_FORMATS = Object.freeze([
  { mark: "bold", flag: 1 },
  { mark: "italic", flag: 2 },
  { mark: "strikethrough", flag: 4 },
  { mark: "underline", flag: 8 },
  { mark: "code", flag: 16 },
]);
const TEXT_FORMAT_MASK = TEXT_FORMATS.reduce((mask, item) => mask | item.flag, 0);
const MAX_LEXICAL_JSON_CHARACTERS = 1_000_000;
// Lexical >= 0.52 emits `textFormat`/`textStyle` on element nodes whenever a
// block inherits a text format (e.g. bold applied to a whole block). The
// article contract stores marks per inline run, and the format is already
// carried by the child text nodes, so the keys are accepted and ignored.
const ELEMENT_KEYS = new Set(["children", "direction", "format", "indent", "textFormat", "textStyle", "type", "version"]);
const TEXT_KEYS = new Set(["detail", "format", "mode", "style", "text", "type", "version"]);

/**
 * The `rel` Lexical stamps on every link its own link command creates.
 *
 * It is a library default, not author intent: the article contract stores the
 * address and the marks, and the reading page gives every author link a
 * stricter `rel` of its own. This one value is therefore accepted and dropped
 * rather than stored — refusing it refused every link the product's own editor
 * writes. Every other `rel`, and every `target` or `title`, still fails
 * closed: those would change what the reader sees.
 */
const DEFAULT_LINK_REL = "noreferrer";

/**
 * A block, as this adapter builds it for the writer.
 *
 * These were `Record<string, any>` — the loosest possible description of a
 * structure that has exactly two shapes. `inlines`/`itemInlines` stay `unknown[]`
 * because the runs are validated by the article contract downstream; naming them
 * here would duplicate that validation in the wrong layer.
 */
type ParsedTextBlock = { id: string; type: string; text: string; level?: number; inlines?: unknown[] };
type ParsedListBlock = { id: string; type: "list"; ordered: boolean; items: string[]; itemInlines?: unknown[] };
type ParsedCodeBlock = { id: string; type: "code"; language: string; code: string };
type ParsedImageBlock = { id: string; type: "image"; src: string; alt: string; caption?: string };

function fail(path: string, message: string): never {
  throw new ArticleInputError("Lexical adapter: " + path + " " + message);
}
function expectRecord(value: unknown, path: string): LexNode {
  if (!isRecord(value)) fail(path, "must be an object.");
  return value;
}
function onlyKeys(value: LexNode, allowed: ReadonlySet<string>, path: string): void {
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown) fail(path, 'contains unsupported field "' + unknown + '".');
}
function validateElementEnvelope(node: LexNode, path: string): unknown[] {
  if (node.version !== 1) fail(path, "must use Lexical node version 1.");
  if (node.direction !== undefined && node.direction !== null && node.direction !== "ltr") {
    fail(path, "uses text direction metadata that the article contract cannot preserve.");
  }
  if (node.format !== undefined && node.format !== "" && node.format !== 0) {
    fail(path, "uses block alignment metadata that the article contract cannot preserve.");
  }
  if (node.indent !== undefined && node.indent !== 0) {
    fail(path, "uses indentation metadata that the article contract cannot preserve.");
  }
  if (!Array.isArray(node.children)) fail(path + ".children", "must be an array.");
  return node.children;
}
function textMarks(format: unknown, path: string): string[] {
  const numericFormat = format === undefined ? 0 : format;
  if (typeof numericFormat !== "number" || !Number.isInteger(numericFormat) || numericFormat < 0 ||
      (numericFormat & ~TEXT_FORMAT_MASK) !== 0) {
    fail(path + ".format", "contains unsupported Lexical text formatting flags.");
  }
  return TEXT_FORMATS.filter((item) => (numericFormat & item.flag) !== 0).map((item) => item.mark);
}
function parseTextNode(node: LexNode, path: string, href: string | undefined, { code = false }: { code?: boolean } = {}): InlineRun {
  expectRecord(node, path);
  const allowedKeys = node.type === "code-highlight"
    ? new Set([...TEXT_KEYS, "highlightType"])
    : TEXT_KEYS;
  onlyKeys(node, allowedKeys, path);
  if (node.type !== "text" && !(code && node.type === "code-highlight")) {
    fail(path, 'contains unsupported inline node type "' + String(node.type) + '".');
  }
  if (node.version !== 1) fail(path, "must use Lexical node version 1.");
  const text = node.text;
  if (typeof text !== "string") fail(path + ".text", "must be a string.");
  if (node.detail !== undefined && node.detail !== 0) fail(path + ".detail", "uses unsupported text detail flags.");
  if (node.mode !== undefined && node.mode !== "normal") fail(path + ".mode", "uses unsupported text mode.");
  if (node.style !== undefined && node.style !== "") fail(path + ".style", "uses inline CSS that the article contract cannot preserve.");
  const marks = textMarks(node.format, path);
  if (code && marks.length) fail(path + ".format", "uses inline formatting inside a code block.");
  return {
    text,
    ...(marks.length ? { marks } : {}),
    ...(href !== undefined ? { href } : {}),
  };
}
function mergeInlineRuns(runs: InlineRun[]): InlineRun[] {
  const merged: InlineRun[] = [];
  for (const run of runs) {
    const previous = merged[merged.length - 1];
    const previousMarks = previous && previous.marks ? previous.marks : [];
    const currentMarks = run.marks || [];
    if (previous && previous.href === run.href &&
        JSON.stringify(previousMarks) === JSON.stringify(currentMarks)) {
      previous.text += run.text;
    } else {
      merged.push({ ...run, ...(run.marks ? { marks: [...run.marks] } : {}) });
    }
  }
  return merged;
}
function parseInlineNodes(nodes: unknown, path: string, { code = false }: { code?: boolean } = {}): InlineRun[] {
  if (!Array.isArray(nodes)) fail(path, "must be an array.");
  const runs: InlineRun[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const nodePath = path + "[" + index + "]";
    const node = expectRecord(nodes[index], nodePath);
    if (code && node.type !== "text" && node.type !== "code-highlight") {
      fail(nodePath, "contains a node unsupported by the plain-code contract.");
    }
    if (node.type === "text" || (code && node.type === "code-highlight")) {
      runs.push(parseTextNode(node, nodePath, undefined, { code }));
      continue;
    }
    if (node.type === "link" || node.type === "autolink") {
      const linkKeys = new Set([...ELEMENT_KEYS, "url", "rel", "target", "title"]);
      onlyKeys(node, linkKeys, nodePath);
      const children = validateElementEnvelope(node, nodePath);
      const url = node.url;
      if (typeof url !== "string" || url.length === 0) fail(nodePath + ".url", "must be a non-empty URL.");
      for (const key of ["rel", "target", "title"]) {
        const value = node[key];
        if (value === undefined || value === null || value === "") continue;
        if (key === "rel" && value === DEFAULT_LINK_REL) continue;
        fail(nodePath + "." + key, "uses link metadata that the article contract cannot preserve.");
      }
      if (children.length === 0) fail(nodePath + ".children", "must not be empty.");
      for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
        const childPath = nodePath + ".children[" + childIndex + "]";
        const child = expectRecord(children[childIndex], childPath);
        if (child.type !== "text") fail(childPath, "contains a nested or unsupported link child.");
        runs.push(parseTextNode(child, childPath, url));
      }
      continue;
    }
    fail(nodePath, 'contains unsupported inline node type "' + String(node.type) + '".');
  }
  return mergeInlineRuns(runs);
}
/**
 * Drop whitespace at the edges of a run list. Lexical keeps the spaces an
 * author typed, but the article contract requires trimmed block text — without
 * this a paragraph ending in a space would fail to save.
 */
function trimRuns(runs: InlineRun[]): InlineRun[] {
  const trimmed = runs.map((run) => ({ ...run }));
  while (trimmed.length > 0 && trimmed[0].text.trim().length === 0) trimmed.shift();
  while (trimmed.length > 0 && trimmed[trimmed.length - 1].text.trim().length === 0) trimmed.pop();
  if (trimmed.length === 0) return trimmed;
  // Applied in order: with a single run, the tail must be trimmed from the
  // already head-trimmed text.
  trimmed[0] = { ...trimmed[0], text: trimmed[0].text.trimStart() };
  trimmed[trimmed.length - 1] = { ...trimmed[trimmed.length - 1], text: trimmed[trimmed.length - 1].text.trimEnd() };
  return trimmed;
}
function hasInlineMarkup(runs: InlineRun[]): boolean {
  return runs.some((run) => run.href !== undefined || (run.marks && run.marks.length > 0));
}
function plainText(runs: InlineRun[]): string {
  return runs.map((run) => run.text).join("");
}
function parseBlock(input: unknown, index: number): ParsedBlock | null {
  const path = "root.children[" + index + "]";
  const node = expectRecord(input, path);
  if (typeof node.type !== "string") fail(path + ".type", "must be a string.");
  if (node.version !== 1) fail(path, "must use Lexical node version 1.");

  if (node.type === "paragraph" || node.type === "heading" || node.type === "quote") {
    const keys = new Set([...ELEMENT_KEYS, ...(node.type === "heading" ? ["tag"] : [])]);
    onlyKeys(node, keys, path);
    const children = validateElementEnvelope(node, path);
    const runs = trimRuns(parseInlineNodes(children, path + ".children"));
    const text = plainText(runs);
    // Lexical always keeps a trailing (possibly empty) paragraph, and authors
    // leave blank lines behind. Blank blocks carry no content, so they are
    // dropped instead of failing a save.
    if (!text.trim()) return null;
    const block: ParsedTextBlock = { id: "lexical-block-" + (index + 1), type: node.type, text };
    if (node.type === "heading") {
      if (typeof node.tag !== "string" || !/^h[2-4]$/.test(node.tag)) fail(path + ".tag", "must be h2, h3, or h4.");
      block.level = Number(node.tag.slice(1));
    }
    if (hasInlineMarkup(runs)) block.inlines = runs;
    return block;
  }

  if (node.type === "list") {
    onlyKeys(node, new Set([...ELEMENT_KEYS, "listType", "start", "tag"]), path);
    const children = validateElementEnvelope(node, path);
    const ordered = node.listType === "number" && node.tag === "ol";
    const unordered = node.listType === "bullet" && node.tag === "ul";
    if (!ordered && !unordered) fail(path, "must be an ordered or unordered list; checklists are not supported.");
    if (node.start !== undefined && node.start !== 1) fail(path + ".start", "must be 1 because custom list start values are not supported.");
    if (children.length > 100) fail(path + ".children", "must contain at most 100 list items.");
    const items: string[] = [];
    const itemInlines: unknown[][] = [];
    let anyMarkup = false;
    for (let itemIndex = 0; itemIndex < children.length; itemIndex += 1) {
      const itemPath = path + ".children[" + itemIndex + "]";
      const item = expectRecord(children[itemIndex], itemPath);
      if (item.type !== "listitem") fail(itemPath, "must be a listitem node; nested lists and other list children are unsupported.");
      onlyKeys(item, new Set([...ELEMENT_KEYS, "checked", "value"]), itemPath);
      const itemChildren = validateElementEnvelope(item, itemPath);
      if (item.checked !== undefined && item.checked !== null) fail(itemPath + ".checked", "represents checkbox state not supported by the article contract.");
      if (item.value !== undefined && (typeof item.value !== "number" || !Number.isInteger(item.value) || item.value < 1)) {
        fail(itemPath + ".value", "must be a positive integer.");
      }
      const runs = trimRuns(parseInlineNodes(itemChildren, itemPath + ".children"));
      const text = plainText(runs);
      if (!text.trim()) continue;
      items.push(text);
      itemInlines.push(runs);
      anyMarkup ||= hasInlineMarkup(runs);
    }
    if (items.length === 0) return null;
    const block: ParsedListBlock = { id: "lexical-block-" + (index + 1), type: "list", ordered, items };
    if (anyMarkup) block.itemInlines = itemInlines;
    return block;
  }

  if (node.type === "code") {
    onlyKeys(node, new Set([...ELEMENT_KEYS, "language", "theme"]), path);
    const children = validateElementEnvelope(node, path);
    if (node.theme !== undefined && node.theme !== null && node.theme !== "") {
      fail(path + ".theme", "uses a custom code theme that the article contract cannot preserve.");
    }
    const code = parseInlineNodes(children, path + ".children", { code: true }).map((run) => run.text).join("");
    if (!code.trim()) return null;
    const language = node.language === undefined || node.language === null || node.language === "" ? "text" : node.language;
    if (typeof language !== "string") fail(path + ".language", "must be a string or null.");
    return { id: "lexical-block-" + (index + 1), type: "code", language, code };
  }

  if (node.type === "image") {
    onlyKeys(node, new Set(["type", "version", "src", "alt", "caption"]), path);
    if (typeof node.src !== "string" || typeof node.alt !== "string") {
      fail(path, "requires string src and alt fields for an approved image node.");
    }
    if (node.caption !== undefined && typeof node.caption !== "string") {
      fail(path + ".caption", "must be a string when present.");
    }
    return {
      id: "lexical-block-" + (index + 1),
      type: "image",
      src: node.src,
      alt: node.alt,
      ...(typeof node.caption === "string" && node.caption.length > 0 ? { caption: node.caption } : {}),
    };
  }

  fail(path, 'contains unsupported block node type "' + String(node.type) + '".');
}
function textFormat(marks: string[] = []): number {
  return marks.reduce((format, mark) => {
    const descriptor = TEXT_FORMATS.find((item) => item.mark === mark);
    return format | (descriptor ? descriptor.flag : 0);
  }, 0);
}
function lexicalTextNode(run: { text: string; marks?: string[] }): LexNode {
  return {
    detail: 0,
    format: textFormat(run.marks || []),
    mode: "normal",
    style: "",
    text: run.text,
    type: "text",
    version: 1,
  };
}
function lexicalLinkNode(run: InlineRun): LexNode {
  return {
    children: [lexicalTextNode(run)],
    direction: null,
    format: "",
    indent: 0,
    rel: null,
    target: null,
    title: null,
    type: "link",
    url: run.href,
    version: 1,
  };
}
function lexicalInlineNodes(runs: InlineRun[]): LexNode[] {
  return runs.map((run) => run.href === undefined ? lexicalTextNode(run) : lexicalLinkNode(run));
}
function lexicalElement(type: string, children: unknown[], extra: Record<string, unknown> = {}): LexNode {
  return {
    children,
    direction: null,
    format: "",
    indent: 0,
    type,
    version: 1,
    ...extra,
  };
}
/**
 * A block that has been through `validateArticleBlocks`.
 *
 * The validator returns `Record<string, unknown>[]` because it accepts untrusted
 * JSON; by the time this adapter renders a block, every field below has been
 * checked. The single assertion in `toLexicalBlock` is that boundary.
 */
type ValidatedBlock =
  | { type: "paragraph"; text: string; inlines?: InlineRun[] }
  | { type: "heading"; text: string; level: number; inlines?: InlineRun[] }
  | { type: "quote"; text: string; attribution?: string; inlines?: InlineRun[] }
  | { type: "list"; ordered: boolean; items: string[]; itemInlines?: InlineRun[][] }
  | { type: "code"; language: string; code: string }
  | { type: "image"; src: string; alt: string; caption?: string };

function toLexicalBlock(block: LexNode, index: number): LexNode {
  const path = "contentBlocks[" + index + "]";
  const validated = block as ValidatedBlock;
  if (validated.type === "paragraph") {
    return lexicalElement("paragraph", lexicalInlineNodes(validated.inlines || [{ text: validated.text }]));
  }
  if (validated.type === "heading") {
    return lexicalElement("heading", lexicalInlineNodes(validated.inlines || [{ text: validated.text }]), { tag: "h" + validated.level });
  }
  if (validated.type === "quote") {
    if (validated.attribution !== undefined && validated.attribution !== "") {
      fail(path + ".attribution", "cannot be represented by the configured standard Lexical QuoteNode.");
    }
    return lexicalElement("quote", lexicalInlineNodes(validated.inlines || [{ text: validated.text }]));
  }
  if (validated.type === "list") {
    const items = validated.items.map((item, itemIndex) => lexicalElement(
      "listitem",
      lexicalInlineNodes(validated.itemInlines ? validated.itemInlines[itemIndex] ?? [{ text: item }] : [{ text: item }]),
      { checked: null, value: itemIndex + 1 },
    ));
    return lexicalElement("list", items, {
      listType: validated.ordered ? "number" : "bullet",
      start: 1,
      tag: validated.ordered ? "ol" : "ul",
    });
  }
  if (validated.type === "code") {
    const children = validated.code.length ? [lexicalTextNode({ text: validated.code })] : [];
    return lexicalElement("code", children, { language: validated.language, theme: "" });
  }
  if (validated.type === "image") {
    return {
      type: "image",
      version: 1,
      src: validated.src,
      alt: validated.alt,
      ...(validated.caption ? { caption: validated.caption } : {}),
    };
  }
  fail(path, 'block type "' + String((validated as { type: unknown }).type) + '" has no registered Lexical node adapter.');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = canonicalize(value[key]);
  return sorted;
}
function blockSignature(block: LexNode): string {
  const content: LexNode = { ...block };
  delete content.id;
  return JSON.stringify(canonicalize(content));
}
/**
 * Reconcile incoming `contentBlocks` IDs against stored `previousBlocks` so
 * direct REST/mobile updates preserve stable block IDs without weakening
 * downstream validation of malformed or duplicate new IDs.
 *
 * Pass 1 honors any incoming block ID that already exists in `previousBlocks`.
 * Pass 2 reuses an unclaimed stored block ID when an incoming block has an
 * identical content signature (even if the client generated a fresh UUID).
 * Pass 3 keeps the incoming ID for new/edited blocks, only deduplicating if it
 * collides with an ID claimed from `previousBlocks`.
 */
export function preserveStableBlockIds(blocks: unknown[], previousBlocks: unknown): unknown[] {
  if (!Array.isArray(previousBlocks) || previousBlocks.length === 0) return blocks;

  const previousIdSet = new Set<string>();
  const previousBySignature = new Map<string, string[]>();
  for (const previous of previousBlocks) {
    if (!isRecord(previous)) continue;
    const previousId = previous.id;
    if (typeof previousId !== "string" || previousId.trim().length === 0 || previousId.length > 100) continue;
    previousIdSet.add(previousId);
    const signature = blockSignature(previous);
    const matches = previousBySignature.get(signature) || [];
    matches.push(previousId);
    previousBySignature.set(signature, matches);
  }
  if (previousIdSet.size === 0) return blocks;

  const claimedFromPrevious = new Set<string>();
  const resolvedIds = new Map<number, string>();

  // Pass 1: honor explicit client-preserved IDs that match stored blocks.
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!isRecord(block)) continue;
    if (typeof block.id === "string" && previousIdSet.has(block.id) && !claimedFromPrevious.has(block.id)) {
      claimedFromPrevious.add(block.id);
      resolvedIds.set(index, block.id);
    }
  }

  // Pass 2: match unchanged blocks by exact content signature.
  for (let index = 0; index < blocks.length; index += 1) {
    if (resolvedIds.has(index)) continue;
    const block = blocks[index];
    if (!isRecord(block)) continue;
    const matches = previousBySignature.get(blockSignature(block));
    if (!matches) continue;
    while (matches.length > 0) {
      const candidate = matches.shift();
      if (candidate !== undefined && !claimedFromPrevious.has(candidate)) {
        claimedFromPrevious.add(candidate);
        resolvedIds.set(index, candidate);
        break;
      }
    }
  }

  // Pass 3: materialize result while avoiding collisions with claimed stored IDs.
  const allClaimed = new Set<string>(claimedFromPrevious);
  return blocks.map((block, index) => {
    if (!isRecord(block)) return block;
    const preservedId = resolvedIds.get(index);
    if (preservedId !== undefined) {
      return block.id === preservedId ? block : { ...block, id: preservedId };
    }
    if (typeof block.id === "string" && claimedFromPrevious.has(block.id)) {
      let suffix = 2;
      const base = block.id;
      let deduped = base.slice(0, 94) + "-" + suffix++;
      while (allClaimed.has(deduped)) {
        deduped = base.slice(0, 94) + "-" + suffix++;
      }
      allClaimed.add(deduped);
      return { ...block, id: deduped };
    }
    return block;
  });
}

function assignBlockIds(
  blocks: LexNode[],
  previousBlocks: unknown,
  idFactory: (index: number, block: LexNode) => string,
): LexNode[] {
  const previousBySignature = new Map<string, string[]>();
  for (const previous of Array.isArray(previousBlocks) ? previousBlocks : []) {
    if (!isRecord(previous)) continue;
    const previousId = previous.id;
    if (typeof previousId !== "string") continue;
    const signature = blockSignature(previous);
    const matches = previousBySignature.get(signature) || [];
    matches.push(previousId);
    previousBySignature.set(signature, matches);
  }
  const used = new Set<string>();
  return blocks.map((block, index) => {
    const matches = previousBySignature.get(blockSignature(block));
    let id: string | undefined;
    while (matches && matches.length && !id) {
      const candidate = matches.shift();
      if (candidate !== undefined && !used.has(candidate)) id = candidate;
    }
    if (!id) id = idFactory(index, block);
    if (typeof id !== "string" || id.trim().length === 0 || id.length > 100) {
      fail("root.children[" + index + "]", "idFactory must return a non-empty ID no longer than 100 characters.");
    }
    if (used.has(id)) {
      let suffix = 2;
      const base = id;
      while (used.has(id)) id = (base.slice(0, 94) + "-" + suffix++);
    }
    used.add(id);
    return { ...block, id };
  });
}

/**
 * Convert Lexical EditorState.toJSON() into application-owned article v1.
 * Unsupported/custom nodes fail closed; no HTML rendering or Lexical runtime
 * package is required by this adapter.
 */
export function lexicalEditorStateToArticleDocument(
  serializedState: unknown,
  {
    previousBlocks = [],
    idFactory = (index: number) => "lexical-block-" + (index + 1),
  }: { previousBlocks?: unknown; idFactory?: (index: number, block: LexNode) => string } = {},
) {
  let state: unknown = serializedState;
  if (typeof state === "string") {
    if (state.length > MAX_LEXICAL_JSON_CHARACTERS) fail("state", "exceeds the serialized size limit.");
    try {
      state = JSON.parse(state);
    } catch {
      fail("state", "is not valid JSON.");
    }
  } else {
    try {
      if (JSON.stringify(state).length > MAX_LEXICAL_JSON_CHARACTERS) fail("state", "exceeds the serialized size limit.");
    } catch (error) {
      if (error instanceof ArticleInputError) throw error;
      fail("state", "cannot be serialized as JSON.");
    }
  }

  const stateRecord = expectRecord(state, "state");
  onlyKeys(stateRecord, new Set(["root"]), "state");
  const root = expectRecord(stateRecord.root, "state.root");
  onlyKeys(root, new Set([...ELEMENT_KEYS]), "state.root");
  if (root.type !== "root") fail("state.root", "must be a Lexical root node.");
  const children = validateElementEnvelope(root, "state.root");
  if (children.length < 1 || children.length > 200) fail("state.root.children", "must contain 1 to 200 blocks.");
  const blocks = children.map((node, index) => parseBlock(node, index)).filter((block) => block !== null);
  if (blocks.length === 0) {
    fail("state.root.children", "must contain at least one block with text content.");
  }
  const contentBlocks = assignBlockIds(blocks, previousBlocks, idFactory);
  return {
    contentBlocksVersion: 1,
    contentBlocks: validateArticleBlocks(contentBlocks, 1),
  };
}

/**
 * Convert validated application blocks to serialized Lexical EditorState.
 * Image nodes and quote attributions are rejected until matching custom-node
 * and media-workflow contracts are implemented.
 */
export function articleDocumentToLexicalEditorState(
  contentBlocks: unknown,
  { contentBlocksVersion = 1 }: { contentBlocksVersion?: unknown } = {},
) {
  const version = validateArticleContentBlocksVersion(contentBlocksVersion);
  const validated = validateArticleBlocks(contentBlocks, version);
  return { root: lexicalElement("root", validated.map(toLexicalBlock)) };
}
