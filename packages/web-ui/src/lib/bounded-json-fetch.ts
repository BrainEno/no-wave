import {
  readLimitedStream,
  resolveUpstreamTimeoutMs,
  UpstreamTimeoutError,
  withUpstreamDeadline,
} from "@no-wave/web-http";

export const DEFAULT_BOUNDED_JSON_TIMEOUT_MS = 8_000;

export type BoundedJsonFetchErrorCode =
  | "cancelled"
  | "timeout"
  | "unavailable"
  | "invalid-response";

export class BoundedJsonFetchError extends Error {
  readonly code: BoundedJsonFetchErrorCode;

  constructor(code: BoundedJsonFetchErrorCode, message: string) {
    super(message);
    this.name = "BoundedJsonFetchError";
    this.code = code;
  }
}

export type BoundedJsonFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export interface BoundedJsonFetcherOptions {
  fetchImpl?: BoundedJsonFetch;
  timeoutMs?: number;
  maxBytes: number;
}

export interface BoundedJsonRequest {
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers: HeadersInit;
  body?: string;
  signal: AbortSignal;
  /** Non-2xx status codes whose JSON error body should still be parsed under the same byte/time budget. */
  parseErrorStatuses?: readonly number[];
}

export type BoundedJsonResult =
  | { readonly kind: "ok"; readonly status: number; readonly data: unknown }
  | {
      readonly kind: "http-error";
      readonly status: number;
      readonly errorCode: string | null;
      readonly envelope: Record<string, unknown> | null;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cancelBodyQuietly(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

function validateMaxBytes(maxBytes: number): number {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("Invalid bounded JSON fetch maxBytes.");
  }
  return maxBytes;
}

function isJsonContentType(contentType: string | null): boolean {
  return /^application\/json(?:\s*;|$)/i.test(contentType ?? "");
}

function hasValidDeclaredLength(
  lengthHeader: string | null,
  maxBytes: number,
): boolean {
  if (lengthHeader === null) return true;
  if (!/^\d+$/.test(lengthHeader)) return false;
  const parsed = Number(lengthHeader);
  return Number.isSafeInteger(parsed) && parsed <= maxBytes;
}

function extractErrorCode(envelope: Record<string, unknown>): string | null {
  if (!isRecord(envelope.error)) return null;
  const code = envelope.error.code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

/**
 * Creates a bounded, same-origin JSON fetcher that encapsulates request
 * cancellation, deadline enforcement across headers and streamed body,
 * Content-Type/Content-Length validation, byte-ceiling enforcement, fatal
 * UTF-8 decoding, and `{ data }` envelope checks.
 *
 * Domain-specific headers, idempotency keys, and HTTP status error mappings
 * remain with each caller.
 */
export function createBoundedJsonFetcher({
  fetchImpl = fetch,
  timeoutMs = DEFAULT_BOUNDED_JSON_TIMEOUT_MS,
  maxBytes,
}: BoundedJsonFetcherOptions): {
  request(req: BoundedJsonRequest): Promise<BoundedJsonResult>;
} {
  const timeout = resolveUpstreamTimeoutMs(timeoutMs);
  const byteLimit = validateMaxBytes(maxBytes);

  return Object.freeze({
    async request(req: BoundedJsonRequest): Promise<BoundedJsonResult> {
      const parent = req.signal;
      try {
        parent.throwIfAborted();
        return await withUpstreamDeadline(timeout, async (deadline) => {
          const signal = AbortSignal.any([parent, deadline]);
          signal.throwIfAborted();
          let onAbort!: () => void;
          const aborted = new Promise<never>((_resolve, reject) => {
            onAbort = () =>
              reject(
                new BoundedJsonFetchError(
                  "cancelled",
                  "Request was cancelled.",
                ),
              );
            signal.addEventListener("abort", onAbort, { once: true });
          });

          const operation = (async (): Promise<BoundedJsonResult> => {
            const response = await fetchImpl(req.url, {
              method: req.method,
              headers: req.headers,
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
              signal,
              ...(req.body === undefined ? {} : { body: req.body }),
            });

            const shouldParseError =
              !response.ok &&
              (req.parseErrorStatuses?.includes(response.status) ?? false);

            if (signal.aborted || (!response.ok && !shouldParseError)) {
              cancelBodyQuietly(response);
              signal.throwIfAborted();
              return {
                kind: "http-error",
                status: response.status,
                errorCode: null,
                envelope: null,
              };
            }

            if (
              !isJsonContentType(response.headers.get("content-type")) ||
              !response.body ||
              !hasValidDeclaredLength(
                response.headers.get("content-length"),
                byteLimit,
              )
            ) {
              cancelBodyQuietly(response);
              throw new BoundedJsonFetchError(
                "invalid-response",
                "Response failed JSON or size preconditions.",
              );
            }

            // Signal-aware pipe cancels a reader stalled waiting for a body chunk,
            // not only the initial fetch promise.
            const stream = response.body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>(),
              { signal },
            );
            const body = await readLimitedStream(stream, byteLimit);
            signal.throwIfAborted();
            if (!body.ok) {
              throw new BoundedJsonFetchError(
                "invalid-response",
                "Response exceeded allowed byte limit.",
              );
            }

            let decoded: unknown;
            try {
              decoded = JSON.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(body.bytes),
              ) as unknown;
            } catch {
              throw new BoundedJsonFetchError(
                "invalid-response",
                "Response was not valid UTF-8 JSON.",
              );
            }

            if (!isRecord(decoded)) {
              throw new BoundedJsonFetchError(
                "invalid-response",
                "Response envelope was not an object.",
              );
            }

            if (!response.ok) {
              return {
                kind: "http-error",
                status: response.status,
                errorCode: extractErrorCode(decoded),
                envelope: decoded,
              };
            }

            if (
              !("data" in decoded) ||
              (decoded.error !== null && decoded.error !== undefined)
            ) {
              throw new BoundedJsonFetchError(
                "invalid-response",
                "Success response envelope was malformed.",
              );
            }

            return {
              kind: "ok",
              status: response.status,
              data: decoded.data,
            };
          })();

          try {
            return await Promise.race([operation, aborted]);
          } finally {
            signal.removeEventListener("abort", onAbort);
          }
        });
      } catch (error: unknown) {
        if (parent.aborted) {
          throw new BoundedJsonFetchError(
            "cancelled",
            "Request was cancelled.",
          );
        }
        if (error instanceof UpstreamTimeoutError) {
          throw new BoundedJsonFetchError("timeout", "Request timed out.");
        }
        if (error instanceof BoundedJsonFetchError) {
          throw error;
        }
        throw new BoundedJsonFetchError(
          "unavailable",
          "Upstream request failed.",
        );
      }
    },
  });
}
