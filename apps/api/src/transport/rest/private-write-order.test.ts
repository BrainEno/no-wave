import assert from "node:assert/strict";
import test from "node:test";
import { REST_ROUTES } from "./routes.ts";
import { OPERATIONS, operationKey } from "./openapi/operations.ts";
import { authEnv, withServer } from "../../test-support/rest-server-harness.ts";

/**
 * A private write is authenticated before its body is read (ADR 0058).
 *
 * The order is a contract, and a contract nobody checks is a contract nobody
 * keeps. Half the write routes used to read the body first: an anonymous
 * caller could send a malformed document and be told *which part of it* the
 * content contract could not carry, which made the API an oracle for a
 * contract it was not allowed to use.
 *
 * So the check is behavioural rather than a reading of the source: every
 * operation the published contract marks as needing a session is asked, with
 * no credential and a body that could not be parsed, and must answer `401`.
 * A route that reads its body first answers `400` instead, and this test
 * fails.
 *
 * The list of operations is not a list written here. It comes from the route
 * table and the OpenAPI metadata, so a route added tomorrow is covered
 * tomorrow; only the path-parameter values are local, and a parameter this
 * file does not know is a failure rather than a silent skip.
 */
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** A plausible value for every path parameter the route table declares. */
const PARAMETER_VALUES: Record<string, string> = {
  action: "login",
  appealId: "11111111-1111-4111-8111-111111111111",
  article: "11111111-1111-4111-8111-111111111111",
  caseId: "11111111-1111-4111-8111-111111111111",
  decisionId: "11111111-1111-4111-8111-111111111111",
  escalationId: "11111111-1111-4111-8111-111111111111",
  eventId: "11111111-1111-4111-8111-111111111111",
  holdId: "11111111-1111-4111-8111-111111111111",
  id: "11111111-1111-4111-8111-111111111111",
  jobId: "11111111-1111-4111-8111-111111111111",
  messageId: "22222222-2222-4222-8222-222222222222",
  relation: "followers",
  reportId: "11111111-1111-4111-8111-111111111111",
  sessionId: "11111111-1111-4111-8111-111111111111",
  slug: "a-work",
  userId: "a-reader",
};

/** The path of one route, with its parameters filled in. */
function pathOf(route: (typeof REST_ROUTES)[number]): string {
  return (
    "/api/v1" +
    route.segments
      .map((segment) => {
        if (segment.kind === "literal") return "/" + segment.value;
        const value = PARAMETER_VALUES[segment.name];
        assert.ok(value, `no path value is known for the "${segment.name}" parameter`);
        return "/" + value;
      })
      .join("")
  );
}

test("a private write is refused before its body is read", async () => {
  const privateWrites = REST_ROUTES.flatMap((route) =>
    route.methods
      .filter((method) => MUTATING_METHODS.has(method))
      .map((method) => ({ method, route, key: operationKey(method, route.id) }))
      .filter((operation) => OPERATIONS[operation.key]?.security === "session"),
  );

  assert.ok(
    privateWrites.length > 30,
    "the guard must cover the private writes, not a handful of them",
  );

  await withServer(async (baseUrl) => {
    for (const operation of privateWrites) {
      // A body that cannot be parsed: without the credential first, every one
      // of these routes answers `400`.
      const response = await fetch(baseUrl + pathOf(operation.route), {
        method: operation.method,
        headers: { "content-type": "application/json" },
        body: "{",
      });
      const text = await response.text();
      assert.equal(
        response.status,
        401,
        `${operation.key} must refuse an anonymous write before it reads the body: ${text}`,
      );
      assert.equal(
        JSON.parse(text).error?.code,
        "UNAUTHENTICATED",
        `${operation.key} must answer the refusal with the documented code`,
      );
    }
  }, { store: {}, env: authEnv });
});
