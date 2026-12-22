import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer as createSmtpServer, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import test, { after, before } from "node:test";
import { createApiServer } from "../server.ts";
import { createPostgresClient, createPostgresStore } from "./postgres.ts";
import { runMigrations } from "./migrate.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import { createSqliteStore } from "./sqlite-store.ts";
import { DEFAULT_AUTHOR_DISPLAY_NAME } from "../domain/profile.ts";
import { openIdentityMailLink } from "../security/identity-mail-link.ts";
import { IDENTITY_MAIL_EVENT_TYPE, type IdentityMailDeliveryObservation, type IdentityMailOutboxPayload } from "../application/identity-mail-contract.ts";
import type { StoredOutboxEvent } from "../application/persistence-ports.ts";
import { createOutboxDelivery } from "./outbox-delivery.ts";

const testDatabase = process.env.TEST_DATABASE_URL;
let sql;
before(async () => {
  if (!testDatabase) return;
  sql = await createPostgresClient({ connectionString: testDatabase, max: 6 });
  await runMigrations(sql);
});
after(async () => { if (sql) await sql.end({ timeout: 5 }); });

const password = "correct horse battery staple"; // Disposable test fixture only.

type SlowRelay = {
  port: number;
  accepted: number;
  completed: number;
  acknowledgementDelays: number[];
  close: () => Promise<void>;
};

async function startSlowRelay(delayMs: number): Promise<SlowRelay> {
  const sockets = new Set<Socket>();
  const relay = { accepted: 0, completed: 0, acknowledgementDelays: [] as number[] };
  const server = createSmtpServer((socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    let buffer = "";
    let inData = false;
    socket.write("220 slow-test-relay ESMTP ready\r\n");
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const end = buffer.indexOf("\r\n");
        if (end < 0) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            relay.accepted += 1;
            const started = Date.now();
            setTimeout(() => {
              if (socket.destroyed) return;
              relay.completed += 1;
              relay.acknowledgementDelays.push(Date.now() - started);
              socket.write("250 2.0.0 queued\r\n");
            }, delayMs);
          }
          continue;
        }
        if (line.startsWith("EHLO")) socket.write("250-slow-test-relay\r\n250 8BITMIME\r\n");
        else if (line.startsWith("MAIL FROM") || line.startsWith("RCPT TO")) socket.write("250 2.1.0 accepted\r\n");
        else if (line.startsWith("DATA")) { inData = true; socket.write("354 end with dot\r\n"); }
        else if (line.startsWith("QUIT")) { socket.write("221 bye\r\n"); socket.end(); }
        else socket.write("250 2.0.0 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    port: address.port,
    get accepted() { return relay.accepted; },
    get completed() { return relay.completed; },
    acknowledgementDelays: relay.acknowledgementDelays,
    close: () => new Promise<void>((resolve, reject) => {
      for (const socket of sockets) socket.destroy();
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("Timed out waiting for the background SMTP delivery.");
}

async function fixture(provider: "SQLite" | "PostgreSQL", envOverrides: NodeJS.ProcessEnv = {}) {
  let db;
  let store;
  if (provider === "SQLite") {
    db = createSqliteClient({ filename: ":memory:", enableWal: false });
    await runSqliteMigrations(db);
    store = createSqliteStore(db);
  } else {
    store = createPostgresStore(sql);
  }
  const env = {
    AUTH_JWT_SECRET: `disposable-test-secret-${randomUUID()}`,
    AUTH_JWT_ISSUER: "https://auth.integration.test",
    AUTH_JWT_AUDIENCE: "api-integration",
    ...envOverrides,
  };
  const email = `test+${randomUUID()}@example.test`;
  let server;
  let base;
  async function start() {
    server = createApiServer({ env, store });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  await start();
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const me = (accessToken) => fetch(base + "/api/v1/me", { headers: { authorization: `Bearer ${accessToken}` } });
  return {
    store, db, env, email, post, me,
    get base() { return base; },
    async restart() {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await start();
    },
    async inspect() {
      if (db) {
        const account = db.prepare("SELECT * FROM auth_accounts WHERE email = ?").get(email);
        const sessions = db.prepare("SELECT * FROM auth_sessions WHERE user_id = ?").all(account.user_id);
        const refresh = db.prepare("SELECT * FROM auth_refresh_tokens WHERE session_id = ?").all(sessions[0].id);
        return { account, sessions, refresh };
      }
      const [account] = await sql.unsafe("SELECT * FROM auth_accounts WHERE email = $1", [email]);
      const sessions = await sql.unsafe("SELECT * FROM auth_sessions WHERE user_id = $1", [account.user_id]);
      const refresh = await sql.unsafe("SELECT * FROM auth_refresh_tokens WHERE session_id = $1", [sessions[0].id]);
      return { account, sessions, refresh };
    },
    async expireSession() {
      if (db) db.prepare("UPDATE auth_sessions SET expires_at = ? WHERE user_id = (SELECT user_id FROM auth_accounts WHERE email = ?)")
        .run("2000-01-01T00:00:00.000Z", email);
      else await sql.unsafe("UPDATE auth_sessions SET expires_at = '2000-01-01T00:00:00Z' WHERE user_id = (SELECT user_id FROM auth_accounts WHERE email = $1)", [email]);
    },
    async close() {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      if (db) db.close();
      else {
        await sql.unsafe(`DELETE FROM revoked_sessions WHERE session_id IN (
          SELECT a.token_id FROM auth_access_tokens a JOIN auth_sessions s ON s.id = a.session_id
          JOIN auth_accounts u ON u.user_id = s.user_id WHERE u.email = $1
        )`, [email]);
        await sql.unsafe("DELETE FROM user_profiles WHERE user_id IN (SELECT user_id FROM auth_accounts WHERE email = $1)", [email]);
        await sql.unsafe("DELETE FROM auth_accounts WHERE email = $1", [email]);
        const rateSubjects = [
          ["register:ip", "127.0.0.1"], ["register:email", email],
          ["login:ip", "127.0.0.1"], ["login:email", email], ["login:email", `unknown-${email}`],
          ["refresh:ip", "127.0.0.1"], ["logout:ip", "127.0.0.1"],
        ];
        const rateSecret = createHmac("sha256", env.AUTH_JWT_SECRET).update("bot-thk:identity-rate-limit:v1").digest();
        const rateKeys = rateSubjects.map((subject) => createHmac("sha256", rateSecret).update(JSON.stringify(subject)).digest("hex"));
        await sql.unsafe("DELETE FROM auth_rate_limits WHERE key = ANY($1::text[])", [rateKeys]);
      }
    },
  };
}

type IdentityFixture = Awaited<ReturnType<typeof fixture>>;

function decodePayload(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

async function readIdentityMailEvents(f: IdentityFixture, userId: string): Promise<StoredOutboxEvent[]> {
  const rows = f.db
    ? f.db.prepare("SELECT id,event_key,event_type,aggregate_id,payload,attempts,available_at,lease_token FROM outbox_events WHERE aggregate_id = ? AND event_type = ? ORDER BY created_at,id")
      .all(userId, IDENTITY_MAIL_EVENT_TYPE)
    : await sql.unsafe("SELECT id,event_key,event_type,aggregate_id,payload,attempts,available_at,lease_token FROM outbox_events WHERE aggregate_id = $1 AND event_type = $2 ORDER BY created_at,id", [userId, IDENTITY_MAIL_EVENT_TYPE]);
  return rows.map(row => ({
    id: String(row.id), event_key: String(row.event_key), event_type: String(row.event_type),
    aggregate_id: String(row.aggregate_id), payload: decodePayload(row.payload), attempts: Number(row.attempts),
    available_at: new Date(row.available_at).toISOString(), lease_token: String(row.lease_token ?? randomUUID()),
  }));
}

async function readIdentityMailEvent(f: IdentityFixture, userId: string, tokenHash?: string): Promise<StoredOutboxEvent> {
  const event = (await readIdentityMailEvents(f, userId)).find(candidate =>
    tokenHash === undefined || (candidate.payload as IdentityMailOutboxPayload).tokenHash === tokenHash);
  assert.ok(event, "the token row and encrypted delivery event must be committed together");
  return event;
}

async function startMigrationCapture(f: IdentityFixture, provider: "SQLite" | "PostgreSQL"): Promise<string> {
  const sessionId = randomUUID();
  const sourceProvider = provider === "SQLite" ? "sqlite" : "postgres";
  const targetProvider = provider === "SQLite" ? "postgres" : "sqlite";
  if (f.db) {
    f.db.prepare("INSERT INTO provider_migration_sessions (session_id,source_provider,target_provider,schema_version,status) VALUES (?,?,?,?, 'recording')")
      .run(sessionId, sourceProvider, targetProvider, "identity-mail-test");
  } else {
    await sql.unsafe("INSERT INTO provider_migration_sessions (session_id,source_provider,target_provider,schema_version,status) VALUES ($1,$2,$3,$4,'recording')",
      [sessionId, sourceProvider, targetProvider, "identity-mail-test"]);
  }
  return sessionId;
}

async function readMigrationChanges(f: IdentityFixture, sessionId: string): Promise<Array<{ entity_type: string; payload: unknown }>> {
  const rows = f.db
    ? f.db.prepare("SELECT entity_type,payload FROM provider_migration_changes WHERE session_id = ? ORDER BY sequence").all(sessionId)
    : await sql.unsafe("SELECT entity_type,payload FROM provider_migration_changes WHERE session_id = $1 ORDER BY sequence", [sessionId]);
  return rows.map(row => ({ entity_type: String(row.entity_type), payload: decodePayload(row.payload) }));
}

async function removeMigrationCapture(f: IdentityFixture, sessionId: string): Promise<void> {
  if (f.db) f.db.prepare("DELETE FROM provider_migration_sessions WHERE session_id = ?").run(sessionId);
  else await sql.unsafe("DELETE FROM provider_migration_sessions WHERE session_id = $1", [sessionId]);
}

async function createTestIdentityAccount(f: IdentityFixture, email: string): Promise<string> {
  const userId = randomUUID();
  const now = Date.now();
  const created = await f.store.createIdentityAccount({
    userId, email, passwordHash: "test-only-password-hash",
    session: {
      userId, sessionId: randomUUID(), accessTokenId: randomUUID(),
      refreshHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
      expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      accessExpiresAt: new Date(now + 15 * 60 * 1000).toISOString(),
    },
  });
  assert.equal(created, true);
  return userId;
}

async function cleanupPostgresIdentityRows({ f, userIds, resetEmails, verificationEmails, migrationSessionId }: {
  f: IdentityFixture;
  userIds: string[];
  resetEmails: string[];
  verificationEmails: string[];
  migrationSessionId?: string;
}): Promise<void> {
  if (migrationSessionId) await removeMigrationCapture(f, migrationSessionId);
  if (f.db) return;
  const emails = [...new Set([...resetEmails, ...verificationEmails])];
  const accounts = emails.length > 0
    ? await sql.unsafe("SELECT user_id FROM auth_accounts WHERE email = ANY($1::text[])", [emails])
    : [];
  const allUserIds = [...new Set([...userIds, ...accounts.map(row => String(row.user_id))])];
  if (allUserIds.length > 0) {
    await sql.unsafe("DELETE FROM outbox_events WHERE aggregate_id = ANY($1::text[]) AND event_type = $2", [allUserIds, IDENTITY_MAIL_EVENT_TYPE]);
    await sql.unsafe("DELETE FROM auth_identity_tokens WHERE user_id = ANY($1::text[])", [allUserIds]);
    await sql.unsafe("DELETE FROM user_profiles WHERE user_id = ANY($1::text[])", [allUserIds]);
    await sql.unsafe("DELETE FROM auth_accounts WHERE user_id = ANY($1::text[])", [allUserIds]);
  }
  const subjects: string[][] = [["password-reset:ip", "127.0.0.1"], ["email-verification:ip", "127.0.0.1"]];
  for (const email of resetEmails) {
    subjects.push(["password-reset:email", email]);
    subjects.push(["password-reset:ip-email", `127.0.0.1\0${email}`]);
  }
  for (const email of verificationEmails) subjects.push(["register:email", email]);
  for (const userId of allUserIds) subjects.push(["email-verification:user", userId]);
  const rateSecret = createHmac("sha256", f.env.AUTH_JWT_SECRET!).update("bot-thk:identity-rate-limit:v1").digest();
  const rateKeys = subjects.map(subject => createHmac("sha256", rateSecret).update(JSON.stringify(subject)).digest("hex"));
  await sql.unsafe("DELETE FROM auth_rate_limits WHERE key = ANY($1::text[])", [rateKeys]);
}

function registerIdentityContracts(provider, options = {}) {
  test(`${provider}: registration, password login and session logout stay independent`, options, async () => {
    const f = await fixture(provider);
    try {
      const register = await f.post("/api/v1/auth/register", { email: f.email.toUpperCase(), password });
      assert.equal(register.status, 201);
      assert.equal(register.headers.get("cache-control"), "no-store");
      assert.equal(register.headers.get("set-cookie"), null);
      const first = (await register.json()).data;
      assert.equal(first.tokenType, "Bearer");
      assert.ok(first.accessToken && first.refreshToken && first.accessExpiresAt && first.refreshExpiresAt);
      const me = await f.me(first.accessToken);
      assert.equal(me.status, 200);
      const userId = (await me.json()).data.id;
      const profile = await fetch(f.base + "/api/v1/me/profile", {
        method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${first.accessToken}` },
        body: JSON.stringify({ displayName: "Test account", locale: "zh-CN" }),
      });
      assert.equal(profile.status, 200);
      const publicProfile = await fetch(f.base + `/api/v1/authors/${userId}?locale=zh-CN`);
      assert.equal(publicProfile.status, 200);
      const publicText = await publicProfile.text();
      assert.ok(!publicText.includes(f.email) && !publicText.includes(password) && !publicText.includes(first.refreshToken));
      const stored = await f.inspect();
      const serialized = JSON.stringify(stored);
      assert.ok(!serialized.includes(password), "plaintext password must not be persisted");
      assert.ok(!serialized.includes(first.refreshToken), "plaintext refresh token must not be persisted");
      assert.ok(!serialized.includes(first.accessToken), "access token must not be persisted");

      const login = await f.post("/api/v1/auth/login", { email: f.email, password });
      assert.equal(login.status, 200);
      const second = (await login.json()).data;
      assert.notEqual(first.accessToken, second.accessToken);
      assert.notEqual(first.refreshToken, second.refreshToken);
      const logout = await f.post("/api/v1/auth/logout", { refreshToken: first.refreshToken });
      assert.equal(logout.status, 200);
      assert.equal((await f.me(first.accessToken)).status, 401);
      assert.equal((await f.me(second.accessToken)).status, 200, "logout must not revoke an independent login");
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken })).status, 401);
      assert.equal((await f.post("/api/v1/auth/logout", { refreshToken: first.refreshToken })).status, 200);
      assert.equal((await f.post("/api/v1/auth/logout", { refreshToken: randomBytes(32).toString("base64url") })).status, 200);
    } finally { await f.close(); }
  });

  test(`${provider}: registration creates a default author profile before any profile write`, options, async () => {
    const f = await fixture(provider);
    try {
      const register = await f.post("/api/v1/auth/register", { email: f.email, password });
      assert.equal(register.status, 201);
      const { accessToken } = (await register.json()).data;

      // No PUT /api/v1/me/profile: the default profile is part of registering.
      const profile = await fetch(f.base + "/api/v1/me/profile?locale=zh-CN", {
        headers: { accept: "application/json", authorization: `Bearer ${accessToken}` },
      });
      assert.equal(profile.status, 200);
      const data = (await profile.json()).data;
      assert.equal(data.displayName, DEFAULT_AUTHOR_DISPLAY_NAME);
      assert.equal(data.locale, "zh-CN");
      assert.equal(data.role, "member");

      const slug = `default-profile-${randomUUID()}`;
      const created = await fetch(f.base + "/api/v1/articles", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          slug,
          title: "默认资料发布验证",
          contentBlocksVersion: 0,
          contentBlocks: [{ id: "p1", type: "paragraph", text: "注册即建作者资料。" }],
          publish: true,
        }),
      });
      assert.equal(created.status, 201);
      const detail = await fetch(f.base + `/api/v1/articles/${slug}?locale=zh-CN`);
      assert.equal(detail.status, 200);
      const article = (await detail.json()).data;
      assert.equal(typeof article.author?.displayName, "string", "published work must carry a public author");
    } finally { await f.close(); }
  });

  test(`${provider}: access-token logout revokes every access and refresh token in that session`, options, async () => {
    const f = await fixture(provider);
    try {
      const first = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
      const rotatedResponse = await f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken });
      assert.equal(rotatedResponse.status, 200);
      const rotated = (await rotatedResponse.json()).data;
      assert.notEqual(first.refreshToken, rotated.refreshToken);
      assert.notEqual(first.accessToken, rotated.accessToken);
      assert.equal(rotated.refreshExpiresAt, first.refreshExpiresAt, "refresh does not extend the absolute session expiry");
      assert.equal((await f.me(first.accessToken)).status, 200);
      assert.equal((await f.me(rotated.accessToken)).status, 200);
      const revoke = await fetch(f.base + "/api/v1/me/session", {
        method: "DELETE", headers: { authorization: `Bearer ${first.accessToken}` },
      });
      assert.equal(revoke.status, 200);
      assert.equal((await f.me(first.accessToken)).status, 401);
      assert.equal((await f.me(rotated.accessToken)).status, 401);
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: rotated.refreshToken })).status, 401);
    } finally { await f.close(); }
  });

  /**
   * The end of #129 and #132, over real HTTP against a real store.
   *
   * Two devices are signed in and one of them changes the password. The device
   * that proved it knew the old password keeps working; the other one does not;
   * and `revokedSessions` counts only the device that was signed out.
   */
  test(`${provider}: changing the password keeps the device that changed it and signs out the other one`, options, async () => {
    const f = await fixture(provider);
    const changed = `${password} and then some`;
    try {
      const first = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
      const second = (await (await f.post("/api/v1/auth/login", { email: f.email, password })).json()).data;
      assert.equal((await f.me(first.accessToken)).status, 200);
      assert.equal((await f.me(second.accessToken)).status, 200);

      const response = await fetch(f.base + "/api/v1/me/password", {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${first.accessToken}` },
        body: JSON.stringify({ currentPassword: password, newPassword: changed }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { data: { ok: true, revokedSessions: 1 } },
        "one device was signed out, and the one that asked was not counted");

      assert.equal((await f.me(first.accessToken)).status, 200, "the session that changed the password stays signed in");
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken })).status, 200, "and can still refresh");

      assert.equal((await f.me(second.accessToken)).status, 401, "every other device is signed out");
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: second.refreshToken })).status, 401,
        "including the refresh credential it was holding");

      assert.equal((await f.post("/api/v1/auth/login", { email: f.email, password })).status, 401, "the old credential no longer opens the account");
      const reopened = await f.post("/api/v1/auth/login", { email: f.email, password: changed });
      assert.equal(reopened.status, 200);
      assert.equal((await f.me((await reopened.json()).data.accessToken)).status, 200);
    } finally { await f.close(); }
  });

  /**
   * Multi-device management, end to end: the owner can see the devices that are
   * signed in, end one of them, and end all the others without changing the
   * password. The proof is always the other device's own next request, not a
   * field in the response.
   */
  test(`${provider}: a device can be listed and ended without touching the others`, options, async () => {
    const f = await fixture(provider);
    try {
      const phone = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
      const laptop = (await (await f.post("/api/v1/auth/login", { email: f.email, password })).json()).data;
      const headers = { authorization: `Bearer ${phone.accessToken}` };

      const list = await fetch(f.base + "/api/v1/me/sessions", { headers });
      assert.equal(list.status, 200);
      assert.equal(list.headers.get("cache-control"), "no-store");
      const listed = (await list.json()).data.sessions;
      assert.equal(listed.length, 2, "both signed-in devices are listed");
      assert.equal(listed.filter((session) => session.current).length, 1, "exactly one of them is the device asking");
      for (const session of listed) {
        assert.equal(typeof session.sessionId, "string");
        assert.ok(session.sessionId.length > 0);
        assert.ok(!Number.isNaN(Date.parse(session.createdAt)) && !Number.isNaN(Date.parse(session.expiresAt)));
        // No device metadata is stored, so none is handed out.
        assert.deepEqual(Object.keys(session).sort(), ["createdAt", "current", "expiresAt", "lastUsedAt", "sessionId"]);
      }
      const current = listed.find((session) => session.current);
      const other = listed.find((session) => !session.current);

      // Ending one device: that one dies, and the device that asked does not.
      const ended = await fetch(f.base + `/api/v1/me/sessions/${other.sessionId}`, { method: "DELETE", headers });
      assert.equal(ended.status, 200);
      assert.deepEqual(await ended.json(), { data: { ok: true } });
      assert.equal((await f.me(laptop.accessToken)).status, 401, "the ended device is signed out");
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: laptop.refreshToken })).status, 401,
        "and its refresh credential is dead too");
      assert.equal((await f.me(phone.accessToken)).status, 200, "the device that ended it is untouched");

      const again = await fetch(f.base + `/api/v1/me/sessions/${other.sessionId}`, { method: "DELETE", headers });
      assert.equal(again.status, 404, "ending an ended device is not a second ending");
      const unknown = await fetch(f.base + `/api/v1/me/sessions/${randomUUID()}`, { method: "DELETE", headers });
      assert.equal(unknown.status, 404, "and an id that is not a device is not found either");

      // Ending every other device: the lost-phone answer, sparing this one.
      const tablet = (await (await f.post("/api/v1/auth/login", { email: f.email, password })).json()).data;
      assert.equal((await f.me(tablet.accessToken)).status, 200);
      const endedOthers = await fetch(f.base + "/api/v1/me/sessions", { method: "DELETE", headers });
      assert.equal(endedOthers.status, 200);
      assert.deepEqual(await endedOthers.json(), { data: { ok: true, revokedSessions: 1 } });
      assert.equal((await f.me(tablet.accessToken)).status, 401, "the other device is signed out");
      assert.equal((await f.me(phone.accessToken)).status, 200, "the one that asked is spared");

      const stillListed = (await (await fetch(f.base + "/api/v1/me/sessions", { headers })).json()).data.sessions;
      assert.equal(stillListed.length, 1);
      assert.equal(stillListed[0].current, true);
    } finally { await f.close(); }
  });

  test(`${provider}: device management is authenticated and single-method`, options, async () => {
    const f = await fixture(provider);
    try {
      const registered = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
      const headers = { authorization: `Bearer ${registered.accessToken}` };
      const anonymous = await fetch(f.base + "/api/v1/me/sessions");
      assert.equal(anonymous.status, 401);
      assert.equal(anonymous.headers.get("cache-control"), "no-store");
      const anonymousEnd = await fetch(f.base + `/api/v1/me/sessions/${randomUUID()}`, { method: "DELETE" });
      assert.equal(anonymousEnd.status, 401);

      const readOnly = await fetch(f.base + "/api/v1/me/sessions/some-session", { method: "GET", headers });
      assert.equal(readOnly.status, 405);
      assert.equal(readOnly.headers.get("allow"), "DELETE", "a device is not readable");
      const posted = await fetch(f.base + "/api/v1/me/sessions", { method: "POST", headers });
      assert.equal(posted.status, 405);
      assert.equal(posted.headers.get("allow"), "GET, DELETE");

      // A body would only be somewhere else to name the session.
      const withBody = await fetch(f.base + "/api/v1/me/sessions/some-session", {
        method: "DELETE",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "another" }),
      });
      assert.equal(withBody.status, 400);
      assert.equal((await withBody.json()).error.code, "BAD_USER_INPUT");
    } finally { await f.close(); }
  });

  test(`${provider}: concurrent refresh reuse revokes the entire token family`, options, async () => {
    const f = await fixture(provider);
    try {
      const first = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
      const responses = await Promise.all([
        f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken }),
        f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken }),
      ]);
      assert.deepEqual(responses.map((response) => response.status).sort(), [200, 401]);
      const winner = (await responses.find((response) => response.status === 200).json()).data;
      assert.equal((await f.me(first.accessToken)).status, 401);
      assert.equal((await f.me(winner.accessToken)).status, 401);
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: winner.refreshToken })).status, 401);
    } finally { await f.close(); }
  });

  test(`${provider}: logout racing refresh cannot leave the rotated session active`, options, async () => {
    const f = await fixture(provider);
    try {
      const first = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
      const [refresh, logout] = await Promise.all([
        f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken }),
        f.post("/api/v1/auth/logout", { refreshToken: first.refreshToken }),
      ]);
      assert.equal(logout.status, 200);
      assert.ok([200, 401].includes(refresh.status));
      assert.equal((await f.me(first.accessToken)).status, 401);
      if (refresh.status === 200) {
        const issued = (await refresh.json()).data;
        assert.equal((await f.me(issued.accessToken)).status, 401);
        assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: issued.refreshToken })).status, 401);
      }
    } finally { await f.close(); }
  });

  test(`${provider}: invalid credentials are generic, inputs are bounded, and attempts are throttled durably`, options, async () => {
    const f = await fixture(provider);
    try {
      assert.equal((await f.post("/api/v1/auth/register", { email: f.email, password: "short" })).status, 400);
      assert.equal((await f.post("/api/v1/auth/register", { email: f.email, password, userId: "client-spoof" })).status, 400);
      assert.equal((await f.post("/api/v1/auth/register", { email: f.email, password })).status, 201);
      const wrong = await f.post("/api/v1/auth/login", { email: f.email, password: "wrong password" });
      const unknown = await f.post("/api/v1/auth/login", { email: `unknown-${f.email}`, password: "wrong password" });
      assert.equal(wrong.status, 401);
      assert.equal(unknown.status, 401);
      assert.deepEqual(await wrong.json(), await unknown.json());
      for (let i = 0; i < 4; i += 1) {
        const attempt = await f.post("/api/v1/auth/login", { email: f.email, password: "wrong password" }, { "x-forwarded-for": `203.0.113.${i}` });
        assert.equal(attempt.status, 401);
      }
      await f.restart(); // Limits must survive an API process restart.
      const limited = await f.post("/api/v1/auth/login", { email: f.email, password });
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get("cache-control"), "no-store");
      assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    } finally { await f.close(); }
  });

  test(`${provider}: concurrent throttle increments cannot exceed the configured allowance`, options, async () => {
    const f = await fixture(provider);
    const key = randomBytes(32).toString("hex");
    try {
      const results = await Promise.all(Array.from({ length: 20 }, () =>
        f.store.consumeRateLimit({ key, limit: 5, windowSeconds: 60 })));
      assert.equal(results.filter((result) => result.allowed).length, 5);
      assert.equal(results.filter((result) => !result.allowed).length, 15);
      const row = f.db
        ? f.db.prepare("SELECT attempts FROM auth_rate_limits WHERE key = ?").get(key)
        : (await sql.unsafe("SELECT attempts FROM auth_rate_limits WHERE key = $1", [key]))[0];
      assert.equal(Number(row.attempts), 6, "rejected traffic must not overflow an unbounded counter");
    } finally {
      if (!f.db) await sql.unsafe("DELETE FROM auth_rate_limits WHERE key = $1", [key]);
      await f.close();
    }
  });

  test(`${provider}: bounded maintenance removes expired sessions, limits and revocations without touching active state`, options, async () => {
    const f = await fixture(provider);
    const expiredKey = randomBytes(32).toString("hex");
    const activeKey = randomBytes(32).toString("hex");
    const expiredRevocationId = `cleanup-expired-${randomUUID()}`;
    const activeRevocationId = `cleanup-active-${randomUUID()}`;
    try {
      const registration = await f.post("/api/v1/auth/register", { email: f.email, password });
      assert.equal(registration.status, 201);
      const stored = await f.inspect();
      const sessionId = stored.sessions[0].id;
      await f.expireSession();
      // A damaged/admin-shortened session expiry must not erase the mapping
      // while an access token for that family can still authenticate.
      await f.store.pruneExpiredIdentityState();
      if (f.db) {
        assert.ok(f.db.prepare("SELECT id FROM auth_sessions WHERE id = ?").get(sessionId));
        f.db.prepare("UPDATE auth_access_tokens SET expires_at = ? WHERE session_id = ?").run("2000-01-01T00:00:00.000Z", sessionId);
      } else {
        assert.equal((await sql.unsafe("SELECT id FROM auth_sessions WHERE id = $1", [sessionId])).length, 1);
        await sql.unsafe("UPDATE auth_access_tokens SET expires_at = '2000-01-01T00:00:00Z' WHERE session_id = $1", [sessionId]);
      }
      const recentSession = randomUUID();
      const recentExpiry = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      assert.equal(await f.store.createIdentitySession({
        userId: stored.account.user_id, sessionId: recentSession, expiresAt: recentExpiry,
        accessTokenId: randomUUID(), accessExpiresAt: recentExpiry, refreshHash: randomBytes(32).toString("hex"),
      }, { email: f.email, passwordHash: stored.account.password_hash }), true);
      await f.store.consumeRateLimit({ key: expiredKey, limit: 2, windowSeconds: 60 });
      await f.store.consumeRateLimit({ key: activeKey, limit: 2, windowSeconds: 60 });
      if (f.db) f.db.prepare("UPDATE auth_rate_limits SET reset_at = ? WHERE key = ?").run("2000-01-01T00:00:00.000Z", expiredKey);
      else await sql.unsafe("UPDATE auth_rate_limits SET reset_at = '2000-01-01T00:00:00Z' WHERE key = $1", [expiredKey]);

      if (f.db) {
        const insertRevocation = f.db.prepare("INSERT INTO revoked_sessions (session_id, expires_at) VALUES (?, ?)");
        insertRevocation.run(expiredRevocationId, "2000-01-01T00:00:00.000Z");
        insertRevocation.run(activeRevocationId, new Date(Date.now() + 60 * 60 * 1000).toISOString());
      } else {
        await sql.unsafe(
          "INSERT INTO revoked_sessions (session_id, expires_at) VALUES ($1, '2000-01-01T00:00:00Z'), ($2, clock_timestamp() + interval '1 hour')",
          [expiredRevocationId, activeRevocationId],
        );
      }

      await f.store.pruneExpiredIdentityState();
      assert.ok(await f.store.findIdentityAccount({ email: f.email }), "account data is not part of session cleanup");
      if (f.db) {
        assert.equal(f.db.prepare("SELECT id FROM auth_sessions WHERE id = ?").get(sessionId), undefined);
        assert.ok(f.db.prepare("SELECT id FROM auth_sessions WHERE id = ?").get(recentSession));
        assert.equal(f.db.prepare("SELECT key FROM auth_rate_limits WHERE key = ?").get(expiredKey), undefined);
        assert.ok(f.db.prepare("SELECT key FROM auth_rate_limits WHERE key = ?").get(activeKey));
        assert.equal(f.db.prepare("SELECT session_id FROM revoked_sessions WHERE session_id = ?").get(expiredRevocationId), undefined);
        assert.ok(f.db.prepare("SELECT session_id FROM revoked_sessions WHERE session_id = ?").get(activeRevocationId));
      } else {
        assert.equal((await sql.unsafe("SELECT id FROM auth_sessions WHERE id = $1", [sessionId])).length, 0);
        assert.equal((await sql.unsafe("SELECT id FROM auth_sessions WHERE id = $1", [recentSession])).length, 1);
        assert.equal((await sql.unsafe("SELECT key FROM auth_rate_limits WHERE key = $1", [expiredKey])).length, 0);
        assert.equal((await sql.unsafe("SELECT key FROM auth_rate_limits WHERE key = $1", [activeKey])).length, 1);
        assert.equal((await sql.unsafe("SELECT session_id FROM revoked_sessions WHERE session_id = $1", [expiredRevocationId])).length, 0);
        assert.equal((await sql.unsafe("SELECT session_id FROM revoked_sessions WHERE session_id = $1", [activeRevocationId])).length, 1);
      }
    } finally {
      if (!f.db) {
        await sql.unsafe("DELETE FROM auth_rate_limits WHERE key = ANY($1::text[])", [[expiredKey, activeKey]]);
        await sql.unsafe("DELETE FROM revoked_sessions WHERE session_id = ANY($1::text[])", [[expiredRevocationId, activeRevocationId]]);
      }
      await f.close();
    }
  });

  test(`${provider}: duplicate registration is unique and expired refresh sessions fail closed`, options, async () => {
    const f = await fixture(provider);
    try {
      const attempts = await Promise.all([
        f.post("/api/v1/auth/register", { email: f.email, password }),
        f.post("/api/v1/auth/register", { email: f.email.toUpperCase(), password }),
      ]);
      assert.deepEqual(attempts.map((response) => response.status).sort(), [201, 409]);
      const first = (await attempts.find((response) => response.status === 201).json()).data;
      await f.expireSession();
      assert.equal((await f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken })).status, 401);
    } finally { await f.close(); }
  });
  test(`${provider}: slow SMTP stays outside recovery and verification HTTP requests`, { ...options, timeout: 45_000 }, async t => {
    const smtpDelayMs = 1600;
    const relay = await startSlowRelay(smtpDelayMs);
    const mailEncryptionKey = `identity-mail-integration-key-${randomUUID()}-at-least-32-bytes`;
    const userIds: string[] = [];
    const resetEmails: string[] = [];
    const verificationEmails: string[] = [];
    const observations: IdentityMailDeliveryObservation[] = [];
    const knownDurations: number[] = [];
    const unknownDurations: number[] = [];
    const sensitiveLinks: Array<{ token: string; link: string }> = [];
    let f: IdentityFixture | undefined;
    let migrationSessionId: string | undefined;
    let pendingDelivery: Promise<void> | undefined;
    let deliveryFailed = false;
    let deliveryError: unknown;
    try {
      f = await fixture(provider, {
        MAIL_ENABLED: "true",
        MAIL_SMTP_HOST: "127.0.0.1",
        MAIL_SMTP_PORT: String(relay.port),
        MAIL_SMTP_SECURITY: "none",
        MAIL_SMTP_DELIVERY_DEADLINE_MS: String(smtpDelayMs + 1000),
        MAIL_FROM: "no-reply@example.test",
        AUTH_IDENTITY_MAIL_ENCRYPTION_KEY: mailEncryptionKey,
        AUTH_IDENTITY_BASE_URL: "https://identity.integration.test",
      });
      const fForTest = f;
      migrationSessionId = await startMigrationCapture(fForTest, provider);
      const deliver = createOutboxDelivery({
        store: fForTest.store, env: fForTest.env,
        onIdentityMailDelivery: observation => observations.push(observation),
      });
      const assertEncrypted = (event: StoredOutboxEvent, recipient: string): void => {
        const payload = event.payload as IdentityMailOutboxPayload;
        const plaintextLink = openIdentityMailLink({
          encryptedLink: payload.encryptedLink, purpose: payload.purpose, tokenHash: payload.tokenHash, env: fForTest.env,
        });
        const token = new URL(plaintextLink).searchParams.get("token");
        assert.ok(token);
        const serialized = JSON.stringify(event.payload);
        assert.equal(serialized.includes(token), false, "the bearer token is absent from the durable outbox payload");
        assert.equal(serialized.includes(plaintextLink), false, "the plaintext link is absent from the durable outbox payload");
        assert.equal(serialized.includes(recipient), false, "the outbox contains no recipient address");
        sensitiveLinks.push({ token, link: plaintextLink });
      };
      const smtpEmail = `smtp-control-${randomUUID()}@example.test`;
      const smtpUserId = await createTestIdentityAccount(fForTest, smtpEmail);
      userIds.push(smtpUserId);
      resetEmails.push(smtpEmail);
      const sampleAccounts: Array<{ knownEmail: string; knownUserId: string; unknownEmail: string }> = [];
      for (let index = 0; index < 9; index += 1) {
        const knownEmail = `known-${index}-${randomUUID()}@example.test`;
        const knownUserId = await createTestIdentityAccount(fForTest, knownEmail);
        userIds.push(knownUserId);
        resetEmails.push(knownEmail);
        const unknownEmail = `unknown-${index}-${randomUUID()}@example.test`;
        resetEmails.push(unknownEmail);
        sampleAccounts.push({ knownEmail, knownUserId, unknownEmail });
      }
      const smtpRequestStarted = performance.now();
      const smtpRequest = await fForTest.post("/api/v1/auth/forgot-password", { email: smtpEmail });
      const smtpRequestBody = await smtpRequest.json();
      const smtpRequestDuration = performance.now() - smtpRequestStarted;
      assert.equal(smtpRequest.status, 202);
      assert.deepEqual(smtpRequestBody, { data: { ok: true } });
      assert.ok(smtpRequestDuration < smtpDelayMs - 50, "the initial recovery request also returns before any SMTP session");
      const smtpEvent = await readIdentityMailEvent(fForTest, smtpUserId);
      assertEncrypted(smtpEvent, smtpEmail);

      pendingDelivery = deliver(smtpEvent).catch(error => {
        deliveryFailed = true;
        deliveryError = error;
      });
      await waitUntil(() => relay.accepted >= 1 || deliveryFailed, 10_000);
      assert.equal(deliveryFailed, false, `background SMTP delivery failed: ${deliveryError instanceof Error ? deliveryError.name : "unknown"}`);
      assert.equal(relay.completed, 0, "the fake relay is still withholding its acknowledgement");

      const measureRecovery = async (email: string) => {
        const startedAt = performance.now();
        const response = await fForTest.post("/api/v1/auth/forgot-password", { email });
        const body = await response.json();
        return { status: response.status, body, durationMs: performance.now() - startedAt };
      };
      for (const { knownEmail, knownUserId, unknownEmail } of sampleAccounts) {
        const [known, unknown] = await Promise.all([
          measureRecovery(knownEmail), measureRecovery(unknownEmail),
        ]);
        knownDurations.push(known.durationMs);
        unknownDurations.push(unknown.durationMs);
        assert.equal(known.status, 202);
        assert.equal(unknown.status, 202);
        assert.deepEqual(known.body, unknown.body, "known and unknown addresses keep the same REST status and body");
        assert.deepEqual(known.body, { data: { ok: true } });
        assert.ok(known.durationMs < smtpDelayMs - 50, `known-address HTTP request waited ${known.durationMs.toFixed(1)}ms`);
        assert.ok(unknown.durationMs < smtpDelayMs - 50);
        assertEncrypted(await readIdentityMailEvent(fForTest, knownUserId), knownEmail);
        assert.equal(relay.accepted, 1, "HTTP requests never open another SMTP connection");
      }
      const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
      const knownMedian = median(knownDurations);
      const unknownMedian = median(unknownDurations);
      const medianDelta = Math.abs(knownMedian - unknownMedian);
      assert.ok(medianDelta < 50,
        `known median ${knownMedian.toFixed(1)}ms vs unknown median ${unknownMedian.toFixed(1)}ms must differ by under 50ms`);

      await pendingDelivery;
      pendingDelivery = undefined;
      assert.equal(deliveryFailed, false);
      assert.equal(relay.completed, 1);
      assert.ok(relay.acknowledgementDelays[0]! >= smtpDelayMs - 20);
      t.diagnostic(`${knownDurations.length} recovery samples: known median ${knownMedian.toFixed(1)}ms; unknown median ${unknownMedian.toFixed(1)}ms; delta ${medianDelta.toFixed(1)}ms; SMTP acknowledgement ${relay.acknowledgementDelays[0]}ms`);
      assert.equal(observations.filter(item => item.outcome === "sent").length, 1);

      const verificationEmail = `verification-${randomUUID()}@example.test`;
      verificationEmails.push(verificationEmail);
      const registration = await fForTest.post("/api/v1/auth/register", { email: verificationEmail, password });
      assert.equal(registration.status, 201);
      const tokens = (await registration.json()).data;
      const meResponse = await fForTest.me(tokens.accessToken);
      assert.equal(meResponse.status, 200);
      const userId = (await meResponse.json()).data.id as string;
      userIds.push(userId);
      const verificationStartedAt = performance.now();
      const verificationResponse = await fetch(fForTest.base + "/api/v1/me/email-verification", {
        method: "POST", headers: { authorization: `Bearer ${tokens.accessToken}` },
      });
      const verificationBody = await verificationResponse.json();
      const verificationDuration = performance.now() - verificationStartedAt;
      assert.equal(verificationResponse.status, 202);
      assert.deepEqual(verificationBody, { data: { ok: true, alreadyVerified: false } });
      assert.ok(verificationDuration < smtpDelayMs - 50, "verification requests enqueue instead of waiting for SMTP");
      assert.equal(relay.accepted, 1, "verification requests do not contact SMTP");
      const verificationEvent = await readIdentityMailEvent(fForTest, userId);
      assertEncrypted(verificationEvent, verificationEmail);
      const verificationDeliveryStarted = performance.now();
      await deliver(verificationEvent);
      assert.ok(performance.now() - verificationDeliveryStarted >= smtpDelayMs - 20);

      assert.equal(relay.accepted, 2);
      assert.equal(relay.completed, 2);
      assert.ok(relay.acknowledgementDelays.every(duration => duration >= smtpDelayMs - 20));
      assert.equal(observations.filter(item => item.outcome === "sent").length, 2);
      assert.equal(observations.filter(item => item.outcome === "failed").length, 0);
      const journal = await readMigrationChanges(fForTest, migrationSessionId);
      assert.ok(journal.some(change => change.entity_type === "outbox_events"), "the active migration journal captured the queued rows");
      const journalText = JSON.stringify(journal);
      const observationText = JSON.stringify(observations);
      for (const { token, link } of sensitiveLinks) {
        assert.equal(journalText.includes(token), false, "bearer token is absent from provider-migration capture");
        assert.equal(journalText.includes(link), false, "plaintext link is absent from provider-migration capture");
        assert.equal(observationText.includes(token), false, "bearer token is absent from worker observations");
        assert.equal(observationText.includes(link), false, "plaintext link is absent from worker observations");
      }
      assert.equal(observationText.includes(mailEncryptionKey), false);
    } finally {
      if (pendingDelivery) await pendingDelivery;
      if (f) {
        await cleanupPostgresIdentityRows({ f, userIds, resetEmails, verificationEmails, migrationSessionId });
        await f.close();
      }
      await relay.close();
    }
  });

  test(`${provider}: replaced and expired identity tokens are skipped by the worker`, options, async () => {
    const mailEncryptionKey = `identity-mail-replacement-key-${randomUUID()}-at-least-32-bytes`;
    const f = await fixture(provider, {
      MAIL_ENABLED: "true",
      // The switch and a working transport go together: a request that asks
      // for a letter is refused when the deployment cannot send one.
      MAIL_SMTP_HOST: "relay.example.test",
      MAIL_FROM: "no-reply@example.test",
      AUTH_IDENTITY_MAIL_ENCRYPTION_KEY: mailEncryptionKey,
      AUTH_IDENTITY_BASE_URL: "https://identity.integration.test",
    });
    const userIds: string[] = [];
    const resetEmails: string[] = [];
    const verificationEmails: string[] = [];
    let migrationSessionId: string | undefined;
    try {
      migrationSessionId = await startMigrationCapture(f, provider);
      const email = `replacement-${randomUUID()}@example.test`;
      const userId = await createTestIdentityAccount(f, email);
      userIds.push(userId);
      resetEmails.push(email);
      const firstResponse = await f.post("/api/v1/auth/forgot-password", { email });
      assert.equal(firstResponse.status, 202);
      const firstEvent = await readIdentityMailEvent(f, userId);
      const firstPayload = firstEvent.payload as IdentityMailOutboxPayload;
      assert.deepEqual(await f.store.findIdentityMailDelivery({ tokenHash: firstPayload.tokenHash, purpose: firstPayload.purpose }), { userId, email });

      const secondResponse = await f.post("/api/v1/auth/forgot-password", { email });
      assert.equal(secondResponse.status, 202);
      const allEvents = await readIdentityMailEvents(f, userId);
      assert.equal(allEvents.length, 2, "both durable notifications remain independently addressable");
      const currentEvent = allEvents.find(event => event.event_key !== firstEvent.event_key);
      assert.ok(currentEvent);
      const secondPayload = currentEvent.payload as IdentityMailOutboxPayload;
      assert.notEqual(firstEvent.event_key, currentEvent.event_key);
      assert.equal(await f.store.findIdentityMailDelivery({ tokenHash: firstPayload.tokenHash, purpose: firstPayload.purpose }), null,
        "issuing a replacement invalidates the previous token before the worker sends it");
      assert.deepEqual(await f.store.findIdentityMailDelivery({ tokenHash: secondPayload.tokenHash, purpose: secondPayload.purpose }), { userId, email });

      const expiredAt = new Date(Date.now() - 60_000).toISOString();
      if (f.db) f.db.prepare("UPDATE auth_identity_tokens SET expires_at = ? WHERE token_hash = ?").run(expiredAt, secondPayload.tokenHash);
      else await sql.unsafe("UPDATE auth_identity_tokens SET expires_at = $1 WHERE token_hash = $2", [expiredAt, secondPayload.tokenHash]);
      assert.equal(await f.store.findIdentityMailDelivery({ tokenHash: secondPayload.tokenHash, purpose: secondPayload.purpose }), null,
        "an expired token is no longer a deliverable identity event");

      const observations: IdentityMailDeliveryObservation[] = [];
      let sends = 0;
      const deliver = createOutboxDelivery({
        store: f.store, env: f.env,
        mailer: { async send() { sends += 1; } },
        onIdentityMailDelivery: observation => observations.push(observation),
      });
      await deliver(firstEvent);
      await deliver(currentEvent);
      assert.equal(sends, 0);
      assert.deepEqual(observations.map(item => [item.outcome, item.code]), [
        ["skipped", "IDENTITY_TOKEN_INACTIVE"], ["skipped", "IDENTITY_TOKEN_INACTIVE"],
      ]);

      const sensitiveLinks = [firstEvent, currentEvent].map(event => {
        const payload = event.payload as IdentityMailOutboxPayload;
        const link = openIdentityMailLink({ encryptedLink: payload.encryptedLink, purpose: payload.purpose, tokenHash: payload.tokenHash, env: f.env });
        const token = new URL(link).searchParams.get("token");
        assert.ok(token);
        assert.equal(JSON.stringify(event.payload).includes(token), false);
        assert.equal(JSON.stringify(event.payload).includes(link), false);
        return { token, link };
      });
      const journalText = JSON.stringify(await readMigrationChanges(f, migrationSessionId));
      const observationsText = JSON.stringify(observations);
      for (const { token, link } of sensitiveLinks) {
        assert.equal(journalText.includes(token), false);
        assert.equal(journalText.includes(link), false);
        assert.equal(observationsText.includes(token), false);
        assert.equal(observationsText.includes(link), false);
      }
      assert.equal(observationsText.includes(email), false);
      assert.equal(observationsText.includes(mailEncryptionKey), false);
    } finally {
      await cleanupPostgresIdentityRows({ f, userIds, resetEmails, verificationEmails, migrationSessionId });
      await f.close();
    }
  });

}

registerIdentityContracts("SQLite");
registerIdentityContracts("PostgreSQL", { skip: !testDatabase && "TEST_DATABASE_URL is not set" });

test("PostgreSQL refresh cannot revive a session that expires while waiting on its row lock", { skip: !testDatabase && "TEST_DATABASE_URL is not set" }, async () => {
  const f = await fixture("PostgreSQL");
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let signalLocked;
  const locked = new Promise((resolve) => { signalLocked = resolve; });
  let blocker;
  try {
    const first = (await (await f.post("/api/v1/auth/register", { email: f.email, password })).json()).data;
    const [session] = await sql.unsafe("SELECT id FROM auth_sessions WHERE user_id = (SELECT user_id FROM auth_accounts WHERE email = $1)", [f.email]);
    await sql.unsafe("UPDATE auth_sessions SET expires_at = clock_timestamp() + interval '1 second' WHERE id = $1", [session.id]);
    blocker = sql.begin(async (tx) => {
      await tx.unsafe("SELECT id FROM auth_sessions WHERE id = $1 FOR UPDATE", [session.id]);
      signalLocked();
      await held;
    });
    await locked;
    const pending = f.post("/api/v1/auth/refresh", { refreshToken: first.refreshToken });
    await new Promise((resolve) => setTimeout(resolve, 1400));
    release();
    await blocker;
    const response = await pending;
    assert.equal(response.status, 401);
  } finally {
    release();
    if (blocker) await blocker;
    await f.close();
  }
});

test("identity HTTP errors are bounded, sanitized and fail closed when configuration or storage is unavailable", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const underlying = createSqliteStore(db);
  const badStore = {
    ...underlying,
    async consumeRateLimit() { throw new Error(`private diagnostic ${password}`); },
  };
  const goodEnv = { AUTH_JWT_SECRET: "disposable-test-only-secret-32-bytes", AUTH_JWT_ISSUER: "test", AUTH_JWT_AUDIENCE: "test" };
  let server;
  async function start(env, store) {
    server = createApiServer({ env, store });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
  const send = (base, body) => fetch(base + "/api/v1/auth/register", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    let base = await start(goodEnv, badStore);
    const wrongMethod = await fetch(base + "/api/v1/auth/login");
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    const wrongType = await fetch(base + "/api/v1/auth/register", { method: "POST", body: "not json" });
    assert.equal(wrongType.status, 415);
    const oversized = await send(base, { email: "example@example.test", password: "x".repeat(5000) });
    assert.equal(oversized.status, 413);
    const failure = await send(base, { email: "example@example.test", password });
    assert.equal(failure.status, 500);
    const text = await failure.text();
    assert.ok(!text.includes(password));
    assert.ok(!text.includes("private diagnostic"));
    assert.equal(db.prepare("SELECT count(*) AS n FROM auth_accounts").get().n, 0);
    await stop();
    base = await start({ ...goodEnv, AUTH_JWT_SECRET: "short" }, underlying);
    const misconfigured = await send(base, { email: "example@example.test", password });
    assert.equal(misconfigured.status, 503);
    assert.equal(db.prepare("SELECT count(*) AS n FROM auth_accounts").get().n, 0);
  } finally {
    if (server?.listening) await stop();
    db.close();
  }
});

test("identity rate limiting uses the socket peer and ignores spoofed forwarding headers", async () => {
  const keys = [];
  const services = {
    async consumeRateLimit({ key }) { keys.push(key); return { allowed: true, resetAt: new Date(Date.now() + 60000).toISOString() }; },
    async revokeIdentityRefresh() { return true; },
    async pruneExpiredIdentityState() {},
  };
  const env = { AUTH_JWT_SECRET: "disposable-test-only-secret-32-bytes", AUTH_JWT_ISSUER: "test", AUTH_JWT_AUDIENCE: "test" };
  const server = createApiServer({ env, applicationServices: services });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = randomBytes(32).toString("base64url");
  try {
    for (const forwarded of ["203.0.113.2", "203.0.113.3"]) {
      const response = await fetch(base + "/api/v1/auth/logout", {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": forwarded },
        body: JSON.stringify({ refreshToken: token }),
      });
      assert.equal(response.status, 200);
    }
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    assert.match(keys[0], /^[0-9a-f]{64}$/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
