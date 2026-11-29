import type { Locale } from "./content.ts";
import { articleBlocksToLexicalEditorState, type LexicalEditorStateJson } from "./lexical-article-state.ts";
import { paragraphOnlyEditorState } from "./lexical-newlines.ts";

/**
 * Comment editing (ADR 0031) decided in one place.
 *
 * The rules are small but they are the kind of small that gets duplicated and
 * then disagrees: who may edit, what the "edited" marker says, and which request
 * body an edit sends. They live here so the component only renders decisions and
 * a unit test can hold the rules without a DOM.
 *
 * The browser never decides *whether* an edit is allowed — the API answers that,
 * and it answers `403` for somebody else's comment. `canEditComment` only decides
 * whether to offer the button, so a reader is not invited to perform an action
 * that would be refused.
 */

/** The part of a comment these rules read. */
export type EditableComment = {
  readonly authorId?: string | null;
  readonly editedAt?: string | null;
};

/** True when the signed-in reader wrote this comment and may correct it. */
export function canEditComment(viewerId: string | null | undefined, comment: EditableComment): boolean {
  if (typeof viewerId !== "string" || viewerId.length === 0) return false;
  return typeof comment.authorId === "string" && comment.authorId === viewerId;
}

/** The marker that tells a reader the text changed, or `null` for as-written text. */
export function editedMarker(locale: Locale, comment: EditableComment): string | null {
  if (typeof comment.editedAt !== "string" || comment.editedAt.length === 0) return null;
  return locale === "en" ? "edited" : "已编辑";
}

/**
 * The address a new comment is sent to.
 *
 * Both write paths sit under `/api/authoring` because that is where the access
 * cookie is scoped (ADR 0025): the browser only sends `nw_access` for paths under
 * that prefix. Registering the write on `/api/articles/...` — which is where the
 * *read* belongs, and where it still is — meant every comment submission arrived
 * without a credential, took a 401, and paid for a refresh-token rotation before
 * the retry could work (#242). The read stays public and cache-shaped; the writes
 * need the credential, so they live where the credential is.
 */
export function commentCreatePath(slug: string, locale: string): string {
  return "/api/authoring/articles/" + encodeURIComponent(slug) + "/comments?locale=" + encodeURIComponent(locale);
}

/** The address an edit is sent to; the locale is the edition to answer in. */
export function commentEditPath(commentId: string, locale: string): string {
  return "/api/authoring/comments/" + encodeURIComponent(commentId) + "?locale=" + encodeURIComponent(locale);
}

/**
 * The body of an edit.
 *
 * Version 1 is the versioned block document the composer already produces for a
 * new comment, so an edit and a creation go through the same normalization on the
 * API. Plain-text version 0 is deliberately not used here: the composer's content
 * is rich, and downgrading it would drop the marks the author used.
 */
export function commentEditBody(editorState: unknown): { editorState: unknown; contentBlocksVersion: 1 } {
  return { editorState, contentBlocksVersion: 1 };
}

/**
 * The part of the Lexical editor the composer reads.
 *
 * Only the two members the rule needs, so the rule can be held by a unit test
 * without a DOM and without a browser.
 */
export type CommentEditorDocument = {
  read<T>(callback: () => T): T;
  getEditorState(): { toJSON(): unknown };
};

/**
 * The document a comment submits.
 *
 * The editor is the source of truth, not the last document React heard about.
 * An update that lands before the composer subscribes is never reported: the
 * reader sees their text in the box, the composer's mirror still holds the
 * document it started with, and the comment is refused for text that is
 * plainly there. Reading the editor when the reader presses submit closes that
 * window.
 *
 * The document is also brought into the shape the API accepts before it is
 * sent. A comment is paragraphs of text, and Lexical writes a newline as an
 * inline line break that the API's contract refuses; the composer already
 * turns a typed newline into a paragraph, but a pasted line, a dropped text
 * or an input method can still leave one behind, and the reader would get
 * HTTP 400 for a comment they had written. Normalizing here covers the
 * creation and the edit, because both send this document.
 *
 * The fallback is for a composer whose editor is not there yet — then the
 * document it started with is all there is.
 */
export function commentDocumentToSubmit(
  editor: CommentEditorDocument | null,
  fallback: LexicalEditorStateJson,
): LexicalEditorStateJson {
  const document = editor
    ? editor.read(() => editor.getEditorState().toJSON()) as LexicalEditorStateJson
    : fallback;
  return paragraphOnlyEditorState(document);
}

/**
 * The comment surface: the box the reader types a comment into.
 *
 * The surface is server-rendered, and the browser lets the reader type into it
 * before the editor has claimed it — the server rendered an editable box, so
 * the browser treats it as one. React hydrates an element by comparing the DOM
 * with the markup it rendered, and the reader's text is not the markup React
 * rendered: React throws the page away and rebuilds it, and the text goes with
 * it. The page throws a hydration error on the way, and the comment is then
 * refused for text the reader can plainly see in the box.
 *
 * So the surface's *content* is not React's to manage. React renders the
 * surface and leaves whatever is inside it alone, and the editor adopts the
 * reader's text when it takes the surface over.
 */

/**
 * Whether React may manage the content of the comment surface.
 *
 * It may not: the surface is server-rendered, so the reader can put text in it
 * before React ever sees the page.
 */
export const COMMENT_SURFACE_CONTENT_IS_REACT_MANAGED = false;

/**
 * The part of the surface the rule reads.
 *
 * Only what the rule reads, so the rule can be held by a unit test without a
 * DOM and without a browser.
 */
export type CommentSurface = {
  /** The text the surface holds right now. */
  readonly textContent: string | null;
};

/**
 * The text the reader left in the surface before the editor owned it.
 *
 * Empty when the reader typed nothing, and empty when there is no surface yet.
 */
export function commentSurfaceDraft(surface: CommentSurface | null): string {
  if (surface === null) return "";
  const text = surface.textContent;
  return typeof text === "string" ? text : "";
}

/**
 * The document the editor adopts when it takes the surface over.
 *
 * The reader's text is plain text: the toolbar was not there yet, so there is
 * no formatting to keep. A line break becomes a paragraph, the way the editor
 * would have made it.
 */
export function commentDraftDocument(draft: string): LexicalEditorStateJson {
  return articleBlocksToLexicalEditorState(
    draft.split("\n").map((text, index) => ({
      id: "comment-draft-" + index,
      type: "paragraph",
      text,
    })),
  );
}

/** The labels the comment section needs, so copy stays out of the render tree. */
export function commentCopy(locale: Locale): {
  readonly edit: string;
  readonly save: string;
  readonly cancel: string;
  readonly saving: string;
  readonly updated: string;
  readonly staleList: string;
  readonly signInToEdit: string;
  readonly failed: string;
  /** The accessible names of the composer's formatting controls. */
  readonly format: {
    readonly bold: string;
    readonly italic: string;
    readonly underline: string;
    readonly strikethrough: string;
  };
} {
  if (locale === "en") {
    return {
      edit: "Edit",
      save: "Save changes",
      cancel: "Cancel",
      saving: "Saving…",
      updated: "Comment updated.",
      staleList: "Comment updated, but the list could not be reloaded. Reload the page to see it.",
      signInToEdit: "Sign in to edit your comment.",
      failed: "The comment could not be updated. Try again.",
      // The visible glyph is part of the name: WCAG 2.5.3 asks the accessible
      // name to contain the text a sighted reader sees, so voice control can
      // be spoken in the words that are on the screen.
      format: {
        bold: "Bold B",
        italic: "Italic I",
        underline: "Underline U",
        strikethrough: "Strikethrough S",
      },
    };
  }
  return {
    edit: "编辑",
    save: "保存修改",
    cancel: "取消",
    saving: "正在保存…",
    updated: "评论已更新。",
    staleList: "评论已更新，但列表刷新失败，请稍后重新载入。",
    signInToEdit: "请先登录后再编辑评论。",
    failed: "评论更新失败，请稍后重试。",
    format: {
      bold: "粗体 B",
      italic: "斜体 I",
      underline: "下划线 U",
      strikethrough: "删除线 S",
    },
  };
}
