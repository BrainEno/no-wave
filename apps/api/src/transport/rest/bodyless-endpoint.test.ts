/**
 * Endpoints that take no body must not refuse a request because a header
 * declares that there is no body (#444).
 *
 * `content-length: 0` is a declaration that the request carries nothing. It is
 * also what reverse proxies, API gateways and some HTTP clients add to a
 * bodyless request. The routes that take no body used to test whether the
 * header was *present*, so every such request was answered 400 — and because
 * the answer was `BAD_USER_INPUT` rather than a server error, nothing in the
 * logs looked wrong.
 *
 * The two routes this covers are the ones where the refusal costs something:
 * ending a device session is the answer to "I left my phone on the train", and
 * deleting an uploaded image is the answer to "that picture should not be
 * here". Both became impossible behind a gateway that normalises the header.
 *
 * The requests are sent with `node:http` rather than `fetch`, because the
 * whole point is the exact header bytes on the wire.
 */
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { authEnv, signedToken, withServer } from "../../test-support/rest-server-harness.ts";

type RawResponse = { status: number; body: string };

/** A DELETE with exactly the headers given, and no body of its own. */
function rawDelete(baseUrl: string, path: string, headers: Record<string, string>): Promise<RawResponse> {
  const url = new URL(path, baseUrl);
  return new Promise<RawResponse>((resolve, reject) => {
    const request = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: "DELETE",
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
}

const SESSION_PATH = "/api/v1/me/sessions/a-device";
const MEDIA_PATH = "/api/v1/me/media/11111111-1111-4111-8111-111111111111";

test("a bodyless DELETE that declares content-length 0 is not refused as a bad request", async () => {
  await withServer(async (baseUrl) => {
    const authorization = `Bearer ${signedToken("bodyless-user")}`;

    // The header a gateway adds. The request still carries nothing, so it must
    // be answered the way the same request without the header is answered.
    const session = await rawDelete(baseUrl, SESSION_PATH, { authorization, "content-length": "0" });
    assert.notEqual(session.status, 400, `a declared empty body must not be a bad request: ${session.body}`);
    assert.equal(session.status, 404, "an unknown device is still a 404");

    const media = await rawDelete(baseUrl, MEDIA_PATH, { authorization, "content-length": "0" });
    assert.notEqual(media.status, 400, `a declared empty body must not be a bad request: ${media.body}`);
    assert.equal(media.status, 404, "an unknown asset is still a 404");
  }, {
    env: authEnv,
    store: {
      async isSessionRevoked() { return false; },
      async revokeIdentitySession() { return false; },
    },
    mediaAssets: {
      async upload() { throw new Error("unused"); },
      async getPublic() { throw new Error("unused"); },
      async deleteAsset() { throw new (await import("../../application/media-assets.ts")).MediaAssetNotFoundError(); },
    },
  });
});

test("a DELETE that really carries a body is still refused", async () => {
  await withServer(async (baseUrl) => {
    const authorization = `Bearer ${signedToken("bodyless-user")}`;
    const body = JSON.stringify({ sessionId: "another-device" });

    const session = await rawDelete(baseUrl, SESSION_PATH, {
      authorization,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    });
    assert.equal(session.status, 400, "a body on a bodyless endpoint is still a bad request");
    assert.equal((JSON.parse(session.body) as { error: { code: string } }).error.code, "BAD_USER_INPUT");
  }, {
    env: authEnv,
    store: {
      async isSessionRevoked() { return false; },
      async revokeIdentitySession() { return false; },
    },
  });
});
