import { CONVERSATION_ID_PATTERN, MESSAGE_BODY_MAX_CHARS, MESSAGING_EXPECTED_ACTOR_HEADER, isUsableIdempotencyKey } from "@no-wave/web-http";
import { BoundedJsonFetchError, createBoundedJsonFetcher } from "./bounded-json-fetch.ts";

export type MessagingProblem = "unverified" | "unauthenticated" | "account-changed" | "conflict" | "invalid" | "too-long" | "changed" | "missing" | "unavailable" | "invalid-response" | "timeout" | "cancelled";
export class MessagingRequestError extends Error {
  readonly code: MessagingProblem;
  constructor(code: MessagingProblem) { super(`Messaging request failed: ${code}.`); this.name = "MessagingRequestError"; this.code = code; }
}
export type MessagingTarget = Readonly<{ kind: "start" } | { kind: "reply" | "read"; conversationId: string }>;
export type MessagingIntent = Readonly<{
  target: MessagingTarget;
  actorId: string;
  value: string;
  key: string | null;
  payload: string | undefined;
}>;
/**
 * A message the API accepted.
 *
 * `revokedAt` is `null` for a message as written. A message that was withdrawn
 * is read as an empty body plus this marker (ADR 0070 §6), so a client never
 * has to recognise a tombstone string to know the message is gone.
 */
export type SentMessage = Readonly<{ id: string; conversationId: string; senderId: string; body: string; createdAt: string; revokedAt: string | null }>;
export type MessagingReceipt = Readonly<{ kind: "start"; conversationId: string } | { kind: "reply"; message: SentMessage } | { kind: "read" }>;
export type MessagingTransport = {
  actor(signal: AbortSignal): Promise<string>;
  submit(intent: MessagingIntent, signal: AbortSignal): Promise<MessagingReceipt>;
};
export type MessagingFetch = (path: string, init: RequestInit) => Promise<Response>;
export const MESSAGING_RESPONSE_MAX_BYTES = 256 * 1024;
const invalidResponse = () => new MessagingRequestError("invalid-response");
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The browser can only restrict a verified actor; this value never authenticates one. */
export function isMessagingActor(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 300 || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) return false;
  try { encodeURIComponent(value); return true; } catch { return false; }
}
function instant(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}
function validIntent(intent: MessagingIntent): boolean {
  if (!isMessagingActor(intent.actorId)) return false;
  const target = intent.target;
  if (target.kind !== "start" && !CONVERSATION_ID_PATTERN.test(target.conversationId)) return false;
  if (target.kind === "read") return intent.key === null && intent.payload === undefined && intent.value === "";
  if (!isUsableIdempotencyKey(intent.key) || /[\u0000-\u001f\u007f]/u.test(intent.key)) return false;
  if (target.kind === "start") return isMessagingActor(intent.value) && intent.value !== intent.actorId && intent.payload === JSON.stringify({ participantIds: [intent.value] });
  return target.kind === "reply" && intent.value.length > 0 && intent.value.trim() === intent.value && intent.value.length <= MESSAGE_BODY_MAX_CHARS && intent.payload === JSON.stringify({ body: intent.value });
}
function receiptFor(intent: MessagingIntent, value: unknown): MessagingReceipt {
  if (intent.target.kind === "read") {
    if (value !== true) throw invalidResponse();
    return Object.freeze({ kind: "read" });
  }
  if (!record(value) || typeof value.id !== "string" || !CONVERSATION_ID_PATTERN.test(value.id)) throw invalidResponse();
  if (intent.target.kind === "start") {
    const participants = value.participantIds;
    if (!Array.isArray(participants) || participants.length < 2 || participants.length > 21 || !participants.every(isMessagingActor) ||
        new Set(participants).size !== participants.length || !participants.includes(intent.actorId) || !participants.includes(intent.value)) throw invalidResponse();
    return Object.freeze({ kind: "start", conversationId: value.id });
  }
  if (value.conversationId !== intent.target.conversationId || value.senderId !== intent.actorId || value.body !== intent.value || !instant(value.createdAt)) throw invalidResponse();
  // A freshly accepted message is never withdrawn, but the marker travels with
  // the type so a withdrawn message in a thread and a new one share a shape.
  const revokedAt = value.revokedAt === undefined || value.revokedAt === null ? null : value.revokedAt;
  if (revokedAt !== null && !instant(revokedAt)) throw invalidResponse();
  return Object.freeze({ kind: "reply", message: Object.freeze({ id: value.id, conversationId: intent.target.conversationId,
    senderId: intent.actorId, body: intent.value, createdAt: value.createdAt, revokedAt }) });
}

function mapMessagingHttpError(status: number, errorCode: string | null): MessagingRequestError {
  if (status === 409) {
    return new MessagingRequestError(errorCode === "ACCOUNT_CHANGED" ? "account-changed" : "conflict");
  }
  if (status === 401) return new MessagingRequestError("unauthenticated");
  if (status === 403 || status === 404) return new MessagingRequestError("missing");
  if (status === 400) return new MessagingRequestError("invalid");
  return new MessagingRequestError("unavailable");
}

/** Bounded private JSON, with no automatic write retries and no durable client cache. */
export function createMessagingTransport({ fetchImpl = fetch, timeoutMs = 8000 }: { fetchImpl?: MessagingFetch; timeoutMs?: number } = {}): MessagingTransport {
  const fetcher = createBoundedJsonFetcher({
    fetchImpl,
    timeoutMs,
    maxBytes: MESSAGING_RESPONSE_MAX_BYTES,
  });

  async function request(path: string, parent: AbortSignal, intent?: MessagingIntent): Promise<unknown> {
    const headers = new Headers({ accept: "application/json" });
    if (intent) {
      headers.set(MESSAGING_EXPECTED_ACTOR_HEADER, encodeURIComponent(intent.actorId));
      if (intent.key !== null) headers.set("idempotency-key", intent.key);
      if (intent.payload !== undefined) headers.set("content-type", "application/json");
    }
    try {
      const result = await fetcher.request({
        url: path,
        method: intent ? (intent.target.kind === "read" ? "PUT" : "POST") : "GET",
        headers,
        body: intent?.payload,
        signal: parent,
        parseErrorStatuses: [409],
      });
      if (result.kind === "http-error") {
        throw mapMessagingHttpError(result.status, result.errorCode);
      }
      return result.data;
    } catch (error: unknown) {
      if (error instanceof MessagingRequestError) throw error;
      if (error instanceof BoundedJsonFetchError) throw new MessagingRequestError(error.code);
      throw new MessagingRequestError("unavailable");
    }
  }

  return Object.freeze({
    async actor(signal: AbortSignal) {
      const data = await request("/api/authoring/session", signal);
      if (!record(data) || !isMessagingActor(data.id)) throw invalidResponse();
      return data.id;
    },
    async submit(intent: MessagingIntent, signal: AbortSignal) {
      if (!validIntent(intent)) throw new MessagingRequestError("invalid");
      const target = intent.target;
      const path = target.kind === "start" ? "/api/authoring/inbox" : `/api/authoring/inbox/${encodeURIComponent(target.conversationId)}/${target.kind === "read" ? "read" : "messages"}`;
      return receiptFor(intent, await request(path, signal, intent));
    },
  });
}
