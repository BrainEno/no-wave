import type { LexicalEditorStateJson } from "./lexical-article-state.ts";

/**
 * What a newline means in each editor, decided in one place.
 *
 * Lexical has two ways of spelling a line break and the product has one way
 * of storing text, so the two editors have to say which one they mean:
 *
 * - A **comment** is paragraphs of text (ADR 0007). The API's rich-text
 *   contract accepts paragraph blocks and nothing else, so a comment cannot
 *   contain an inline line break at all: every newline is a paragraph break.
 * - An **article** stores a block's text, and a block's text may hold a
 *   newline. A soft line break inside a paragraph is therefore kept as a
 *   newline inside that paragraph's text — the shape the article contract can
 *   actually store, and the shape the reading page can actually draw.
 *
 * Both editors used to send a `linebreak` node, which the shared Lexical
 * adapter refuses: "contains unsupported inline node type \"linebreak\"". The
 * API answered a reader pressing Enter with HTTP 400, and the comment was
 * lost. The refusals are still the rule at the server boundary — the contract
 * is the contract — so the editors translate before they send.
 *
 * These are pure functions over the editor state's JSON, so a unit test can
 * hold them without a DOM and without a browser.
 */

type JsonObject = Record<string, unknown>;

const LINE_BREAK = "linebreak";
const TAB = "tab";
const NEWLINE = "\n";

function record(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
}

/**
 * A text node holding one character.
 *
 * The API's inline runs must not be empty, so a run is only ever created
 * with something in it.
 */
function plainTextNode(text: string): JsonObject {
  return { detail: 0, format: 0, mode: "normal", style: "", text, type: "text", version: 1 };
}

/**
 * The inline children of a block, split at every newline.
 *
 * A line break node and a newline inside a text node are both newlines: the
 * first is how a keystroke spells one, the second is how a paste, a drop or
 * an input method spells one. A tab is neither — it is data, so it becomes a
 * tab character in the text rather than a block of its own.
 */
function splitInlineChildren(children: unknown[]): { groups: JsonObject[][]; changed: boolean } {
  const groups: JsonObject[][] = [[]];
  let changed = false;
  for (const child of children) {
    const node = record(child);
    if (!node) {
      groups[groups.length - 1].push(child as JsonObject);
      continue;
    }
    if (node.type === LINE_BREAK) {
      changed = true;
      groups.push([]);
      continue;
    }
    if (node.type === TAB) {
      changed = true;
      groups[groups.length - 1].push(plainTextNode("\t"));
      continue;
    }
    if (node.type === "text" && typeof node.text === "string" && node.text.includes(NEWLINE)) {
      changed = true;
      const pieces = node.text.split(NEWLINE);
      pieces.forEach((piece, index) => {
        if (index > 0) groups.push([]);
        if (piece.length > 0) groups[groups.length - 1].push({ ...node, text: piece });
      });
      continue;
    }
    groups[groups.length - 1].push(node);
  }
  return { groups, changed };
}

/**
 * The comment profile's document: paragraphs, and no inline line break.
 *
 * Every paragraph that holds a newline becomes several paragraphs, so a
 * reader who presses Enter, pastes three lines or drops a quoted passage
 * sends a document the API accepts. Blocks the comment profile does not have
 * are left exactly as they are: the API is the authority on what a comment
 * may contain, and this must not quietly rewrite what it refuses.
 */
export function paragraphOnlyEditorState(state: LexicalEditorStateJson): LexicalEditorStateJson {
  const root = state.root;
  if (!root || !Array.isArray(root.children)) return state;
  const children: JsonObject[] = [];
  let changed = false;
  for (const child of root.children) {
    const node = record(child);
    if (!node || node.type !== "paragraph" || !Array.isArray(node.children)) {
      children.push(child as JsonObject);
      continue;
    }
    const split = splitInlineChildren(node.children);
    if (!split.changed) {
      children.push(node);
      continue;
    }
    changed = true;
    for (const group of split.groups) {
      children.push({ ...node, children: group });
    }
  }
  if (!changed) return state;
  return { ...state, root: { ...root, children } };
}

/**
 * Append a newline to the run in front of it, so a soft break stays where it
 * was typed. A break that follows a link gets a run of its own.
 */
function appendNewline(runs: JsonObject[]): void {
  const previous = runs[runs.length - 1];
  if (previous && previous.type === "text" && typeof previous.text === "string") {
    runs[runs.length - 1] = { ...previous, text: previous.text + NEWLINE };
    return;
  }
  runs.push(plainTextNode(NEWLINE));
}

/** The inline children of a block, with every soft break turned into a newline. */
function newlineInlineChildren(children: unknown[]): { children: JsonObject[]; changed: boolean } {
  const runs: JsonObject[] = [];
  let changed = false;
  for (const child of children) {
    const node = record(child);
    if (!node) {
      runs.push(child as JsonObject);
      continue;
    }
    if (node.type === LINE_BREAK) {
      changed = true;
      appendNewline(runs);
      continue;
    }
    if (node.type === TAB) {
      changed = true;
      runs.push(plainTextNode("\t"));
      continue;
    }
    if ((node.type === "link" || node.type === "autolink") && Array.isArray(node.children)) {
      const inner = newlineInlineChildren(node.children);
      if (inner.changed) {
        changed = true;
        runs.push({ ...node, children: inner.children });
        continue;
      }
    }
    runs.push(node);
  }
  return { children: runs, changed };
}

/**
 * The article profile's document: a soft break is a newline in the text.
 *
 * The article contract stores a block's text, and a block's text may hold a
 * newline, so a soft line break survives as one. The block's structure is
 * left alone: a break inside a heading stays inside that heading, and a
 * break inside a list item stays inside that item. Only the spelling changes,
 * from a node the API refuses to a character it keeps.
 */
export function softBreaksAsNewlines(state: LexicalEditorStateJson): LexicalEditorStateJson {
  const root = state.root;
  if (!root || !Array.isArray(root.children)) return state;
  let changed = false;
  const children = root.children.map((child): JsonObject => {
    const node = record(child);
    if (!node || !Array.isArray(node.children)) return child as JsonObject;
    const converted = newlineInlineChildren(node.children);
    if (!converted.changed) return node;
    changed = true;
    return { ...node, children: converted.children };
  });
  if (!changed) return state;
  return { ...state, root: { ...root, children } };
}
