/**
 * The DELETE answer, checked against the contract that declares it (#439).
 *
 * The handlers used to answer `{"data": true}` while the OpenAPI declared a
 * `DeletionReceipt` object, and the declared 404 could never happen: a row
 * that was not there answered 200 with `false`, while a row the caller may not
 * delete answered 403 — so the endpoint could be used to test whether
 * somebody else's conversation existed.
 *
 * Two things are checked here.
 *
 * The first is a comparison, not a copy: the expected body is read out of the
 * served document and the actual body is validated against it, so a handler
 * cannot drift away from the contract again without this test failing. The
 * contract check in `scripts/web-api-contract.ts` compares paths and methods;
 * this one compares the bytes that come back.
 *
 * The second is that "not there" and "not yours" answer the same thing — the
 * property `GET` has always had for conversations, where membership is the only
 * way to learn that one exists. Since ADR 0070 §1 a participant may delete
 * **their own side** of a conversation, so "not yours" now means "you are not
 * a participant in it", and that is the case this test pins.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createApiServer } from "../../server.ts";
import { createSqliteClient, runSqliteMigrations } from "../../persistence/sqlite.ts";
import { createSqliteStore } from "../../persistence/sqlite-store.ts";
import { authEnv, signedToken, withServer } from "../../test-support/rest-server-harness.ts";
import { OPENAPI_DOCUMENT } from "./openapi/index.ts";
import { ConversationAccessError } from "../../domain/errors.ts";

type Schema = Record<string, unknown>;

const DOCUMENT = OPENAPI_DOCUMENT as unknown as {
  paths: Record<string, Record<string, Schema>>;
  components: { schemas: Record<string, Schema> };
};

/** The `$ref`-resolved schema of one operation's `200` response body. */
function successSchema(path: string, method: string): Schema {
  const operation = DOCUMENT.paths[path]?.[method];
  assert.ok(operation, `${method.toUpperCase()} ${path} must be documented`);
  const response = (operation.responses as Record<string, Schema>)["200"];
  assert.ok(response, `${method.toUpperCase()} ${path} must document a 200`);
  const content = response.content as Record<string, Schema>;
  const media = content["application/json"];
  assert.ok(media, `${method.toUpperCase()} ${path} must document a JSON 200`);
  return (media.schema as Schema);
}

function resolve(schema: Schema): Schema {
  const ref = schema.$ref;
  if (typeof ref !== "string") return schema;
  const name = ref.replace("#/components/schemas/", "");
  const resolved = DOCUMENT.components.schemas[name];
  assert.ok(resolved, `the contract refers to an unknown schema: ${name}`);
  return resolved;
}

/**
 * Validate a response body against the contract's schema.
 *
 * Only the shapes this document actually uses are supported, and an
 * unsupported one fails loudly instead of passing silently — a validator that
 * quietly accepts everything would be the same mistake as the contract check
 * it replaces.
 */
function assertMatchesSchema(value: unknown, schema: Schema, where: string): void {
  const resolved = resolve(schema);
  const type = resolved.type;
  if (type === "object") {
    assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), `${where} must be an object`);
    const record = value as Record<string, unknown>;
    const required = (resolved.required as string[] | undefined) ?? [];
    for (const key of required) {
      assert.ok(key in record, `${where} must have the required key "${key}"`);
    }
    const properties = (resolved.properties as Record<string, Schema> | undefined) ?? {};
    for (const [key, property] of Object.entries(properties)) {
      if (key in record) assertMatchesSchema(record[key], property, `${where}.${key}`);
    }
    return;
  }
  if (type === "array") {
    assert.ok(Array.isArray(value), `${where} must be an array`);
    const items = resolved.items as Schema | undefined;
    if (items) value.forEach((item, index) => assertMatchesSchema(item, items, `${where}[${index}]`));
    return;
  }
  if (type === "boolean") {
    assert.equal(typeof value, "boolean", `${where} must be a boolean`);
    return;
  }
  if (type === "string") {
    assert.equal(typeof value, "string", `${where} must be a string`);
    return;
  }
  if (type === "integer" || type === "number") {
    assert.equal(typeof value, "number", `${where} must be a number`);
    return;
  }
  assert.fail(`${where} uses a schema type this validator does not understand: ${String(type)}`);
}

/** A server on a real SQLite store, so the store's own answers are exercised. */
async function withStore(run: (origin: string, store: ReturnType<typeof createSqliteStore>) => Promise<void>): Promise<void> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteStore(db);
  const server = createApiServer({ store, env: authEnv, logger: () => {} });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`, store);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
  }
}

test("every DELETE that declares a deletion receipt answers that receipt", async () => {
  await withStore(async (origin, store) => {
    const owner = "delete-receipt-owner";
    const stranger = "delete-receipt-stranger";
    const conversation = await store.createConversation({ actorId: owner, participantIds: [stranger] });
    assert.ok(conversation, "the conversation must exist");
    const tag = await store.createTag({ actorId: owner, name: "删除回执标签" });

    const cases: Array<{ path: string; id: string }> = [
      { path: "/api/v1/conversations/{id}", id: conversation.id },
      { path: "/api/v1/taxonomies/{id}", id: tag.id },
    ];

    for (const { path, id } of cases) {
      const response = await fetch(`${origin}${path.replace("{id}", encodeURIComponent(id))}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${signedToken(owner)}` },
      });
      assert.equal(response.status, 200, `DELETE ${path} must succeed`);
      const body: unknown = await response.json();
      assertMatchesSchema(body, successSchema(path, "delete"), `DELETE ${path}`);
      // The receipt is an object, not a bare boolean: a client generated from
      // the contract reads `data.deleted`, and a boolean would deserialise as
      // the wrong type.
      assert.deepEqual(body, { data: { deleted: true } });
    }
  });
});

test("a row that is not there answers 404, and so does a row the caller is not in", async () => {
  await withStore(async (origin, store) => {
    const owner = "delete-receipt-owner";
    const stranger = "delete-receipt-stranger";
    const outsider = "delete-receipt-outsider";
    const conversation = await store.createConversation({ actorId: owner, participantIds: [stranger] });
    assert.ok(conversation, "the conversation must exist");

    // Not there at all.
    const absent = await fetch(`${origin}/api/v1/conversations/${randomUUID()}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${signedToken(owner)}` },
    });
    assert.equal(absent.status, 404);
    const absentBody: unknown = await absent.json();
    assert.equal((absentBody as { error: { code: string } }).error.code, "NOT_FOUND");

    // There, but the caller is not a participant at all. Membership is the
    // only way to learn that a conversation exists, so this answers exactly
    // what an absent row answers (ADR 0070 §1).
    const notYours = await fetch(`${origin}/api/v1/conversations/${conversation.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${signedToken(outsider)}` },
    });
    assert.equal(notYours.status, 404);
    const notYoursBody: unknown = await notYours.json();
    assert.equal((notYoursBody as { error: { code: string } }).error.code, "NOT_FOUND");

    // The two answers must be indistinguishable, or the endpoint is a probe
    // for the existence of somebody else's conversation.
    assert.deepEqual(notYoursBody, absentBody);

    // A participant may delete **their own side** of the conversation, and
    // the answer is the same receipt everybody gets. Deleting is a view
    // state now, not a destruction of the other side's record (ADR 0070 §1).
    const participantDelete = await fetch(`${origin}/api/v1/conversations/${conversation.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${signedToken(stranger)}` },
    });
    assert.equal(participantDelete.status, 200);
    assert.deepEqual(await participantDelete.json(), { data: { deleted: true } });

    // And the other side still has the conversation, with its history.
    const otherSide = await fetch(`${origin}/api/v1/conversations/${conversation.id}`, {
      headers: { authorization: `Bearer ${signedToken(owner)}` },
    });
    assert.equal(otherSide.status, 200, "deleting one side must not delete the other's conversation");
  });
});

test("a conversation the caller may not delete is not answered 403", async () => {
  // The transport maps the store's access refusal to the same answer it gives
  // for an absent row. This checks the mapping itself, without a database.
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/v1/conversations/00000000-0000-4000-8000-000000000000`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${signedToken("delete-receipt-owner")}` },
    });
    assert.equal(response.status, 404, "a forbidden conversation must not be distinguishable from an absent one");
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "NOT_FOUND");
  }, {
    env: authEnv,
    store: {
      async isSessionRevoked() { return false; },
      async deleteConversation() { throw new ConversationAccessError("Only a participant can delete their side of this conversation."); },
    },
  });
});
