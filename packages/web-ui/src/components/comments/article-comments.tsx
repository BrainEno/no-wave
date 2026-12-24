import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@/lib/framework/link.tsx";
import { hasUsableSession, isRecord, SESSION_MARKER_COOKIE } from "@no-wave/web-http";
import { sessionMarkerFromCookie } from "@/lib/chrome.ts";
import type { ReactNode } from "react";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalExtensionComposer } from "@lexical/react/LexicalExtensionComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ClipboardDOMImportExtension } from "@lexical/clipboard";
import { HistoryExtension } from "@lexical/history";
import { LinkExtension, TOGGLE_LINK_COMMAND } from "@lexical/link";
import { PlainTextExtension } from "@lexical/plain-text";
import { $formatText, $getSelection, $isRangeSelection, CAN_USE_BEFORE_INPUT, COMMAND_PRIORITY_EDITOR, COMMAND_PRIORITY_HIGH, COMMAND_PRIORITY_LOW, defineExtension, FORMAT_TEXT_COMMAND, INSERT_LINE_BREAK_COMMAND, INSERT_PARAGRAPH_COMMAND, IS_APPLE_WEBKIT, IS_IOS, IS_SAFARI, KEY_ENTER_COMMAND, PASTE_COMMAND, PASTE_TAG, REDO_COMMAND, UNDO_COMMAND } from "lexical";
import type { LexicalEditor } from "lexical";
import type { Locale } from "@/lib/content.ts";
import { isInlineMark } from "@/lib/content-inline.ts";
import { sanitizeEditorHref } from "@/lib/editor-href.ts";
import { InlineRuns } from "@/components/ui/inline-runs.tsx";
import { PromptDialog, type PromptDialogField } from "@/components/ui/prompt-dialog.tsx";
import { articleBlocksToLexicalEditorState, type LexicalEditorStateJson } from "@/lib/lexical-article-state.ts";
import { canEditComment, commentCopy, commentCreatePath, commentDocumentToSubmit, commentDraftDocument, commentEditBody, commentEditPath, commentSurfaceDraft, editedMarker, COMMENT_SURFACE_CONTENT_IS_REACT_MANAGED } from "@/lib/comment-edit.ts";
import { CommentToolbar as CommentFilterToolbar } from "@/components/comments/comment-toolbar.tsx";
import { CommentActionBar } from "@/components/comments/comment-action-bar.tsx";
import { CommentReplyDrawer } from "@/components/comments/comment-reply-drawer.tsx";
import { CommentDiscussionSummary } from "@/components/comments/comment-discussion-summary.tsx";
import { analyzeDiscussion } from "@/lib/comments/discussion-insights.ts";
import {
  countCommentTree,
  filterAndSortCommentTree,
  findAncestorCommentIds,
  removeCommentFromTree,
  type CommentFilterMode,
  type CommentSortOrder,
} from "@/lib/comments/thread-model.ts";
import {
  buildCommentPermalink,
  commentElementId,
  parseCommentPermalinkHash,
} from "@/lib/comments/permalink.ts";

const COMMENT_LINK_FIELDS: readonly PromptDialogField[] = [
  {
    name: "url",
    label: "链接地址",
    maxLength: 2048,
    required: true,
    requiredMessage: "请填写链接地址。",
    placeholder: "https://…",
  },
];

type CommentRun = { text: string; marks?: string[]; href?: string };
type CommentBlock = { id: string; type: "paragraph"; text: string; inlines?: CommentRun[] };
type CommentView = {
  id: string;
  authorId?: string;
  content: string;
  contentBlocks?: CommentBlock[] | null;
  contentBlocksVersion?: 0 | 1;
  createdAt: string;
  /** Set by the API once the author has corrected the text (ADR 0031). */
  editedAt?: string | null;
  author?: { displayName?: string; username?: string } | null;
  replies?: CommentView[];
};

function readError(value: unknown): string {
  if (isRecord(value) && isRecord(value.error) && typeof value.error.message === "string") return value.error.message;
  return "评论暂时无法提交，请稍后重试。";
}

function isComment(value: unknown): value is CommentView {
  return isRecord(value) && typeof value.id === "string" && typeof value.content === "string" &&
    typeof value.createdAt === "string";
}

function renderCommentBlocks(comment: CommentView): ReactNode {
  const blocks = comment.contentBlocks;
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return comment.content.split("\n").map((paragraph, index) => <p key={index}>{paragraph}</p>);
  }
  return blocks.filter((block) => block && block.type === "paragraph" && typeof block.text === "string")
    .map((block, index) => (
      <p key={block.id || index}>
        {Array.isArray(block.inlines) && block.inlines.length
          ? <InlineRuns runs={block.inlines} idPrefix={`${block.id || index}`} />
          : block.text}
      </p>
    ));
}

/** The blocks an edit starts from: the stored ones, or the plain text as paragraphs. */
function blocksForEdit(comment: CommentView): CommentBlock[] {
  if (Array.isArray(comment.contentBlocks) && comment.contentBlocks.length > 0) return comment.contentBlocks;
  return comment.content
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .slice(0, 20)
    .map((line, index) => ({ id: "comment-" + comment.id + "-" + index, type: "paragraph" as const, text: line }));
}

type EditHandler = (comment: CommentView, editorState: LexicalEditorStateJson) => Promise<boolean>;
type ReplyHandler = (parentCommentId: string, text: string) => Promise<boolean>;
type DeleteHandler = (commentId: string) => Promise<boolean>;

function CommentItem({
  comment,
  slug,
  locale,
  viewerId,
  articleAuthorId,
  highlightedId,
  collapsedIds,
  deletingId,
  copiedId,
  onToggleCollapse,
  onCopyLink,
  onEdit,
  onReply,
  onDelete,
}: {
  comment: CommentView;
  slug: string;
  locale: Locale;
  viewerId: string | null;
  articleAuthorId?: string | null;
  highlightedId: string | null;
  collapsedIds: ReadonlySet<string>;
  deletingId: string | null;
  copiedId: string | null;
  onToggleCollapse: (commentId: string) => void;
  onCopyLink: (commentId: string) => void;
  onEdit: EditHandler;
  onReply: ReplyHandler;
  onDelete: DeleteHandler;
}) {
  const copy = commentCopy(locale);
  const [editing, setEditing] = useState(false);
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const timestamp = Date.parse(comment.createdAt);
  const date = Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString(locale === "en" ? "en-US" : "zh-CN") : "";
  const marker = editedMarker(locale, comment);
  const editable = canEditComment(viewerId, comment);
  const authorName = comment.author?.displayName || comment.author?.username || (locale === "en" ? "Reader" : "读者");
  const isArticleAuthor = Boolean(articleAuthorId && comment.authorId === articleAuthorId);
  const replyCount = comment.replies?.length ?? 0;
  const collapsed = collapsedIds.has(comment.id);
  const isHighlighted = highlightedId === comment.id;

  async function save(state: LexicalEditorStateJson): Promise<boolean> {
    setBusy(true);
    try {
      const saved = await onEdit(comment, state);
      if (saved) setEditing(false);
      return saved;
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      id={commentElementId(comment.id)}
      className={`nw-comment-item${isHighlighted ? " is-highlighted" : ""}`}
    >
      <header>
        <strong>{authorName}</strong>
        {isArticleAuthor ? (
          <span className="nw-seal-pill">{locale === "en" ? "Author" : "作者"}</span>
        ) : null}
        <time dateTime={comment.createdAt}>{date}</time>
        {marker ? <span className="nw-comment-edited" title={locale === "en" ? "Changed after it was posted" : "发表后修改过"}>· {marker}</span> : null}
      </header>
      {editing ? (
        <CommentComposer
          resetKey={0}
          formatNames={copy.format}
          initialBlocks={blocksForEdit(comment)}
          submitLabel={copy.save}
          busyLabel={copy.saving}
          onCancel={() => setEditing(false)}
          cancelLabel={copy.cancel}
          onSubmit={save}
          busy={busy}
        />
      ) : (
        <div className="nw-comment-body">{renderCommentBlocks(comment)}</div>
      )}
      {!editing ? (
        <CommentActionBar
          locale={locale}
          canReply={viewerId !== null}
          canEdit={editable}
          canDelete={editable}
          replyCount={replyCount}
          collapsed={collapsed}
          deleting={deletingId === comment.id}
          copied={copiedId === comment.id}
          onReply={() => setReplying((open) => !open)}
          onEdit={() => setEditing(true)}
          onDelete={() => { void onDelete(comment.id); }}
          onCopyLink={() => onCopyLink(comment.id)}
          onToggleCollapse={() => onToggleCollapse(comment.id)}
        />
      ) : null}
      {replying ? (
        <CommentReplyDrawer
          articleSlug={slug}
          parentCommentId={comment.id}
          targetAuthorName={authorName}
          locale={locale}
          onSubmitReply={onReply}
          onCancel={() => setReplying(false)}
        />
      ) : null}
      {replyCount > 0 && !collapsed ? (
        <div className="nw-comment-replies">
          {comment.replies!.map((reply) => (
            <CommentItem
              key={reply.id}
              comment={reply}
              slug={slug}
              locale={locale}
              viewerId={viewerId}
              articleAuthorId={articleAuthorId}
              highlightedId={highlightedId}
              collapsedIds={collapsedIds}
              deletingId={deletingId}
              copiedId={copiedId}
              onToggleCollapse={onToggleCollapse}
              onCopyLink={onCopyLink}
              onEdit={onEdit}
              onReply={onReply}
              onDelete={onDelete}
            />
          ))}
        </div>
      ) : null}
    </article>
  );
}

function textFromEditorState(state: LexicalEditorStateJson): string {
  let text = "";
  function visit(node: unknown) {
    if (!isRecord(node)) return;
    if (node.type === "text" && typeof node.text === "string") text += node.text;
    if (Array.isArray(node.children)) node.children.forEach(visit);
  }
  visit(state.root);
  return text;
}

/**
 * Hands the composer the editor it draws, and keeps its mirror of the
 * document current.
 *
 * The committed state is published once when the composer subscribes, not only
 * on the updates that follow: an update that landed before this effect ran is
 * never reported by the listener, and the composer would keep the document it
 * started with — which is how a comment came to be refused for text the reader
 * could plainly see in the box.
 */
function CommentStatePlugin({ onEditor, onChange }: {
  /** The editor itself: the submit path reads the live document from it. */
  onEditor(editor: LexicalEditor | null): void;
  onChange(state: LexicalEditorStateJson): void;
}) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    onEditor(editor);
    onChange(editor.getEditorState().toJSON() as LexicalEditorStateJson);
    const unregister = editor.registerUpdateListener(({ editorState }) => onChange(editorState.toJSON() as LexicalEditorStateJson));
    return () => {
      unregister();
      onEditor(null);
    };
  }, [editor, onChange, onEditor]);
  return null;
}

/**
 * The box the reader types the comment into.
 *
 * The surface is server-rendered, and the browser lets the reader type into it
 * before the editor has claimed it. React hydrates an element by comparing the
 * DOM with the markup it rendered, and the reader's text is not the markup
 * React rendered — so React throws the page away and rebuilds it, and the text
 * goes with it.
 *
 * So the surface's content is not React's to manage: `dangerouslySetInnerHTML`
 * is what tells React to leave the content alone, and the editor adopts
 * whatever the reader left there. The adoption happens in the ref, which runs
 * before the editor takes the element over, so the text is in the editor's
 * document before the editor's first reconcile draws it — and the reader sees
 * their text, not an empty box.
 */
function CommentSurface() {
  const [editor] = useLexicalComposerContext();
  const adopted = useRef(false);
  const adopt = useCallback((surface: HTMLDivElement | null) => {
    if (surface === null || adopted.current) return;
    const draft = commentSurfaceDraft(surface);
    if (draft.length === 0) return;
    adopted.current = true;
    editor.setEditorState(editor.parseEditorState(JSON.stringify(commentDraftDocument(draft))));
  }, [editor]);
  return (
    <ContentEditable
      ref={adopt}
      className="nw-comment-editor"
      aria-label="评论内容" aria-placeholder="写下你的回应……" placeholder={<p className="nw-comment-placeholder">写下你的回应……</p>}
      // The content of the surface is the reader's until the editor owns it.
      dangerouslySetInnerHTML={COMMENT_SURFACE_CONTENT_IS_REACT_MANAGED ? undefined : { __html: "" }}
      suppressHydrationWarning
    />
  );
}

/**
 * The marks a comment may carry.
 *
 * A comment is paragraphs of text: the API accepts nothing else, so the
 * composer stays a plain-text editor rather than the rich-text one the article
 * editor uses. But a plain-text editor has no listener for the format
 * commands, so the toolbar's B/I/U/S buttons dispatched a command nobody
 * answered — the reader's text stayed plain, silently, with the buttons right
 * there saying otherwise. The marks are what a comment's storage keeps and
 * what the reading side draws, so the composer has to be able to set them.
 *
 * The vocabulary is the content contract's own (`isInlineMark`), so the
 * composer cannot write a mark the reading side would refuse to draw.
 */
function CommentMarksPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => editor.registerCommand(FORMAT_TEXT_COMMAND, (format) => {
    if (!isInlineMark(format)) return false;
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return false;
    $formatText(selection, format);
    return true;
  }, COMMAND_PRIORITY_EDITOR), [editor]);
  return null;
}

/**
 * The comment editor's own newline rule.
 *
 * A comment is paragraphs of text (ADR 0007), so a newline is a paragraph
 * here too. Lexical's plain-text editor answers a newline with a line break
 * — a node the API's rich-text contract refuses — and the refusal reached
 * the reader as HTTP 400 with their draft still in the box.
 *
 * So the composer answers a newline with a paragraph: Enter and Shift+Enter
 * both start a new one, and a pasted block of text becomes one paragraph per
 * line. The document the composer submits is normalized to the same shape as
 * a last resort, so no other way of producing a line break — a drop, an
 * input method, a pasted HTML fragment — can reach the API either.
 *
 * The Enter handler is registered above the plain-text editor's own, which
 * would answer a newline with a line break. While an input method is
 * composing, Lexical does not dispatch the key command at all, so a candidate
 * in the window is never taken for a paragraph break.
 */
function CommentNewlinesPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return false;
    if (event !== null) {
      // Safari and iOS insert their own paragraph through the native
      // before-input event, which dispatches INSERT_PARAGRAPH_COMMAND; this
      // plugin answers that with a paragraph too, so the two paths agree.
      if ((IS_IOS || IS_SAFARI || IS_APPLE_WEBKIT) && CAN_USE_BEFORE_INPUT) return false;
      event.preventDefault();
    }
    selection.insertParagraph();
    return true;
  }, COMMAND_PRIORITY_HIGH), [editor]);
  useEffect(() => editor.registerCommand(INSERT_PARAGRAPH_COMMAND, () => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return false;
    selection.insertParagraph();
    return true;
  }, COMMAND_PRIORITY_HIGH), [editor]);
  useEffect(() => editor.registerCommand(INSERT_LINE_BREAK_COMMAND, () => {
    // The comment profile has no soft line break: a paragraph is the only
    // shape the API accepts, so a break becomes one.
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return false;
    selection.insertParagraph();
    return true;
  }, COMMAND_PRIORITY_HIGH), [editor]);
  useEffect(() => editor.registerCommand(PASTE_COMMAND, (event) => {
    // The paste command carries the browser's paste event, or the input event
    // that stands in for it where there is no clipboard to read.
    const clipboardData = "clipboardData" in event ? event.clipboardData : null;
    if (!clipboardData) return false;
    const text = clipboardData.getData("text/plain");
    if (!text) return false;
    // A selection this editor cannot write into is none of this handler's
    // business: the paste is left to the editor that does know what to do.
    if (!$isRangeSelection($getSelection())) return false;
    event.preventDefault();
    editor.update(() => {
      // A pasted line is a paragraph, the way a typed one is. The plain-text
      // editor would make a line break out of every newline it pasted.
      const lines = text.split(/\r\n|\r|\n/);
      lines.forEach((line, index) => {
        if (index > 0) {
          const before = $getSelection();
          if ($isRangeSelection(before)) before.insertParagraph();
        }
        if (line.length === 0) return;
        const current = $getSelection();
        if ($isRangeSelection(current)) current.insertText(line);
      });
    }, { tag: PASTE_TAG });
    return true;
  }, COMMAND_PRIORITY_LOW), [editor]);
  return null;
}

function CommentToolbar({
  onLinkError,
  ask,
  names,
}: {
  onLinkError(message: string): void;
  /** Collects the URL in a dialog instead of `window.prompt` (#195). */
  ask(): Promise<Record<string, string> | null>;
  /** The accessible names of the formatting controls. */
  names: ReturnType<typeof commentCopy>["format"];
}) {
  const [editor] = useLexicalComposerContext();

  async function addLink() {
    const values = await ask();
    if (values === null) return;
    const href = sanitizeEditorHref(values.url ?? "");
    if (!href) {
      onLinkError("只允许 HTTP(S) 链接或站内绝对路径。");
      return;
    }
    onLinkError("");
    // `rel: null` on purpose: the article contract stores the address and the
    // marks, not the link's HTML attributes, and the reading page gives every
    // author link a `rel` of its own. Left to itself, Lexical stamps
    // `rel="noreferrer"` on the node — metadata the document cannot keep.
    editor.dispatchCommand(TOGGLE_LINK_COMMAND, { url: href, rel: null });
  }

  return (
    <div className="nw-comment-toolbar" role="toolbar" aria-label="评论格式">
      <button type="button" aria-label={names.bold} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold")}><strong aria-hidden="true">B</strong></button>
      <button type="button" aria-label={names.italic} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "italic")}><em aria-hidden="true">I</em></button>
      <button type="button" aria-label={names.underline} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "underline")}><u aria-hidden="true">U</u></button>
      <button type="button" aria-label={names.strikethrough} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "strikethrough")}><s aria-hidden="true">S</s></button>
      <button type="button" onClick={() => { void addLink(); }}>链接</button>
      <button type="button" onClick={() => editor.dispatchCommand(UNDO_COMMAND, undefined)} aria-label="撤销">撤销</button>
      <button type="button" onClick={() => editor.dispatchCommand(REDO_COMMAND, undefined)} aria-label="重做">重做</button>
    </div>
  );
}

const commentTheme = {
  paragraph: "nw-lexical-paragraph",
  text: { bold: "nw-lexical-bold", italic: "nw-lexical-italic", underline: "nw-lexical-underline", strikethrough: "nw-lexical-strikethrough", code: "nw-lexical-inline-code" },
};

function CommentComposer({ resetKey, onSubmit, busy, initialBlocks, submitLabel, busyLabel, cancelLabel, onCancel, formatNames }: {
  resetKey: number;
  onSubmit(state: LexicalEditorStateJson): Promise<boolean>;
  busy: boolean;
  /** The accessible names of the formatting controls, in the page's language. */
  formatNames: ReturnType<typeof commentCopy>["format"];
  /** Prefills the editor; used by an edit, absent for a new comment. */
  initialBlocks?: CommentBlock[] | null;
  submitLabel?: string;
  busyLabel?: string;
  cancelLabel?: string;
  onCancel?: () => void;
}) {
  const initialState = useMemo(
    () => articleBlocksToLexicalEditorState(
      initialBlocks && initialBlocks.length > 0 ? initialBlocks : [{ id: "comment-empty", type: "paragraph", text: "" }],
    ),
    [initialBlocks],
  );
  const [editorState, setEditorState] = useState<LexicalEditorStateJson>(initialState);
  // The editor the composer draws, so the submit path can read the document it
  // holds right now instead of the last one React heard about.
  const editorRef = useRef<LexicalEditor | null>(null);
  const extension = useMemo(() => defineExtension({
    name: "@no-wave/comment-composition",
    namespace: "no-wave-comment-" + resetKey,
    dependencies: [PlainTextExtension, HistoryExtension, ClipboardDOMImportExtension, LinkExtension],
    theme: commentTheme,
    $initialEditorState: JSON.stringify(initialState),
  }), [initialState, resetKey]);
  const onChange = useCallback((state: LexicalEditorStateJson) => setEditorState(state), []);
  const bindEditor = useCallback((editor: LexicalEditor | null) => { editorRef.current = editor; }, []);
  const [formError, setFormError] = useState("");
  const [askingLink, setAskingLink] = useState(false);
  const askResolver = useRef<((values: Record<string, string> | null) => void) | null>(null);
  const askForLink = useCallback(() => new Promise<Record<string, string> | null>((resolve) => {
    askResolver.current = resolve;
    setAskingLink(true);
  }), []);
  const settleLink = useCallback((values: Record<string, string> | null) => {
    const resolve = askResolver.current;
    askResolver.current = null;
    setAskingLink(false);
    resolve?.(values);
  }, []);

  return (
    <>
      <form className="nw-comment-form" onSubmit={(event) => {
        event.preventDefault();
        // The editor is the source of truth at this point: the document React
        // last heard about can lag behind the text in the box, and a comment
        // must not be refused for text the reader can see.
        const submitted = commentDocumentToSubmit(editorRef.current, editorState);
        const text = textFromEditorState(submitted).trim();
        if (!text) { setFormError("评论内容不能为空。"); return; }
        if (text.length > 5000) { setFormError("评论不能超过 5000 个字符。"); return; }
        if (submitted.root.children.length < 1 || submitted.root.children.length > 20) {
          setFormError("评论最多包含 20 个段落。");
          return;
        }
        setFormError("");
        void onSubmit(submitted);
      }}>
        <LexicalExtensionComposer extension={extension} contentEditable={null}>
          <CommentToolbar onLinkError={setFormError} ask={askForLink} names={formatNames} />
          <div className="nw-comment-shell">
            <CommentSurface />
          </div>
          <CommentStatePlugin onEditor={bindEditor} onChange={onChange} />
          <CommentMarksPlugin />
          <CommentNewlinesPlugin />
        </LexicalExtensionComposer>
        {formError ? <p className="nw-notice-error" role="alert">{formError}</p> : null}
        <div className="nw-authoring-actions">
          <button className="nw-btn nw-pri" type="submit" disabled={busy}>
            {busy ? (busyLabel ?? "正在提交……") : (submitLabel ?? "提交评论")}
          </button>
          {onCancel ? (
            <button className="nw-btn" type="button" onClick={onCancel} disabled={busy}>{cancelLabel ?? "取消"}</button>
          ) : null}
        </div>
      </form>
      <PromptDialog
        open={askingLink}
        title="插入链接"
        description="可以填写完整的 https:// 地址，或站内以 / 开头的绝对路径。"
        fields={COMMENT_LINK_FIELDS}
        submitLabel="插入"
        onCancel={() => settleLink(null)}
        onSubmit={(values) => settleLink(values)}
      />
    </>
  );
}

export function ArticleComments({
  slug,
  locale,
  articleAuthorId = null,
}: {
  slug: string;
  locale: Locale;
  articleAuthorId?: string | null;
}) {
  const copy = commentCopy(locale);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [comments, setComments] = useState<CommentView[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [sort, setSort] = useState<CommentSortOrder>("newest");
  const [filter, setFilter] = useState<CommentFilterMode>("all");
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const response = await fetch("/api/articles/" + encodeURIComponent(slug) + "/comments?locale=" + encodeURIComponent(locale), { cache: "no-store", credentials: "same-origin" });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(readError(payload));
    const data = isRecord(payload) && Array.isArray(payload.data) ? payload.data : null;
    if (!data) throw new Error("评论列表的响应格式不正确。");
    setComments(data.filter(isComment));
    setState("ready");
  }, [slug, locale]);

  /**
   * Who is reading, if anyone.
   *
   * Only used to decide whether to offer the edit button — the API is the thing
   * that decides whether an edit is allowed, and it answers 403 for somebody
   * else's comment. The session endpoint answers 401 for a visitor, which is a
   * fact about the page, not an error to report.
   */
  useEffect(() => {
    let active = true;
    // The marker only avoids a known-anonymous request. It never proves an
    // identity: the API must still verify a usable (or forged) marker.
    if (!hasUsableSession(sessionMarkerFromCookie(document.cookie, SESSION_MARKER_COOKIE))) {
      setViewerId(null);
      setSignedOut(true);
      return () => { active = false; };
    }
    setSignedOut(false);
    fetch("/api/authoring/session", { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        if (active && response.status === 401) setSignedOut(true);
        return response.ok ? await response.json().catch(() => null) : null;
      })
      .then((payload: unknown) => {
        if (!active || !isRecord(payload) || !isRecord(payload.data)) return;
        const id = payload.data.id;
        if (typeof id === "string" && id.length > 0) setViewerId(id);
      })
      .catch(() => { /* an anonymous reader simply gets no edit buttons */ });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    reload().catch((caught: unknown) => {
      if (active) { setError(caught instanceof Error ? caught.message : "评论暂时无法载入。"); setState("error"); }
    });
    return () => { active = false; };
  }, [reload]);

  async function submit(editorState: LexicalEditorStateJson): Promise<boolean> {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      // The write goes to the authoring prefix: that is the only place the
      // access cookie is sent, and without it every submission took a 401 and a
      // token rotation before succeeding (#242).
      const response = await fetch(commentCreatePath(slug, locale), {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ editorState, contentBlocksVersion: 1 }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 401) {
        setError("请先登录后再发表评论。");
        return false;
      }
      if (!response.ok) throw new Error(readError(payload));
      setStatus("评论已发布。");
      setResetKey((value) => value + 1);
      try { await reload(); } catch {
        setStatus("评论已发布，但列表刷新失败，请稍后重新载入。");
      }
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "评论提交失败，请稍后重试。");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function edit(comment: CommentView, editorState: LexicalEditorStateJson): Promise<boolean> {
    setError("");
    setStatus("");
    try {
      const response = await fetch(commentEditPath(comment.id, locale), {
        method: "PATCH",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify(commentEditBody(editorState)),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 401) {
        setError(copy.signInToEdit);
        return false;
      }
      if (!response.ok) throw new Error(readError(payload));
      setStatus(copy.updated);
      try { await reload(); } catch {
        setStatus(copy.staleList);
      }
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.failed);
      return false;
    }
  }

  useEffect(() => {
    if (state !== "ready" || typeof window === "undefined") return;
    const targetId = parseCommentPermalinkHash(window.location.hash);
    if (!targetId) return;
    const ancestors = findAncestorCommentIds(comments, targetId);
    if (ancestors.length > 0) {
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        for (const ancestorId of ancestors) next.delete(ancestorId);
        return next;
      });
    }
    setHighlightedId(targetId);
    const el = document.getElementById(commentElementId(targetId));
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [state, comments]);

  async function replyToComment(parentCommentId: string, text: string): Promise<boolean> {
    setError("");
    setStatus("");
    try {
      const response = await fetch(commentCreatePath(slug, locale), {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ content: text, parentCommentId }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 401) {
        setError(locale === "en" ? "Please sign in to reply." : "请先登录后再回复评论。");
        return false;
      }
      if (!response.ok) throw new Error(readError(payload));
      setStatus(locale === "en" ? "Reply posted." : "回复已发布。");
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        next.delete(parentCommentId);
        return next;
      });
      try { await reload(); } catch {
        setStatus(copy.staleList);
      }
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.failed);
      return false;
    }
  }

  async function removeComment(commentId: string): Promise<boolean> {
    setDeletingId(commentId);
    setError("");
    setStatus("");
    try {
      const response = await fetch(`/api/authoring/comments/${encodeURIComponent(commentId)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 401) {
        setError(copy.signInToEdit);
        return false;
      }
      if (!response.ok) throw new Error(readError(payload));
      setComments((prev) => [...removeCommentFromTree(prev, commentId)]);
      setStatus(locale === "en" ? "Comment deleted." : "评论已删除。");
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.failed);
      return false;
    } finally {
      setDeletingId(null);
    }
  }

  function handleToggleCollapse(commentId: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  }

  function handleToggleCollapseAll() {
    if (collapsedIds.size > 0) {
      setCollapsedIds(new Set());
      return;
    }
    const next = new Set<string>();
    const collectParents = (nodes: readonly CommentView[]) => {
      for (const node of nodes) {
        if (node.replies && node.replies.length > 0) {
          next.add(node.id);
          collectParents(node.replies);
        }
      }
    };
    collectParents(comments);
    setCollapsedIds(next);
  }

  function handleCopyLink(commentId: string) {
    if (typeof window === "undefined") return;
    const url = buildCommentPermalink(window.location.href, commentId);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(url).catch(() => {});
    }
    window.history.replaceState(null, "", `#${commentElementId(commentId)}`);
    setHighlightedId(commentId);
    setCopiedId(commentId);
    window.setTimeout(() => {
      setCopiedId((current) => (current === commentId ? null : current));
    }, 2_000);
  }

  const totalCount = useMemo(() => countCommentTree(comments), [comments]);
  const discussionSummary = useMemo(
    () => analyzeDiscussion(comments, articleAuthorId),
    [comments, articleAuthorId],
  );
  const visibleComments = useMemo(
    () =>
      filterAndSortCommentTree({
        comments,
        sort,
        filter,
        viewerId,
        articleAuthorId,
      }),
    [comments, sort, filter, viewerId, articleAuthorId],
  );

  return (
    <section className="nw-comment-section" aria-labelledby="nw-comments-title">
      <h2 id="nw-comments-title">回应 / Comments</h2>
      {state === "loading" ? <p className="nw-m" role="status">正在载入评论……</p> : null}
      {state === "error" ? <p className="nw-notice-error" role="alert">{error}</p> : null}
      {state === "ready" && comments.length === 0 ? <p className="nw-m">还没有评论，欢迎留下第一条回应。</p> : null}
      {comments.length > 0 ? (
        <>
          <CommentDiscussionSummary
            locale={locale}
            summary={discussionSummary}
            onJumpToComment={(commentId) => {
              const ancestors = findAncestorCommentIds(comments, commentId);
              if (ancestors.length > 0) {
                setCollapsedIds((prev) => {
                  const next = new Set(prev);
                  for (const id of ancestors) next.delete(id);
                  return next;
                });
              }
              setHighlightedId(commentId);
              const el = typeof document !== "undefined" ? document.getElementById(commentElementId(commentId)) : null;
              el?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}
          />
          <CommentFilterToolbar
            locale={locale}
            totalCount={totalCount}
            sort={sort}
            onSortChange={setSort}
            filter={filter}
            onFilterChange={setFilter}
            hasArticleAuthor={Boolean(articleAuthorId)}
            isSignedIn={viewerId !== null}
            hasCollapsedThreads={collapsedIds.size > 0}
            onToggleCollapseAll={handleToggleCollapseAll}
          />
          {visibleComments.length === 0 ? (
            <p className="nw-m">
              {locale === "en" ? "No comments match the active filter." : "当前筛选条件下没有评论。"}
            </p>
          ) : (
            <div className="nw-comment-list">
              {visibleComments.map((comment) => (
                <CommentItem
                  key={comment.id}
                  comment={comment}
                  slug={slug}
                  locale={locale}
                  viewerId={viewerId}
                  articleAuthorId={articleAuthorId}
                  highlightedId={highlightedId}
                  collapsedIds={collapsedIds}
                  deletingId={deletingId}
                  copiedId={copiedId}
                  onToggleCollapse={handleToggleCollapse}
                  onCopyLink={handleCopyLink}
                  onEdit={edit}
                  onReply={replyToComment}
                  onDelete={removeComment}
                />
              ))}
            </div>
          )}
        </>
      ) : null}
      <h3>写下你的回应</h3>
      {signedOut ? <p className="nw-m">请先登录后再发表评论。 <Link href={"/sign-in?next=" + encodeURIComponent("/articles/" + slug)}>前往登录</Link></p> : null}
      <CommentComposer key={resetKey} resetKey={resetKey} formatNames={copy.format} onSubmit={submit} busy={busy} />
      {status ? <p role="status" className="nw-notice-status">{status}</p> : null}
      {error && state !== "error" ? <p className="nw-notice-error" role="alert">{error} {error.includes("登录") ? <Link href={"/sign-in?next=" + encodeURIComponent("/articles/" + slug)}>前往登录</Link> : null}</p> : null}
    </section>
  );
}
