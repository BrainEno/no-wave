# Moderation — the human review runbook (ADR 0026)

Status: active

- Date: 2026-12-04
- Code: `apps/api/src/application/moderation.ts` (the rules), `apps/api/src/transport/rest/routes/moderation.ts` (the routes), `apps/api/src/persistence/sqlite-moderation-store.ts` and `apps/api/src/persistence/postgres-moderation-store.ts` (the stores)
- Related: [ADR 0026](../architecture/decisions/0026-moderation-reports-and-appeals.md), [the moderation threat model](../architecture/moderation-threat-model.md), [scheduled maintenance](scheduled-maintenance.md)

## 0. What this is, and what it is not

This is the runbook for the person who reviews reports. It says what to do,
in what order, and what must never happen.

It is **not** a statement that the feature is ready for the public. Moderation
is **off by default** and stays off until the release gates listed in §7 are
closed by the people who own them. Turning it on is a decision, not a
deployment step: `MODERATION_ENABLED=true` plus a non-empty `ADMIN_USER_IDS`.

## 1. The three audiences

| Audience | Can | Cannot |
| --- | --- | --- |
| A reader | File a report; read their own report | Read anybody else's report; see who reported; see the subject's identity |
| The subject | Read the decision about their own content; appeal it while the window is open | Read the report, the reporter's identity, or the report's free text |
| An administrator | Read the queue; read a case; decide a case; resolve an appeal | Decide a case they reported or that is about their own content; resolve an appeal they decided |

The separation is enforced on the server, per request, from the actor's own
identity. It is not a filter on the UI.

## 2. Switching it on

```
MODERATION_ENABLED=true
ADMIN_USER_IDS=<your user id>,<a second reviewer>
```

Both settings are read **per request**. Removing an id from `ADMIN_USER_IDS`
takes effect on the next request, not when the token expires — which is the
point of an allowlist rather than a role column.

Before the first report arrives, make sure there are **at least two**
administrators. The appeal rules make one administrator unusable for a large
part of the surface: the person who decides a case cannot decide the appeal of
that case, and the subject cannot decide their own appeal. With one
administrator, an appeal waits for somebody who does not exist. That wait is
deliberate — an appeal is never denied by default — but it is an operational
alert, not a queue.

Changing the setting needs a restart of the API process.

## 3. The daily review

```
# 1. What is waiting.
GET /api/v1/admin/moderation/cases?status=open&limit=50
Authorization: Bearer <your access token>

# 2. One case, with its reports.
GET /api/v1/admin/moderation/cases/<case id>

# 3. Decide it.
POST /api/v1/admin/moderation/cases/<case id>/decisions
Idempotency-Key: <a fresh key for this decision>
{ "action": "no_action" | "visibility_hold",
  "reasonCategory": "<one of the categories>",
  "expectedVersion": <the version you read> }
```

Three things about the decision call:

- **`expectedVersion` is the version you read.** If two administrators work
  the same case, the second one is refused with `409 CONFLICT` rather than
  overwriting the first. Re-read the case and decide again.
- **There are only two actions.** `no_action` and `visibility_hold`. There is
  no automatic sanction, and there is no way to delete content from this
  screen — a hold is a visibility change, and undoing it is making the
  content visible again.
- **The `Idempotency-Key` is required.** A retry with the same key and the
  same body returns the decision the first attempt stored; the same key with
  a different body is `409 IDEMPOTENCY_CONFLICT`.

Reading a case writes an audit entry (`case.read`). The audit trail records who
did what, and never carries the report's free text or the evidence.

### 3.1 Literary platform rubric: plagiarism & concrete malicious behavior (P1, 2026-12-23)

No Wave is a serious literature platform. Reviewers must **not** apply
political-correctness speech policing to creative writing: dark or transgressive
fiction, satire, and sharp literary criticism are protected and should receive
`no_action` unless they cross a concrete bright line below.

1. **Plagiarism & copyright infringement (`copyright_or_privacy` — top priority)**
   - Inspect the structured `[COPYRIGHT_CLAIM]` summary card (`claimant_role`,
     `original_work`, `original_source`, and matching passages).
   - Verify publication chronology and substantial copying against the cited
     original URL or print/journal reference.
   - If unauthorized copying or stolen authorship is verified, record
     `visibility_hold` with `reasonCategory: "privacy_or_copyright"`. The
     author retains their draft copy and may appeal within 30 days with proof of
     authorship or authorization.
   - If the claim is merely similar themes, literary allusion, or fair
     quotation/criticism, record `no_action`.
2. **Concrete malicious abuse (Substack-style bright lines)**
   - Spam/scams/flooding (`spam`), non-consensual doxxing of private personal
     data (`personal_data`), targeted personal harassment or impersonation
     (`harassment`), credible real-world violence threats (`violence`), or
     imminent self-harm crisis risk (`self_harm`).

## 4. What a hold does, per target

A hold hides one target. It never deletes anything, and the author keeps
their copy.

| Target | While the hold lasts | When the hold is released |
| --- | --- | --- |
| A work | It leaves every reader-facing list, detail page, search and related shelf. The author may still read and edit it privately. | It comes back as a **draft**, not as published work. The author chooses to republish it. |
| A comment | Its body is replaced by a neutral placeholder. Its replies stay where they are — the thread keeps its shape. | Its body comes back, if the comment still exists. |
| A profile | Its bio and links are masked. The account keeps its identity, so it can still take part in a conversation. | The current profile comes back. |
| A message | Its body is replaced by a neutral placeholder, for the participants who could already read it. The rest of the conversation is untouched. | Its body comes back, if the message still exists. |

The author **cannot publish around an active hold**: the publish is refused
with `409 CONFLICT`. The author can still save drafts, so nothing is lost
while the case is open.

A hold does not survive the target: if the author deletes the work, the
deletion stands, and a release never recreates it.

### The release is one transaction, and it waits for the last hold

The release of a hold and the demotion of a work are **one transition**, and
the store commits them together:

- a reversal that is refused — a stale version, a conflict, a failed write —
  changes **nothing**: the hold stays, the work stays published, and the
  author is not left with a draft nobody asked for;
- a work is demoted to a draft only when the **last** hold on it clears. If
  another case still holds the same work, releasing one hold does not touch
  the work's state: the other hold keeps it hidden, and the work waits;
- a work that is already a draft, already deleted, or already purged is not
  touched again.

**A hold that is upheld has no end yet.** An upheld appeal closes the case
and keeps the hold, and nothing in this release ends it — the maximum
duration of an upheld hold is still the open gate **P9** (§8). Until P9 is
answered, an upheld hold is open-ended: the work stays hidden, and the
reviewer must escalate rather than wait for a clock that does not exist.
Two administrators should agree on how they will handle that before the
feature is switched on.

## 5. Appeals

The subject is told about the decision in the app. The notice is what starts
the appeal window, and the window is **30 days** from that notice.

```
# The subject reads the decision.
GET /api/v1/me/moderation-decisions/<decision id>

# The subject appeals, while the window is open.
POST /api/v1/me/moderation-decisions/<decision id>/appeals
Idempotency-Key: <a fresh key>
{ "note": "what the subject wants reviewed" }
```

An independent administrator resolves it:

```
POST /api/v1/admin/moderation/appeals/<appeal id>/resolutions
Idempotency-Key: <a fresh key>
{ "outcome": "upheld" | "reversed" }
```

`upheld` keeps the hold. `reversed` releases it — and, for a work, leaves the
work as a draft, in the same transaction (§4).

If the only administrator is the one who made the original decision, the
appeal **waits**. It is not denied and it is not accepted. That is the rule
from the threat model (T06): an unavailable independent reviewer is an
operational alert, and it never hands the original decision-maker authority
over their own work. **Escalate** it instead (§7).

## 6. The retention sweep

The evidence goes **90 days** after the case closed; the minimal audit record
goes **a year** after that. The sweep is part of the scheduled maintenance
run, and it only runs when moderation is on:

```
pnpm --filter @no-wave/api maintenance
```

The run's summary line carries the counts:

```json
{ "removed": { "moderationReports": 3, "moderationAuditEntries": 0, "moderationHolds": 1, "moderationCases": 0 } }
```

A run that reports non-zero moderation counts is a run that deleted evidence
whose clock had run. See [scheduled maintenance](scheduled-maintenance.md)
for the cron entry and the exit codes.

**What the sweep does not cover.** It deletes the live rows. It does not
delete recoverable copies — database backups, WAL, replicas, third-party
caches. ADR 0026 P5 (evidence encryption, backup and journal deletion) is
still open, and until it is closed this repository must not claim that the
evidence is gone everywhere.

## 7. The gates that are still open

The implementation in this repository closes the *engineering* half of ADR
0026. It does not close the decision half, and nobody may treat it as if it
did. These need an owner, a legal basis and an operational procedure before
the switch in §2 is turned on for real reports:

| Gate | What is still missing | Who decides |
| --- | --- | --- |
| P1 | Literary-platform taxonomy & plagiarism priority decided 2026-12-23 (see §3.1); final operational staffing and production sign-off remain open. | owner |
| P5 | Evidence encryption and key custody, backup and journal deletion, and the data-subject notices. | legal / privacy |
| P6 | The delivery plan for shared caches: the HTML cache uses `s-maxage=60`, and a hold does not reach a browser that already has a copy. | operations |
| P7 | Target-specific hold semantics beyond the table in §4, the reporter's duplicate and merge rules, and whether a subject may see selected evidence for an effective appeal. | owner + legal |
| P8 | The legal basis for holding content, and the jurisdiction the platform operates under. | legal |
| P9 | The maximum duration of an upheld hold, how it is reassessed, and how it ends. | owner + operations |
| P10 | Reviewer independence where the roster is gone: after a conversation is deleted, a former participant's conflict can no longer be read from the roster. | owner + operations |

Two more operational questions have no answer yet, and the runbook says so
rather than guessing:

- **The 180-day escalation.** ADR 0026 P3 decided that an open case escalates
  to a human after 180 days, with notice to the reporter. The procedure for
  that escalation — and the case where no independent reviewer exists — is not
  written. Until it is, watch the open-case age yourself.
- **The media question.** A hold on a work does not remove a shared image that
  another work also uses, and it does not reach a copy a browser or a
  third party already holds. Reporting a work is not a media takedown, and
  this repository must not describe it as one.

## 8. What must never happen

- **No automatic sanction.** A report has no effect on the target until an
  eligible administrator decides. A count of reports is never a reason.
- **No self-review.** Not by the reporter, not by the subject, not by the
  administrator who made the original decision.
- **No identity leak.** A receipt names the case, not the reporter. A notice
  names the decision, not the report. The audit trail names the actor, never
  the text.
- **No silent decision.** When no independent reviewer exists, the appeal
  waits and an operator is alerted. It is never denied by default.
- **No unbounded hold.** A hold is a visibility change with a reviewable
  record, not a permanent ban, and its maximum duration is still an open gate
  (P9).

## 9. The operations this depends on

| Concern | Where it lives |
| --- | --- |
| The queue, the decisions, the appeals | `GET/POST /api/v1/admin/moderation/...` and `GET/POST /api/v1/me/moderation-decisions/...` |
| The audit trail | `moderation_audit`, read through the case |
| The evidence | `moderation_reports.evidence` — one message, copied at report time |
| The holds | `moderation_holds` — the predicate every public read intersects with |
| The sweep | `pnpm --filter @no-wave/api maintenance` |
| The schemas | `apps/api/src/persistence/migrations/0041_moderation.sql` (PostgreSQL) and `apps/api/src/persistence/migrations/sqlite/0028_moderation.sql` (SQLite) |

The two schemas are compared statement by statement by
`apps/api/src/persistence/moderation-schema-parity.test.ts`, the two
stores are held to one behavioural contract by
`apps/api/src/persistence/moderation-store-contract.test.ts`, and the full
HTTP lifecycle against real SQLite migrations (default-off `503` + report,
hold, public hide, appeal, independent reversal, and visibility restore) is
verified by `apps/api/src/transport/rest/moderation-lifecycle.integration.test.ts`.

## 10. Platform Governance Closed-Loop (Round 12)

Round 12 closes the software-side operational gaps documented in §4, §7, and §8
via migrations `0050_platform_governance_closed_loop.sql` (PostgreSQL) and
`sqlite/0036_platform_governance_closed_loop.sql` (SQLite):

- **Subject & reporter self-service portals**: `GET /api/v1/me/moderation-decisions`
  and `GET /api/v1/me/reports` (proxied via `/api/authoring/moderation/me` and
  surfaced in `/moderation/decisions`) so subjects and reporters can view their
  own decisions, appeal deadlines, and report statuses without pasting raw UUIDs.
- **Periodic visibility hold reassessment & release (P9)**:
  `GET /api/v1/admin/governance/holds` and
  `POST /api/v1/admin/governance/holds/:holdId/reassess` enforce conflict-of-interest
  checks, `Idempotency-Key` replay safety, renewable review deadlines (7–180 days),
  and atomic hold release (automatically demoting a linked published article to
  `draft` when its last active hold clears).
- **SLA & single-admin appeal deadlock escalations (P3 / T06)**:
  `POST /api/v1/admin/governance/escalations/sweep` idempotently detects 14-day
  warning cases, 180-day overdue cases, due hold reassessments, and pending appeals
  with no eligible independent reviewer, persisting `governance_escalations`
  with acknowledge/resolve workflows.
- **Global zero-PII audit log & versioned policy rubric (P1)**:
  `GET /api/v1/admin/governance/audit` filters `(id, actorId, action, caseId, createdAt)`
  with zero report text, and `POST /api/v1/admin/governance/policy` appends immutable
  policy rubric versions (bright-lines, SLA thresholds, retention periods).
- **Public zero-PII transparency report & snapshots**:
  `GET /api/v1/governance/transparency` and
  `POST /api/v1/admin/governance/transparency/snapshots` power `/transparency`,
  `/en/transparency`, and the five-tab `/admin/governance` console.

External non-code organizational gates — legal basis & jurisdiction sign-off (P8),
evidence key custody & off-site backup purging procedures (P5), CDN/shared cache
invalidation policy (P6), and deleted-conversation roster archival (P10) — remain
operational/legal prerequisites before enabling `MODERATION_ENABLED=true` in production.

