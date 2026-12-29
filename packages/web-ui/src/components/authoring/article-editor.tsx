import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { apiErrorMessage, friendlyErrorMessage } from "@/lib/api-error.ts";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalExtensionComposer } from "@lexical/react/LexicalExtensionComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ClipboardDOMImportExtension } from "@lexical/clipboard";
import { $createCodeNode, CodeExtension } from "@lexical/code";
import { HistoryExtension } from "@lexical/history";
import { LinkExtension, TOGGLE_LINK_COMMAND } from "@lexical/link";
import { INSERT_ORDERED_LIST_COMMAND, INSERT_UNORDERED_LIST_COMMAND, ListExtension } from "@lexical/list";
import { $createHeadingNode, $createQuoteNode, RichTextExtension } from "@lexical/rich-text";
import { $setBlocksType } from "@lexical/selection";
import { $createParagraphNode, $getSelection, $insertNodes, $isRangeSelection, defineExtension, FORMAT_TEXT_COMMAND, REDO_COMMAND, UNDO_COMMAND, type ElementNode } from "lexical";
import { ArticleImageNode, $createArticleImageNode } from "./article-image-node.tsx";
import { WritingTools } from "./writing-tools.tsx";
import { WritingRecoveryController } from "@/lib/writing-recovery-controller.ts";
import { IndexedWritingRecoveryStore } from "@/lib/writing-recovery-store.ts";
import { writingRecoveryBoundary } from "@/lib/writing-recovery-boundary.ts";
import { recoveryProblem, WritingRecoveryFault } from "@/lib/writing-recovery-model.ts";
import { createNotificationTransport } from "@/lib/notification-transport.ts";
import { WritingSession, type WritingDraft, type WritingGuard } from "@/lib/writing-session.ts";
import { PromptDialog, type PromptDialogField } from "@/components/ui/prompt-dialog.tsx";
import { useConfirm } from "@/components/ui/confirm-dialog.tsx";
import { AUTHORING_ARTICLE_ID_PATTERN, AUTHORING_EXPECTED_ACTOR_HEADER, AUTHORING_NOT_FORWARDED_HEADER, isAuthoringLocale } from "@no-wave/web-http";
import { Link } from "@/lib/framework/link.tsx";
import { IDEMPOTENCY_KEY_HEADER, intentForAttempt, type PendingIntent } from "@/lib/idempotency-key.ts";
import type { WorkType } from "@/lib/content.ts";
import { sanitizeEditorHref } from "@/lib/editor-href.ts";
import { articleBlocksToLexicalEditorState, type LexicalEditorStateJson } from "@/lib/lexical-article-state.ts";
import { softBreaksAsNewlines } from "@/lib/lexical-newlines.ts";
import { floatingBandScrollPadding, type FloatingBand } from "@/lib/floating-bands.ts";
import {
  computeLiveWritingMetrics,
  formatSaveWhisper,
  isFocusModeShortcut,
  isProofPreviewShortcut,
  isSaveShortcut,
  isShortcutsHelpShortcut,
  shouldAutoSaveDraft,
} from "@/lib/writing-autosave.ts";
import { WHISPER_BAR_COPY } from "@/lib/creator-desk-copy.ts";
import {
  DEFAULT_CREATOR_RIGHTS_DRAFT,
  formatRightsBadgeSummary,
  readAuthorRightsDefaults,
  type CreatorRightsDraft,
} from "@/lib/creator-rights.ts";
import { tidyLexicalEditorState } from "@/lib/literary-craft.ts";
import { exportWritingText, writingDownloadName } from "@/lib/writing-backup.ts";
import {
  buildProofBlocks,
  extractManuscriptOutline,
} from "@/lib/writing-outline.ts";
import {
  computeWritingGoalProgress,
  readWritingGoal,
  writeWritingGoal,
} from "@/lib/editor-writing-goal.ts";
import { ArticleRevisionsPanel } from "./article-revisions-panel.tsx";
import { ArticleRightsPanel } from "./article-rights-panel.tsx";
import { ManuscriptOutlineDrawer } from "./manuscript-outline-drawer.tsx";
import { ManuscriptProofPreview } from "./manuscript-proof-preview.tsx";
import {
  EditorFormatSyncPlugin,
  FloatingFormatToolbar,
  INITIAL_EDITOR_FORMAT_STATE,
  MarkdownShortcutsPlugin,
  SlashCommandPlugin,
  type EditorFormatState,
} from "./editor-craft-plugins.tsx";
import { EditorShortcutsSheet, WritingGoalPanel } from "./editor-craft-drawers.tsx";
import { CraftStudioDrawer, type CraftStudioTab } from "./craft-studio-drawer.tsx";
import {
  TypewriterScrollPlugin,
  TypographyPolisherPlugin,
  type TypographyPolisherHandle,
} from "./editor-studio-plugins.tsx";
import { EDITOR_STUDIO_ACTION_EVENT } from "@/lib/command-palette/command-registry.ts";
import { getCraftStudioCopy } from "@/lib/editorial/craft-studio-copy.ts";

export type AuthoringArticle = {
  id: string;
  revision?: string;
  slug: string;
  title: string;
  summary: string;
  locale: string;
  workType: WorkType;
  status: "draft" | "published";
  contentBlocks: unknown[];
  contentBlocksVersion: number;
  updatedAt?: string;
  publishedAt?: string | null;
};

type ArticleEditorProps = {
  article: AuthoringArticle | null;
  viewerId: string | null;
  authorDisplayName?: string;
  focusMode?: boolean;
  onToggleFocusMode?: () => void;
  registerSaveBeforeLeave?: (fn: () => Promise<boolean>) => () => void;
  onSaved(article: AuthoringArticle): void;
  onDeleted(article: AuthoringArticle): void;
  onPendingChange(pending: boolean): void;
  onGuardChange(guard: WritingGuard): void;
};

const extensionDependencies = [
  RichTextExtension,
  HistoryExtension,
  ClipboardDOMImportExtension,
  LinkExtension,
  ListExtension,
  CodeExtension,
];

const editorTheme = {
  paragraph: "nw-lexical-paragraph",
  heading: { h2: "nw-lexical-heading-2", h3: "nw-lexical-heading-3", h4: "nw-lexical-heading-4" },
  quote: "nw-lexical-quote",
  list: { ol: "nw-lexical-ordered-list", ul: "nw-lexical-unordered-list", listitem: "nw-lexical-list-item" },
  text: { bold: "nw-lexical-bold", italic: "nw-lexical-italic", underline: "nw-lexical-underline", strikethrough: "nw-lexical-strikethrough", code: "nw-lexical-inline-code" },
  code: "nw-lexical-code",
};

function EditorStatePlugin({ onChange }: { onChange(state: LexicalEditorStateJson): void }) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    // Synchronize the hydrated runtime before tools capture exact node paths.
    // Lexical adds defaults and merges adjacent text during its initial parse.
    onChange(editor.getEditorState().toJSON() as LexicalEditorStateJson);
    return editor.registerUpdateListener(({ editorState }) => {
      onChange(editorState.toJSON() as LexicalEditorStateJson);
    });
  }, [editor, onChange]);
  return null;
}

/** Stroke icons for the format toolbar; decorative, the buttons carry the names. */
const toolIcon = {
  bullets: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="7" r="1.2" /><circle cx="5" cy="12" r="1.2" /><circle cx="5" cy="17" r="1.2" /><path d="M9.5 7H20M9.5 12H20M9.5 17H20" /></svg>,
  numbers: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h1.5V10M4 10h3M4 14.5h3l-3 4h3M10 7h10M10 12h10M10 17h10" /></svg>,
  link: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" /></svg>,
  image: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" /><circle cx="9" cy="10" r="1.6" /><path d="m3.5 17 5-4.5 4 3.5 3-2.5 5 4" /></svg>,
  code: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5" /></svg>,
  undo: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 8H15a5 5 0 0 1 0 10H8M9 8l3.5-3.5M9 8l3.5 3.5" /></svg>,
  redo: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 8H9a5 5 0 0 0 0 10h7M15 8l-3.5-3.5M15 8l-3.5 3.5" /></svg>,
};

function Toolbar({
  onStatus,
  onError,
  ask,
  toolbarRef,
  formatState,
  actionsRef,
}: {
  onStatus(message: string): void;
  onError(message: string): void;
  /**
   * Collects form values in a dialog instead of `window.prompt` (#195). Resolves
   * to `null` when the writer cancels, which is the same signal `prompt()`
   * returned — except that it also works in the WebViews that return `null` from
   * `prompt()` without ever showing it.
   */
  ask(kind: "link" | "image"): Promise<Record<string, string> | null>;
  /** The desk measures this bar to keep the caret clear of it. */
  toolbarRef: RefObject<HTMLDivElement | null>;
  /** Active block & inline format state for `aria-pressed` feedback (#506). */
  formatState: EditorFormatState;
  /** Shared bridge so floating/slash menus invoke the same link & image flows. */
  actionsRef: RefObject<{ addLink(): void; pickImage(): void } | null>;
}) {
  const [editor] = useLexicalComposerContext();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const setBlock = useCallback((createNode: () => ElementNode) => {
    editor.update(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) $setBlocksType(selection, createNode);
    });
  }, [editor]);

  const addLink = useCallback(async () => {
    const values = await ask("link");
    if (values === null) return;
    const href = sanitizeEditorHref(values.url ?? "");
    if (!href) {
      // The dialog validates its own fields; a URL that survives the dialog but
      // fails `sanitizeEditorHref` is a protocol the form cannot know about yet,
      // so it is reported in the same place the toolbar reports everything else
      // rather than in a modal the writer has to dismiss.
      onError("请输入有效的 HTTP(S) 链接或站内绝对路径。");
      return;
    }
    onError("");
    // `rel: null` on purpose: the article contract stores the address and the
    // marks, not the link's HTML attributes, and the reading page gives every
    // author link a `rel` of its own. Left to itself, Lexical stamps
    // `rel="noreferrer"` on the node — metadata the document cannot keep.
    editor.dispatchCommand(TOGGLE_LINK_COMMAND, { url: href, rel: null });
  }, [ask, editor, onError]);

  useEffect(() => {
    actionsRef.current = {
      addLink: () => {
        void addLink();
      },
      pickImage: () => {
        fileInput.current?.click();
      },
    };
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef, addLink]);

  async function uploadImage(file: File | undefined) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      onError("图片只支持 JPEG、PNG 与 WebP 格式。");
      return;
    }
    if (file.size < 1 || file.size > 8 * 1024 * 1024) {
      onError("单张图片大小必须大于 0 且不超过 8 MB。");
      return;
    }
    // Alt text and caption are asked for together, in one dialog, instead of in
    // two sequential `prompt()` calls — the second of which used to be the one
    // that could silently never appear.
    const values = await ask("image");
    if (values === null) return;
    const alt = values.alt ?? "";
    const caption = values.caption ?? "";
    if (!alt.trim() || alt.trim().length > 500) {
      onError("图片替代文本不能为空，且不得超过 500 字符。");
      return;
    }
    if (caption.length > 1000) {
      onError("图片说明不得超过 1000 字符。");
      return;
    }
    setUploading(true);
    onError("");
    onStatus("正在安全处理并上传图片……");
    try {
      const response = await fetch("/api/authoring/media", {
        method: "POST",
        headers: { "content-type": file.type, accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: file,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(apiErrorMessage(payload, "zh-CN", "图片上传失败，请稍后重试。"));
      }
      const data = typeof payload === "object" && payload !== null && "data" in payload
        ? (payload as { data?: unknown }).data : null;
      if (!data || typeof data !== "object" || !("src" in data) ||
        typeof (data as { src?: unknown }).src !== "string" ||
        !/^\/api\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test((data as { src: string }).src)) {
        throw new Error("上传服务返回了无效的图片地址。");
      }
      const src = (data as { src: string }).src;
      editor.update(() => {
        $insertNodes([$createArticleImageNode({ src, alt: alt.trim(), caption: caption.trim() })]);
      });
      onStatus("图片已上传并插入正文。");
    } catch (caught) {
      onStatus("");
      onError(friendlyErrorMessage(caught, "zh-CN", "图片上传失败，请稍后重试。"));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  return (
    <div className="nw-lexical-toolbar" role="toolbar" aria-label="富文本格式" ref={toolbarRef}>
      {/* 按功能分成五组：段落层级、列表、字形、插入、历史。可见字形尽量短，可访问名称保持完整中文。
          可访问名称同时带上可见字形：WCAG 2.5.3 要求名称包含屏幕上看得见的文字，
          语音控制才能按 “H2”“B” 这样的可见字形直接点中按钮。 */}
      <button type="button" aria-label="段落" title="段落" aria-pressed={formatState.blockType === "paragraph"} onClick={() => setBlock(() => $createParagraphNode())}><span aria-hidden="true">¶</span></button>
      <button type="button" aria-label="二级标题 H2" title="二级标题 H2" aria-pressed={formatState.blockType === "h2"} onClick={() => setBlock(() => $createHeadingNode("h2"))}><span aria-hidden="true">H2</span></button>
      <button type="button" aria-label="三级标题 H3" title="三级标题 H3" aria-pressed={formatState.blockType === "h3"} onClick={() => setBlock(() => $createHeadingNode("h3"))}><span aria-hidden="true">H3</span></button>
      <button type="button" aria-label="四级标题 H4" title="四级标题 H4" aria-pressed={formatState.blockType === "h4"} onClick={() => setBlock(() => $createHeadingNode("h4"))}><span aria-hidden="true">H4</span></button>
      <button type="button" aria-label="引用" title="引用" aria-pressed={formatState.blockType === "quote"} onClick={() => setBlock(() => $createQuoteNode())}><span aria-hidden="true" className="nw-tb-quote">“</span></button>
      <span className="nw-tb-sep" aria-hidden="true" />
      <button type="button" aria-label="无序列表" title="无序列表" aria-pressed={formatState.blockType === "ul"} onClick={() => editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)}>{toolIcon.bullets}</button>
      <button type="button" aria-label="有序列表" title="有序列表" aria-pressed={formatState.blockType === "ol"} onClick={() => editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)}>{toolIcon.numbers}</button>
      <span className="nw-tb-sep" aria-hidden="true" />
      <button type="button" aria-label="粗体 B" title="粗体 B" aria-pressed={formatState.bold} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold")}><strong aria-hidden="true">B</strong></button>
      <button type="button" aria-label="斜体 I" title="斜体 I" aria-pressed={formatState.italic} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "italic")}><em aria-hidden="true">I</em></button>
      <button type="button" aria-label="下划线 U" title="下划线 U" aria-pressed={formatState.underline} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "underline")}><u aria-hidden="true">U</u></button>
      <button type="button" aria-label="删除线 S" title="删除线 S" aria-pressed={formatState.strikethrough} onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "strikethrough")}><s aria-hidden="true">S</s></button>
      <span className="nw-tb-sep" aria-hidden="true" />
      <button type="button" aria-label="链接" title="链接" aria-pressed={formatState.link} onClick={() => { void addLink(); }}>{toolIcon.link}</button>
      <button type="button" aria-label={uploading ? "上传图片中……" : "插入图片"} title="插入图片" disabled={uploading} onClick={() => fileInput.current?.click()}>{toolIcon.image}</button>
      <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择要上传的图片" hidden onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void uploadImage(file); }} />
      <button type="button" aria-label="代码块" title="代码块" aria-pressed={formatState.blockType === "code"} onClick={() => setBlock(() => $createCodeNode())}>{toolIcon.code}</button>
      <span className="nw-tb-sep nw-tb-push" aria-hidden="true" />
      <button type="button" onClick={() => editor.dispatchCommand(UNDO_COMMAND, undefined)} aria-label="撤销" title="撤销">{toolIcon.undo}</button>
      <button type="button" onClick={() => editor.dispatchCommand(REDO_COMMAND, undefined)} aria-label="重做" title="重做">{toolIcon.redo}</button>
    </div>
  );
}

/** @param fallback — the message shown when the API did not say why it failed. */
function apiError(payload: unknown, fallback = "保存失败，请检查网络后重试。"): string {
  return apiErrorMessage(payload, "zh-CN", fallback);
}

function isSavedArticle(value: unknown): value is AuthoringArticle {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<AuthoringArticle>;
  // A 2xx with a partial article cannot safely retire a create key: the write
  // may have committed, but the editor cannot yet treat the result as a work.
  return typeof item.id === "string" && AUTHORING_ARTICLE_ID_PATTERN.test(item.id) &&
    typeof item.slug === "string" && item.slug.length <= 160 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug) &&
    typeof item.title === "string" && item.title.trim().length > 0 &&
    typeof item.summary === "string" && typeof item.locale === "string" && isAuthoringLocale(item.locale) &&
    workTypes.some(({ value: type }) => type === item.workType) &&
    (item.status === "draft" || item.status === "published") &&
    Array.isArray(item.contentBlocks) && item.contentBlocks.length > 0 &&
    (item.contentBlocksVersion === 0 || item.contentBlocksVersion === 1) &&
    (item.updatedAt === undefined || typeof item.updatedAt === "string") &&
    (item.publishedAt === undefined || item.publishedAt === null || typeof item.publishedAt === "string");
}

/** 小说 / 诗歌 / 其他文体 — the only three types a work can have (ADR 0054). */
const workTypes: { value: WorkType; label: string }[] = [
  { value: "novel", label: "小说" },
  { value: "poetry", label: "诗歌" },
  { value: "other", label: "其他文体" },
];

/**
 * The languages a work can be *written* in (#196).
 *
 * `zh-TW` is absent on purpose. The API and storage still support it, but the
 * desk does not offer it for a new work: `zh-CN` and `en` are the authored
 * editions. An existing `zh-TW` work keeps its locale through `retiredLocales`
 * below, so opening one does not silently migrate it.
 */
const authoringLocales: { value: string; label: string }[] = [
  { value: "zh-CN", label: "简体中文（zh-CN）" },
  { value: "en", label: "English (en)" },
];

const retiredLocales: Record<string, string> = { "zh-TW": "繁體中文（zh-TW，历史版本）" };

/**
 * The two things the editor used to ask for with `window.prompt` (#195). The
 * limits are the ones the API enforces — stated here so the writer is stopped
 * before the upload rather than after it.
 */
const LINK_FIELDS: readonly PromptDialogField[] = [
  {
    name: "url",
    label: "链接地址",
    maxLength: 2048,
    required: true,
    requiredMessage: "请填写链接地址。",
    placeholder: "https://…",
  },
];

const IMAGE_FIELDS: readonly PromptDialogField[] = [
  {
    name: "alt",
    label: "替代文本",
    maxLength: 500,
    required: true,
    requiredMessage: "图片替代文本不能为空。",
    hint: "描述图片内容，会读给使用屏幕阅读器的人。",
  },
  {
    name: "caption",
    label: "图片说明",
    maxLength: 1000,
    placeholder: "可留空",
  },
];

function collectPlainText(value: unknown): string {
  let result = "";
  function visit(node: unknown): void {
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    if (item.type === "text" && typeof item.text === "string") result += item.text;
    if (Array.isArray(item.children)) item.children.forEach(visit);
  }
  visit(value);
  return result;
}

type SaveTarget = "draft" | "publish";
type Draft = WritingDraft;
type PendingCreate = PendingIntent & { target: SaveTarget; mayHaveCommitted: boolean };
type LocaleChangeSave = { target: SaveTarget; article: AuthoringArticle; body: string; locale: string };

/** The public Web has zh-CN and English routes; legacy zh-TW has no Web route. */
function publicArticlePath(article: Pick<AuthoringArticle, "slug" | "locale">): string | null {
  if (article.locale !== "zh-CN" && article.locale !== "en") return null;
  return `${article.locale === "en" ? "/en" : ""}/articles/${encodeURIComponent(article.slug)}`;
}

/** Serialize once per attempt; a pending create retains these exact bytes. */
function saveBody(draft: Draft, target: SaveTarget, article: AuthoringArticle | null): string {
  return JSON.stringify({
    ...(article ? { slug: article.slug, ...(article.revision !== undefined ? { expectedRevision: article.revision } : {}) } : {}),
    title: draft.title.trim(),
    summary: draft.summary.trim(),
    locale: draft.locale,
    workType: draft.workType,
    // A soft line break is a newline inside the block's text: the article
    // contract keeps a block's text, and the API refuses the line-break node
    // the editor writes, so the break is spelled the way the contract stores
    // it. The block's structure is untouched — a break inside a heading stays
    // inside that heading.
    editorState: draft.editorState ? softBreaksAsNewlines(draft.editorState) : draft.editorState,
    contentBlocksVersion: 1,
    publish: target === "publish",
  });
}

function errorCode(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("error" in payload)) return null;
  const error = (payload as { error?: unknown }).error;
  return typeof error === "object" && error !== null && "code" in error &&
    typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : null;
}

export function ArticleEditor({
  article,
  viewerId,
  authorDisplayName = "",
  focusMode = false,
  onToggleFocusMode,
  registerSaveBeforeLeave,
  onSaved,
  onDeleted,
  onPendingChange,
  onGuardChange,
}: ArticleEditorProps) {
  const [initialState] = useState<LexicalEditorStateJson | null>(() => {
    try { return articleBlocksToLexicalEditorState(article?.contentBlocks); }
    catch { return null; }
  });
  const [editorState, setEditorState] = useState<LexicalEditorStateJson | null>(initialState);
  const [title, setTitle] = useState(article?.title ?? "");
  const [summary, setSummary] = useState(article?.summary ?? "");
  const [workType, setWorkType] = useState<WorkType>(article?.workType ?? "other");
  // An existing work keeps whatever locale it already has; a new one starts in
  // the interface's language rather than in a constant (#196).
  const [locale, setLocale] = useState<string>(article?.locale ?? "zh-CN");
  const [busy, setBusy] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoSaveEnabled, setAutoSaveEnabled] = useState(true);
  const [offline, setOffline] = useState(false);
  const [serverSavedAt, setServerSavedAt] = useState<number | null>(null);
  const [revisionVersion, setRevisionVersion] = useState(0);
  const [activeTrustDrawer, setActiveTrustDrawer] = useState<"none" | "revisions" | "rights" | "outline" | "goal" | "shortcuts" | "craft">("none");
  const [craftStudioTab, setCraftStudioTab] = useState<CraftStudioTab>("diagnostics");
  const [typewriterMode, setTypewriterMode] = useState(false);
  const typographyPolisherRef = useRef<TypographyPolisherHandle | null>(null);
  const craftCopy = getCraftStudioCopy(locale === "en" ? "en" : "zh-CN");
  useEffect(() => {
    function onStudioAction(event: Event) {
      const detail = (event as CustomEvent<{ action?: string }>).detail;
      const action = detail?.action;
      if (action === "open-craft-diagnostics") {
        setCraftStudioTab("diagnostics");
        setActiveTrustDrawer("craft");
      } else if (action === "open-typography-polisher") {
        setCraftStudioTab("typography");
        setActiveTrustDrawer("craft");
      } else if (action === "open-sprint-journal") {
        setCraftStudioTab("sprint");
        setActiveTrustDrawer("craft");
      } else if (action === "toggle-typewriter") {
        setTypewriterMode((prev) => !prev);
      }
    }
    window.addEventListener(EDITOR_STUDIO_ACTION_EVENT, onStudioAction);
    return () => window.removeEventListener(EDITOR_STUDIO_ACTION_EVENT, onStudioAction);
  }, []);
  const [proofMode, setProofMode] = useState(false);
  const [spotlightMode, setSpotlightMode] = useState(false);
  const [wordGoal, setWordGoal] = useState<number | null>(null);
  const [formatState, setFormatState] = useState<EditorFormatState>(INITIAL_EDITOR_FORMAT_STATE);
  const [selectedWords, setSelectedWords] = useState(0);
  const editorShellRef = useRef<HTMLDivElement>(null);
  const toolbarActionsRef = useRef<{ addLink(): void; pickImage(): void } | null>(null);
  const whisperGoalFillRef = useRef<HTMLDivElement | null>(null);
  const [rightsDraft, setRightsDraft] = useState<CreatorRightsDraft>(DEFAULT_CREATOR_RIGHTS_DRAFT);
  const [rightsDeclaredOnServer, setRightsDeclaredOnServer] = useState(false);
  const [proseIndent, setProseIndent] = useState(false);
  const [dismissedNewDraftCue, setDismissedNewDraftCue] = useState(false);
  const rightsDraftRef = useRef<CreatorRightsDraft>(DEFAULT_CREATOR_RIGHTS_DRAFT);
  const rightsDeclaredOnServerRef = useRef(false);
  const rightsCustomizedRef = useRef(false);
  const [isMac, setIsMac] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [confirmedReplay, setConfirmedReplay] = useState(false);
  const [signInHelp, setSignInHelp] = useState(false);
  const [hasPending, setHasPending] = useState(false);
  const inFlight = useRef(false);
  const autoSavingRef = useRef(false);
  const pending = useRef<PendingCreate | null>(null);
  // A successful create can finish before React has rendered the parent's new
  // article prop. The ref closes that gap so a fast second click is a PUT.
  const created = useRef<AuthoringArticle | null>(null);
  const blockedTarget = useRef<SaveTarget | null>(null);
  // Fields remain editable during a request. Keep their latest values outside
  // a stale async closure so success never claims later edits were saved.
  const latest = useRef<Draft>({ title, summary, locale, workType, editorState });
  const [session] = useState(() => new WritingSession(latest.current));
  const [guard, setGuard] = useState(session.getSnapshot());
  const baseArticle = useRef(article);
  useEffect(() => { baseArticle.current = article; }, [article]);
  const runtime = useRef<{ read(): Draft; apply(next: Draft): void } | null>(null);
  const [recoverySource] = useState(() => { try { return crypto.randomUUID(); } catch { return ""; } });
  const [recoveryStore] = useState(() => new IndexedWritingRecoveryStore());
  const [recoveryController] = useState(() => new WritingRecoveryController({
    store: recoveryStore,
    actor: createNotificationTransport().actor,
    snapshot: () => {
      const draft = runtime.current?.read() ?? latest.current;
      const base = baseArticle.current;
      return { draft, dirty: session.getSnapshot().dirty, base: { articleId: base?.id ?? null, locale: draft.locale, revision: base?.locale === draft.locale ? base.revision ?? null : null } };
    },
    apply: next => {
      if (!runtime.current || pending.current || inFlight.current) throw new WritingRecoveryFault("stale");
      runtime.current.apply(next);
    },
    identityLost: () => { setSignInHelp(true); setError("登录账户已变化或无法确认，旧标签已停止本机恢复和保存。请下载当前输入，重新载入后核对账户。"); },
    revoked: () => writingRecoveryBoundary().announce(recoverySource),
  }));
  const registerRecoveryRuntime = useCallback((read: () => Draft, apply: (next: Draft) => void) => {
    const bridge = { read, apply };
    runtime.current = bridge;
    return () => { if (runtime.current === bridge) runtime.current = null; };
  }, []);
  const guardCallback = useRef(onGuardChange);
  useEffect(() => { guardCallback.current = onGuardChange; }, [onGuardChange]);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  // The format bar and the action dock float over the prose, so the browser
  // has to be told to keep that much room free when it scrolls the caret into
  // view — otherwise the caret ends up behind the dock and the author cannot
  // see where they are writing. The bands are measured, not assumed: the bar
  // wraps to a second row at some widths and the dock grows a row when its
  // buttons do not fit.
  useEffect(() => {
    const root = document.documentElement;
    const measure = () => {
      const bands: FloatingBand[] = [];
      const toolbar = toolbarRef.current;
      if (toolbar) {
        bands.push({
          edge: "top",
          height: toolbar.getBoundingClientRect().height,
          inset: Number.parseFloat(getComputedStyle(toolbar).top) || 0,
        });
      }
      const dock = dockRef.current;
      if (dock) {
        bands.push({
          edge: "bottom",
          height: dock.getBoundingClientRect().height,
          inset: Number.parseFloat(getComputedStyle(dock).bottom) || 0,
        });
      }
      const padding = floatingBandScrollPadding(bands);
      root.style.setProperty("--nw-scroll-pad-top", `${padding.top}px`);
      root.style.setProperty("--nw-scroll-pad-bottom", `${padding.bottom}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (toolbarRef.current) observer?.observe(toolbarRef.current);
    if (dockRef.current) observer?.observe(dockRef.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      root.style.removeProperty("--nw-scroll-pad-top");
      root.style.removeProperty("--nw-scroll-pad-bottom");
    };
  }, []);
  const reportGuard = useCallback((next = session.update(latest.current)) => {
    setGuard(next);
    guardCallback.current(next);
    recoveryController.noteChange();
  }, [session, recoveryController]);
  const getDraft = useCallback(() => latest.current, []);
  const changeDraft = useCallback((next: Draft) => {
    latest.current = next;
    setTitle(next.title);
    setSummary(next.summary);
    setLocale(next.locale);
    setWorkType(next.workType);
    setEditorState(next.editorState);
    reportGuard();
  }, [reportGuard]);
  // One dialog, whichever the toolbar asked for. The resolver is held in a ref
  // rather than state: it is not rendered, and recreating it would drop the
  // pending promise.
  const [askKind, setAskKind] = useState<"link" | "image" | null>(null);
  const askResolver = useRef<((values: Record<string, string> | null) => void) | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const ask = useCallback((kind: "link" | "image") => new Promise<Record<string, string> | null>((resolve) => {
    askResolver.current = resolve;
    setAskKind(kind);
  }), []);
  const settleAsk = useCallback((values: Record<string, string> | null) => {
    const resolve = askResolver.current;
    askResolver.current = null;
    setAskKind(null);
    resolve?.(values);
  }, []);

  const extension = useMemo(() => initialState ? defineExtension({
    name: "@no-wave/article-authoring",
    namespace: "no-wave-article-authoring",
    dependencies: extensionDependencies,
    nodes: [ArticleImageNode],
    theme: editorTheme,
    $initialEditorState: JSON.stringify(initialState),
  }) : null, [initialState]);

  const onEditorChange = useCallback((next: LexicalEditorStateJson) => {
    latest.current.editorState = next;
    setEditorState(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    reportGuard();
  }, [reportGuard]);

  function clearPending() {
    pending.current = null;
    blockedTarget.current = null;
    setHasPending(false);
    onPendingChange(false);
  }

  /**
   * Resolve one request. A create holds its key and original bytes until a
   * well-formed success or an explicit discard; updates remain ordinary PUTs.
   */
  async function performSave(target: SaveTarget, currentArticle: AuthoringArticle | null, body: string, create: PendingCreate | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setSignInHelp(false);
    setStatus("");
    setConfirmedReplay(false);
    let dispatched = false;
    try {
      // When opted in, durably mark uncertainty before sending any write. The
      // cache stores text only: not this request's bytes, key, target or retry.
      await recoveryController.beforeServerWrite();
      dispatched = true;
      const response = await fetch(currentArticle ? `/api/authoring/articles/${encodeURIComponent(currentArticle.id)}` : "/api/authoring/articles", {
        method: currentArticle ? "PUT" : "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...(create && viewerId ? {
            [IDEMPOTENCY_KEY_HEADER]: create.key,
            [AUTHORING_EXPECTED_ACTOR_HEADER]: encodeURIComponent(viewerId),
          } : {}),
        },
        credentials: "same-origin",
        cache: "no-store",
        body,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const code = errorCode(payload);
        if (create) {
          // HTTP status alone cannot prove a write did not happen: even a 400
          // could come from response assembly after commit. Only a same-origin
          // proxy rejection explicitly marked *not forwarded* proves this one
          // attempt did not write; an earlier ambiguous attempt still matters.
          const rejectedBeforeWrite = response.headers.get(AUTHORING_NOT_FORWARDED_HEADER) === "1";
          if (rejectedBeforeWrite && !create.mayHaveCommitted) {
            await recoveryController.confirmServerWrite();
            clearPending();
            setError(apiError(payload));
            return;
          }
          if (response.status === 401) {
            create.mayHaveCommitted = true;
            setSignInHelp(true);
            setError("登录状态已失效；请在新标签页登录原账户，再返回确认上次保存。");
          } else if (response.status === 409 && code === "ACCOUNT_CHANGED") {
            create.mayHaveCommitted = true;
            setSignInHelp(true);
            setError("登录账户已变化；请在新标签页登录原账户，再返回确认上次保存。");
          } else if (response.status === 409) {
            create.mayHaveCommitted = true;
            setError("上次保存的请求与已有记录冲突。请先核对作品列表，再决定是否放弃这次未确认的请求。");
          } else if (response.status === 400) {
            create.mayHaveCommitted = true;
            setError(`${apiError(payload)} 上次保存是否已创建仍需确认；请先核对作品列表。`);
          } else {
            create.mayHaveCommitted = true;
            setError("暂时无法确认作品是否已创建。请确认上次保存，或先核对作品列表。");
          }
          return;
        }
        if (code === "ARTICLE_VERSION_CONFLICT") throw new Error("作品已在其他窗口或导入中更新，本次保存未写入。当前草稿仍保留，请先复制备份，再重新打开最新作品进行合并。");
        throw new Error(apiError(payload));
      }
      const data = typeof payload === "object" && payload !== null && "data" in payload ? (payload as { data?: unknown }).data : null;
      // A plausible response for another language is not confirmation of the
      // submitted edition. Keep a create's exact retry intent until it matches.
      const requestedLocale = (JSON.parse(body) as { locale: string }).locale;
      if (!isSavedArticle(data) || data.locale !== requestedLocale) {
        if (create) {
          create.mayHaveCommitted = true;
          setError("暂时无法确认作品是否已创建：保存响应格式不正确。请确认上次保存。");
          return;
        }
        throw new Error("API 响应格式不正确，作品可能已保存，请刷新列表核对。");
      }
      if (currentArticle && data.id !== currentArticle.id) throw new Error("保存响应不属于当前作品，请核对服务器版本；当前输入仍保留。");
      const hasLaterEdits = saveBody(latest.current, target, currentArticle) !== body;
      const hasOtherAction = !!create && blockedTarget.current !== null && blockedTarget.current !== target;
      const replayed = create?.mayHaveCommitted === true;
      if (create) {
        created.current = data;
        clearPending();
      }
      if (replayed) {
        try {
          reportGuard(session.acknowledge({ title: data.title, summary: data.summary, locale: data.locale, workType: data.workType, editorState: articleBlocksToLexicalEditorState(data.contentBlocks) }));
        } catch { /* An unsupported current server version cannot acknowledge this editor. */ }
      } else reportGuard(session.acknowledge(JSON.parse(body) as Draft));
      baseArticle.current = data;
      setServerSavedAt(Date.now());
      onSaved(data);
      await recoveryController.confirmServerWrite();
      // Best-effort server-side manuscript revision snapshot for History & Diff.
      const savedDraft = latest.current;
      if (savedDraft.editorState) {
        const snapshotReason =
          target === "publish"
            ? "pre_publish"
            : autoSavingRef.current
              ? "autosave"
              : "manual_save";
        void fetch("/api/authoring/trust", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            origin: window.location.origin,
          },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({
            intent: "create_revision",
            articleId: data.id,
            locale: data.locale,
            title: data.title,
            summary: data.summary,
            workType: data.workType,
            contentJson: JSON.stringify(savedDraft.editorState),
            plainText: collectPlainText(savedDraft.editorState.root),
            snapshotReason,
          }),
        })
          .then((res) => {
            if (res.ok) setRevisionVersion((v) => v + 1);
          })
          .catch(() => {
            // Optional revision snapshot failure never blocks or spoils a successful save.
          });
      }
      // Best-effort auto-persist of staged/default originality & copyright declaration
      // when publishing or when the author explicitly pre-configured rights before first save.
      if (!rightsDeclaredOnServerRef.current && (target === "publish" || rightsCustomizedRef.current)) {
        const stagedRights = rightsDraftRef.current;
        void fetch("/api/authoring/trust", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            origin: window.location.origin,
          },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({
            intent: "save_rights",
            articleId: data.id,
            slug: data.slug,
            originalityKind: stagedRights.originalityKind,
            licenseCode: stagedRights.licenseCode,
            allowReprint: stagedRights.allowReprint,
            allowAiTraining: stagedRights.allowAiTraining,
            firstPublishedNote: stagedRights.firstPublishedNote,
            sourceAttribution: stagedRights.sourceAttribution,
            rightsStatement: stagedRights.rightsStatement,
          }),
        })
          .then((res) => {
            if (res.ok) {
              rightsDeclaredOnServerRef.current = true;
              rightsCustomizedRef.current = false;
              setRightsDeclaredOnServer(true);
            }
          })
          .catch(() => {
            // Optional rights persistence never blocks or spoils a successful save.
          });
      }
      // A replay returns the *current* resource, which another tab may have
      // changed after the original create. Do not say this editor's snapshot
      // was just saved over those changes.
      const publicPath = publicArticlePath(data);
      const address = publicPath ? `作品地址：${publicPath}` : "该语言暂无公开网页地址。";
      const completion = replayed
        ? `上次创建已确认。服务器返回的是当前版本，若曾在其他页面修改，请先核对再保存。${address}`
        : currentArticle?.status === "published" && target === "draft"
          ? "作品已撤销发布，所有语言版本转为草稿，公开页面已不可访问；重新发布即可恢复同一地址。"
          : `${data.status === "published" ? "作品已发布。" : "草稿已保存。"} ${address}`;
      setConfirmedReplay(replayed);
      setStatus(`${completion}${hasLaterEdits || saveBody(latest.current, target, currentArticle) !== body ? " 当前修改尚未保存，请再次保存或发布。" : hasOtherAction ? " 所选操作尚未执行，请再次保存或发布。" : ""}`);
    } catch (caught) {
      if (!dispatched) {
        if (create && !create.mayHaveCommitted) clearPending();
        setError(recoveryProblem(caught));
      } else if (create) {
        create.mayHaveCommitted = true;
        setError("暂时无法确认作品是否已创建。你可以点下方「确认上次保存」，或先核对作品列表。");
      } else {
        setError(friendlyErrorMessage(caught, "zh-CN", "保存失败，请重试。"));
      }
    } finally {
      inFlight.current = false;
      autoSavingRef.current = false;
      setBusy(false);
      setAutoSaving(false);
    }
  }

  /** Save the state the button asks for, without changing a pending intent. */
  async function save(target: SaveTarget) {
    if (inFlight.current) return;
    const draft = latest.current;
    if (!draft.title.trim()) { setError("请填写作品标题。"); return; }
    if (!draft.editorState) { setError("编辑器内容尚未初始化，请重新载入页面。"); return; }
    if (!collectPlainText(draft.editorState.root).trim()) { setError("请先输入正文内容。"); return; }
    const currentArticle = article ?? created.current;
    const body = saveBody(draft, target, currentArticle);
    if (currentArticle) {
      // A PUT to another locale upserts a translation of the same article; if
      // that translation already exists it replaces its text. Never do that as
      // a surprising consequence of changing a dropdown.
      if (draft.locale !== currentArticle.locale) {
        void askLocale({ target, article: currentArticle, body, locale: draft.locale });
      } else {
        await performSave(target, currentArticle, body, null);
      }
      return;
    }
    if (!viewerId) { setError("无法确认当前登录账户，请重新载入写作台后再保存。"); return; }
    let intent: PendingIntent | null;
    try { intent = intentForAttempt(pending.current, body); } catch {
      setError("无法生成安全的保存标识，请检查浏览器安全设置后重试。");
      return;
    }
    if (!intent) {
      blockedTarget.current = target;
      setSignInHelp(false);
      setError("上次保存可能已经创建作品；当前内容或操作已改变。请先确认上次保存，当前编辑会保留。");
      return;
    }
    const create = pending.current ?? { ...intent, target, mayHaveCommitted: false };
    pending.current = create;
    setHasPending(true);
    onPendingChange(true);
    await performSave(target, null, create.payload, create);
  }

  function retryPending() {
    const create = pending.current;
    if (!create || inFlight.current) return;
    void performSave(create.target, null, create.payload, create);
  }

  /**
   * Delete the open work.
   *
   * The API soft-deletes it: the row stays, the work leaves every list, and the
   * recycle bin is where it goes. The confirmation therefore has to say three
   * things rather than one — what happens now (the desk and the public page lose
   * it at once), how far the author can undo it (the recycle bin, until the
   * sweep), and what undoing it later cannot save (the comments under it). It
   * used to promise "无法恢复"; with a recycle bin behind the button, that was a
   * lie the desk was telling about its own feature.
   */
  async function destroy() {
    if (!article) return;
    const confirmed = await confirm({
      title: `删除《${article.title}》？`,
      description: "作品的所有语言版本会立刻从写作台移除，已发布的页面也会立即不可访问。\n"
        + "删除后可在回收站还原所有版本，但到期自动清除时，这篇作品下的评论会一起消失。",
      confirmLabel: "确认删除",
      tone: "danger",
    });
    if (!confirmed) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch(`/api/authoring/articles/${encodeURIComponent(article.id)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiError(payload, "删除失败，请检查网络后重试。"));
      onDeleted(article);
    } catch (caught) {
      setError(friendlyErrorMessage(caught, "zh-CN", "删除失败，请重试。"));
    } finally {
      setBusy(false);
    }
  }

  // The address a published work lives at, or null for a draft. Computed once so
  // the withdrawal dialog and the desk's link cannot disagree about it.
  const articlePublicPath = article ? publicArticlePath(article) : null;

  /**
   * Abandon a request whose outcome is unknown.
   *
   * This is the one confirmation on the desk that warns about a duplicate rather
   * than a loss: the request may have created the work, and saving again after
   * giving up on it would create a second one. Not destructive to the text —
   * which is why it is not `tone: "danger"` — but not something to click through
   * either.
   */
  async function discardPending() {
    const confirmed = await confirm({
      title: "放弃未确认的保存？",
      description: "上次请求可能已经创建作品。放弃后再次保存可能产生重复作品，请先核对作品列表；当前输入不会被清空。",
      confirmLabel: "确认放弃",
    });
    if (!confirmed) return;
    clearPending();
    setError("");
    setSignInHelp(false);
  }

  /**
   * Saving into another language's edition overwrites that edition's title and
   * body, so a dropdown change is confirmed as a write rather than treated as a
   * view. Cancelling must leave the other edition untouched.
   */
  async function askLocale(change: LocaleChangeSave) {
    const confirmed = await confirm({
      title: "保存到其他语言？",
      description: `将内容保存到 ${change.locale} 版本，不会删除当前版本；如果目标语言已有版本，它的标题和正文会被覆盖。发布状态对所有语言版本生效。`,
      confirmLabel: "确认保存",
    });
    if (confirmed) await performSave(change.target, change.article, change.body, null);
  }

  /**
   * Withdraw a published work: the address stops serving it and readers lose it
   * where they left it, so the desk asks first.
   *
   * The dialog names the address that goes dark and says the text is kept, which
   * is the difference between "withdraw" and "delete" that a one-line browser
   * `confirm()` could not carry.
   */
  async function withdraw() {
    if (!article) return;
    const confirmed = await confirm({
      title: "撤销发布？",
      description: `撤销发布后，${articlePublicPath ?? "该作品"} 的所有语言版本转为草稿，读者不能再访问（内容会保留在写作台）。`,
      confirmLabel: "确认撤销发布",
    });
    if (confirmed) void save("draft");
  }

  const activeArticle = article ?? created.current;
  const activeArticleId = activeArticle?.id ?? null;
  const activeArticleSlug = activeArticle?.slug ?? null;
  const activeArticleStatus = activeArticle?.status ?? null;

  const liveMetrics = useMemo(
    () => computeLiveWritingMetrics(editorState),
    [editorState],
  );

  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  useEffect(() => {
    if (typeof navigator !== "undefined") {
      setIsMac(/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent));
      setOffline(navigator.onLine === false);
    }
    const handleOnline = () => setOffline(false);
    const handleOffline = () => setOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Global Cmd+S / Ctrl+S save shortcut and Cmd+Shift+F / Ctrl+Shift+F Focus Mode shortcut.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isSaveShortcut(event)) {
        event.preventDefault();
        if (inFlight.current || hasPending) return;
        const target: SaveTarget =
          (baseArticle.current ?? created.current)?.status === "published" ? "publish" : "draft";
        void saveRef.current(target);
        return;
      }
      if (isFocusModeShortcut(event) && onToggleFocusMode) {
        event.preventDefault();
        onToggleFocusMode();
        return;
      }
      if (isProofPreviewShortcut(event)) {
        event.preventDefault();
        setProofMode((prev) => !prev);
        return;
      }
      if (isShortcutsHelpShortcut(event)) {
        event.preventDefault();
        setActiveTrustDrawer((prev) => (prev === "shortcuts" ? "none" : "shortcuts"));
        return;
      }
      if (
        event.key === "Escape" &&
        !askKind &&
        (activeTrustDrawer === "shortcuts" ||
          activeTrustDrawer === "goal" ||
          activeTrustDrawer === "outline")
      ) {
        event.preventDefault();
        setActiveTrustDrawer("none");
        return;
      }
      if (event.key === "Escape" && proofMode) {
        event.preventDefault();
        setProofMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasPending, onToggleFocusMode, proofMode, activeTrustDrawer, askKind]);

  // Silent debounced auto-save for existing drafts (never silently mutates published articles).
  useEffect(() => {
    if (
      !shouldAutoSaveDraft({
        autoSaveEnabled,
        articleId: activeArticleId,
        articleStatus: activeArticleStatus,
        dirty: guard.dirty,
        saving: busy,
        lockedByPendingCreate: hasPending,
        offline,
        title,
      })
    ) {
      return;
    }
    // Avoid auto-saving across a locale switch without explicit author confirmation.
    if (activeArticle && locale !== activeArticle.locale) return;

    const timer = window.setTimeout(() => {
      if (inFlight.current || !latest.current.editorState) return;
      if (!collectPlainText(latest.current.editorState.root).trim()) return;
      autoSavingRef.current = true;
      setAutoSaving(true);
      void saveRef.current("draft");
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [
    autoSaveEnabled,
    activeArticle,
    activeArticleId,
    activeArticleStatus,
    guard.dirty,
    guard.revision,
    busy,
    hasPending,
    offline,
    title,
    locale,
  ]);

  // Allow workspace leave/sign-out dialogs to offer "先保存草稿再继续".
  useEffect(() => {
    if (!registerSaveBeforeLeave) return;
    return registerSaveBeforeLeave(async () => {
      if (inFlight.current || hasPending) return false;
      const target: SaveTarget =
        (baseArticle.current ?? created.current)?.status === "published" ? "publish" : "draft";
      await saveRef.current(target);
      return !session.getSnapshot().dirty;
    });
  }, [registerSaveBeforeLeave, hasPending, session]);

  const recoverySnapshot = useSyncExternalStore(
    recoveryController.subscribe,
    recoveryController.getSnapshot,
    recoveryController.getServerSnapshot,
  );
  const localCachedAt = recoverySnapshot.status === "ready" ? recoverySnapshot.savedAt : null;

  // Hydrate per-author default rights preferences and prose indent preference on client mount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!activeArticleId && !rightsCustomizedRef.current) {
      const defaults = readAuthorRightsDefaults(window.localStorage, viewerId);
      rightsDraftRef.current = defaults;
      setRightsDraft(defaults);
    }
    try {
      const savedIndent = window.localStorage.getItem("nw:desk-prose-indent");
      if (savedIndent === "1") setProseIndent(true);
      const savedSpotlight = window.localStorage.getItem("nw:desk-spotlight");
      if (savedSpotlight === "1") setSpotlightMode(true);
    } catch {
      // Ignore storage access errors in private mode.
    }
    setWordGoal(readWritingGoal(window.localStorage, activeArticleId ?? "new"));
  }, [viewerId, activeArticleId]);

  const toggleSpotlightMode = useCallback(() => {
    setSpotlightMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("nw:desk-spotlight", next ? "1" : "0");
      } catch {
        // Ignore storage access errors.
      }
      return next;
    });
  }, []);

  const handleSetWordGoal = useCallback(
    (next: number | null) => {
      setWordGoal(next);
      if (typeof window !== "undefined") {
        writeWritingGoal(window.localStorage, activeArticleId ?? "new", next);
      }
    },
    [activeArticleId],
  );

  const goalProgress = useMemo(
    () => computeWritingGoalProgress(liveMetrics.words, wordGoal),
    [liveMetrics.words, wordGoal],
  );

  useEffect(() => {
    if (whisperGoalFillRef.current && goalProgress) {
      whisperGoalFillRef.current.style.setProperty("--nw-goal-pct", `${goalProgress.percent}%`);
    }
  }, [goalProgress]);

  const manuscriptOutline = useMemo(
    () => extractManuscriptOutline(editorState),
    [editorState],
  );

  const proofBlocks = useMemo(
    () => (proofMode ? buildProofBlocks(editorState) : []),
    [proofMode, editorState],
  );

  const jumpToHeading = useCallback((headingIndex: number) => {
    setProofMode(false);
    const root = editorShellRef.current;
    if (!root) return;
    const headings = root.querySelectorAll("h2, h3, h4");
    const target = headings[headingIndex];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const handleRightsDraftChange = useCallback((next: CreatorRightsDraft) => {
    rightsDraftRef.current = next;
    rightsCustomizedRef.current = true;
    setRightsDraft(next);
  }, []);

  const handleDeclaredOnServerChange = useCallback((declared: boolean) => {
    rightsDeclaredOnServerRef.current = declared;
    setRightsDeclaredOnServer(declared);
  }, []);

  const toggleProseIndent = useCallback(() => {
    setProseIndent((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("nw:desk-prose-indent", next ? "1" : "0");
      } catch {
        // Ignore storage access errors.
      }
      return next;
    });
  }, []);

  const tidyPunctuation = useCallback(() => {
    if (busy || hasPending) return;
    const current = runtime.current?.read() ?? latest.current;
    const result = tidyLexicalEditorState(current.editorState);
    if (result.changes === 0 || !result.nextState) {
      setStatus(WHISPER_BAR_COPY.tidyNoChanges);
      return;
    }
    const nextDraft: Draft = { ...current, editorState: result.nextState };
    if (runtime.current) {
      runtime.current.apply(nextDraft);
    } else {
      changeDraft(nextDraft);
    }
    setStatus(WHISPER_BAR_COPY.tidySuccess(result.changes));
  }, [busy, hasPending, changeDraft]);

  const exportMarkdown = useCallback(() => {
    const current = runtime.current?.read() ?? latest.current;
    const markdown = exportWritingText(current, "markdown");
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = writingDownloadName(current.title, "md");
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    setStatus(WHISPER_BAR_COPY.exportedMarkdownNotice);
  }, []);

  const scrollToLocalRecovery = useCallback(() => {
    const target = document.querySelector(".nw-writing-recovery");
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const whisper = useMemo(
    () =>
      formatSaveWhisper({
        saving: busy,
        autoSaving,
        dirty: guard.dirty,
        offline,
        localCachedAt,
        serverSavedAt,
        hasArticle: Boolean(activeArticleId),
        isMac,
      }),
    [busy, autoSaving, guard.dirty, offline, localCachedAt, serverSavedAt, activeArticleId, isMac],
  );

  const rightsBadgeSummary = useMemo(
    () => formatRightsBadgeSummary(rightsDraft),
    [rightsDraft],
  );

  const showNewDraftCue =
    !activeArticleId &&
    guard.dirty &&
    recoverySnapshot.status === "off" &&
    !dismissedNewDraftCue;

  const readEditorStateJson = useCallback(() => {
    const current = runtime.current?.read() ?? latest.current;
    return JSON.stringify(current.editorState ?? {});
  }, []);

  const restoreFromRevision = useCallback(
    (rev: {
      readonly title: string;
      readonly summary: string;
      readonly workType: WorkType;
      readonly editorState: LexicalEditorStateJson;
    }) => {
      const nextDraft: Draft = {
        title: rev.title,
        summary: rev.summary,
        locale: latest.current.locale,
        workType: rev.workType,
        editorState: rev.editorState,
      };
      if (runtime.current) {
        runtime.current.apply(nextDraft);
      } else {
        changeDraft(nextDraft);
      }
    },
    [changeDraft],
  );

  if (!initialState || !extension) {
    return <p className="nw-notice-error" role="alert">此作品含有当前编辑器尚不支持的内容块（例如带署名的引用）。没有修改任何内容；请先返回作品列表。</p>;
  }

  const currentWorkTypeLabel =
    workTypes.find((item) => item.value === workType)?.label ?? "随笔";

  return (
    <section
      className="nw-article-editor"
      data-focus-mode={focusMode ? "true" : undefined}
      aria-label="作品编辑器"
    >
      <div className="nw-writing-whisper-bar" role="region" aria-label={WHISPER_BAR_COPY.ariaBar}>
        <span className="nw-whisper-status" data-tone={whisper.tone} role="status">
          <i className="nw-whisper-dot" aria-hidden="true" />
          {whisper.text}
        </span>
        <span className="nw-whisper-metrics">
          {selectedWords > 0
            ? WHISPER_BAR_COPY.formatSelectionMetrics(selectedWords, liveMetrics.words)
            : WHISPER_BAR_COPY.formatMetrics(
                liveMetrics.words,
                liveMetrics.paragraphs,
                liveMetrics.readingMinutes,
              )}
        </span>
        <div className="nw-whisper-controls">
          <label className="nw-whisper-autosave">
            <input
              type="checkbox"
              checked={autoSaveEnabled}
              onChange={(event) => setAutoSaveEnabled(event.target.checked)}
            />
            {WHISPER_BAR_COPY.autoSave}
          </label>
          {workType !== "poetry" ? (
            <button
              type="button"
              className="nw-whisper-btn"
              aria-pressed={proseIndent}
              onClick={toggleProseIndent}
            >
              {WHISPER_BAR_COPY.proseIndent}
            </button>
          ) : null}
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={spotlightMode}
            onClick={toggleSpotlightMode}
            title={WHISPER_BAR_COPY.spotlightTitle}
          >
            {WHISPER_BAR_COPY.spotlight}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={typewriterMode}
            onClick={() => setTypewriterMode((prev) => !prev)}
            title={craftCopy.typewriterTitle}
          >
            {craftCopy.typewriterButton}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={activeTrustDrawer === "craft"}
            onClick={() =>
              setActiveTrustDrawer((prev) => (prev === "craft" ? "none" : "craft"))
            }
          >
            {craftCopy.whisperButton}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={activeTrustDrawer === "goal" || goalProgress !== null}
            onClick={() =>
              setActiveTrustDrawer((prev) => (prev === "goal" ? "none" : "goal"))
            }
          >
            {goalProgress
              ? goalProgress.reached
                ? WHISPER_BAR_COPY.wordGoalReached(goalProgress.goal)
                : WHISPER_BAR_COPY.wordGoalActive(goalProgress.words, goalProgress.goal)
              : WHISPER_BAR_COPY.wordGoal}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            disabled={busy || hasPending}
            onClick={tidyPunctuation}
          >
            {WHISPER_BAR_COPY.tidyPunctuation}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={activeTrustDrawer === "outline"}
            onClick={() =>
              setActiveTrustDrawer((prev) => (prev === "outline" ? "none" : "outline"))
            }
          >
            {WHISPER_BAR_COPY.outline}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={proofMode}
            onClick={() => setProofMode((prev) => !prev)}
            title={isMac ? WHISPER_BAR_COPY.proofTitleMac : WHISPER_BAR_COPY.proofTitleWin}
          >
            {proofMode ? WHISPER_BAR_COPY.exitProofPreview : WHISPER_BAR_COPY.proofPreview}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={activeTrustDrawer === "revisions"}
            onClick={() =>
              setActiveTrustDrawer((prev) => (prev === "revisions" ? "none" : "revisions"))
            }
          >
            {WHISPER_BAR_COPY.revisions}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={activeTrustDrawer === "rights"}
            onClick={() =>
              setActiveTrustDrawer((prev) => (prev === "rights" ? "none" : "rights"))
            }
          >
            {WHISPER_BAR_COPY.rights}
          </button>
          <button
            type="button"
            className="nw-whisper-btn"
            aria-pressed={activeTrustDrawer === "shortcuts"}
            onClick={() =>
              setActiveTrustDrawer((prev) => (prev === "shortcuts" ? "none" : "shortcuts"))
            }
            title={isMac ? WHISPER_BAR_COPY.shortcutsTitleMac : WHISPER_BAR_COPY.shortcutsTitleWin}
          >
            {WHISPER_BAR_COPY.shortcutsButton}
          </button>
          {onToggleFocusMode ? (
            <button
              type="button"
              className="nw-whisper-btn nw-whisper-focus-btn"
              aria-pressed={focusMode}
              onClick={onToggleFocusMode}
              title={isMac ? WHISPER_BAR_COPY.focusTitleMac : WHISPER_BAR_COPY.focusTitleWin}
            >
              {focusMode ? WHISPER_BAR_COPY.exitFocus : WHISPER_BAR_COPY.enterFocus}
            </button>
          ) : null}
        </div>
        {goalProgress ? (
          <div className="nw-whisper-goal-track" aria-hidden="true">
            <div
              ref={whisperGoalFillRef}
              className="nw-goal-fill"
              data-reached={goalProgress.reached ? "true" : undefined}
            />
          </div>
        ) : null}
      </div>

      {showNewDraftCue ? (
        <div className="nw-new-draft-cue">
          <span>{WHISPER_BAR_COPY.newDraftCueText(isMac ? "⌘S" : "Ctrl+S")}</span>
          <div className="nw-new-draft-cue-actions">
            <button
              type="button"
              className="nw-whisper-btn"
              disabled={busy}
              onClick={() => void save("draft")}
            >
              {WHISPER_BAR_COPY.saveCloudDraftNow}
            </button>
            <button
              type="button"
              className="nw-whisper-btn"
              onClick={scrollToLocalRecovery}
            >
              {WHISPER_BAR_COPY.openLocalRecovery}
            </button>
            <button
              type="button"
              className="nw-whisper-btn"
              onClick={() => setDismissedNewDraftCue(true)}
            >
              {WHISPER_BAR_COPY.dismissCue}
            </button>
          </div>
        </div>
      ) : null}

      {activeTrustDrawer === "revisions" ? (
        <ArticleRevisionsPanel
          articleId={activeArticleId}
          locale={(locale === "zh-TW" || locale === "en" ? locale : "zh-CN")}
          currentTitle={title}
          currentSummary={summary}
          currentWorkType={workType}
          currentPlainText={liveMetrics.plainText}
          readEditorStateJson={readEditorStateJson}
          onRestoreRevision={restoreFromRevision}
          revisionVersion={revisionVersion}
        />
      ) : null}

      {activeTrustDrawer === "rights" ? (
        <ArticleRightsPanel
          articleId={activeArticleId}
          articleSlug={activeArticleSlug}
          viewerId={viewerId}
          locale={(locale === "zh-TW" || locale === "en" ? locale : "zh-CN")}
          workType={workType}
          title={title}
          summary={summary}
          plainText={liveMetrics.plainText}
          authorDisplayName={authorDisplayName}
          draft={rightsDraft}
          onDraftChange={handleRightsDraftChange}
          declaredOnServer={rightsDeclaredOnServer}
          onDeclaredOnServerChange={handleDeclaredOnServerChange}
        />
      ) : null}

      {activeTrustDrawer === "outline" ? (
        <ManuscriptOutlineDrawer
          outline={manuscriptOutline}
          onJumpToHeading={jumpToHeading}
          onClose={() => setActiveTrustDrawer("none")}
        />
      ) : null}

      {activeTrustDrawer === "goal" ? (
        <WritingGoalPanel
          words={liveMetrics.words}
          goal={wordGoal}
          onSetGoal={handleSetWordGoal}
          onClose={() => setActiveTrustDrawer("none")}
        />
      ) : null}

      {activeTrustDrawer === "shortcuts" ? (
        <EditorShortcutsSheet
          isMac={isMac}
          onClose={() => setActiveTrustDrawer("none")}
        />
      ) : null}

      {activeTrustDrawer === "craft" ? (
        <CraftStudioDrawer
          locale={locale === "en" ? "en" : "zh-CN"}
          activeTab={craftStudioTab}
          onTabChange={setCraftStudioTab}
          manuscriptText={liveMetrics.plainText}
          liveWords={liveMetrics.words}
          isPoetry={workType === "poetry"}
          draftId={article?.id ?? null}
          draftTitle={title}
          disabled={busy || hasPending}
          onApplyTypography={(rules, style) =>
            typographyPolisherRef.current?.apply(rules, style, workType === "poetry") ?? 0
          }
          onClose={() => setActiveTrustDrawer("none")}
        />
      ) : null}

      {proofMode ? (
        <ManuscriptProofPreview
          title={title}
          summary={summary}
          authorDisplayName={authorDisplayName}
          workTypeLabel={currentWorkTypeLabel}
          isPoetry={workType === "poetry"}
          proseIndent={proseIndent}
          locale={locale === "en" ? "en" : "zh-CN"}
          status={activeArticleStatus}
          words={liveMetrics.words}
          readingMinutes={liveMetrics.readingMinutes}
          blocks={proofBlocks}
          rightsDraft={rightsDraft}
          onClose={() => setProofMode(false)}
        />
      ) : null}

      <div className="nw-editor-canvas-wrap" hidden={proofMode}>
        <div className="nw-article-fields nw-article-title">
          <label className="nw-field-wide">标题
            <input value={title} onChange={(event) => { latest.current.title = event.target.value; setTitle(event.target.value); reportGuard(); }} required maxLength={200} placeholder="无题" />
          </label>
        </div>
        <LexicalExtensionComposer extension={extension} contentEditable={null}>
          <Toolbar
            onStatus={setStatus}
            onError={setError}
            ask={ask}
            toolbarRef={toolbarRef}
            formatState={formatState}
            actionsRef={toolbarActionsRef}
          />
          <div
            ref={editorShellRef}
            className="nw-lexical-shell"
            data-form={workType === "poetry" ? "poem" : "prose"}
            data-indent={workType !== "poetry" && proseIndent ? "true" : undefined}
            data-spotlight={spotlightMode ? "true" : undefined}
            data-typewriter={typewriterMode ? "true" : undefined}
          >
            <ContentEditable className="nw-lexical-input" aria-label="作品正文" aria-placeholder="从这里开始写作" placeholder={<p className="nw-lexical-placeholder">从这里开始写作……</p>} />
            {!proofMode ? (
              <>
                <FloatingFormatToolbar
                  shellRef={editorShellRef}
                  formatState={formatState}
                  onRequestLink={() => toolbarActionsRef.current?.addLink()}
                />
                <SlashCommandPlugin
                  shellRef={editorShellRef}
                  onRequestLink={() => toolbarActionsRef.current?.addLink()}
                  onRequestImage={() => toolbarActionsRef.current?.pickImage()}
                />
              </>
            ) : null}
          </div>
          <EditorStatePlugin onChange={onEditorChange} />
          <EditorFormatSyncPlugin
            spotlightMode={spotlightMode}
            onFormatChange={setFormatState}
            onSelectionWordsChange={setSelectedWords}
          />
          <MarkdownShortcutsPlugin />
          <TypewriterScrollPlugin enabled={typewriterMode} />
          <TypographyPolisherPlugin actionsRef={typographyPolisherRef} />
          <WritingTools draft={{ title, summary, locale, workType, editorState }} getDraft={getDraft} onChange={changeDraft} locked={hasPending || busy} recovery={{ controller: recoveryController, store: recoveryStore, actor: viewerId, source: recoverySource, register: registerRecoveryRuntime }} />
        </LexicalExtensionComposer>
      </div>
      <div className="nw-article-fields nw-article-metadata">
        <p className="nw-field-note">作品网址将根据标题自动生成，无需手动填写。</p>
        <label>作品语言
          <select value={locale} onChange={(event) => { latest.current.locale = event.target.value; setLocale(event.target.value); reportGuard(); }}>
            {/* Keep the stored retired option even while the author is trying
                another selection, so they can return without losing edits. */}
            {article && retiredLocales[article.locale] ? <option value={article.locale}>{retiredLocales[article.locale]}</option> : null}
            {authoringLocales.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label>作品类型
          <select value={workType} onChange={(event) => { latest.current.workType = event.target.value as WorkType; setWorkType(event.target.value as WorkType); reportGuard(); }}>
            {workTypes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        {article ? <p className="nw-field-note">切换语言将保存到对应的语言版本，不会影响当前语言稿件。</p> : null}
        <label className="nw-field-wide">摘要
          <textarea value={summary} onChange={(event) => { latest.current.summary = event.target.value; setSummary(event.target.value); reportGuard(); }} maxLength={2000} placeholder="留空则由系统摘取正文开头自动生成" />
        </label>
      </div>
      <PromptDialog
        open={askKind !== null}
        title={askKind === "link" ? "插入链接" : "插入图片"}
        description={askKind === "link"
          ? "可以填写完整的 https:// 地址，或站内以 / 开头的绝对路径。"
          : "替代文本会被屏幕阅读器读出，也是图片无法显示时唯一能看到的内容。"}
        fields={askKind === "link" ? LINK_FIELDS : IMAGE_FIELDS}
        submitLabel={askKind === "link" ? "插入" : "上传并插入"}
        onCancel={() => settleAsk(null)}
        onSubmit={(values) => settleAsk(values)}
      />
      <p className="nw-lexical-empty-note">快捷键提示：{isMac ? "⌘S" : "Ctrl+S"} 随时保存草稿 · {isMac ? "⌘⇧F" : "Ctrl+Shift+F"} 切换专注模式 · 支持标题、引文、列表与纯粹文学排版。</p>
      {error ? <p className="nw-notice-error" role="alert">{error}{signInHelp ? <> <Link href="/sign-in?next=%2Fwrite" target="_blank" rel="noopener noreferrer">登录原账户</Link></> : null}</p> : null}
      {status ? <p className="nw-notice-status" role="status">{status}{confirmedReplay ? <> <Link href="/write" target="_blank" rel="noopener noreferrer">在新标签页核对服务器版本</Link></> : null}</p> : null}
      {hasPending && !busy ? (
        <div className="nw-authoring-recovery">
          <p>刚才的首次保存仍在等待服务器回执，你当前的文字都安全保留在页面中。为避免产生重复草稿，建议先点下方「确认上次保存」。 <Link href="/write" target="_blank" rel="noopener noreferrer">在新标签页核对作品列表</Link></p>
          <div className="nw-authoring-actions">
            <button className="nw-btn" type="button" onClick={retryPending}>确认上次保存</button>
            <button className="nw-btn" type="button" onClick={() => void discardPending()}>放弃上次未确认的请求</button>
          </div>
        </div>
      ) : null}
      <div className="nw-publish-rights-strip">
        <span>
          {WHISPER_BAR_COPY.publishRightsPrefix}
          <strong>{rightsBadgeSummary}</strong>
        </span>
        <button
          type="button"
          className="nw-whisper-btn"
          onClick={() => setActiveTrustDrawer("rights")}
        >
          {WHISPER_BAR_COPY.publishRightsAdjust}
        </button>
      </div>
      <div className="nw-authoring-actions nw-authoring-bar" ref={dockRef}>
        {article ? <button className="nw-btn" type="button" disabled={busy} onClick={() => void destroy()}>删除作品</button> : null}
        <button
          className="nw-btn"
          type="button"
          disabled={busy}
          aria-label={busy ? "保存中……" : article?.status === "published" ? "保存更新" : "保存草稿"}
          onClick={() => void save(article?.status === "published" ? "publish" : "draft")}
          title={isMac ? "保存 (⌘S)" : "保存 (Ctrl+S)"}
        >
          {busy ? "保存中……" : article?.status === "published" ? "保存更新" : "保存草稿"}
          {!busy ? <span aria-hidden="true"> ({isMac ? "⌘S" : "Ctrl+S"})</span> : null}
        </button>
        <button className="nw-btn nw-pri" type="button" disabled={busy} onClick={() => void save("publish")}>{busy ? "正在保存……" : article?.status === "published" ? "保存并发布" : "发布作品"}</button>
        {article && article.status === "published" ? (
          <>
            {/* Withdrawing a public page is one click and it takes the address
                away from anyone who was reading it, so the desk asks first. */}
            <button className="nw-btn" type="button" disabled={busy} onClick={() => void withdraw()}>撤销发布</button>
            {articlePublicPath ? <a className="nw-btn" href={articlePublicPath} target="_blank" rel="noreferrer">查看已发布作品 ↗</a> : <span className="nw-m">该语言暂无公开网页地址。</span>}
          </>
        ) : null}
        <button className="nw-btn" type="button" onClick={exportMarkdown}>
          {WHISPER_BAR_COPY.exportMarkdown}
        </button>
        {/* The other direction of the Notion exchange (ADR 0036): the work so far,
            as a bundle the author can push into their own database with their own
            token. A plain download, because the proxy answers with the file — and
            it is offered for drafts too, since an export writes nothing. */}
        {article ? (
          <a className="nw-btn" href={`/api/authoring/notion-export?slugs=${encodeURIComponent(article.slug)}`}>
            导出到 Notion ↓
          </a>
        ) : null}
      </div>
      {confirmDialog}
    </section>
  );
}
