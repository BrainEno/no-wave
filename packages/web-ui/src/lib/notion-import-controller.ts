import { createdDay, fillMissingDates } from "./notion-created-date.ts";
import {
  NOTION_PULL_ISSUE_TEXT,
  NOTION_PULL_MAX_ROWS,
  isRetryableNotionIssue,
  looksLikeNotionToken,
  proxyFetchPost,
  pullNotionPages,
  pullNotionRows,
  withPulledBlocks,
} from "./notion-fetch.ts";
import {
  asImportReport,
  bundleSelectionPages,
  describeImport,
  englishPartners,
  planImportBatches,
  readBundleFile,
  selectBundlePages,
  withEnglishPartners,
  type NotionImportReport,
  type ReportFilter,
} from "./notion-import.ts";
import { markdownEntriesToBundle, readMarkdownZip } from "./notion-markdown.ts";
import {
  LOCAL_IMAGE_UPLOADS_PER_RUN,
  browserUploadMemory,
  localImageCandidates,
  uploadLocalImages,
  zipImageEntries,
  type LocalImageCandidate,
  type ZipImageEntry,
} from "./notion-zip-images.ts";

export const NOTION_IMPORT_MAX_MEGABYTES = 8;
const DEFAULT_MAX_RATE_LIMIT_WAITS = 6;

export type NotionImportBusy = null | "pull" | "dry-run" | "apply" | "upload";
export type NotionImportTab = "notion" | "file";
export type NotionImportTarget = { title: string; slug: string };

export interface NotionImportFileLike {
  readonly name: string;
  readonly size: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * One request's worth of the selection. A batch keeps its own plan token: a
 * token binds exactly the bundle it was issued for, so tokens are never merged.
 */
export interface NotionImportBatch {
  indices: number[];
  bundle: Record<string, unknown>;
  report: NotionImportReport | null;
  error: string;
  replanned: boolean;
}

export interface NotionImportState {
  readonly fileName: string;
  readonly bundle: Record<string, unknown> | null;
  readonly pageCount: number;
  readonly batches: readonly NotionImportBatch[] | null;
  readonly progress: string;
  readonly notes: readonly string[];
  readonly autoNote: string;
  readonly busy: NotionImportBusy;
  readonly tab: NotionImportTab;
  readonly token: string;
  readonly source: string;
  readonly pulling: boolean;
  readonly hasPullSession: boolean;
  readonly hasExportedZips: boolean;
  readonly error: string;
  readonly warnings: readonly string[];
  readonly selected: ReadonlySet<number>;
  readonly query: string;
  readonly filter: ReportFilter;
  readonly targets: ReadonlyMap<string, NotionImportTarget>;
  readonly created: ReadonlyMap<string, string>;
  readonly backfillDates: boolean;
  readonly datedBy: ReadonlyMap<string, string>;
  readonly uploadedImages: ReadonlyMap<string, string>;
  readonly localImages: {
    candidates: LocalImageCandidate[];
    unusable: { path: string; reason: string }[];
  };
  readonly imageReport: string | null;
  readonly imageFailures: ReadonlyMap<string, string>;
}

export interface NotionImportControllerDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  pullRowsImpl?: typeof pullNotionRows;
  pullPagesImpl?: typeof pullNotionPages;
  uploadImagesImpl?: typeof uploadLocalImages;
  uploadMemory?: () => Map<string, string>;
  maxMegabytes?: number;
  maxRateLimitWaits?: number;
}

export interface NotionImportController {
  getState(): NotionImportState;
  subscribe(listener: () => void): () => void;
  setTab(tab: NotionImportTab): void;
  setToken(token: string): void;
  setSource(source: string): void;
  setQuery(query: string): void;
  setFilter(filter: ReportFilter): void;
  setError(error: string): void;
  setBackfillDates(value: boolean): void;
  changeSelection(next: ReadonlySet<number>): void;
  reselect(next: ReadonlySet<number>): Promise<void>;
  chooseFiles(files: readonly NotionImportFileLike[]): Promise<void>;
  connect(given?: { token?: string; source?: string }): Promise<void>;
  plan(requested?: ReadonlySet<number>): Promise<void>;
  applyAll(): Promise<void>;
  uploadImages(): Promise<void>;
  loadTargetsForUpdates(articleIds: readonly string[]): Promise<void>;
  stop(): void;
  another(): { fromNotion: boolean };
  dispose(): void;
}

type PostResult =
  | { ok: true; report: NotionImportReport }
  | {
      ok: false;
      status: number;
      code: string | null;
      message: string;
      aborted?: boolean;
    };

type PullSession = {
  token: string;
  read: Set<string>;
  unreadable: Map<string, string>;
};

type ExportedArchive = {
  entries: { name: string; text: string }[];
  zips: Uint8Array[];
  images: Map<string, ZipImageEntry>[];
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dataOf(payload: unknown): unknown {
  return typeof payload === "object" && payload !== null
    ? (payload as { data?: unknown }).data
    : null;
}

export function notionImportFailureMessage(
  payload: unknown,
  status: number,
  maxMegabytes = NOTION_IMPORT_MAX_MEGABYTES,
): string {
  const message =
    typeof payload === "object" && payload !== null
      ? (payload as { error?: { message?: unknown } }).error?.message
      : undefined;
  const code =
    typeof payload === "object" && payload !== null
      ? (payload as { error?: { code?: unknown } }).error?.code
      : null;
  if (code === "IMPORT_PLAN_INVALID") {
    return "试跑计划已失效或与当前选择不符，没有执行本次写入。请重新试跑后确认。";
  }
  if (status === 401) return "登录状态已失效，请重新登录后再导入。";
  if (status === 413) {
    return `文件超过 ${maxMegabytes} MB 的上限，请在 Notion 里分批导出。`;
  }
  if (status === 415) return "这个请求必须是 JSON。";
  return typeof message === "string"
    ? message
    : `导入没有完成（HTTP ${status}）。`;
}

function sortLocalImages(
  found: readonly { path: string | null; uploaded: boolean }[],
  zips: readonly ReadonlyMap<string, ZipImageEntry>[],
): {
  candidates: LocalImageCandidate[];
  unusable: { path: string; reason: string }[];
} {
  if (zips.length === 0) return { candidates: [], unusable: [] };
  return localImageCandidates(
    found.filter((image) => !image.uploaded).map((image) => image.path),
    zips,
  );
}

function createdDays(raw: ReadonlyMap<string, string>): Map<string, string> {
  const days = new Map<string, string>();
  for (const [id, value] of raw) {
    const day = createdDay(value);
    if (day !== null) days.set(id, day);
  }
  return days;
}

function createInitialState(): NotionImportState {
  return {
    fileName: "",
    bundle: null,
    pageCount: 0,
    batches: null,
    progress: "",
    notes: [],
    autoNote: "",
    busy: null,
    tab: "notion",
    token: "",
    source: "",
    pulling: false,
    hasPullSession: false,
    hasExportedZips: false,
    error: "",
    warnings: [],
    selected: new Set(),
    query: "",
    filter: "all",
    targets: new Map(),
    created: new Map(),
    backfillDates: false,
    datedBy: new Map(),
    uploadedImages: new Map(),
    localImages: { candidates: [], unusable: [] },
    imageReport: null,
    imageFailures: new Map(),
  };
}

/**
 * Stateful, framework-agnostic controller for Notion import planning, pulling,
 * local-image uploads, and confirmed batch application.
 *
 * Uses monotonic session and operation epochs alongside an AbortController so
 * cancelled requests or late responses from superseded selections/files never
 * overwrite newer state.
 */
export function createNotionImportController(
  deps: NotionImportControllerDeps = {},
): NotionImportController {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const pullRowsImpl = deps.pullRowsImpl ?? pullNotionRows;
  const pullPagesImpl = deps.pullPagesImpl ?? pullNotionPages;
  const uploadImagesImpl = deps.uploadImagesImpl ?? uploadLocalImages;
  const uploadMemory = deps.uploadMemory ?? browserUploadMemory;
  const maxMegabytes = deps.maxMegabytes ?? NOTION_IMPORT_MAX_MEGABYTES;
  const maxRateLimitWaits =
    deps.maxRateLimitWaits ?? DEFAULT_MAX_RATE_LIMIT_WAITS;

  let state: NotionImportState = createInitialState();
  const listeners = new Set<() => void>();

  let pullSession: PullSession | null = null;
  let exported: ExportedArchive | null = null;
  let stopped = false;
  let disposed = false;

  // Monotonic guards: sessionEpoch advances when the underlying source/file
  // changes; operationEpoch advances on every selection/plan/apply/upload turn.
  let sessionEpoch = 0;
  let operationEpoch = 0;
  let activeAbort: AbortController | null = null;

  function emit(): void {
    for (const listener of listeners) listener();
  }

  function patch(partial: Partial<NotionImportState>): void {
    if (disposed) return;
    state = { ...state, ...partial };
    emit();
  }

  function abortActive(): void {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  }

  function beginOperation(): {
    sEpoch: number;
    opEpoch: number;
    signal: AbortSignal;
  } {
    abortActive();
    stopped = false;
    operationEpoch += 1;
    const controller = new AbortController();
    activeAbort = controller;
    return {
      sEpoch: sessionEpoch,
      opEpoch: operationEpoch,
      signal: controller.signal,
    };
  }

  function beginSession(): {
    sEpoch: number;
    opEpoch: number;
    signal: AbortSignal;
  } {
    sessionEpoch += 1;
    return beginOperation();
  }

  function isCurrent(sEpoch: number, opEpoch: number): boolean {
    return !disposed && sessionEpoch === sEpoch && operationEpoch === opEpoch;
  }

  function clearLocalImagesState(): Partial<NotionImportState> {
    exported = null;
    return {
      hasExportedZips: false,
      uploadedImages: new Map(),
      localImages: { candidates: [], unusable: [] },
      imageReport: null,
      imageFailures: new Map(),
    };
  }

  async function postImport(
    body: Record<string, unknown>,
    label: string,
    sEpoch: number,
    opEpoch: number,
    signal: AbortSignal,
  ): Promise<PostResult> {
    for (let waits = 0; ; waits++) {
      if (!isCurrent(sEpoch, opEpoch) || signal.aborted) {
        return {
          ok: false,
          status: 0,
          code: null,
          message: "已停止，这一批没有提交。",
          aborted: true,
        };
      }

      let response: Response;
      try {
        response = await fetchImpl("/api/authoring/notion-import", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify(body),
          signal,
        });
      } catch {
        if (!isCurrent(sEpoch, opEpoch) || signal.aborted) {
          return {
            ok: false,
            status: 0,
            code: null,
            message: "已停止，这一批没有提交。",
            aborted: true,
          };
        }
        return {
          ok: false,
          status: 0,
          code: null,
          message:
            "网络中断，无法确认导入结果。部分内容可能已写入；请检查写作台，再重新试跑。",
        };
      }

      if (!isCurrent(sEpoch, opEpoch)) {
        return {
          ok: false,
          status: 0,
          code: null,
          message: "已停止，这一批没有提交。",
          aborted: true,
        };
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!isCurrent(sEpoch, opEpoch)) {
        return {
          ok: false,
          status: 0,
          code: null,
          message: "已停止，这一批没有提交。",
          aborted: true,
        };
      }

      if (response.status === 429 && waits < maxRateLimitWaits) {
        const header = Number.parseInt(
          response.headers.get("retry-after") ?? "",
          10,
        );
        const seconds = Math.min(
          Math.max(Number.isFinite(header) ? header : 30, 1),
          900,
        );
        for (let left = seconds; left > 0; left--) {
          if (stopped || !isCurrent(sEpoch, opEpoch) || signal.aborted) {
            return {
              ok: false,
              status: 429,
              code: null,
              message: "已停止，这一批没有提交。",
              aborted: !isCurrent(sEpoch, opEpoch),
            };
          }
          patch({
            progress: `导入请求过于频繁（每 10 分钟有次数上限）。${label}将在 ${left} 秒后自动继续……`,
          });
          await sleep(1000);
        }
        continue;
      }

      const code =
        typeof payload === "object" && payload !== null
          ? (payload as { error?: { code?: unknown } }).error?.code
          : null;
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          code: typeof code === "string" ? code : null,
          message: notionImportFailureMessage(
            payload,
            response.status,
            maxMegabytes,
          ),
        };
      }

      const parsed = asImportReport(dataOf(payload));
      if (parsed === null) {
        return {
          ok: false,
          status: response.status,
          code: null,
          message:
            "导入接口的响应格式不符合约定，无法确认结果；部分内容可能已写入，请检查写作台后重新试跑。",
        };
      }
      return { ok: true, report: parsed };
    }
  }

  async function readPulledPages(
    current: Record<string, unknown>,
    selection: ReadonlySet<number>,
    sEpoch: number,
    opEpoch: number,
  ): Promise<{
    bundle: Record<string, unknown>;
    selection: ReadonlySet<number>;
    notes: string[];
  } | null> {
    const session = pullSession;
    if (session === null) return { bundle: current, selection, notes: [] };

    const ids = (Array.isArray(current.pages) ? current.pages : []).map(
      (page: unknown) =>
        typeof page === "object" &&
        page !== null &&
        typeof (page as { id?: unknown }).id === "string"
          ? (page as { id: string }).id
          : "",
    );
    const missing = [...selection]
      .map((index) => ids[index] ?? "")
      .filter(
        (id) =>
          id !== "" && !session.read.has(id) && !session.unreadable.has(id),
      );
    const reasons = new Map<string, string>(session.unreadable);
    let bundleWithBlocks = current;

    if (missing.length > 0) {
      patch({ busy: "pull", pulling: true });
      const result = await pullPagesImpl(session.token, missing, {
        post: proxyFetchPost(fetchImpl),
        onProgress: (message) => {
          if (isCurrent(sEpoch, opEpoch)) patch({ progress: message });
        },
        isStopped: () => stopped || !isCurrent(sEpoch, opEpoch),
      });
      if (!isCurrent(sEpoch, opEpoch)) return null;
      patch({ pulling: false, progress: "", busy: null });
      if (!result.ok) {
        patch({ error: result.message });
        return null;
      }
      for (const id of result.blocks.keys()) session.read.add(id);
      for (const issue of result.issues) {
        reasons.set(issue.id, issue.code);
        if (!isRetryableNotionIssue(issue.code)) {
          session.unreadable.set(issue.id, issue.code);
        }
      }
      bundleWithBlocks = withPulledBlocks(current, result.blocks);
      patch({ bundle: bundleWithBlocks });
    }

    const left = [...selection].filter(
      (index) => !session.read.has(ids[index] ?? ""),
    );
    if (left.length === 0) {
      return { bundle: bundleWithBlocks, selection, notes: [] };
    }
    const titles = bundleSelectionPages(bundleWithBlocks);
    const kept = new Set(
      [...selection].filter((index) => !left.includes(index)),
    );
    patch({ selected: kept });
    return {
      bundle: bundleWithBlocks,
      selection: kept,
      notes: [
        `以下 ${left.length} 页没有从 Notion 读到正文，已取消勾选、未包含在计划中：${left
          .map((index) => {
            const code = reasons.get(ids[index] ?? "") ?? "fetch-failed";
            return `《${titles[index]?.title ?? index + 1}》（${NOTION_PULL_ISSUE_TEXT[code] ?? code}${isRetryableNotionIssue(code) ? "，重新勾选后试跑会再读一次" : ""}）`;
          })
          .join("、")}。`,
      ],
    };
  }

  async function plan(requested?: ReadonlySet<number>): Promise<void> {
    const initialBundle = state.bundle;
    if (initialBundle === null) return;
    const targetSelection = new Set(requested ?? state.selected);
    const { sEpoch, opEpoch, signal } = beginOperation();

    patch({ error: "", filter: "all" });

    const read = await readPulledPages(
      initialBundle,
      targetSelection,
      sEpoch,
      opEpoch,
    );
    if (read === null || !isCurrent(sEpoch, opEpoch)) return;

    const { bundle: pulled, selection, notes: pullNotes } = read;
    const backfill = state.backfillDates
      ? fillMissingDates(pulled, state.created)
      : { bundle: pulled, filled: [] };
    const current = backfill.bundle;
    const split = planImportBatches(current, selection);
    const titles = bundleSelectionPages(current);
    const dated = backfill.filled.filter(({ index }) => selection.has(index));
    const pageIds = Array.isArray(current.pages)
      ? (current.pages as { id?: unknown }[])
      : [];

    const nextBatches: NotionImportBatch[] = split.batches.map((indices) => ({
      indices,
      bundle: selectBundlePages(current, new Set(indices)),
      report: null,
      error: "",
      replanned: false,
    }));

    patch({
      datedBy: new Map(
        dated.map(({ index, day }) => [String(pageIds[index]?.id ?? ""), day]),
      ),
      notes: [
        ...pullNotes,
        ...(dated.length
          ? [
              `以下 ${dated.length} 页已发布但没有 Date，已按你的选择用创建日期补上（只补空的 Date，不覆盖已有日期）：${dated.map(({ index, day }) => `《${titles[index]?.title ?? index + 1}》→ ${day}`).join("、")}。`,
            ]
          : []),
        ...split.notes,
        ...(split.tooLarge.length
          ? [
              `以下作品单件超过 ${maxMegabytes} MB 或 200 页，无法提交，未包含在计划中：${split.tooLarge.map((index) => `《${titles[index]?.title ?? index + 1}》`).join("、")}。`,
            ]
          : []),
      ],
      batches: nextBatches,
    });

    if (nextBatches.length === 0) return;

    patch({ busy: "dry-run" });
    for (const [i, batch] of nextBatches.entries()) {
      if (!isCurrent(sEpoch, opEpoch)) return;
      if (stopped) {
        batch.error = `第 ${i + 1} 批没有试跑（已停止）。`;
        patch({ batches: [...nextBatches] });
        continue;
      }
      const label =
        nextBatches.length > 1 ? `第 ${i + 1}/${nextBatches.length} 批` : "试跑";
      patch({ progress: nextBatches.length > 1 ? `正在试跑${label}……` : "" });
      const result = await postImport(
        { bundle: batch.bundle },
        label,
        sEpoch,
        opEpoch,
        signal,
      );
      if (!isCurrent(sEpoch, opEpoch)) return;
      if (result.ok) {
        batch.report = result.report;
      } else {
        batch.error =
          nextBatches.length > 1
            ? `第 ${i + 1} 批试跑失败：${result.message}`
            : result.message;
      }
      patch({ batches: [...nextBatches] });
    }
    if (isCurrent(sEpoch, opEpoch)) {
      patch({ progress: "", busy: null });
    }
  }

  async function applyAll(): Promise<void> {
    if (state.batches === null) return;
    const { sEpoch, opEpoch, signal } = beginOperation();
    const next = state.batches.map((batch) => ({ ...batch }));
    const pending = next.filter(
      (batch) =>
        batch.report !== null &&
        !batch.report.applied &&
        describeImport(batch.report).canApply,
    );

    patch({ error: "", busy: "apply" });

    for (const batch of pending) {
      if (!isCurrent(sEpoch, opEpoch)) return;
      const i = next.indexOf(batch);
      const label = next.length > 1 ? `第 ${i + 1}/${next.length} 批` : "写入";
      if (stopped) {
        batch.error = `${next.length > 1 ? `第 ${i + 1} 批` : "本批"}没有写入（已停止）。`;
        patch({ batches: [...next] });
        continue;
      }
      patch({ progress: next.length > 1 ? `正在写入${label}……` : "" });
      const result = await postImport(
        {
          bundle: batch.bundle,
          apply: true,
          planToken: batch.report!.planToken,
        },
        label,
        sEpoch,
        opEpoch,
        signal,
      );
      if (!isCurrent(sEpoch, opEpoch)) return;
      const prefix = next.length > 1 ? `第 ${i + 1} 批：` : "";
      if (result.ok) {
        batch.report = result.report;
        batch.error = "";
        batch.replanned = false;
      } else if (result.code === "IMPORT_PLAN_INVALID" && !batch.replanned) {
        patch({
          progress:
            next.length > 1
              ? `第 ${i + 1} 批的试跑计划已失效，正在重新试跑……`
              : "试跑计划已失效，正在重新试跑……",
        });
        const again = await postImport(
          { bundle: batch.bundle },
          label,
          sEpoch,
          opEpoch,
          signal,
        );
        if (!isCurrent(sEpoch, opEpoch)) return;
        if (again.ok) {
          batch.report = again.report;
          batch.replanned = true;
          batch.error = `${prefix}试跑计划已失效或与当前选择不符，没有执行本次写入。已自动重新试跑，请核对下面的新计划后再确认。`;
        } else {
          batch.report = null;
          batch.error = `${prefix}${again.message}`;
        }
      } else {
        batch.report = batch.report && { ...batch.report, planToken: undefined };
        batch.error = `${prefix}写入失败：${result.message}`;
      }
      patch({ batches: [...next] });
    }

    if (isCurrent(sEpoch, opEpoch)) {
      patch({ progress: "", busy: null });
    }
  }

  async function connect(
    given: { token?: string; source?: string } = {},
  ): Promise<void> {
    const pasted = (given.token ?? state.token).trim();
    const link = (given.source ?? state.source).trim();
    const { sEpoch, opEpoch } = beginSession();
    pullSession = null;

    patch({
      batches: null,
      notes: [],
      autoNote: "",
      error: "",
      warnings: [],
      bundle: null,
      pageCount: 0,
      selected: new Set(),
      query: "",
      fileName: "",
      created: new Map(),
      datedBy: new Map(),
      hasPullSession: false,
      ...clearLocalImagesState(),
    });

    if (!looksLikeNotionToken(pasted)) {
      patch({
        error:
          "这不像 Notion 令牌：令牌是一整段不含空格的字符（现在通常以 ntn_ 开头），不是数据库链接。请在 Notion 里重新复制。",
      });
      return;
    }
    if (link === "") {
      patch({
        error: "请粘贴 Notion 数据库的链接（浏览器地址栏里的整段网址即可）。",
      });
      return;
    }

    patch({ busy: "pull", pulling: true });
    const result = await pullRowsImpl(pasted, link, {
      post: proxyFetchPost(fetchImpl),
      onProgress: (message) => {
        if (isCurrent(sEpoch, opEpoch)) patch({ progress: message });
      },
      isStopped: () => stopped || !isCurrent(sEpoch, opEpoch),
    });
    if (!isCurrent(sEpoch, opEpoch)) return;
    patch({ pulling: false, progress: "", busy: null });

    if (!result.ok) {
      patch({ error: result.message });
      return;
    }

    pullSession = { token: pasted, read: new Set(), unreadable: new Map() };
    patch({
      hasPullSession: true,
      fileName: `${result.bundle.database.title || "Notion 数据库"} · ${result.bundle.pages.length} 个条目`,
      bundle: result.bundle,
      pageCount: result.bundle.pages.length,
      created: createdDays(result.created),
      selected: new Set(result.bundle.pages.map((_page, index) => index)),
      warnings: result.truncated
        ? [
            `这个数据库超过 ${NOTION_PULL_MAX_ROWS} 个条目，只列出了前 ${NOTION_PULL_MAX_ROWS} 个，其余条目这次不会导入。请在 Notion 里拆分数据库后分别拉取，或改用导出文件。`,
          ]
        : [],
    });
  }

  async function chooseFiles(
    files: readonly NotionImportFileLike[],
  ): Promise<void> {
    const { sEpoch, opEpoch } = beginSession();
    pullSession = null;

    patch({
      hasPullSession: false,
      tab: "file",
      fileName: files.map((file) => file.name).join("、"),
      batches: null,
      notes: [],
      autoNote: "",
      error: "",
      warnings: [],
      bundle: null,
      pageCount: 0,
      selected: new Set(),
      query: "",
      created: new Map(),
      datedBy: new Map(),
      ...clearLocalImagesState(),
      busy: "dry-run",
    });

    try {
      if (
        files.reduce((sum, file) => sum + file.size, 0) >
        maxMegabytes * 1024 * 1024
      ) {
        throw new Error(`文件总大小超过 ${maxMegabytes} MB，请分批导入。`);
      }

      if (files.length === 1 && /\.json$/i.test(files[0]!.name)) {
        const file = files[0]!;
        const text = await file.text();
        if (!isCurrent(sEpoch, opEpoch)) return;
        const read = readBundleFile({ text, byteLength: file.size });
        if (!read.ok) throw new Error(read.message);
        patch({
          bundle: read.bundle,
          pageCount: read.pages,
          selected: new Set(
            bundleSelectionPages(read.bundle).map((page) => page.index),
          ),
          busy: null,
        });
        return;
      }

      const entries: { name: string; text: string }[] = [];
      const zips: Uint8Array[] = [];
      for (const file of files) {
        if (/\.(md|csv)$/i.test(file.name)) {
          const buffer = await file.arrayBuffer();
          if (!isCurrent(sEpoch, opEpoch)) return;
          entries.push({
            name: file.name,
            text: new TextDecoder("utf-8", { fatal: true }).decode(buffer),
          });
        } else if (/\.zip$/i.test(file.name)) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (!isCurrent(sEpoch, opEpoch)) return;
          entries.push(...readMarkdownZip(bytes));
          zips.push(bytes);
        } else {
          throw new Error(
            `${file.name}：请选择 Markdown（可附带数据库 CSV）、ZIP，或单个 JSON bundle。`,
          );
        }
      }

      if (!isCurrent(sEpoch, opEpoch)) return;
      const result = markdownEntriesToBundle(entries);
      exported = { entries, zips, images: zips.map(zipImageEntries) };
      patch({
        hasExportedZips: zips.length > 0,
        bundle: result.bundle,
        pageCount: result.pages,
        warnings: result.warnings,
        created: createdDays(new Map(Object.entries(result.created))),
        localImages: sortLocalImages(result.localImages, exported.images),
        selected: new Set(
          bundleSelectionPages(result.bundle).map((page) => page.index),
        ),
        busy: null,
      });
    } catch (error) {
      if (!isCurrent(sEpoch, opEpoch)) return;
      patch({
        error:
          error instanceof Error ? error.message : "文件无法读取，请重新选择。 ",
        busy: null,
      });
    }
  }

  async function uploadImages(): Promise<void> {
    const archive = exported;
    const uploadable = state.localImages.candidates.filter(
      (candidate) => !state.imageFailures.has(candidate.path),
    );
    if (archive === null || uploadable.length === 0) return;

    const { sEpoch, opEpoch } = beginOperation();
    patch({ error: "", busy: "upload", imageReport: null });

    const result = await uploadImagesImpl(archive.zips, uploadable, {
      fetch: (input, init) => fetchImpl(input, init),
      memory: uploadMemory(),
      onProgress: (message) => {
        if (isCurrent(sEpoch, opEpoch)) patch({ progress: message });
      },
    });
    if (!isCurrent(sEpoch, opEpoch)) return;

    const uploaded = new Map([...state.uploadedImages, ...result.uploaded]);
    let convertedPatch: Partial<NotionImportState> = {};

    if (result.uploaded.size > 0) {
      const converted = markdownEntriesToBundle(archive.entries, {
        uploadedImages: uploaded,
      });
      convertedPatch = {
        bundle: converted.bundle,
        warnings: converted.warnings,
        localImages: sortLocalImages(converted.localImages, archive.images),
        batches: null,
        notes: [],
        datedBy: new Map(),
      };
    }

    const left = result.left.length;
    const why =
      result.stop === "rate-limited"
        ? "已达到媒体库每小时的上传上限"
        : result.stop === "session"
          ? "登录状态已失效，请重新登录后再试"
          : result.stop === "unconfigured"
            ? "本站暂时无法保存图片（媒体存储未配置或不可用）"
            : result.stop === "network"
              ? "网络中断；最后一张可能已经上传，可在媒体库中查看"
              : `每次最多上传 ${LOCAL_IMAGE_UPLOADS_PER_RUN} 张`;

    const imageFailures = new Map([
      ...state.imageFailures,
      ...result.failed.map(({ path, reason }) => [path, reason] as const),
    ]);
    const imageReport =
      [
        result.newly > 0
          ? `已上传 ${result.newly} 张图片到你的媒体库`
          : "这次没有上传新的图片",
        result.reused > 0 ? `复用了之前上传过的 ${result.reused} 张` : "",
        result.uploaded.size > 0 ? "它们已放进对应文章，试跑时会一并提交" : "",
        left > 0
          ? `还有 ${left} 张没有上传（${why}）。媒体库每位作者每小时最多上传 ${LOCAL_IMAGE_UPLOADS_PER_RUN} 张：可以先导入现在这些，稍后重新选择同一个导出包、再点一次上传，已上传的不会重复上传`
          : "",
        result.failed.length > 0 ? `${result.failed.length} 张无法上传，见下方` : "",
      ]
        .filter(Boolean)
        .join("；") + "。";

    patch({
      progress: "",
      busy: null,
      uploadedImages: uploaded,
      ...convertedPatch,
      imageFailures,
      imageReport,
    });
  }

  async function loadTargetsForUpdates(
    articleIds: readonly string[],
  ): Promise<void> {
    if (
      articleIds.length === 0 ||
      articleIds.every((id) => state.targets.has(id))
    ) {
      return;
    }
    const capturedSession = sessionEpoch;
    try {
      const response = await fetchImpl("/api/authoring/articles?allLocales=true", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!response.ok || disposed || sessionEpoch !== capturedSession) return;
      const payload: unknown = await response.json().catch(() => null);
      const items = dataOf(payload);
      if (disposed || sessionEpoch !== capturedSession || !Array.isArray(items)) {
        return;
      }
      const next = new Map(state.targets);
      for (const item of items as {
        id?: unknown;
        title?: unknown;
        slug?: unknown;
      }[]) {
        if (typeof item.id === "string" && typeof item.title === "string") {
          next.set(item.id, {
            title: item.title,
            slug: typeof item.slug === "string" ? item.slug : "",
          });
        }
      }
      patch({ targets: next });
    } catch {
      // Only a label is lost: the row still shows the slug the report gave.
    }
  }

  function changeSelection(next: ReadonlySet<number>): void {
    // Advance operationEpoch + abort any stale in-flight dry-run/apply so a
    // late response for the previous selection can never overwrite this one.
    abortActive();
    operationEpoch += 1;
    const bundle = state.bundle;
    const choices = bundle === null ? [] : bundleSelectionPages(bundle);
    const partners =
      bundle === null
        ? new Map<number, { inBundle: number[]; missing: string[] }>()
        : englishPartners(bundle);
    const { selection, added } = withEnglishPartners(
      state.selected,
      next,
      partners,
    );
    patch({
      autoNote: added.length
        ? `已自动为你勾上对照的英文页：${added.map((index) => `《${choices[index]?.title ?? index + 1}》`).join("、")}。`
        : "",
      selected: selection,
      batches: null,
      notes: [],
      error: "",
      progress: "",
      busy: null,
      pulling: false,
    });
  }

  async function reselect(next: ReadonlySet<number>): Promise<void> {
    if (state.bundle === null || next.size === 0) return;
    patch({ selected: new Set(next) });
    await plan(next);
  }

  function another(): { fromNotion: boolean } {
    const fromNotion = pullSession !== null;
    sessionEpoch += 1;
    operationEpoch += 1;
    abortActive();
    stopped = false;
    pullSession = null;
    patch({
      fileName: "",
      bundle: null,
      pageCount: 0,
      batches: null,
      notes: [],
      autoNote: "",
      error: "",
      warnings: [],
      selected: new Set(),
      query: "",
      filter: "all",
      created: new Map(),
      datedBy: new Map(),
      hasPullSession: false,
      progress: "",
      busy: null,
      pulling: false,
      ...clearLocalImagesState(),
    });
    return { fromNotion };
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setTab(tab) {
      patch({ tab });
    },
    setToken(token) {
      patch({ token });
    },
    setSource(source) {
      patch({ source });
    },
    setQuery(query) {
      patch({ query });
    },
    setFilter(filter) {
      patch({ filter });
    },
    setError(error) {
      patch({ error });
    },
    setBackfillDates(value) {
      abortActive();
      operationEpoch += 1;
      patch({
        backfillDates: value,
        batches: null,
        notes: [],
        datedBy: new Map(),
        progress: "",
        busy: null,
        pulling: false,
      });
    },
    changeSelection,
    reselect,
    chooseFiles,
    connect,
    plan,
    applyAll,
    uploadImages,
    loadTargetsForUpdates,
    stop() {
      stopped = true;
    },
    another,
    dispose() {
      disposed = true;
      stopped = true;
      sessionEpoch += 1;
      operationEpoch += 1;
      abortActive();
      listeners.clear();
    },
  };
}
