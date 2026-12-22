/**
 * Explicit writer-facing persistence and recovery contract summary (issue #418).
 *
 * Distinguishes server-confirmed saves, unconfirmed in-flight/unknown submits,
 * opt-in browser local caches, memory-only unsaved edits, and storage-unavailable
 * failures so writers never mistake a local browser copy for a server autosave
 * and always receive concrete preservation guidance when browser storage fails.
 */

import type { Locale } from "./content.ts";
import type { WritingGuard } from "./writing-session.ts";

export type WritingPersistenceKind =
  | "server-confirmed"
  | "unconfirmed-submit"
  | "storage-unavailable"
  | "local-cached-unsaved"
  | "unsaved-memory-only";

export type WritingPersistenceInput = {
  guard: WritingGuard;
  lastConfirmedServerSaveAt: string | null;
  lastLocalCacheAt: string | null;
  localRecoveryEnabled: boolean;
  hasUncertainSubmit: boolean;
  storageFaultMessage: string | null;
};

export type WritingPersistenceSummary = Readonly<{
  kind: WritingPersistenceKind;
  shouldWarnBeforeUnload: boolean;
  blocksSilentReplay: boolean;
  lastConfirmedServerSaveAt: string | null;
  lastLocalCacheAt: string | null;
  headline: string;
  guidance: string;
}>;

function isValidIsoTimestamp(value: string | null): value is string {
  return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function formatShortTime(iso: string, locale: Locale): string {
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }).format(new Date(iso)) + " UTC";
  } catch {
    return iso;
  }
}

/**
 * Computes the unambiguous persistence contract state for the writing desk.
 *
 * Precedence is strict and safety-first:
 * 1. `unconfirmed-submit`: an earlier save/publish request has an unknown outcome;
 *    never silently replay and always warn before leaving.
 * 2. `storage-unavailable`: opt-in local cache failed while edits are unsaved;
 *    warn before leaving and instruct the writer to download a JSON backup or copy text.
 * 3. `local-cached-unsaved`: unsaved edits exist and a local cache succeeded,
 *    explicitly clarifying it is NOT a server save.
 * 4. `unsaved-memory-only`: unsaved edits exist only in page memory.
 * 5. `server-confirmed`: working draft matches the last server-acknowledged snapshot.
 */
export function summarizeWritingPersistenceState(
  input: WritingPersistenceInput,
  locale: Locale = "zh-CN",
): WritingPersistenceSummary {
  const serverAt = isValidIsoTimestamp(input.lastConfirmedServerSaveAt)
    ? input.lastConfirmedServerSaveAt
    : null;
  const localAt = isValidIsoTimestamp(input.lastLocalCacheAt)
    ? input.lastLocalCacheAt
    : null;
  const en = locale === "en";

  if (input.hasUncertainSubmit) {
    return Object.freeze({
      kind: "unconfirmed-submit",
      shouldWarnBeforeUnload: true,
      blocksSilentReplay: true,
      lastConfirmedServerSaveAt: serverAt,
      lastLocalCacheAt: localAt,
      headline: en
        ? "Last save outcome is unconfirmed"
        : "上次保存结果尚未确认",
      guidance: en
        ? "Do not refresh or blindly resubmit. Check the server catalogue in another tab to avoid creating a duplicate article, or export a local JSON backup first."
        : "请勿直接刷新或盲目重发。请先在新标签页核对服务器作品目录以避免重复创建，或先导出本机 JSON 备份。",
    });
  }

  if (input.guard.dirty && input.storageFaultMessage) {
    return Object.freeze({
      kind: "storage-unavailable",
      shouldWarnBeforeUnload: true,
      blocksSilentReplay: false,
      lastConfirmedServerSaveAt: serverAt,
      lastLocalCacheAt: localAt,
      headline: en
        ? "Local browser cache unavailable — unsaved edits are in memory only"
        : "本机浏览器存储不可用——未保存修改仅在页面内存中",
      guidance: en
        ? `Browser storage failed (${input.storageFaultMessage}). Save directly to the server, download a JSON backup, or copy your text before refreshing or closing this tab.`
        : `本机存储写入失败（${input.storageFaultMessage}）。刷新或关闭标签页前，请直接保存到服务器、下载 JSON 备份，或手动复制正文。`,
    });
  }

  if (input.guard.dirty && input.localRecoveryEnabled && localAt) {
    const localLabel = formatShortTime(localAt, locale);
    const serverClause = serverAt
      ? en
        ? `Last server save: ${formatShortTime(serverAt, locale)}.`
        : `上次服务器确认保存：${formatShortTime(serverAt, locale)}。`
      : en
        ? "Not yet saved to the server."
        : "尚未保存到服务器。";
    return Object.freeze({
      kind: "local-cached-unsaved",
      shouldWarnBeforeUnload: true,
      blocksSilentReplay: false,
      lastConfirmedServerSaveAt: serverAt,
      lastLocalCacheAt: localAt,
      headline: en
        ? `Unsaved changes cached locally on this browser (${localLabel})`
        : `未保存修改已缓存到此浏览器（${localLabel}）`,
      guidance: en
        ? `${serverClause} Local cache is not server autosave and will not sync across devices; save manually when ready.`
        : `${serverClause} 本机缓存不是服务器自动保存，也不会跨设备同步；定稿后请手动保存。`,
    });
  }

  if (input.guard.dirty) {
    const serverClause = serverAt
      ? en
        ? `Last server save: ${formatShortTime(serverAt, locale)}.`
        : `上次服务器确认保存：${formatShortTime(serverAt, locale)}。`
      : en
        ? "Not yet saved to the server."
        : "尚未保存到服务器。";
    return Object.freeze({
      kind: "unsaved-memory-only",
      shouldWarnBeforeUnload: true,
      blocksSilentReplay: false,
      lastConfirmedServerSaveAt: serverAt,
      lastLocalCacheAt: localAt,
      headline: en
        ? "Unsaved edits exist in page memory only"
        : "当前修改仅存在于页面内存中",
      guidance: en
        ? `${serverClause} Refreshing or closing this tab will discard unsaved edits unless you save or enable local recovery.`
        : `${serverClause} 刷新或关闭标签页将丢失未保存内容；请手动保存，或在可信设备上启用本机恢复。`,
    });
  }

  return Object.freeze({
    kind: "server-confirmed",
    shouldWarnBeforeUnload: false,
    blocksSilentReplay: false,
    lastConfirmedServerSaveAt: serverAt,
    lastLocalCacheAt: localAt,
    headline: serverAt
      ? en
        ? `Saved to server (${formatShortTime(serverAt, locale)})`
        : `已保存到服务器（${formatShortTime(serverAt, locale)}）`
      : en
        ? "No unsaved changes"
        : "当前无未保存修改",
    guidance: en
      ? "Editor contents match the latest confirmed baseline."
      : "编辑区内容与最近一次确认基线一致。",
  });
}
