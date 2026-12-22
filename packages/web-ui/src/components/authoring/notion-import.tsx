import { Link } from "@/lib/framework/link.tsx";
import { useEffect, useRef, useState } from "react";
import { fillMissingDates } from "@/lib/notion-created-date.ts";
import { LOCAL_IMAGE_UPLOADS_PER_RUN } from "@/lib/notion-zip-images.ts";
import {
  ACTION_LABEL,
  bundleSelectionPages,
  describeImport,
  issueCounts,
  importDetail,
  englishPartners,
  indicesWithActions,
  invertSelection,
  mergeReports,
  reportCsv,
  reportRowMatches,
  type NotionImportReport,
  type ReportFilter,
} from "@/lib/notion-import.ts";
import {
  NOTION_IMPORT_MAX_MEGABYTES,
  createNotionImportController,
  type NotionImportController,
} from "@/lib/notion-import-controller.ts";
import {
  NOTION_OAUTH_STATUS_ENDPOINT,
  startNotionOAuth,
  waitForNotionOAuth,
  type NotionOAuthWait,
} from "@/lib/notion-oauth.ts";

/** Pick source pages first, then preview and apply precisely that selection. */

const FILTERS: readonly { id: ReportFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "changes", label: "新增/有变化" },
  { id: "attention", label: "需要确认" },
];

/** Download the report as a file the author keeps; nothing leaves the browser. */
function downloadReport(report: NotionImportReport): void {
  const url = URL.createObjectURL(
    new Blob([reportCsv(report)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `notion-import-${report.applied ? "result" : "plan"}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoke on the next task: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function dataOf(payload: unknown): unknown {
  return typeof payload === "object" && payload !== null
    ? (payload as { data?: unknown }).data
    : null;
}

export function NotionImport() {
  const controllerRef = useRef<NotionImportController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createNotionImportController();
  }
  const controller = controllerRef.current;

  const [state, setState] = useState(() => controller.getState());
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const unsubscribe = controller.subscribe(() => {
      setState(controller.getState());
    });
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);

  // One-shot Notion OAuth (ADR 0053): offered only when the instance is
  // configured for it. The token it yields is put where a pasted one goes and
  // used the same way; the popup and the wait are the only extra state.
  const [oauthEnabled, setOauthEnabled] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [authorizedWorkspace, setAuthorizedWorkspace] = useState<string | null>(
    null,
  );
  const oauthWait = useRef<NotionOAuthWait | null>(null);
  const oauthPopup = useRef<Window | null>(null);
  const oauthCancelled = useRef(false);
  const unmounted = useRef(false);
  // The link may be typed while the popup is open; the answer reads the latest one.
  const sourceNow = useRef(state.source);
  sourceNow.current = state.source;

  useEffect(() => {
    let live = true;
    unmounted.current = false;
    void fetch(NOTION_OAUTH_STATUS_ENDPOINT, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        const data = dataOf(payload);
        if (live) {
          setOauthEnabled(
            typeof data === "object" &&
              data !== null &&
              (data as { enabled?: unknown }).enabled === true,
          );
        }
      })
      .catch(() => {});
    return () => {
      live = false;
      unmounted.current = true;
      oauthWait.current?.cancel();
    };
  }, []);

  const planned = state.batches?.filter((batch) => batch.report !== null) ?? [];
  const report = mergeReports(planned.map((batch) => batch.report!));

  const updateIds =
    report === null
      ? ""
      : report.pages
          .filter((page) => page.action === "update" && page.articleId !== null)
          .map((page) => page.articleId)
          .join(",");

  useEffect(() => {
    if (updateIds === "") return;
    void controller.loadTargetsForUpdates(updateIds.split(","));
  }, [controller, updateIds]);

  /**
   * Authorize with Notion in a popup and take the token it hands back (ADR 0053).
   */
  async function authorize(): Promise<void> {
    controller.setError("");
    const popup = window.open(
      "",
      "nw-notion-oauth",
      "popup,width=560,height=720",
    );
    if (popup === null) {
      controller.setError(
        "浏览器拦截了弹出窗口。请允许本站弹出窗口后再点「用 Notion 授权」，或改用粘贴令牌。",
      );
      return;
    }
    try {
      popup.opener = null;
    } catch {
      /* nothing to cut */
    }
    oauthPopup.current = popup;
    oauthCancelled.current = false;
    setAuthorizing(true);
    const started = await startNotionOAuth();
    if (!started.ok) {
      popup.close();
      setAuthorizing(false);
      controller.setError(started.message);
      return;
    }
    const wait = waitForNotionOAuth(started.state);
    oauthWait.current = wait;
    popup.location.href = started.authorizeUrl;
    const answer = await wait.result;
    if (oauthWait.current === wait) oauthWait.current = null;
    oauthPopup.current = null;
    setAuthorizing(false);
    if (answer === null) {
      if (!oauthCancelled.current && !unmounted.current) {
        controller.setError(
          "等待 Notion 授权超过 10 分钟，已停止等待。需要时请重新点「用 Notion 授权」。",
        );
      }
      return;
    }
    if (!answer.ok) {
      controller.setError(answer.message);
      return;
    }
    controller.setToken(answer.token);
    setAuthorizedWorkspace(answer.workspaceName ?? "");
    if (sourceNow.current.trim() !== "") {
      await controller.connect({
        token: answer.token,
        source: sourceNow.current,
      });
    }
  }

  function cancelAuthorize(): void {
    oauthCancelled.current = true;
    oauthWait.current?.cancel();
    try {
      oauthPopup.current?.close();
    } catch {
      /* already gone */
    }
  }

  function another(): void {
    const { fromNotion } = controller.another();
    if (!fromNotion) fileInput.current?.click();
  }

  const {
    fileName,
    bundle,
    pageCount,
    batches,
    progress,
    notes,
    autoNote,
    busy,
    tab,
    token,
    source,
    pulling,
    hasPullSession,
    hasExportedZips,
    error,
    warnings,
    selected,
    query,
    filter,
    targets,
    created,
    backfillDates,
    datedBy,
    uploadedImages,
    localImages,
    imageReport,
    imageFailures,
  } = state;

  const choices = bundle === null ? [] : bundleSelectionPages(bundle);
  const uploadable = localImages.candidates.filter(
    (candidate) => !imageFailures.has(candidate.path),
  );
  const notUploaded = [
    ...[...imageFailures].map(([path, reason]) => ({ path, reason })),
    ...localImages.unusable,
  ];
  const datable =
    bundle === null || created.size === 0
      ? []
      : fillMissingDates(bundle, created).filled.filter(({ index }) =>
          selected.has(index),
        );
  const partners =
    bundle === null
      ? new Map<number, { inBundle: number[]; missing: string[] }>()
      : englishPartners(bundle);
  const needsEnglish = [...partners.entries()]
    .filter(([, partner]) => partner.missing.length > 0)
    .map(([index]) => index);
  const needle = query.trim().toLowerCase();
  const visible =
    needle === ""
      ? choices
      : choices.filter((page) => page.title.toLowerCase().includes(needle));
  const visibleIndices = visible.map((page) => page.index);
  const total = batches?.length ?? 0;
  const appliedCount = planned.filter((batch) => batch.report!.applied).length;
  const confirmable = planned.filter(
    (batch) => !batch.report!.applied && describeImport(batch.report!).canApply,
  );
  const writable = confirmable.reduce(
    (sum, batch) => sum + describeImport(batch.report!).writable,
    0,
  );
  const batchErrors = (batches ?? [])
    .map((batch) => batch.error)
    .filter(Boolean);
  const base = report === null ? null : describeImport(report);
  const outcome =
    base === null
      ? null
      : appliedCount > 0 && appliedCount < total
        ? {
            ...base,
            headline: `部分批次已写入：${appliedCount} / ${total} 批（新建 ${planned.filter((b) => b.report!.applied).reduce((n, b) => n + b.report!.summary.create, 0)} 件、更新 ${planned.filter((b) => b.report!.applied).reduce((n, b) => n + b.report!.summary.update, 0)} 件）。其余批次见下方说明。`,
          }
        : base;
  const issues = report === null ? [] : issueCounts(report);
  const writableIndices =
    report === null || bundle === null || report.applied
      ? null
      : indicesWithActions(bundle, report, ["create", "update"]);
  const rows =
    report === null
      ? []
      : report.pages.filter((page) => reportRowMatches(page, filter));

  return (
    <section className="nw-import">
      <div className="nw-import-head">
        <h1>
          <span className="nw-zh">从 Notion 导入</span> <i>Import</i>
        </h1>
        <Link className="nw-btn" href="/write">
          回到写作台
        </Link>
      </div>
      <p className="nw-ep">
        直接连接 Notion 数据库拉取，或上传 Notion
        导出的文件。勾选想导入的文章，试跑并检查报告后再确认写入；
        未勾选的页面不会提交。已有文章可能被更新，请留意试跑结果。
      </p>

      <div className="nw-import-tabs" role="tablist" aria-label="导入方式">
        <button
          type="button"
          role="tab"
          id="notion-tab-pull"
          aria-controls="notion-panel-pull"
          aria-selected={tab === "notion"}
          className="nw-import-tab"
          disabled={busy !== null}
          onClick={() => controller.setTab("notion")}
        >
          连接 Notion 直接拉取
        </button>
        <button
          type="button"
          role="tab"
          id="notion-tab-file"
          aria-controls="notion-panel-file"
          aria-selected={tab === "file"}
          className="nw-import-tab"
          disabled={busy !== null}
          onClick={() => controller.setTab("file")}
        >
          上传导出文件
        </button>
      </div>

      {tab === "notion" ? (
        <form
          className="nw-import-connect"
          id="notion-panel-pull"
          role="tabpanel"
          aria-labelledby="notion-tab-pull"
          onSubmit={(event) => {
            event.preventDefault();
            void controller.connect();
          }}
        >
          {oauthEnabled ? (
            <div className="nw-import-oauth">
              <div className="nw-import-pick">
                <button
                  className="nw-btn"
                  type="button"
                  disabled={busy !== null || authorizing}
                  onClick={() => {
                    void authorize();
                  }}
                >
                  {authorizing ? "等待 Notion 授权……" : "用 Notion 授权"}
                </button>
                {authorizing ? (
                  <button
                    className="nw-btn"
                    type="button"
                    onClick={cancelAuthorize}
                  >
                    取消授权
                  </button>
                ) : null}
                {authorizing ? (
                  <span className="nw-import-file" role="status">
                    请在弹出的 Notion
                    窗口里完成授权；取消后可以直接关掉那个窗口。
                  </span>
                ) : null}
                {authorizedWorkspace !== null && !authorizing ? (
                  <span className="nw-import-file" role="status">
                    已通过 Notion 授权
                    {authorizedWorkspace === ""
                      ? ""
                      : `：${authorizedWorkspace}`}
                    {source.trim() === ""
                      ? "。粘贴数据库链接后点「连接并读取条目」。"
                      : ""}
                  </span>
                ) : null}
              </div>
              <p className="nw-m">
                最省事：在弹出的 Notion
                页面里选中要导入的数据库（或它的父页面）并授权，令牌会自动填进下面，不用自己建令牌。本站只拿到这一次导入用的令牌，不保存。
                {""}
                也可以按下面的步骤自己粘贴令牌。
              </p>
            </div>
          ) : null}
          <ol className="nw-m nw-import-steps">
            <li>
              推荐用个人访问令牌：在 Notion 设置里打开开发者模式，到
              notion.so/developers/tokens 新建一个令牌，有效期选短一些（例如 7
              天），只给读取权限。{""}
              它按你自己的权限读取，不用再给数据库添加连接。部分工作区只允许所有者创建令牌。
            </li>
            <li>
              也可以用内部集成：在「设置 → 连接 →
              开发或管理集成」新建内部集成并复制它的密钥，再在数据库右上角「…」→「连接」里添加这个集成。
            </li>
            <li>
              把令牌和数据库链接粘贴到下面。导入完成后可以随时在 Notion
              里撤销令牌。
            </li>
          </ol>
          <label className="nw-import-field">
            <span>Notion 令牌</span>
            <input
              type="password"
              name="notion-token"
              autoComplete="off"
              spellCheck={false}
              placeholder="ntn_…"
              value={token}
              disabled={busy !== null}
              onChange={(event) =>
                controller.setToken(event.currentTarget.value)
              }
            />
          </label>
          <label className="nw-import-field">
            <span>数据库链接</span>
            <input
              type="text"
              inputMode="url"
              name="notion-source"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://www.notion.so/…"
              value={source}
              disabled={busy !== null}
              onChange={(event) =>
                controller.setSource(event.currentTarget.value)
              }
            />
          </label>
          <p className="nw-m">
            令牌只用于这次拉取：经本站服务器转发给
            Notion，不保存、不写入日志，刷新或离开页面即失效。建议只给读取权限。
          </p>
          <div className="nw-import-pick">
            <button
              className="nw-btn"
              type="submit"
              disabled={
                busy !== null ||
                authorizing ||
                token.trim() === "" ||
                source.trim() === ""
              }
            >
              {busy === "pull" && bundle === null
                ? "正在读取……"
                : "连接并读取条目"}
            </button>
            {hasPullSession && fileName !== "" ? (
              <span className="nw-import-file" role="status">
                已连接：{fileName}
              </span>
            ) : null}
          </div>
          <p className="nw-m">
            先只读取条目列表；正文在试跑时只为勾选的页面读取。超过{" "}
            {NOTION_IMPORT_MAX_MEGABYTES} MB / 200 页（或 8 张在线 Notion
            图片）会自动分批提交。 在线 Notion
            图片会尝试复制，失败则移除并报告。未指定 Published
            的文章默认为草稿。
          </p>
        </form>
      ) : (
        <div
          id="notion-panel-file"
          role="tabpanel"
          aria-labelledby="notion-tab-file"
        >
          <p className="nw-m">
            选择 Notion 导出的 Markdown 文件（可多选，可附带数据库 CSV）或 ZIP
            压缩包，也支持原有 JSON bundle。 导出包里的数据库 CSV 会用来补齐
            Markdown 中缺失的日期、摘要、标签等属性，不会覆盖已有值。 若 CSV
            带有「Created」或「创建时间」列，还可以选择用它补上已发布页面缺失的
            Date。
          </p>
          <p className="nw-m">
            所选文件合计不超过 {NOTION_IMPORT_MAX_MEGABYTES} MB。超过{" "}
            {NOTION_IMPORT_MAX_MEGABYTES} MB / 200 页（或 8 张在线 Notion
            图片）会自动分批提交：先逐批试跑，再一次确认。ZIP
            内的本地图片可以在试跑前点按钮上传到你的媒体库（每次最多{" "}
            {LOCAL_IMAGE_UPLOADS_PER_RUN}
            张），不上传的会移除并在下方提示；在线 Notion
            图片会尝试复制，失败则移除并报告。未指定 Published
            的文章默认为草稿。
          </p>
          <div className="nw-import-pick">
            <label className="nw-btn" htmlFor="notion-bundle-file">
              选择文件
            </label>
            <span className="nw-import-file" role="status">
              {fileName === "" || hasPullSession
                ? "还没有选择文件"
                : `${fileName}${pageCount > 0 ? ` · ${pageCount} 页` : ""}`}
            </span>
          </div>
        </div>
      )}

      {/* Outside the panels so a file can be chosen from either; choosing one switches to the upload tab. */}
      <input
        accept=".md,.csv,.zip,.json,text/csv,application/json,application/zip"
        multiple
        disabled={busy !== null}
        hidden
        id="notion-bundle-file"
        ref={fileInput}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) void controller.chooseFiles(files);
        }}
        type="file"
      />

      {busy === "dry-run" && progress === "" ? (
        <p className="nw-m" role="status">
          正在读取或试跑所选页面……
        </p>
      ) : null}
      {progress !== "" ? (
        <p className="nw-import-progress" role="status">
          {progress}
          {pulling ? (
            <button
              className="nw-btn"
              type="button"
              onClick={() => controller.stop()}
            >
              停止拉取
            </button>
          ) : total > 1 ? (
            <button
              className="nw-btn"
              type="button"
              onClick={() => controller.stop()}
            >
              停止剩余批次
            </button>
          ) : null}
        </p>
      ) : null}
      {error !== "" || batchErrors.length > 0 ? (
        <div className="nw-notice-error" role="alert">
          {[error, ...batchErrors].filter(Boolean).map((message, index) => (
            <p key={index}>{message}</p>
          ))}
        </div>
      ) : null}
      {notes.length > 0 ? (
        <ul className="nw-import-notes" role="status">
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      ) : null}
      {warnings.length > 0 ? (
        <div role="status">
          <p>文件转换提示（请核对后再确认）：</p>
          <ul>
            {warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {hasExportedZips &&
      (uploadable.length > 0 ||
        uploadedImages.size > 0 ||
        notUploaded.length > 0) ? (
        <section
          className="nw-import-images"
          aria-labelledby="notion-images-title"
        >
          <h2 id="notion-images-title">导出包里的本地图片</h2>
          {uploadable.length > 0 ? (
            <>
              <p className="nw-m">
                还有 {uploadable.length} 张本地图片没有放进文章。上传后它们会出现在你的
                <Link href="/write/media">媒体库</Link>
                （可以在那里删除），并放进对应文章；上传本身不会写入任何文章，试跑和确认导入仍由你决定。
                {""}不上传的图片会像上面列出的那样被移除。
              </p>
              <p className="nw-m">
                媒体库每位作者每小时最多上传 {LOCAL_IMAGE_UPLOADS_PER_RUN}{" "}
                张，所以每次最多上传 {LOCAL_IMAGE_UPLOADS_PER_RUN}{" "}
                张；之前上传过的会直接复用，不占次数。
              </p>
              <button
                className="nw-btn"
                type="button"
                disabled={busy !== null}
                onClick={() => void controller.uploadImages()}
              >
                {busy === "upload"
                  ? "正在上传……"
                  : `上传 ${Math.min(uploadable.length, LOCAL_IMAGE_UPLOADS_PER_RUN)} 张本地图片到你的媒体库`}
              </button>
            </>
          ) : uploadedImages.size > 0 ? (
            <p className="nw-m">
              导出包里能上传的本地图片都已在你的媒体库中，并已放进对应文章。
            </p>
          ) : null}
          {imageReport !== null ? (
            <p className="nw-import-auto" role="status">
              {imageReport}
            </p>
          ) : null}
          {notUploaded.length > 0 ? (
            <ul className="nw-import-notes">
              {notUploaded.map(({ path, reason }) => (
                <li key={path}>
                  {path.split("/").pop()}：{reason}，未上传，导入时会移除。
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {bundle !== null && choices.length > 0 ? (
        <section
          className="nw-import-selection"
          aria-labelledby="notion-selection-title"
        >
          <h2 id="notion-selection-title">选择要导入的文章</h2>
          <p className="nw-m">
            已选 {selected.size} / {choices.length}{" "}
            页，默认全选。关联的译文请一并选择；更改选择后须重新试跑。
          </p>
          {choices.length > 1 ? (
            <label className="nw-import-search">
              <span>按标题筛选</span>
              <input
                type="search"
                value={query}
                disabled={busy !== null}
                placeholder="输入标题中的字词"
                onChange={(event) =>
                  controller.setQuery(event.currentTarget.value)
                }
              />
            </label>
          ) : null}
          {needle !== "" ? (
            <p className="nw-m" role="status">
              筛选出 {visible.length} 页；下面的全选、清空、反选只作用于这些页面。
            </p>
          ) : null}
          {autoNote !== "" ? (
            <p className="nw-import-auto" role="status">
              {autoNote}
            </p>
          ) : null}
          {needsEnglish.length > 0 ? (
            <p className="nw-import-hint">
              有 {needsEnglish.length} 页标注了「需先补齐英文版」：它们的
              English 关联页不在这次的文件里，试跑会被拒绝。 请在 Notion
              导出时勾选「包含子页面」，或把对照的英文页一起导出后再选择。
            </p>
          ) : null}
          <div className="nw-import-select-actions">
            <button
              type="button"
              className="nw-btn"
              disabled={
                busy !== null ||
                visibleIndices.every((index) => selected.has(index))
              }
              onClick={() =>
                controller.changeSelection(
                  new Set([...selected, ...visibleIndices]),
                )
              }
            >
              全选
            </button>
            <button
              type="button"
              className="nw-btn"
              disabled={
                busy !== null ||
                !visibleIndices.some((index) => selected.has(index))
              }
              onClick={() =>
                controller.changeSelection(
                  new Set(
                    [...selected].filter(
                      (index) => !visibleIndices.includes(index),
                    ),
                  ),
                )
              }
            >
              清空
            </button>
            <button
              type="button"
              className="nw-btn"
              disabled={busy !== null || visibleIndices.length === 0}
              onClick={() =>
                controller.changeSelection(
                  invertSelection(selected, visibleIndices),
                )
              }
            >
              反选
            </button>
          </div>
          <ul className="nw-import-selection-list">
            {visible.map((page) => (
              <li key={page.index}>
                <label className="nw-import-select-page">
                  <input
                    type="checkbox"
                    checked={selected.has(page.index)}
                    disabled={busy !== null}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.currentTarget.checked) next.add(page.index);
                      else next.delete(page.index);
                      controller.changeSelection(next);
                    }}
                  />
                  <span>{page.title}</span>
                  {partners.get(page.index)?.missing.length ? (
                    <span className="nw-import-badge">需先补齐英文版</span>
                  ) : null}
                </label>
                {selected.has(page.index)
                  ? (partners.get(page.index)?.inBundle ?? [])
                      .filter((partner) => !selected.has(partner))
                      .map((partner) => (
                        <p className="nw-import-row-hint" key={partner}>
                          对照的英文页《{choices[partner]?.title}
                          》未勾选：试跑时这件作品会被拒绝。
                          <button
                            type="button"
                            className="nw-import-inline"
                            disabled={busy !== null}
                            onClick={() =>
                              controller.changeSelection(
                                new Set([...selected, partner]),
                              )
                            }
                          >
                            一并勾上《{choices[partner]?.title}》
                          </button>
                        </p>
                      ))
                  : null}
                {page.preview ? (
                  <details>
                    <summary>查看正文摘录</summary>
                    <p className="nw-import-preview">{page.preview}</p>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
          {created.size > 0 ? (
            <div className="nw-import-option">
              <label className="nw-import-select-page">
                <input
                  type="checkbox"
                  checked={backfillDates}
                  disabled={busy !== null}
                  onChange={(event) =>
                    controller.setBackfillDates(event.currentTarget.checked)
                  }
                />
                <span>用 Notion 创建日期补上缺失的 Date</span>
              </label>
              <p className="nw-m">
                {datable.length > 0
                  ? `所选页面中有 ${datable.length} 页已发布但没有 Date；不勾选时它们的发表日期是导入当天，勾选后改用各自在 Notion 的创建日期。`
                  : "所选的已发布页面都已有 Date，勾选不会改变任何页面。"}
                只补空的 Date，不覆盖已有日期，也不改草稿；补了哪些页面会在试跑结果里逐页列出。
              </p>
            </div>
          ) : null}
          <button
            className="nw-btn"
            type="button"
            disabled={busy !== null || selected.size === 0}
            onClick={() => void controller.plan(selected)}
          >
            试跑所选文章
          </button>
        </section>
      ) : null}
      {bundle !== null && choices.length === 0 ? (
        <p className="nw-m">
          {hasPullSession ? "这个数据库里没有条目。" : "文件中没有可选择的页面。"}
        </p>
      ) : null}

      {report !== null && outcome !== null ? (
        <div className="nw-import-report">
          <p className="nw-import-headline" role="status">
            {outcome.headline}
          </p>
          {total > 1 ? (
            <p className="nw-import-source">
              超过单次 {NOTION_IMPORT_MAX_MEGABYTES} MB、200 页或 8 张 Notion
              图片的上限，已自动分成 {total} 批提交；同一作品的各语言版本总在同一批。
              {appliedCount > 0 ? ` 已写入 ${appliedCount} 批。` : ""}
            </p>
          ) : null}
          {report.database.id !== "" ? (
            <p className="nw-import-source">
              {hasPullSession ? "Notion 数据库" : "bundle 里的数据库"}：
              {report.database.title ?? report.database.id}
            </p>
          ) : null}

          <div
            className="nw-import-filter"
            role="group"
            aria-label="按结果筛选报告"
          >
            {FILTERS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className="nw-import-chip"
                aria-pressed={filter === id}
                onClick={() => controller.setFilter(id)}
              >
                {label}{" "}
                {
                  report.pages.filter((page) => reportRowMatches(page, id))
                    .length
                }
              </button>
            ))}
            <button
              type="button"
              className="nw-import-chip nw-import-download"
              onClick={() => downloadReport(report)}
            >
              下载报告 CSV
            </button>
          </div>
          {writableIndices !== null && bundle !== null ? (
            <div className="nw-import-select-actions">
              {writableIndices.size > 0 &&
              writableIndices.size < selected.size ? (
                <button
                  type="button"
                  className="nw-btn"
                  disabled={busy !== null}
                  onClick={() => void controller.reselect(writableIndices)}
                >
                  只导入会新建或更新的（{writableIndices.size} 页）
                </button>
              ) : null}
              {selected.size < choices.length ? (
                <button
                  type="button"
                  className="nw-btn"
                  disabled={busy !== null}
                  onClick={() =>
                    void controller.reselect(
                      new Set(choices.map((page) => page.index)),
                    )
                  }
                >
                  全选（含无变化的）
                </button>
              ) : null}
            </div>
          ) : null}

          {rows.length === 0 ? (
            <p className="nw-m">没有符合这个筛选的页面。</p>
          ) : null}
          <ul className="nw-import-pages">
            {rows.map((page) => (
              <li
                className="nw-import-page"
                data-action={page.action}
                key={`${page.externalId}:${page.locale}`}
              >
                <span className="nw-import-action" data-action={page.action}>
                  {ACTION_LABEL[page.action]}
                </span>
                <span className="nw-import-title">
                  {page.title === "" ? page.externalId : page.title}
                </span>
                <span className="nw-import-locale">{page.locale}</span>
                {page.action === "update" ? (
                  <small className="nw-import-target">
                    将更新：
                    {page.articleId !== null && targets.has(page.articleId)
                      ? `《${targets.get(page.articleId)!.title}》`
                      : "已有作品"}
                    {page.slug !== "" ? ` · /${page.slug}` : ""}
                  </small>
                ) : page.slug !== "" && page.action === "create" ? (
                  <small className="nw-import-target">地址 /{page.slug}</small>
                ) : null}
                {page.issues.length > 0 ? (
                  <span className="nw-import-issues">
                    {page.issues.map((issue) => issue.code).join("、")}
                  </span>
                ) : null}
                {page.issues
                  .filter((issue) => issue.code !== "expiring-image-url")
                  .map((issue, index) => (
                    <small
                      className="nw-import-reason"
                      key={`${issue.code}:${index}`}
                    >
                      {importDetail(issue.detail)}
                    </small>
                  ))}
                {page.detail !== "" ? (
                  <small className="nw-import-reason">
                    {importDetail(page.detail)}
                  </small>
                ) : null}
                {datedBy.has(page.externalId) ? (
                  <small className="nw-import-reason">
                    Date 为空，已用创建日期补为 {datedBy.get(page.externalId)}。
                  </small>
                ) : null}
              </li>
            ))}
          </ul>

          {issues.length > 0 ? (
            <p className="nw-import-issues-summary">
              没有带过来的内容：
              {issues.map(({ code, count }) => `${code} ×${count}`).join("、")}
            </p>
          ) : null}

          {confirmable.length > 0 ? (
            <div className="nw-import-confirm">
              <button
                className="nw-btn"
                disabled={busy !== null}
                onClick={() => void controller.applyAll()}
                type="button"
              >
                {busy === "apply"
                  ? "写入中……"
                  : `确认导入（写入 ${writable} 件作品${total > 1 ? `，${appliedCount > 0 ? "剩余 " : "分 "}${confirmable.length} 批` : ""}）`}
              </button>
              <p className="nw-m">
                试跑计划在 15
                分钟内有效，并绑定当前选择与作品版本。试跑后的编辑或来源变化会由服务器拒绝，
                请重新试跑后确认；同一作品的所有语言版本会一起写入或回滚，其他作品可独立成功。
              </p>
              <p className="nw-m">
                试跑没有写入任何内容。写入时状态跟着 bundle
                走：「Published」为真的那一页会被直接发表，
                为假的或缺失的是草稿；系统以实际发表时间为准。确认前请先看清上面每一页的动作。
              </p>
            </div>
          ) : null}

          {appliedCount > 0 && confirmable.length === 0 && busy === null ? (
            <p className="nw-import-done">
              <Link className="nw-btn nw-pri" href="/write">
                去看写作台
              </Link>
              <button className="nw-btn" type="button" onClick={another}>
                再导入一批
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
