import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@playwright/test";
import { test } from "./support/article-view-stack.ts";

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function querySubscriberStatus(
  databasePath: string,
  email: string,
): { status: string; confirmed_at: string | null } | null {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db
      .prepare(
        "SELECT status, confirmed_at FROM newsletter_subscribers WHERE email = ?",
      )
      .get(email) as
      { status: string; confirmed_at: string | null } | undefined;
    return row ?? null;
  } finally {
    db.close();
  }
}

function seedKnownOptInToken(params: {
  databasePath: string;
  email: string;
  publicationId?: string;
  rawToken: string;
  expiresAtIso: string;
}): void {
  const db = new DatabaseSync(params.databasePath);
  try {
    const sub = params.publicationId
      ? (db
          .prepare(
            "SELECT id, publication_id FROM newsletter_subscribers WHERE email = ? AND publication_id = ?",
          )
          .get(params.email, params.publicationId) as
          { id: string; publication_id: string } | undefined)
      : (db
          .prepare(
            "SELECT id, publication_id FROM newsletter_subscribers WHERE email = ?",
          )
          .get(params.email) as
          { id: string; publication_id: string } | undefined);
    if (!sub) throw new Error(`Subscriber ${params.email} not found in DB.`);
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO newsletter_subscription_tokens
         (id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at)
       VALUES (?, ?, ?, ?, 'opt_in', ?, NULL, ?)`,
    ).run(
      `tok_e2e_${randomUUID()}`,
      sub.id,
      sub.publication_id,
      sha256Hex(params.rawToken),
      params.expiresAtIso,
      nowIso,
    );
  } finally {
    db.close();
  }
}

test.describe("Newsletter Double Opt-In Browser Confirmation (/newsletter/confirm)", () => {
  test("confirms subscription without login, scrubs token from URL, rejects repeat and expired tokens", async ({
    page,
    readingStack,
  }) => {
    const email = `reader-e2e-${randomUUID().slice(0, 8)}@example.com`;
    const rawToken = randomBytes(32).toString("base64url");

    // 1. Public subscribe returns uniform non-enumerating 202 and persists pending_opt_in.
    const subResponse = await fetch(
      `${readingStack.apiBaseUrl}/api/v1/newsletter/subscribe`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          locale: "zh-CN",
          publicationId: "pub-e2e-confirm",
        }),
      },
    );
    expect(subResponse.status).toBe(202);
    const subBody = (await subResponse.json()) as {
      data?: { accepted?: boolean };
    };
    expect(subBody.data?.accepted).toBe(true);
    expect(JSON.stringify(subBody)).not.toContain(rawToken);

    const beforeOpen = querySubscriberStatus(readingStack.databasePath, email);
    expect(beforeOpen?.status).toBe("pending_opt_in");
    expect(beforeOpen?.confirmed_at).toBeNull();

    // Seed a known 256-bit token hash (matching the token that would arrive in email).
    seedKnownOptInToken({
      databasePath: readingStack.databasePath,
      email,
      rawToken,
      expiresAtIso: new Date(Date.now() + 3_600_000).toISOString(),
    });

    // 2. Open /newsletter/confirm in an unauthenticated browser (zero cookies/login).
    const confirmUrl = `/newsletter/confirm?email=${encodeURIComponent(email)}&token=${encodeURIComponent(rawToken)}`;
    const navRes = await page.goto(confirmUrl);
    expect(navRes?.status()).toBe(200);
    expect(navRes?.headers()["cache-control"]).toContain("no-store");

    // Token must be scrubbed from browser URL immediately and never stored in Web Storage.
    await expect(page).not.toHaveURL(/token=/);
    const leakedStorage = await page.evaluate((tok) => {
      const allLocal = Object.values(window.localStorage).join(" ");
      const allSession = Object.values(window.sessionStorage).join(" ");
      return allLocal.includes(tok) || allSession.includes(tok);
    }, rawToken);
    expect(leakedStorage).toBe(false);

    // GET alone must NEVER mutate subscription state.
    const afterGet = querySubscriberStatus(readingStack.databasePath, email);
    expect(afterGet?.status).toBe("pending_opt_in");

    // 3. Click Confirm -> POST /api/newsletter/confirm -> transitions DB to active.
    await page.getByTestId("newsletter-confirm-submit").click();
    await expect(page.getByTestId("newsletter-confirm-success")).toBeVisible();

    const afterConfirm = querySubscriberStatus(
      readingStack.databasePath,
      email,
    );
    expect(afterConfirm?.status).toBe("active");
    expect(afterConfirm?.confirmed_at).not.toBeNull();

    // 4. Repeat confirmation with the same one-time link is rejected as already used.
    await page.goto(confirmUrl);
    await expect(page).not.toHaveURL(/token=/);
    await page.getByTestId("newsletter-confirm-submit").click();
    await expect(
      page.getByTestId("newsletter-confirm-already-used"),
    ).toBeVisible();

    // 5. Expired token on English route /en/newsletter/confirm is rejected cleanly.
    const expiredEmail = `expired-e2e-${randomUUID().slice(0, 8)}@example.com`;
    const expiredToken = randomBytes(32).toString("base64url");
    const sub2 = await fetch(
      `${readingStack.apiBaseUrl}/api/v1/newsletter/subscribe`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: expiredEmail,
          locale: "en",
          publicationId: "pub-e2e-confirm",
        }),
      },
    );
    expect(sub2.status).toBe(202);
    seedKnownOptInToken({
      databasePath: readingStack.databasePath,
      email: expiredEmail,
      rawToken: expiredToken,
      expiresAtIso: new Date(Date.now() - 60_000).toISOString(),
    });

    await page.goto(
      `/en/newsletter/confirm?email=${encodeURIComponent(expiredEmail)}&token=${encodeURIComponent(expiredToken)}`,
    );
    await expect(page).not.toHaveURL(/token=/);
    await page.getByTestId("newsletter-confirm-submit").click();
    await expect(page.getByTestId("newsletter-confirm-expired")).toBeVisible();

    const expiredStatus = querySubscriberStatus(
      readingStack.databasePath,
      expiredEmail,
    );
    expect(expiredStatus?.status).toBe("pending_opt_in");
  });
});
