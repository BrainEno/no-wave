/**
 * The moderation contract, checked against what the API actually answers.
 *
 * `pnpm openapi:check` proves that the checked-in document matches the route
 * table. It does not prove that the document matches the *responses*: a
 * schema may require a field the runtime never sends, and the runtime may
 * send a field the schema never declares. Both mistakes are invisible to the
 * generator, because the generator reads the same hand-written schema the
 * runtime is checked against here.
 *
 * So this file runs the moderation calls over HTTP and checks each answer
 * against the schema the OpenAPI document publishes for that call.
 *
 * The validator covers the subset of JSON Schema the moderation schemas use:
 * objects with `required` and `properties`, `enum`, `oneOf`/`anyOf` with a
 * null branch, arrays with `items`, strings, integers, booleans and null.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { authEnv, signedToken, withServer } from "./test-support/rest-server-harness.ts";
import { MODERATION_FAKE_SUBJECT, fakeModeration } from "./test-support/moderation-fake.ts";
import { buildOpenApiDocument } from "./transport/rest/openapi/document.ts";
import type { JsonSchema } from "./transport/rest/openapi/schemas.ts";

/** An instance with moderation switched on and two administrators. */
const moderationEnv = {
  ...authEnv,
  MODERATION_ENABLED: "true",
  ADMIN_USER_IDS: "reviewer-1,reviewer-2",
};

const REPORTER = "reporter-1";
const SUBJECT = MODERATION_FAKE_SUBJECT;
const REVIEWER = "reviewer-1";
const REVIEWER_TWO = "reviewer-2";

/* -------------------------------------------------------------------------- */
/* A small validator for the schema subset in use                             */
/* -------------------------------------------------------------------------- */

type Schema = JsonSchema;

function resolveRef(schema: Schema, document: Record<string, unknown>): Schema {
  const ref = schema["$ref"];
  if (typeof ref !== "string") return schema;
  const name = ref.replace("#/components/schemas/", "");
  const schemas = document["components"] as { schemas?: Record<string, Schema> } | undefined;
  const target = schemas?.schemas?.[name];
  assert.ok(target, `the document has no schema called ${name}`);
  return target;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
  const actual = typeOf(value);
  if (expected === "number") return actual === "number" || actual === "integer";
  return actual === expected;
}

/** The problems a value has against a schema. */
function validate(schema: Schema, value: unknown, path: string, document: Record<string, unknown>): string[] {
  const resolved = resolveRef(schema, document);
  const problems: string[] = [];

  const oneOf = resolved["oneOf"];
  if (Array.isArray(oneOf)) {
    const branches = oneOf.map((branch) => validate(branch as Schema, value, path, document));
    if (!branches.some((branch) => branch.length === 0)) {
      problems.push(`${path} matches none of the oneOf branches`);
      return problems;
    }
    return problems;
  }

  const anyOf = resolved["anyOf"];
  if (Array.isArray(anyOf)) {
    const branches = anyOf.map((branch) => validate(branch as Schema, value, path, document));
    if (!branches.some((branch) => branch.length === 0)) {
      problems.push(`${path} matches none of the anyOf branches`);
    }
    return problems;
  }

  const expected = resolved["type"];
  if (typeof expected === "string" && !matchesType(value, expected)) {
    problems.push(`${path} should be ${expected} but is ${typeOf(value)}`);
    return problems;
  }

  const enumValues = resolved["enum"];
  if (Array.isArray(enumValues) && !enumValues.includes(value as never)) {
    problems.push(`${path} is not one of the allowed values (${JSON.stringify(value)})`);
  }

  if (expected === "object" || (expected === undefined && typeOf(value) === "object")) {
    if (typeOf(value) !== "object") return problems;
    const record = value as Record<string, unknown>;
    const properties = (resolved["properties"] ?? {}) as Record<string, Schema>;
    const required = (resolved["required"] ?? []) as string[];
    for (const name of required) {
      if (!(name in record)) problems.push(`${path}.${name} is required but the answer does not carry it`);
    }
    for (const [name, member] of Object.entries(record)) {
      const property = properties[name];
      if (property === undefined) {
        // The document does not declare this field, so a client cannot rely on
        // it and the contract does not describe it.
        problems.push(`${path}.${name} is answered but the schema does not declare it`);
        continue;
      }
      problems.push(...validate(property, member, `${path}.${name}`, document));
    }
  }

  if (expected === "array" && Array.isArray(value)) {
    const items = resolved["items"];
    if (items !== undefined) {
      value.forEach((member, index) => {
        problems.push(...validate(items as Schema, member, `${path}[${index}]`, document));
      });
    }
  }

  if (expected === "string" && typeof value === "string") {
    const maxLength = resolved["maxLength"];
    if (typeof maxLength === "number" && value.length > maxLength) {
      problems.push(`${path} is longer than ${maxLength} characters`);
    }
    const minLength = resolved["minLength"];
    if (typeof minLength === "number" && value.length < minLength) {
      problems.push(`${path} is shorter than ${minLength} characters`);
    }
  }

  if (expected === "integer" && typeof value === "number") {
    const minimum = resolved["minimum"];
    if (typeof minimum === "number" && value < minimum) {
      problems.push(`${path} is below the minimum of ${minimum}`);
    }
  }

  return problems;
}

/* -------------------------------------------------------------------------- */
/* The document, and the schema a call publishes                              */
/* -------------------------------------------------------------------------- */

const document = buildOpenApiDocument() as unknown as Record<string, unknown>;

/**
 * The schema the document publishes for the body of a response.
 *
 * The path is the OpenAPI path, the method is the HTTP method, and the status
 * is the status the call answers with.
 */
function responseSchema(path: string, method: string, status: number): Schema {
  const paths = document["paths"] as Record<string, Record<string, Record<string, unknown>>>;
  const operation = paths[path]?.[method];
  assert.ok(operation, `the document has no ${method.toUpperCase()} ${path}`);
  const responses = operation["responses"] as Record<string, Record<string, unknown>>;
  const response = responses[String(status)];
  assert.ok(response, `the document has no ${status} answer for ${method.toUpperCase()} ${path}`);
  const content = response["content"] as Record<string, { schema?: Schema }>;
  const schema = content["application/json"]?.schema;
  assert.ok(schema, `the document has no body schema for ${method.toUpperCase()} ${path}`);
  return schema;
}

/** The schema the document publishes for the request body of a call. */
function requestSchema(path: string, method: string): Schema | null {
  const paths = document["paths"] as Record<string, Record<string, Record<string, unknown>>>;
  const operation = paths[path]?.[method];
  const body = operation?.["requestBody"] as { content?: Record<string, { schema?: Schema }> } | undefined;
  return body?.content?.["application/json"]?.schema ?? null;
}

async function readProblems(path: string, method: string, status: number, body: unknown): Promise<string[]> {
  const schema = responseSchema(path, method, status);
  return validate(schema, body, "body", document);
}

/* -------------------------------------------------------------------------- */
/* The calls                                                                   */
/* -------------------------------------------------------------------------- */

const post = (body: unknown, token: string, key?: string): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${signedToken(token)}`,
    ...(key === undefined ? {} : { "idempotency-key": key }),
  },
  body: JSON.stringify(body),
});

test("every moderation answer matches the schema the document publishes", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const problems: string[] = [];

    // 1. File a report.
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment", note: "rude" },
      REPORTER,
      "report-1",
    ));
    assert.equal(filed.status, 201);
    const filedBody = await filed.json() as unknown;
    problems.push(...await readProblems("/api/v1/reports", "post", 201, filedBody));
    const receipt = filedBody as { data: { id: string; caseId: string } };

    // 2. Read the reporter's own report.
    const own = await fetch(baseUrl + `/api/v1/me/reports/${receipt.data.id}`, {
      headers: { authorization: `Bearer ${signedToken(REPORTER)}` },
    });
    assert.equal(own.status, 200);
    problems.push(...await readProblems("/api/v1/me/reports/{reportId}", "get", 200, await own.json()));

    // 3. Read the queue.
    const queue = await fetch(baseUrl + "/api/v1/admin/moderation/cases", {
      headers: { authorization: `Bearer ${signedToken(REVIEWER)}` },
    });
    assert.equal(queue.status, 200);
    const queueBody = await queue.json() as unknown;
    problems.push(...await readProblems("/api/v1/admin/moderation/cases", "get", 200, queueBody));
    const cases = queueBody as { data: { id: string }[] };

    // 4. Read one case.
    const one = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${cases.data[0]?.id ?? "missing"}`, {
      headers: { authorization: `Bearer ${signedToken(REVIEWER)}` },
    });
    assert.equal(one.status, 200);
    problems.push(...await readProblems("/api/v1/admin/moderation/cases/{caseId}", "get", 200, await one.json()));

    // 5. Decide the case.
    const decided = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${cases.data[0]?.id ?? "missing"}/decisions`, post(
      { action: "visibility_hold", reasonCategory: "harassment", expectedVersion: 1 },
      REVIEWER,
      "decision-1",
    ));
    assert.equal(decided.status, 201);
    const decidedBody = await decided.json() as unknown;
    problems.push(...await readProblems("/api/v1/admin/moderation/cases/{caseId}/decisions", "post", 201, decidedBody));
    const decision = decidedBody as { data: { id: string } };

    // 6. Read the subject's own decision.
    const notice = await fetch(baseUrl + `/api/v1/me/moderation-decisions/${decision.data.id}`, {
      headers: { authorization: `Bearer ${signedToken(SUBJECT)}` },
    });
    assert.equal(notice.status, 200);
    problems.push(...await readProblems("/api/v1/me/moderation-decisions/{decisionId}", "get", 200, await notice.json()));

    // 7. Appeal the decision.
    const appealed = await fetch(
      baseUrl + `/api/v1/me/moderation-decisions/${decision.data.id}/appeals`,
      post({ note: "this is not what happened" }, SUBJECT, "appeal-1"),
    );
    assert.equal(appealed.status, 201);
    const appealedBody = await appealed.json() as unknown;
    problems.push(...await readProblems("/api/v1/me/moderation-decisions/{decisionId}/appeals", "post", 201, appealedBody));
    const appeal = appealedBody as { data: { id: string } };

    // 8. Resolve the appeal.
    const resolved = await fetch(baseUrl + `/api/v1/admin/moderation/appeals/${appeal.data.id}/resolutions`, post(
      { outcome: "reversed" },
      REVIEWER_TWO,
      "resolution-1",
    ));
    assert.equal(resolved.status, 200);
    problems.push(...await readProblems("/api/v1/admin/moderation/appeals/{appealId}/resolutions", "post", 200, await resolved.json()));

    assert.deepEqual(problems, [], problems.join("\n"));
  }, { env: moderationEnv, store: state });
});

test("the appeal body is not the report body", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    // The appeal names a decision in the path, so its body may only carry a
    // note. It must not accept the report's target and reason.
    const schema = requestSchema("/api/v1/me/moderation-decisions/{decisionId}/appeals", "post");
    assert.ok(schema, "the appeal declares a request body");
    const resolved = resolveRef(schema, document);
    const properties = (resolved["properties"] ?? {}) as Record<string, unknown>;
    assert.deepEqual(Object.keys(properties), ["note"]);
    assert.equal("targetId" in properties, false);
    assert.equal("reason" in properties, false);

    // The report body, by contrast, does name a target and a reason.
    const reportSchema = requestSchema("/api/v1/reports", "post");
    assert.ok(reportSchema);
    const reportProperties = (resolveRef(reportSchema, document)["properties"] ?? {}) as Record<string, unknown>;
    assert.ok("targetId" in reportProperties);
    assert.ok("reason" in reportProperties);
  }, { env: moderationEnv, store: state });
});

test("the report receipt does not promise the target it withheld", async () => {
  // The receipt deliberately does not name the target, so the published
  // schema must not require a field the runtime withholds.
  const schema = responseSchema("/api/v1/reports", "post", 201);
  const data = (schema["properties"] as Record<string, Schema> | undefined)?.["data"];
  assert.ok(data, "the receipt is the `data` member of the answer");
  const receipt = resolveRef(data, document);
  const required = (receipt["required"] ?? []) as string[];
  const properties = (receipt["properties"] ?? {}) as Record<string, unknown>;
  assert.equal(required.includes("targetId"), false, "the receipt does not name the target");
  assert.equal("targetId" in properties, false, "the receipt does not declare the target");
  for (const name of required) {
    assert.ok(name in properties, `${name} is required and must be declared`);
  }
});
