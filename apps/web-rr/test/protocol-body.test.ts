/**
 * The Web tier's transport and the request body, seen from the wire.
 *
 * The transport's guard watches the parser: it holds the application's
 * answer while the message has not arrived whole, because the parser may
 * still reject the request. **How it watches the parser is the whole
 * question**, and the wrong way round takes the request's body away from
 * the application:
 *
 *   - Node's own documentation says that `'readable'` takes precedence over
 *     `'data'`. A request with a `'readable'` listener stops flowing, so the
 *     application's `'data'` listener never sees the body.
 *   - Measured against a real socket, under both runtimes, an application
 *     behind such a listener received **zero bytes**.
 *
 * So this file asks the only question that matters, against the **real
 * production process**: does the application receive the body the client
 * sent?
 *
 * The route is a comment write, because the upstream mock answers with the
 * comment it was given. The answer therefore carries the body back: a body
 * that arrived whole comes back whole, and a body that did not arrive is
 * refused before the upstream is ever asked. The difference between the two
 * answers is the proof — a test that only said "the answer is not an error"
 * would pass for the wrong reasons.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect } from "node:net";
import { StringDecoder } from "node:string_decoder";

import { MOCK_TOKENS } from "../mocks/rest-api.ts";
import { baseUrl, mockApi, registerPublicWebApp } from "./support/web-behavior-harness.ts";

registerPublicWebApp();

/** The article the mock API knows about. */
const SLUG = "portable-web-foundation";

/**
 * Send a request on a raw socket and report what came back.
 *
 * A raw socket rather than `fetch`, because this is a transport contract:
 * `fetch` hides the connection behind a pool, and the pool is exactly what
 * differs between the two runtimes.
 */
function wire(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    // A byte stream, decoded as bytes become characters: a multi-byte
    // character can straddle two reads, and decoding each read on its own
    // would replace it with a question mark.
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(buffer);
    }, 10_000);
    socket.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(buffer);
    });
    socket.on("connect", () => {
      socket.write(request, "utf8");
    });
  });
}

/** A comment write, with the body the client chooses to send. */
function commentWrite(port: number, body: string | null): string {
  const headers = [
    `POST /api/articles/${SLUG}/comments HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    `Origin: http://127.0.0.1:${port}`,
    "Content-Type: application/json",
    `Cookie: nw_access=${MOCK_TOKENS.accessToken}`,
    "Connection: close",
  ];
  if (body !== null) headers.push(`Content-Length: ${Buffer.byteLength(body, "utf8")}`);
  return [...headers, "", body ?? ""].join("\r\n");
}

test("the production application receives the whole body", async () => {
  // The body is the comment. The application reads it, forwards it, and the
  // upstream answers with the comment it was given — so the body comes back
  // on the wire, and it comes back **whole**.
  const port = Number(new URL(baseUrl).port);
  const body = JSON.stringify({ body: "值得一读" });

  const answer = await wire(port, commentWrite(port, body));

  assert.match(answer, /^HTTP\/1\.1 201 /, `the comment was written: ${answer}`);
  assert.ok(
    answer.includes("值得一读"),
    `the body the application read is the body the client sent: ${answer}`,
  );
});

test("the production application says so when there is no body", async () => {
  // The control. The same write with no body at all: the application reads
  // nothing, refuses the write on its own, and never asks the upstream. The
  // two answers differ, so the first one is a real statement about the
  // body — and not about something else that happened to differ.
  const port = Number(new URL(baseUrl).port);
  mockApi.resetRequests();

  const answer = await wire(port, commentWrite(port, null));

  assert.match(answer, /^HTTP\/1\.1 400 /, `an empty comment is not a comment: ${answer}`);
  assert.ok(
    answer.includes("must be valid JSON"),
    `the application refused the write itself: ${answer}`,
  );
  assert.deepEqual(
    mockApi.requests().filter((entry) => entry.includes("/comments")),
    [],
    "the upstream was never asked, because there was no body to ask about",
  );
});
