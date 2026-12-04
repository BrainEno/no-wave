# Acceptance Scenarios: Messaging and Notifications

Status: active

## MSG-01 — Message is persisted before delivery is attempted

**Risk:** Critical

Given Alice and Bob are participants in a conversation  
When Alice sends a valid message  
Then the API persists the message and updates the conversation's latest-message state  
And only then schedules or publishes best-effort delivery updates.

If delivery fails after persistence, the message remains retrievable.

## MSG-02 — Offline recipient can recover messages

**Risk:** Critical

Given Bob is offline when Alice sends a message  
When Bob later reconnects and opens the conversation  
Then the API returns the persisted message from history  
And unread state is derived from persisted server state rather than a missed live event.

## MSG-03 — Conversation writes are awaited and consistent

**Risk:** Critical

Given a message send requires updating the message, conversation and participant state  
When one required write fails  
Then the API does not report success  
And the consistency/recovery strategy leaves no silently acknowledged partial operation.

## MSG-04 — Duplicate requests do not duplicate logical effects

**Risk:** High

Given a client retries a send or an event is delivered more than once  
When the same idempotency key/event identity is processed again  
Then the system does not create duplicate logical messages or notifications  
And retry behavior is deterministic and documented.

## MSG-05 — Only conversation participants can send messages

**Risk:** Critical

Given Carol is not a participant in Alice and Bob's conversation  
When Carol tries to send a message to its conversation ID  
Then the API rejects the request before creating a message or changing any participant state.

## MSG-06 — Read state follows persisted conversation order

**Risk:** Critical

Given Bob explicitly marks all messages in a conversation read<br>
When Alice's next message is committed after the mark, even at the same clock time or after starting an earlier transaction<br>
Then Bob's server-side unread count includes that message, but not Bob's own messages<br>
And no other member's read state changes.

Given a message send, membership removal, or another mark races with Bob's mark<br>
Then each operation is serialized for that conversation<br>
And a removed or non-member cannot advance Bob's read watermark.

Given Bob is added or rejoined<br>
Then existing messages start read for Bob, while re-adding an already active member preserves their unread state.

Mark-all is not bounded by the messages actually displayed: a message committed
before its serialization point can be included even if it was not loaded. A
retry after an ambiguous response may mark additional messages.

## MSG-07 — Upgrade preserves existing read state

**Risk:** High

Given persisted conversations using timestamp-based read state<br>
When the sequence-watermark migration completes with writers fenced<br>
Then each member's existing unread count is preserved<br>
And future message/read ordering survives restarts and provider journal replay.

Equal historical timestamps cannot establish whether a message was written
before or after an old mark, so the migration cannot reconstruct previously
missed unread messages. See [the upgrade boundary](../../architecture/conversation-read-order.md).

## NOTIF-01 — Notification inbox is server-persisted

**Risk:** Critical

Given Alice follows Bob and Bob publishes an article under the defined notification policy  
When the notification is created  
Then a recipient-scoped notification record is persisted with a stable ID, creation time and read state  
And Alice can retrieve it from a different device or browser.

## NOTIF-02 — Live delivery is not the source of truth

**Risk:** Critical

Given a notification is persisted while Alice is offline  
When Alice later signs in  
Then the inbox API returns the notification even though no live subscription event was received.

## NOTIF-03 — Duplicate event does not duplicate notification

**Risk:** High

Given the same domain event is processed more than once  
When notification creation is retried  
Then a uniqueness/idempotency rule prevents duplicate logical notifications.

## NOTIF-04 — Push failure does not erase notification

**Risk:** High

Given a notification is persisted and a Web Push delivery attempt fails  
When the delivery failure is recorded  
Then the notification remains available in the inbox  
And retry state is separate from read state.

## NOTIF-05 — User can mark notifications read

**Risk:** Medium

Given Alice owns a notification  
When Alice marks it read  
Then the server persists the read state  
And a later request from another device observes the same state.

## Transport recovery

SSE reconnect is not equivalent to replay or durable delivery. After reconnect, the client should refresh inbox/conversation state from the API or resume from a supported cursor. Web Push requires explicit permission and a persisted subscription lifecycle; browser PWA installation alone does not guarantee push.

## NOTIF-06 — Pending messages use delivery-time membership safely

**Risk:** High

Given a persisted message event is pending and the original sender has since been removed<br>
When the worker delivers the event<br>
Then it notifies the other current active members, including a member added after the send, without retrying merely because the sender left<br>
And recipients removed before delivery are not newly selected.

Given delivery races with a membership edit or conversation deletion<br>
Then recipient selection and all inbox inserts serialize with that change<br>
And a stale event for a deleted conversation creates no orphan inbox rows.<br>
Retries retain and deduplicate inbox rows committed by older partial deliveries.


## NOTIF-07 — Worker failures are observable without leaking payloads

**Risk:** High

Given an outbox event fails delivery or loses its lease
When the worker schedules recovery
Then it emits a structured JSON failure record with event ID/type, attempt count, error class and retry-scheduling outcome
And logs do not include event payloads, raw exception messages, access tokens, refresh tokens or lease tokens
And a failure in the logging callback does not interrupt durable retry handling.

If retry scheduling itself fails, the worker records a sanitized batch-level error and continues polling after the configured delay.

## NOTIF-08 — Older notifications are reachable, once each

**Risk:** Medium

Given Alice has more notifications than one page (`limit`, at most 100)  
When she requests the next page with the cursor of the last notification she received  
Then the server returns the notifications strictly older than that `(createdAt, id)` pair  
And notifications that share its millisecond are ordered by descending id, so none is skipped or repeated  
And a notification created between two page requests appears above the cursor instead of shifting the rest  
And marking notifications read does not change the order  
And a malformed cursor answers `400 BAD_USER_INPUT`, never a server error.

## Account mail: password recovery and email verification

### MAIL-01 — HTTP does not wait for SMTP and preserves enumeration resistance

**Risk:** Critical

- Given account mail is enabled and the SMTP relay is deliberately slow
- When the recovery endpoint is called repeatedly for a registered and an unknown address
- Then both requests return the same `202` status and response body before the relay acknowledges
- And repeated slow-relay samples show an absolute response-time median difference below 50 ms
- And the unknown address creates no token or outbox event.

### MAIL-02 — Token and private delivery intent commit atomically

**Risk:** Critical

- Given a registered account requests recovery or an unverified account requests email verification
- When token issuance commits
- Then the token record and `identity.mail.requested` outbox event commit in one transaction on SQLite and PostgreSQL
- And the outbox payload contains only purpose, token digest and authenticated ciphertext
- And bearer token, recipient address and plaintext link appear in neither outbox nor provider-migration journal nor logs.

### MAIL-03 — Resident worker and one-shot drain deliver through the shared dispatcher

**Risk:** Critical

- Given a valid identity-mail event is due in the outbox
- When the resident notification worker or `drain:notifications` processes it
- Then the same delivery dispatcher sends it over the configured relay and acknowledges the owned lease
- And SQLite and PostgreSQL exercise both process modes
- And a relay failure or missing relay configuration is retried under the durable outbox policy and eventually dead-lettered within its finite attempt budget
- And enabled mail without both `MAIL_SMTP_HOST` and `MAIL_FROM` fails as `MAIL_RELAY_NOT_CONFIGURED`, never acknowledged as delivered

### MAIL-04 — Stale identity links are never delivered

**Risk:** High

- Given an event's token is expired, consumed, replaced by a newer token, no longer matches the account's current email, or its verification purpose is already satisfied
- When a worker or drain attempts delivery
- Then it records a safe skipped outcome and acknowledges the event without sending the stale link.

### MAIL-05 — Worker delivery failure is alertable and diagnostics are private

**Risk:** High

- Given an SMTP delivery fails after the API has returned
- When the worker records the outcome
- Then its private metrics expose a failed identity-mail counter and the read-only monitor can fire `mail_delivery_failures` for a worker target
- And structured logs contain only bounded event/purpose/error metadata, never the recipient, bearer token, plaintext link, ciphertext or raw exception text.

### MAIL-06 — Disabled mail does not issue new tokens

**Risk:** High

- Given `MAIL_ENABLED` is off
- When a recovery or verification-mail request arrives
- Then the API returns `409 MAIL_DISABLED` before rate-limit spending, token issuance or outbox insertion
- And an identity event already queued but processed by a worker while mail is disabled is marked skipped and acknowledged, not silently deferred for later re-enabling.

Evidence lives in `apps/api/src/persistence/identity.integration.test.ts`, `identity-mail-delivery.test.ts`, `notification-process-contract.test.ts`, the SQLite/PostgreSQL persistence contract suites and the operational monitor integration tests. Release acceptance also requires Node 24, a PostgreSQL test database and a real identity-mail resident-worker subprocess; SQLite helper-level tests alone do not close this gate.
