import { NOTIFICATION_EXPECTED_ACTOR_HEADER } from "@no-wave/web-http";
import { BoundedJsonFetchError, createBoundedJsonFetcher } from "./bounded-json-fetch.ts";
import { isNotificationItem, type NotificationItem } from "./chrome.ts";
import { parseNotificationPage, type NotificationPage } from "./notification-pages.ts";

export const NOTIFICATION_BODY_LIMIT = 1024 * 1024;
export type NotificationProblem = "unauthenticated" | "account-changed" | "unavailable" | "invalid-response" | "timeout" | "cancelled" | "stalled-page";
export class NotificationRequestError extends Error {
  readonly code: NotificationProblem;
  constructor(code: NotificationProblem) { super(`Notification request failed: ${code}.`); this.name = "NotificationRequestError"; this.code = code; }
}
export type NotificationTransport = {
  actor(signal: AbortSignal): Promise<string>;
  count(signal: AbortSignal, actorId: string): Promise<number>;
  page(cursor: string | null, signal: AbortSignal, actorId: string): Promise<NotificationPage>;
  mark(id: string | undefined, signal: AbortSignal, actorId: string): Promise<NotificationItem | number>;
};
type NotificationFetch = (url: string, init: RequestInit) => Promise<Response>;
const ROOT = "/api/authoring/notifications";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const invalid = () => new NotificationRequestError("invalid-response");
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const total = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** IDs restrict a verified account; a cookie hint or a notification ID cannot identify one. */
export function isNotificationActor(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 300 || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) return false;
  try { encodeURIComponent(value); return true; } catch { return false; }
}
function instant(value: string): boolean {
  try { return new Date(value).toISOString() === value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value); } catch { return false; }
}
function item(value: unknown): value is NotificationItem {
  return isNotificationItem(value) && ID.test(value.id) && value.eventKey.trim().length > 0 && value.eventKey.length <= 512 &&
    instant(value.createdAt) && (value.readAt === null || instant(value.readAt));
}

function mapNotificationHttpError(status: number, errorCode: string | null): NotificationRequestError {
  if (status === 409) {
    return new NotificationRequestError(errorCode === "ACCOUNT_CHANGED" ? "account-changed" : "unavailable");
  }
  return new NotificationRequestError(status === 401 ? "unauthenticated" : "unavailable");
}

/** A strict browser boundary, not a replacement for the API's authorization or read-state rules. */
export function createNotificationTransport({ fetchImpl = fetch, timeoutMs = 8000 }: {
  fetchImpl?: NotificationFetch; timeoutMs?: number;
} = {}): NotificationTransport {
  const fetcher = createBoundedJsonFetcher({
    fetchImpl,
    timeoutMs,
    maxBytes: NOTIFICATION_BODY_LIMIT,
  });

  async function request(path: string, method: "GET" | "PUT" | "POST", parent: AbortSignal, actorId?: string): Promise<unknown> {
    const headers = new Headers({ accept: "application/json" });
    if (actorId !== undefined) headers.set(NOTIFICATION_EXPECTED_ACTOR_HEADER, encodeURIComponent(actorId));
    try {
      const result = await fetcher.request({
        url: path,
        method,
        headers,
        signal: parent,
        parseErrorStatuses: [409],
      });
      if (result.kind === "http-error") {
        throw mapNotificationHttpError(result.status, result.errorCode);
      }
      return result.data;
    } catch (error: unknown) {
      if (error instanceof NotificationRequestError) throw error;
      if (error instanceof BoundedJsonFetchError) throw new NotificationRequestError(error.code);
      throw new NotificationRequestError("unavailable");
    }
  }

  return Object.freeze({
    async actor(signal: AbortSignal) {
      const value = await request("/api/authoring/session", "GET", signal);
      if (!record(value) || !isNotificationActor(value.id)) throw invalid();
      return value.id;
    },
    async count(signal: AbortSignal, actorId: string) {
      if (!isNotificationActor(actorId)) throw invalid();
      const value = await request(`${ROOT}/unread-count`, "GET", signal, actorId);
      if (!total(value)) throw invalid();
      return value;
    },
    async page(cursor: string | null, signal: AbortSignal, actorId: string) {
      if (!isNotificationActor(actorId) || cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw invalid();
      const query = new URLSearchParams({ limit: "50" });
      if (cursor !== null) query.set("cursor", cursor);
      const value = await request(`${ROOT}?${query}`, "GET", signal, actorId);
      if (!Array.isArray(value) || !value.every(item) || new Set(value.map((entry: NotificationItem) => entry.id)).size !== value.length) throw invalid();
      try { return parseNotificationPage({ data: value }); } catch { throw invalid(); }
    },
    async mark(id: string | undefined, signal: AbortSignal, actorId: string) {
      if (!isNotificationActor(actorId) || id !== undefined && !ID.test(id)) throw invalid();
      const value = await request(id === undefined ? `${ROOT}/read-all` : `${ROOT}/${encodeURIComponent(id)}/read`, id === undefined ? "POST" : "PUT", signal, actorId);
      if (id === undefined ? !total(value) : !item(value) || value.id !== id || value.readAt === null) throw invalid();
      return value as NotificationItem | number;
    },
  });
}
