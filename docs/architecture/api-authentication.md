# API authentication contract

Status: active

## Status and trust boundary

The product owner selected **self-hosted account authentication in the standalone API**. The API now provides email/password registration and login, short-lived access tokens, one-time refresh-token rotation with reuse detection, and session logout. No Web framework, cookie, browser storage or external identity service is coupled to these operations. This is an initial backend lifecycle, **not a production-ready account system**: email verification, recovery, account administration and several operational controls below remain open.

The API derives the actor exclusively from the verified `sub` claim; client-supplied `userId`, `authorId`, `actorId`, `senderId`, and identity headers do not establish identity. Protected REST requests additionally check durable revocation state and fail closed if that check fails. Domain services still enforce resource ownership, membership and recipient scoping.

## HTTP contract

All routes require `Content-Type: application/json`, accept only the named fields, limit the body to 4 KiB, return `Cache-Control: no-store`, and never set a cookie:

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /api/v1/auth/register` | `{ "email": "…", "password": "…" }` | `201` and token set |
| `POST /api/v1/auth/login` | `{ "email": "…", "password": "…" }` | `200` and token set |
| `POST /api/v1/auth/refresh` | `{ "refreshToken": "…" }` | `200` and rotated token set |
| `POST /api/v1/auth/logout` | `{ "refreshToken": "…" }` | `200` and `{ "data": { "ok": true } }`, including for an unknown or already-revoked well-formed token |
| `DELETE /api/v1/me/session` | Bearer access token | Revokes the current self-hosted session family, or the presented `jti` for an independently issued token |

A token set is `{ "data": { "accessToken", "tokenType": "Bearer", "accessExpiresAt", "refreshToken", "refreshExpiresAt" } }`; times are UTC ISO 8601 strings. Use `Authorization: Bearer …` for protected REST requests: REST is the sole business HTTP API, and the GraphQL runtime, `/graphql` endpoint and Web GraphQL caller were removed ([ADR 0006](decisions/0006-rest-only-business-api.md), [ADR 0010](decisions/0010-sqlite-first-and-online-provider-cutover.md)). Registration creates a stable random user ID **and**, in the same transaction, a default author profile with `displayName: DEFAULT_AUTHOR_DISPLAY_NAME` (`无浪作者`, in the `zh-CN` profile translation); a new account can publish without a separate profile step. Email is trimmed and lowercased; currently only the documented practical ASCII email subset is accepted (one `@`, no whitespace, conventional local characters and DNS labels). A new password must contain 12–128 Unicode characters and at most 512 UTF-8 bytes; passwords are not trimmed or normalized.

Malformed input returns `400`, incorrect login credentials and invalid/expired/reused refresh credentials return generic `401`, duplicate normalized registration returns `409`, and throttling returns `429` with `Retry-After` seconds. The
browser-facing Web proxy relays **only** that header, normalized to bounded
integer seconds, so a sign-in form can show a localized wait without the API's
English sentence or any other upstream header reaching the browser (#184). Unsupported media, oversized bodies and methods return `415`, `413` and `405`. Misconfigured issuer or missing persistence returns `503`; unexpected persistence failures are sanitized `500` responses. Login does not distinguish an unknown account from a wrong password and performs a dummy password derivation for unknown accounts. **Registration's `409` does reveal that an identifier is unavailable**; do not claim account-enumeration resistance.

## Credentials and session lifecycle

- Passwords are salted independently and hashed using Node's scrypt (`N=32768`, `r=8`, `p=3`, 64-byte output). The database never stores plaintext passwords.
- An access token has a new random `jti` on every issuance. It lasts at most 15 minutes, or less when `AUTH_JWT_MAX_TTL_SECONDS` is lower or the session is nearer its absolute expiry. Only token IDs and expiry timestamps are retained, not the access token.
- A session has an absolute 30-day expiry, not a sliding lifetime. Each refresh credential is 32 random bytes, encoded as canonical unpadded base64url; only its SHA-256 hash is stored. Rotating atomically consumes the old credential, issues a new one and records a new access-token ID.
- Reusing any consumed refresh credential before session expiry atomically revokes **the whole session family**, including every unexpired access token issued to that session. Concurrent refreshes with the same token therefore yield at most one success, and the subsequent reuse invalidates even the winning token. Serialize refreshes in clients: there is no grace window or retry idempotency. A lost refresh response or a duplicate request can require a fresh login. The browser-facing BFF does serialize its own parallel requests before they reach this endpoint; the API's replay detection is unchanged — see [ADR 0025](decisions/0025-browser-session-refresh-protocol.md).
- Logout by refresh token and `DELETE /api/v1/me/session` serialize with rotation and revoke the whole mapped self-hosted family. Other separately logged-in sessions remain active. An older independently issued JWT has no mapped refresh family: only its own `jti` can be revoked locally; the external issuer's refresh credentials are not controlled by this API.
- The API retains consumed refresh hashes until their session expires so replay can be detected. Identity cleanup now runs **only through the existing scheduled maintenance command**, not every 128 authentication operations (#316). Login/refresh/logout cannot fail or wait on a cleanup sweep; hashed throttling is unchanged. Each pass still removes at most 100 sessions expired for more than 24 hours **only if none of their recorded access tokens is still valid**, 512 expired rate-limit rows, and 512 expired `revoked_sessions` rows, with expiry rechecked at deletion. An operator must schedule and monitor `pnpm --filter @no-wave/api maintenance`; neither API traffic nor the notification worker installs that schedule. See [scheduled maintenance](../operations/scheduled-maintenance.md).

## Token verification and issuer compatibility

The verifier accepts compact JWS using fixed `HS256` and application-specific header type `application/vnd.no-wave.access+jwt`. It rejects `none`, unsupported algorithms, malformed/non-canonical base64url, detached-payload or critical extensions, oversized bearer values and malformed claims. Required configuration and claims:

- `AUTH_JWT_SECRET`: server-only, at least 32 UTF-8 bytes, generated with a cryptographically secure random source and never committed or logged.
- `AUTH_JWT_ISSUER` and `AUTH_JWT_AUDIENCE`: exact issuer and expected audience; both are required.
- `iat` and `exp`: integer NumericDate, `iat` not in the future, `exp` in the future and later than `iat`. Both verifier and issuer limit `exp - iat` to `min(900, AUTH_JWT_MAX_TTL_SECONDS)` seconds. Configuration remains parseable from 60–86400 for compatibility, but values above 900 do not increase the effective limit.
- `nbf`: optional integer NumericDate, already active and before `exp`.
- `sub`, `jti` and `sid`: required nonempty, whitespace-stable user, access-token and session identifiers. `sessionId` is `sid`, never a fallback to `jti`. Missing or malformed `sid` is rejected.

The 2026-11-12 amendment to [ADR 0018](decisions/0018-session-id-on-access-tokens.md) explicitly ends the temporary no-`sid` compatibility policy and the longer verifier-only lifetime. An independent issuer must supply `sid` and the same effective access TTL before deployment; obsolete tokens now receive 401. A token meeting the full current contract continues to work. Legacy tokens with `_id` instead of `sub`, missing issuer/audience/type/issuance claims or `tokenVersion` semantics are **not** silently accepted, linked or migrated; see [legacy compatibility](legacy-token-compatibility.md). Anyone holding the shared HS256 secret can mint trusted tokens, including tokens impersonating self-hosted IDs. A separate issuer is therefore a fully trusted minting authority, not an isolated identity provider.

This private type and custom endpoint are **not** a claim of RFC 9068 or OAuth/OIDC authorization-server conformance. Do not change the type to `at+jwt` without implementing that profile. Key rotation/JWKS and independent issuer integration require a separate design.

## Recovery and verification

See [ADR 0014](decisions/0014-password-recovery-and-email-verification.md) for the reasoning; this
is the contract.

| Route | Body | Answer |
|---|---|---|
| `POST /api/v1/auth/forgot-password` | `{ email }` | `202 { data: { ok: true } }` — the same answer whether or not the address has an account |
| `POST /api/v1/auth/reset-password` | `{ token, password }` | `200 { data: { ok: true } }`; `401` for a token that was never issued, is spent or is expired; `400` for a malformed token or a password under 12 characters |
| `POST /api/v1/auth/verify-email` | `{ token }` | `200 { data: { ok: true } }`; `401` for a spent or unknown token |
| `POST /api/v1/me/email-verification` | – (authenticated) | `202 { data: { ok: true, alreadyVerified } }`; `401` unauthenticated |
| `PUT /api/v1/me/email` | `{ password, email }` (authenticated) | `200 { data: { ok: true, email, emailVerifiedAt } }`; `409` when the address belongs to another account; `400` for a malformed address or a body that is not exactly these two fields; `401` for a wrong password or no session |
| `PUT /api/v1/me/password` | `{ currentPassword, newPassword }` (authenticated) | `200 { data: { ok: true, revokedSessions } }`; `401` for a wrong current password or no session; `400` for a new password under 12 characters or a body that is not exactly these two fields |
| `GET /api/v1/me/sessions` | – (authenticated) | `200 { data: { sessions: [{ sessionId, createdAt, lastUsedAt, expiresAt, current }] } }`, live sessions only, newest first, at most 50; `401` unauthenticated |
| `DELETE /api/v1/me/sessions` | – (authenticated, no body) | `200 { data: { ok: true, revokedSessions } }` — ends every *other* device and spares the one that asks |
| `DELETE /api/v1/me/sessions/:sessionId` | – (authenticated, no body) | `200 { data: { ok: true } }`; `404` when the id is not one of this account's live sessions; `400` when a body is sent |

- Only the SHA-256 digest of a token is stored, with its purpose, the address it was issued for, an
  expiry and a consumed stamp. A reset link lives 30 minutes, a verification link 24 hours, and each
  works exactly once. Issuing again supersedes the link already out.
- A successful password reset revokes **every** session of that account, in the same transaction
  that writes the new credential: there is no observable moment with the new password in place and
  the old sessions still signed in. Users are signed out everywhere, and the confirmation page
  should say so.
- `PUT /api/v1/me/password` is the same credential replacement from inside a session, and it
  differs in exactly two ways: the current password is required as well, so a stolen session on
  its own can neither take the account over nor lock the owner out, and the session that made the
  request is **spared** — every other session of the account is revoked, that one is not. `revokedSessions`
  in the answer counts the devices that were signed out. It needs no mail, which is what makes it
  the only working way to replace a credential on an instance where mail is switched off.
- The spared session is the one named by the access token's `sid` claim, not its `jti`: a token is
  minted afresh on every refresh, so an access-token id would never match a session and the visitor
  would be signed out by their own request. `jti` is what **revocation** is recorded against, so
  `DELETE /api/v1/me/session` ends the one credential that was presented. See [ADR 0018](decisions/0018-session-id-on-access-tokens.md).
- The token travels in a request body, never in a path: paths are logged by proxies and browsers.
  The mail links to a page, and the page posts the token back.
- `PUT /api/v1/me/email` moves an account to another address and marks it **unverified**: the proof
  on file was proof of the old one. Verification gates nothing, and the change sends no mail, so it
  works on an instance where mail is switched off — a forced round trip through an inbox nobody can
  reach would make changing an address impossible rather than merely unverified. Asking for the
  address the account already has answers `200` with the current verification state and rewrites
  nothing. No session is revoked: the address is not a credential, and the devices already signed in
  are still the owner's.
- Multi-device management lives on `GET|DELETE /api/v1/me/sessions`. The list is deliberately
  thin — no user agent, no address, no geolocation is stored anywhere in this project, and a
  device list is not a reason to start: `lastUsedAt` is the last refresh, which the rotation
  bookkeeping already records. "End every other device" spares the session that asks, the same
  sparing ADR 0018 gives a password change, and an id that is not one of the account's live
  sessions is a `404` rather than a `403`, so the endpoint cannot be used to discover which
  session ids exist. Throttled at 30 per account and 120 per peer per 15 minutes. See
  [ADR 0019](decisions/0019-device-list-without-device-fingerprints.md).
- `GET /api/v1/me` returns `{ id, email, emailVerifiedAt }` (additive fields only).
- The browser surface is three pages in the Web application — `/forgot-password`,
  `/reset-password?token=…`, `/verify-email?token=…` — and an account line in the
  writing desk that requests a verification link. They reach the API through the
  shared `web-http` proxy on the same `/api/auth/<action>` family, without the
  session machinery: these actions carry no token, and the one cookie rule they
  have is that a **successful** reset clears the cookies, because every session of
  the account has just been revoked.
- Outbound mail goes through the `IdentityMailer` port after the request transaction commits an
  encrypted outbox intent with the token. API requests do not wait for SMTP; the resident
  notification worker and one-shot drain share delivery logic for both SQLite and PostgreSQL.
  The event stores only purpose, token digest and authenticated ciphertext, never the recipient,
  bearer token or plaintext link. Configure `AUTH_IDENTITY_BASE_URL` and the same
  `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY` on API/worker/drain (or the same `AUTH_JWT_SECRET` fallback),
  then SMTP settings on delivery processes. `AUTH_IDENTITY_MAIL_LOG_LINK` was removed; links are
  never logged. See [ADR 0059](decisions/0059-identity-mail-through-a-private-outbox.md) and the
  [account-mail runbook](../operations/mail-setup.md). The production relay and deployed worker
  remain operator verification, not an assumed consequence of this code.
- Throttling reuses the keyed-digest limiter: 20 per socket peer and 5 per email per hour for
  recovery requests, 20 per peer and 5 per token per 15 minutes for resets, 30 per peer per 15
  minutes for verification redemptions, 5 per account per hour for re-sending a verification,
  5 per account plus 20 per peer per 15 minutes for `PUT /api/v1/me/password`, and 5 per account
  plus 20 per peer per hour for `PUT /api/v1/me/email`.

## Abuse controls and deployment limitations

Fixed-window counters are shared through the database and keyed by a domain-separated HMAC, not raw email/IP/session IDs. Validated registration remains limited to 20 attempts per client address and five per email per hour; login to 60 per address, five per `(address, email)` pair, and 20 per email globally per 15 minutes; password recovery to 20 per address, five per `(address, email)` pair, and 15 per email globally per hour; logout to 120 per address per 15 minutes. Both successful and failed attempts consume quota, and every 429 response carries a normalized `Retry-After` header. The address defaults to the socket; arbitrary browser-written `X-Forwarded-For`, `Forwarded`, `X-Real-IP` and private bridge headers cannot select a bucket.

Targeted lockout trade-off and recovery (#440): splitting login and password-recovery quotas into a tight per-`(address, email)` bucket (`5`) plus a higher global per-email safety ceiling (`20/15m` for login, `15/h` for password reset) stops a single attacker address from locking out a legitimate user signing in or recovering from another address, while still bounding distributed credential stuffing and email bombing. Existing authenticated sessions are never revoked or blocked by login/recovery throttling. If a distributed attack exhausts the global per-email ceiling, access recovers automatically once the fixed window expires (`Retry-After`), or immediately when an operator clears the HMAC-derived keys for that account via `identityRateLimitKeysForRecovery`.

Refresh is 120 attempts per 15 minutes **per database-confirmed live session**
(`refresh:session`). Before charging quota, a read-only exact-hash lookup joins
`auth_refresh_tokens` to an unrevoked, unexpired `auth_sessions` row. The stable
session ID, not a token generation, JWT/access ID, claimed user/session field or
IP, selects the HMAC bucket. Different sessions—even 121 sessions of one account
on one NAT—have independent budgets; changing IP or rotating tokens cannot reset
one device's budget. Unknown, revoked and expired credentials instead use the
bounded `refresh:ip` 120/address/15-minute bucket. Random token spraying never
allocates an attacker-chosen per-token counter. No limit is raised.

Consumed hashes of a still-live family resolve to that same stable quota. This
metadata is **not authentication** and has no lock/grace semantics: rotation
still rechecks under its existing transaction/session lock and a reused token
still revokes the family atomically. Revocation between lookup and rotation
fails authentication. Lookup failure fails closed, not into a token-selected
bucket. A 429 is raised before rotation, so it does not spend the credential or
revoke the family. SQLite and PostgreSQL share this port and behavior.

For Web BFF deployments, set the same **separate** `BFF_CLIENT_ADDRESS_SECRET` on Web and API, keep API `TRUSTED_PROXY_HOPS=0`, and configure Web `WEB_TRUSTED_PROXY_HOPS`/`WEB_TRUSTED_PROXY_PEERS` only for reviewed appending proxies. Web signs each actual upstream method/path/query/address with a short-lived HMAC; API verification supplies `ctx.clientAddress` uniformly to identity, write quotas and anonymous view dedupe. Missing, malformed or stale proofs fall back to the socket. Without this configuration the BFF's visitors still share address-based quotas (including the unknown-refresh fallback); live-session refresh buckets remain independent. A healthy process alone does not prove attribution works. The older positional `TRUSTED_PROXY_HOPS` policy remains available only when the bridge is disabled. See [ADR 0027](decisions/0027-client-address-behind-a-proxy.md) and the [role-specific deployment examples](../operations/portable-stack.md#visitor-address-provenance).

Require TLS/trusted transport between tiers, keep the key and proof headers out of logs, and synchronize Web/API/database clocks (proof skew is bounded to 30 seconds). The bridge grants no actor or resource permission and provides no volumetric/distributed-abuse protection. Session refresh quotas are database-owned, independent of this address proof. Both explicit and automatic BFF refresh propagate a sanitized 429 plus normalized Retry-After without clearing cookies; see [ADR 0025](decisions/0025-browser-session-refresh-protocol.md). Cross-replica refresh coordination remains an external deployment responsibility (#318). No production limit is increased.

Email is a login identifier, as in the historical registration flow, and it can now be **verified** — see [ADR 0014](decisions/0014-password-recovery-and-email-verification.md). Verification records that an address was reachable; it **gates nothing**, so an unverified address still signs in, publishes and comments. Do not read `emailVerifiedAt` as an authorization signal.

There is no breach-password screening, MFA, account disable/delete, global session management, audit/alerting, signing-key rotation, or legacy account/data import. The API does not implement a browser token-storage strategy, trusted cross-origin CORS policy or CSRF protection for a future cookie design. The Web application's browser-facing session is a separate, reviewed backend-for-frontend contract — see [ADR 0025](decisions/0025-browser-session-refresh-protocol.md). Because refresh credentials are returned to the caller and sent in JSON, a browser client that exposes them to JavaScript is vulnerable to token theft via XSS; that BFF keeps both tokens in `HttpOnly` cookies. Require TLS for all non-local traffic and never log passwords, bearer/refresh tokens, cookies, authorization headers or secrets.

Before any release, stop/drain old API instances and old notification workers, apply the additive migrations under an approved backup/release plan, then start only upgraded API instances and workers. **Do not mix old and new API instances while issuing self-hosted sessions**: an older logout implementation revokes only the presented `jti`, not its refresh family. Old notification workers also lack the new delivery serialization. Rollback must first stop all components and account for the loss of these guarantees. No deployment is implied by this implementation.
