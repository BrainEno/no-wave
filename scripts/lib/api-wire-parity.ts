/**
 * The API's transport under two runtimes: the comparison logic.
 *
 * This module does not start processes and does not send requests. It answers
 * one question — "do these two observations of the API's transport agree?" —
 * and it answers it the same way every time.
 *
 * The reason it is separate from the process management is the reason
 * `scripts/lib/web-parity.ts` is separate from `scripts/runtime-web-parity.ts`:
 * comparison logic is the easiest kind of code to get quietly wrong. A
 * comparison that treats two unequal things as equal, or that swallows a real
 * difference as noise, would make the report say "the runtimes agree" while
 * they do not. So the comparison has its own tests, and those tests assert
 * **specific differences** rather than the absence of them.
 *
 * **What is compared.** The wire, as a client sees it:
 *
 *   - the status line,
 *   - the headers, as a *set* — their order is not part of the contract, and
 *     the two runtimes do not put them in the same order,
 *   - the body.
 *
 * The volatile parts are replaced by placeholders first: the request id, the
 * date, and the `keep-alive` timeout the runtime adds. A generated id is not
 * a behavioural difference; a changed status code is.
 *
 * **What is compared besides the bytes.** Whether the connection was closed.
 * A server that answers and then keeps the connection open has made a
 * promise about the socket, and the promise is part of the answer.
 */
import type { Difference } from "./runtime-parity.ts";

/** One request, and what the client saw. */
export type WireObservation = {
  /** The label used in the report. */
  label: string;
  /** The status line, e.g. `HTTP/1.1 400 Bad Request`. */
  statusLine: string;
  /** The headers, lowercased, without the volatile ones. */
  headers: Record<string, string>;
  /** The body, as text. */
  body: string;
  /** Whether the server closed the connection after the answer. */
  closed: boolean;
  /** The transport error, when the request never got an answer. */
  error: string | null;
};

/**
 * The headers that are allowed to differ between two runs of the same
 * request.
 *
 * `date` changes every second. `keep-alive` is the runtime's own timeout
 * policy. Neither is behaviour.
 */
const VOLATILE_HEADERS = new Set(["date", "keep-alive"]);

/**
 * The shape of a generated identifier.
 *
 * The request id is a uuid: it identifies one run of one request, not one
 * behaviour. Two runs of the same request must not differ because of it.
 */
const IDENTIFIER =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Normalize a raw response head into a status line and a header set.
 *
 * The header names are lowercased and the values trimmed, because HTTP header
 * names are case-insensitive and a runtime is free to write `Content-Type` or
 * `content-type`. The volatile headers are dropped, and a generated id in a
 * header value is replaced by a placeholder.
 */
export function normalizeHead(head: string): {
  statusLine: string;
  headers: Record<string, string>;
} {
  const lines = head.split("\r\n").filter((line) => line.length > 0);
  const statusLine = lines[0] ?? "";
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const boundary = line.indexOf(":");
    if (boundary < 0) continue;
    const name = line.slice(0, boundary).trim().toLowerCase();
    const value = line.slice(boundary + 1).trim();
    if (VOLATILE_HEADERS.has(name)) continue;
    headers[name] = value.replace(IDENTIFIER, "<id>");
  }
  return { statusLine, headers };
}

/**
 * Replace the volatile parts of a body.
 *
 * A request id in a body is the same kind of thing as a request id in a
 * header: it identifies one run, not one behaviour.
 */
export function normalizeBody(body: string): string {
  return body.replace(IDENTIFIER, "<id>");
}

/**
 * Compare two runs of the same request.
 *
 * The questions are asked one at a time, and each one names the field it is
 * about, so a report says *what* differs rather than "the observations are
 * different".
 */
export function compareWireObservations(
  left: WireObservation,
  right: WireObservation,
): Difference[] {
  const differences: Difference[] = [];
  if (left.statusLine !== right.statusLine) {
    differences.push({
      label: left.label,
      kind: "status",
      left: left.statusLine,
      right: right.statusLine,
    });
  }
  const names = [
    ...new Set([...Object.keys(left.headers), ...Object.keys(right.headers)]),
  ].sort();
  for (const name of names) {
    const leftValue = left.headers[name];
    const rightValue = right.headers[name];
    if (leftValue === rightValue) continue;
    differences.push({
      label: left.label,
      kind: "header",
      left: `${name}: ${leftValue ?? "<absent>"}`,
      right: `${name}: ${rightValue ?? "<absent>"}`,
    });
  }
  const leftBody = normalizeBody(left.body);
  const rightBody = normalizeBody(right.body);
  if (leftBody !== rightBody) {
    differences.push({
      label: left.label,
      kind: "body",
      left: leftBody.slice(0, 200),
      right: rightBody.slice(0, 200),
    });
  }
  if (left.closed !== right.closed) {
    differences.push({
      label: left.label,
      kind: "body",
      left: left.closed
        ? "the connection was closed"
        : "the connection stayed open",
      right: right.closed
        ? "the connection was closed"
        : "the connection stayed open",
    });
  }
  if (left.error !== right.error) {
    differences.push({
      label: left.label,
      kind: "body",
      left: left.error ?? "<no error>",
      right: right.error ?? "<no error>",
    });
  }
  return differences;
}

/**
 * Compare two runs of the API's transport.
 *
 * The observations are paired by **label**, not by position: the order in
 * which two runtimes answered is not a behaviour, but a label that is missing
 * from one side is.
 */
export function compareWireRuns(
  left: readonly WireObservation[],
  right: readonly WireObservation[],
): Difference[] {
  const differences: Difference[] = [];
  const leftByLabel = new Map(left.map((item) => [item.label, item]));
  const rightByLabel = new Map(right.map((item) => [item.label, item]));
  for (const label of [
    ...new Set([...leftByLabel.keys(), ...rightByLabel.keys()]),
  ].sort()) {
    const node = leftByLabel.get(label);
    const bun = rightByLabel.get(label);
    if (!node || !bun) {
      differences.push({
        label,
        kind: "body",
        left: node ? "<present>" : "<missing>",
        right: bun ? "<present>" : "<missing>",
      });
      continue;
    }
    differences.push(...compareWireObservations(node, bun));
  }
  return differences;
}
