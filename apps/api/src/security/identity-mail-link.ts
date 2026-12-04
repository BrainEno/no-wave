import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { IdentityTokenPurpose } from "../application/identity-mail-contract.ts";

const VERSION = "v1";
const KEY_DOMAIN = "no-wave:identity-mail-outbox-key:v1";
const AAD_DOMAIN = "no-wave:identity-mail-outbox-link:v1";
const MAX_ENCRYPTED_LINK_BYTES = 4096;
const PURPOSES: readonly IdentityTokenPurpose[] = Object.freeze(["password_reset", "email_verification"]);

function encryptionKey(env: NodeJS.ProcessEnv): Buffer {
  // Prefer a dedicated key so JWT-secret rotation cannot strand queued mail.
  // Existing deployments without it remain compatible: the auth secret is
  // domain-separated before deriving an independent AES key. Both API and
  // delivery process must share whichever source is selected.
  const configured = env.AUTH_IDENTITY_MAIL_ENCRYPTION_KEY;
  const secret = typeof configured === "string" && configured.trim() !== ""
    ? configured.trim()
    : env.AUTH_JWT_SECRET;
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new TypeError("AUTH_IDENTITY_MAIL_ENCRYPTION_KEY or AUTH_JWT_SECRET must contain at least 32 bytes.");
  }
  return createHmac("sha256", secret).update(KEY_DOMAIN, "utf8").digest();
}

/** Fail before account lookup so misconfiguration cannot create a timing split. */
export function assertIdentityMailEncryptionConfiguration(env: NodeJS.ProcessEnv = process.env): void {
  encryptionKey(env);
}

function associatedData(purpose: IdentityTokenPurpose, tokenHash: string): Buffer {
  return Buffer.from(`${AAD_DOMAIN}\u0000${purpose}\u0000${tokenHash}`, "utf8");
}

function assertContext(purpose: IdentityTokenPurpose, tokenHash: string): void {
  if (!PURPOSES.includes(purpose) || !/^[a-f0-9]{64}$/.test(tokenHash)) {
    throw new TypeError("Identity mail encryption context is malformed.");
  }
}

function decodeCanonicalBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Stored identity mail ciphertext is malformed.");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new TypeError("Stored identity mail ciphertext is malformed.");
  return bytes;
}

/** Encrypt the bearer-bearing link before it enters the durable outbox or migration journal. */
export function sealIdentityMailLink({
  link,
  purpose,
  tokenHash,
  env = process.env,
}: {
  link: string;
  purpose: IdentityTokenPurpose;
  tokenHash: string;
  env?: NodeJS.ProcessEnv;
}): string {
  assertContext(purpose, tokenHash);
  if (typeof link !== "string" || link.length === 0 || Buffer.byteLength(link, "utf8") > MAX_ENCRYPTED_LINK_BYTES) {
    throw new TypeError("Identity mail link is malformed.");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(env), iv);
  cipher.setAAD(associatedData(purpose, tokenHash));
  const ciphertext = Buffer.concat([cipher.update(link, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

/** Open a link only inside a worker that has the server-side key. */
export function openIdentityMailLink({
  encryptedLink,
  purpose,
  tokenHash,
  env = process.env,
}: {
  encryptedLink: string;
  purpose: IdentityTokenPurpose;
  tokenHash: string;
  env?: NodeJS.ProcessEnv;
}): string {
  assertContext(purpose, tokenHash);
  if (typeof encryptedLink !== "string" || encryptedLink.length > 8192) {
    throw new TypeError("Stored identity mail ciphertext is malformed.");
  }
  const parts = encryptedLink.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new TypeError("Stored identity mail ciphertext is malformed.");
  const iv = decodeCanonicalBase64Url(parts[1] ?? "");
  const tag = decodeCanonicalBase64Url(parts[2] ?? "");
  const ciphertext = decodeCanonicalBase64Url(parts[3] ?? "");
  if (iv.byteLength !== 12 || tag.byteLength !== 16 || ciphertext.byteLength === 0 || ciphertext.byteLength > MAX_ENCRYPTED_LINK_BYTES) {
    throw new TypeError("Stored identity mail ciphertext is malformed.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(env), iv);
    decipher.setAAD(associatedData(purpose, tokenHash));
    decipher.setAuthTag(tag);
    const link = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    if (link.length === 0 || Buffer.byteLength(link, "utf8") > MAX_ENCRYPTED_LINK_BYTES) {
      throw new TypeError("Stored identity mail link is malformed.");
    }
    return link;
  } catch {
    // Keep key, ciphertext and authentication errors out of worker logs.
    throw new TypeError("Stored identity mail link could not be authenticated.");
  }
}
