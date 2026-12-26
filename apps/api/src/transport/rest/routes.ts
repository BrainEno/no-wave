import { assertReadRateLimitsCoverRoutes, assertWriteRateLimitsCoverRoutes } from "../../application/rate-limit.ts";
import { INTERACTION_RELATIONS } from "../../domain/interactions.ts";

/**
 * Declarative REST route table.
 *
 * Before this table, the transport parsed the request path with ~30 regexes and
 * then re-derived permission for each method in a 26-branch `if` chain: the same
 * path appeared three times (parse, gate, dispatch) and adding one endpoint meant
 * keeping all three in sync by hand.
 *
 * The table is now the only place that knows a URL exists. It answers two
 * questions in one pass — which route is this, and which methods does it accept —
 * so the `405` allow-list is derived instead of maintained, and an unknown path
 * cannot accidentally be treated as a known one.
 *
 * Scope of this slice (issue #58, step 1): classification and method gating. The
 * per-route handler bodies still live in `handler.ts`; extracting them into
 * `routes/*.ts` modules is the next slice.
 */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type RouteSegment =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "param"; readonly name: string; readonly values?: readonly string[] };

export type RestRoute = {
  /** Stable identifier used by the dispatcher. */
  readonly id: string;
  readonly methods: readonly HttpMethod[];
  /** Segments after `/api/v1`. */
  readonly segments: readonly RouteSegment[];
  /**
   * Whether this route is one of the public directory and search reads.
   *
   * The four of them (`/users`, `/authors`, `/tags`, `/categories`) are the
   * only reads an unauthenticated caller can use to make the database read a
   * whole directory, so they are charged to the directory read budget
   * (issue #438). The marker lives in the route table rather than in a second
   * hand-written list, and `assertReadRateLimitsCoverRoutes` checks the two
   * against each other at boot: a route that is renamed, removed or turned
   * into a write cannot leave a policy pointing at nothing.
   */
  readonly directoryRead?: boolean;
};

const literal = (value: string): RouteSegment => ({ kind: "literal", value });
const param = (name: string, values?: readonly string[]): RouteSegment =>
  values ? { kind: "param", name, values } : { kind: "param", name };

const AUTH_ACTIONS = ["register", "login", "refresh", "logout", "forgot-password", "reset-password", "verify-email", "reactivate"] as const;
// The two directions of a follow relationship. The vocabulary lives in the
// domain (`domain/interactions.ts`) because the same two words name the same
// two relations in the account's own graph (`/api/v1/me/following` and
// `/api/v1/me/followers`) and in the public one — one definition, not two.
const RELATIONS = INTERACTION_RELATIONS;

export const REST_ROUTES: readonly RestRoute[] = Object.freeze([
  { id: "health", methods: ["GET"], segments: [literal("health")] },
  // What this deployment can do about account mail: the switch, the chosen
  // provider and whether a letter would actually be sent. Public, because the
  // sign-in and recovery pages need it before a visitor has an account.
  { id: "mail", methods: ["GET"], segments: [literal("mail")] },
  // The contract endpoint. It is a route like any other on purpose: the document
  // is generated from this table, so serving it from the table keeps the answer
  // and the API's own idea of itself in one place (`./openapi/`).
  { id: "openapi", methods: ["GET"], segments: [literal("openapi.json")] },
  { id: "auth", methods: ["POST"], segments: [literal("auth"), param("action", AUTH_ACTIONS)] },

  { id: "me", methods: ["GET"], segments: [literal("me")] },
  { id: "me.profile", methods: ["GET", "PUT"], segments: [literal("me"), literal("profile")] },
  { id: "me.session", methods: ["DELETE"], segments: [literal("me"), literal("session")] },
  // Devices: the list is a read, `DELETE` on the collection ends every *other*
  // one, and `DELETE` on one id ends exactly that one.
  { id: "me.sessions", methods: ["GET", "DELETE"], segments: [literal("me"), literal("sessions")] },
  { id: "me.sessions.item", methods: ["DELETE"], segments: [literal("me"), literal("sessions"), param("sessionId")] },
  { id: "me.password", methods: ["PUT"], segments: [literal("me"), literal("password")] },
  { id: "me.email", methods: ["PUT"], segments: [literal("me"), literal("email")] },
  { id: "me.liked-articles", methods: ["GET"], segments: [literal("me"), literal("liked-articles")] },
  // 我的互动 — the account's own side of 关注 and 评论. The account is the
  // server's answer: every route here takes the actor from the verified
  // session, so a client cannot ask for somebody else's graph by naming an
  // id (ADR 0072).
  { id: "me.following", methods: ["GET"], segments: [literal("me"), literal("following")] },
  { id: "me.followers", methods: ["GET"], segments: [literal("me"), literal("followers")] },
  { id: "me.comments", methods: ["GET"], segments: [literal("me"), literal("comments")] },
  { id: "me.articles", methods: ["GET"], segments: [literal("me"), literal("articles")] },
  { id: "me.article-catalogue", methods: ["GET"], segments: [literal("me"), literal("article-catalogue")] },
  { id: "me.article-catalogue-item", methods: ["GET"], segments: [literal("me"), literal("article-catalogue"), param("id")] },
  { id: "me.article-catalogue-editions", methods: ["GET"], segments: [literal("me"), literal("article-catalogue"), param("id"), literal("editions")] },
  { id: "me.feed", methods: ["GET"], segments: [literal("me"), literal("feed")] },
  { id: "featured", methods: ["GET", "PUT"], segments: [literal("featured")] },
  {
    id: "me.deleted-articles",
    methods: ["GET"],
    segments: [literal("me"), literal("articles"), literal("deleted")],
  },
  { id: "me.email-verification", methods: ["POST"], segments: [literal("me"), literal("email-verification")] },
  // The media library: the collection is both the upload target and the author's
  // own list, and one asset is deleted by id (ADR 0022).
  { id: "me.media", methods: ["GET", "POST"], segments: [literal("me"), literal("media")] },
  { id: "me.media.item", methods: ["DELETE"], segments: [literal("me"), literal("media"), param("id")] },
  { id: "me.notifications", methods: ["GET"], segments: [literal("me"), literal("notifications")] },
  {
    id: "me.notifications.unread-count",
    methods: ["GET"],
    segments: [literal("me"), literal("notifications"), literal("unread-count")],
  },
  {
    id: "me.notifications.read-all",
    methods: ["POST"],
    segments: [literal("me"), literal("notifications"), literal("read-all")],
  },
  {
    id: "me.notifications.read",
    methods: ["PUT"],
    segments: [literal("me"), literal("notifications"), param("id"), literal("read")],
  },

  // ADR 0026: reports, the subject's own decisions and appeals, and the
  // administrator's queue. The administrator paths are namespaced under
  // `admin` so they cannot collide with a user id segment.
  { id: "reports", methods: ["POST"], segments: [literal("reports")] },
  { id: "me.reports.item", methods: ["GET"], segments: [literal("me"), literal("reports"), param("reportId")] },
  { id: "me.moderation-decisions.item", methods: ["GET"], segments: [literal("me"), literal("moderation-decisions"), param("decisionId")] },
  { id: "me.moderation-decisions.item.appeals", methods: ["POST"], segments: [literal("me"), literal("moderation-decisions"), param("decisionId"), literal("appeals")] },
  { id: "admin.moderation.cases", methods: ["GET"], segments: [literal("admin"), literal("moderation"), literal("cases")] },
  { id: "admin.moderation.cases.item", methods: ["GET"], segments: [literal("admin"), literal("moderation"), literal("cases"), param("caseId")] },
  { id: "admin.moderation.cases.item.decisions", methods: ["POST"], segments: [literal("admin"), literal("moderation"), literal("cases"), param("caseId"), literal("decisions")] },
  { id: "admin.moderation.appeals.item.resolutions", methods: ["POST"], segments: [literal("admin"), literal("moderation"), literal("appeals"), param("appealId"), literal("resolutions")] },

  // ADR 0071: the account lifecycle audit is an administrator read. It is
  // namespaced under `admin` like the moderation queue, because it is the same
  // authority — the people who operate the instance.
  { id: "admin.account-lifecycle", methods: ["GET"], segments: [literal("admin"), literal("account-lifecycle")] },

  // A directory read: the whole account directory, no session needed (#438).
  { id: "users", methods: ["GET"], segments: [literal("users")], directoryRead: true },
  { id: "users.follow", methods: ["POST", "DELETE"], segments: [literal("users"), param("userId"), literal("follow")] },
  { id: "users.role", methods: ["PUT"], segments: [literal("users"), param("userId"), literal("role")] },
  {
    id: "users.relationships",
    methods: ["GET"],
    segments: [literal("users"), param("userId"), param("relation", RELATIONS)],
  },

  { id: "articles", methods: ["GET", "POST"], segments: [literal("articles")] },
  { id: "articles.item", methods: ["GET", "PUT", "DELETE"], segments: [literal("articles"), param("article")] },
  {
    id: "articles.restore",
    methods: ["POST"],
    segments: [literal("articles"), param("id"), literal("restore")],
  },
  { id: "articles.like", methods: ["GET", "PUT"], segments: [literal("articles"), param("slug"), literal("like")] },
  // A read is a `POST` here because it writes: the beacon a page sends once it
  // has actually rendered the work, never part of the cached `GET` (ADR 0035).
  { id: "articles.views", methods: ["POST"], segments: [literal("articles"), param("slug"), literal("views")] },
  {
    id: "articles.comments",
    methods: ["GET", "POST"],
    segments: [literal("articles"), param("slug"), literal("comments")],
  },
  { id: "articles.related", methods: ["GET"], segments: [literal("articles"), param("slug"), literal("related")] },
  // A comment can be corrected by its author (`PATCH`) and withdrawn by them
  // (`DELETE`); both address the same row and both answer `403` for somebody
  // else's comment, so neither can be used to probe which ids exist.
  { id: "comments.item", methods: ["PATCH", "DELETE"], segments: [literal("comments"), param("id")] },

  // Importing is a write on two axes at once — it can create works and tags — so
  // it is a `POST` that reports per page rather than a batch of ordinary creates
  // (ADR 0037). `apply` decides whether anything is written; the default dry run
  // is a read.
  { id: "imports.notion", methods: ["POST"], segments: [literal("imports"), literal("notion")] },
  // Pulling from Notion with a token the author pastes (ADR 0052): a read of
  // *their* Notion, so it writes nothing here, but it is a `POST` because the
  // token travels in the body — never in a URL a log or a proxy could keep.
  { id: "imports.notion.fetch", methods: ["POST"], segments: [literal("imports"), literal("notion"), literal("fetch")] },
  // One-shot Notion OAuth (ADR 0053): whether it is configured, a signed start,
  // and the code exchange. Nothing about an authorization is stored; the token
  // goes back to the page that asked and is then used like a pasted one.
  { id: "imports.notion.oauth", methods: ["GET"], segments: [literal("imports"), literal("notion"), literal("oauth")] },
  { id: "imports.notion.oauth.start", methods: ["POST"], segments: [literal("imports"), literal("notion"), literal("oauth"), literal("start")] },
  { id: "imports.notion.oauth.exchange", methods: ["POST"], segments: [literal("imports"), literal("notion"), literal("oauth"), literal("exchange")] },
  { id: "imports.notion.jobs", methods: ["GET", "POST"], segments: [literal("imports"), literal("notion"), literal("jobs")] },
  { id: "imports.notion.jobs.item", methods: ["GET", "DELETE"], segments: [literal("imports"), literal("notion"), literal("jobs"), param("jobId")] },
  // The same exchange in the other direction: the caller's own works, as a bundle
  // they can push into their database with their own token. A `GET` because it
  // writes nothing — and because the answer is a file a browser can download.
  {
    id: "imports.notion.export",
    methods: ["GET"],
    segments: [literal("imports"), literal("notion"), literal("export")],
  },

  // The `GET` half is a directory read; the `POST` half is a write.
  { id: "tags", methods: ["GET", "POST"], segments: [literal("tags")], directoryRead: true },
  { id: "tags.item", methods: ["GET"], segments: [literal("tags"), param("slug")] },
  { id: "tags.articles", methods: ["GET"], segments: [literal("tags"), param("slug"), literal("articles")] },
  { id: "taxonomies", methods: ["POST"], segments: [literal("taxonomies")] },
  { id: "taxonomies.item", methods: ["DELETE"], segments: [literal("taxonomies"), param("id")] },
  { id: "categories", methods: ["GET"], segments: [literal("categories")], directoryRead: true },
  { id: "categories.item", methods: ["GET"], segments: [literal("categories"), param("slug")] },
  {
    id: "categories.articles",
    methods: ["GET"],
    segments: [literal("categories"), param("slug"), literal("articles")],
  },
  // The collection first: `/authors` is the public directory (ADR 0024), and it
  // must not be swallowed by the `/authors/:userId` pattern below it.
  { id: "authors", methods: ["GET"], segments: [literal("authors")], directoryRead: true },
  { id: "authors.item", methods: ["GET"], segments: [literal("authors"), param("userId")] },
  { id: "authors.articles", methods: ["GET"], segments: [literal("authors"), param("userId"), literal("articles")] },
  { id: "media.item", methods: ["GET"], segments: [literal("media"), param("id")] },

  { id: "conversations", methods: ["GET", "POST"], segments: [literal("conversations")] },
  {
    id: "conversations.messages",
    methods: ["GET", "POST"],
    segments: [literal("conversations"), param("id"), literal("messages")],
  },
  // Withdrawing a message is its own verb and not a delete of the message
  // row: the row survives, the body becomes a tombstone (ADR 0070 §6).
  {
    id: "conversations.messages.revoke",
    methods: ["POST"],
    segments: [literal("conversations"), param("id"), literal("messages"), param("messageId"), literal("revoke")],
  },
  {
    id: "conversations.participants",
    methods: ["PATCH"],
    segments: [literal("conversations"), param("id"), literal("participants")],
  },
  {
    id: "conversations.read",
    methods: ["PUT"],
    segments: [literal("conversations"), param("id"), literal("read")],
  },
  { id: "conversations.item", methods: ["GET", "DELETE"], segments: [literal("conversations"), param("id")] },

  // ADR 0070 §2, §3: the two answers to "who may reach me?". Both are
  // enforced by the server on every message path, so both are first-class
  // resources rather than a field on a profile.
  { id: "blocks", methods: ["GET", "POST"], segments: [literal("blocks")] },
  { id: "blocks.item", methods: ["DELETE"], segments: [literal("blocks"), param("userId")] },
  { id: "message-preferences", methods: ["GET", "PUT"], segments: [literal("message-preferences")] },
  // ADR 0070 §7: switching the account off. The status change and the end of
  // every session are one operation on the server.
  { id: "me.deactivation", methods: ["POST"], segments: [literal("me"), literal("deactivation")] },
  { id: "me.newsletter.studio", methods: ["GET"], segments: [literal("me"), literal("newsletter"), literal("studio")] },
  { id: "me.newsletter.drafts", methods: ["POST"], segments: [literal("me"), literal("newsletter"), literal("drafts")] },
  { id: "me.newsletter.campaigns", methods: ["POST"], segments: [literal("me"), literal("newsletter"), literal("campaigns")] },
  { id: "me.newsletter.dispatch", methods: ["POST"], segments: [literal("me"), literal("newsletter"), literal("dispatch")] },
  { id: "me.newsletter.calendar", methods: ["POST"], segments: [literal("me"), literal("newsletter"), literal("calendar")] },
  { id: "me.newsletter.calendar.item", methods: ["DELETE"], segments: [literal("me"), literal("newsletter"), literal("calendar"), param("eventId")] },
  { id: "newsletter.subscribe", methods: ["POST"], segments: [literal("newsletter"), literal("subscribe")] },
  { id: "newsletter.confirm", methods: ["POST"], segments: [literal("newsletter"), literal("confirm")] },
  { id: "newsletter.unsubscribe", methods: ["POST"], segments: [literal("newsletter"), literal("unsubscribe")] },
  { id: "newsletter.webhooks", methods: ["POST"], segments: [literal("newsletter"), literal("webhooks"), param("provider", ["resend", "sendgrid", "brevo", "smtp"])] },
  { id: "me.submissions.desk", methods: ["GET"], segments: [literal("me"), literal("submissions"), literal("desk")] },
  { id: "me.submissions.serializations", methods: ["POST"], segments: [literal("me"), literal("submissions"), literal("serializations")] },
  { id: "me.submissions.serializations.item", methods: ["DELETE"], segments: [literal("me"), literal("submissions"), literal("serializations"), param("id")] },
  { id: "me.submissions.create", methods: ["POST"], segments: [literal("me"), literal("submissions")] },
  { id: "me.submissions.item", methods: ["GET"], segments: [literal("me"), literal("submissions"), param("id")] },
  { id: "me.submissions.assign", methods: ["POST"], segments: [literal("me"), literal("submissions"), param("id"), literal("assign")] },
  { id: "me.submissions.ballots", methods: ["POST"], segments: [literal("me"), literal("submissions"), param("id"), literal("ballots")] },
  { id: "me.submissions.decision", methods: ["POST"], segments: [literal("me"), literal("submissions"), param("id"), literal("decision")] },
  { id: "me.submissions.revisions", methods: ["POST"], segments: [literal("me"), literal("submissions"), param("id"), literal("revisions")] },
  { id: "me.submissions.withdraw", methods: ["POST"], segments: [literal("me"), literal("submissions"), param("id"), literal("withdraw")] },
  // Round 12: Platform Governance Closed-Loop (ADR 0026 P3/P9/T06, self-service & transparency)
  { id: "me.moderation-decisions", methods: ["GET"], segments: [literal("me"), literal("moderation-decisions")] },
  { id: "me.reports", methods: ["GET"], segments: [literal("me"), literal("reports")] },
  { id: "governance.transparency", methods: ["GET"], segments: [literal("governance"), literal("transparency")] },
  { id: "admin.governance.overview", methods: ["GET"], segments: [literal("admin"), literal("governance"), literal("overview")] },
  { id: "admin.governance.holds", methods: ["GET"], segments: [literal("admin"), literal("governance"), literal("holds")] },
  { id: "admin.governance.holds.reassess", methods: ["POST"], segments: [literal("admin"), literal("governance"), literal("holds"), param("holdId"), literal("reassess")] },
  { id: "admin.governance.escalations", methods: ["GET"], segments: [literal("admin"), literal("governance"), literal("escalations")] },
  { id: "admin.governance.escalations.sweep", methods: ["POST"], segments: [literal("admin"), literal("governance"), literal("escalations"), literal("sweep")] },
  { id: "admin.governance.escalations.status", methods: ["POST"], segments: [literal("admin"), literal("governance"), literal("escalations"), param("escalationId"), literal("status")] },
  { id: "admin.governance.audit", methods: ["GET"], segments: [literal("admin"), literal("governance"), literal("audit")] },
  { id: "admin.governance.policy", methods: ["POST"], segments: [literal("admin"), literal("governance"), literal("policy")] },
  { id: "admin.governance.transparency.snapshots", methods: ["POST"], segments: [literal("admin"), literal("governance"), literal("transparency"), literal("snapshots")] },
  // Round 14: Creator Writing Trust, Server-Side Revisions & Originality Rights
  { id: "me.articles.revisions", methods: ["GET", "POST"], segments: [literal("me"), literal("articles"), param("id"), literal("revisions")] },
  { id: "me.articles.revisions.item", methods: ["GET"], segments: [literal("me"), literal("articles"), param("id"), literal("revisions"), param("revisionId")] },
  { id: "me.articles.rights", methods: ["GET", "PUT"], segments: [literal("me"), literal("articles"), param("id"), literal("rights")] },
  { id: "me.articles.attestations", methods: ["POST"], segments: [literal("me"), literal("articles"), param("id"), literal("attestations")] },
  { id: "articles.rights", methods: ["GET"], segments: [literal("articles"), param("slug"), literal("rights")] },
]);

/**
 * Refuse to start when a mutating route has no rate-limit policy (ADR 0011).
 *
 * This runs at module load because the table above is the only thing that knows a
 * route exists: a route added, renamed or deleted without its policy must fail
 * here — and in the test that calls the same check — rather than go quietly
 * unthrottled in production. Shipping exactly that used to be possible, because the
 * limiter kept its own hand-written list of paths.
 */
assertWriteRateLimitsCoverRoutes(REST_ROUTES);

/**
 * The same check for the public directory reads (issue #438).
 *
 * A directory read is public, so nothing else stands between a caller and a
 * full scan of the site's profiles, works or taxonomies. The route table marks
 * the four of them; this refuses to start when a marked route has no budget or
 * when a budget points at a route that is no longer a directory read.
 */
assertReadRateLimitsCoverRoutes(REST_ROUTES);

export type RouteResolution =
  | { readonly kind: "matched"; readonly id: string; readonly params: Readonly<Record<string, string>> }
  /**
   * A real route with the wrong method, or the catch-all refusal for a write to
   * an unknown path. `id` is present only in the first case: a `405` that names
   * the endpoint it refused is diagnosable, and a catch-all has nothing to name.
   */
  | { readonly kind: "method_not_allowed"; readonly allow: string; readonly id?: string }
  | { readonly kind: "unmatched" };

/**
 * Match once per request.
 *
 * `/api/v1` and `/api/v1/` are not routes: they fall through as `unmatched` so the
 * transport keeps answering them the way it always has.
 */
export function resolveRestRoute(pathname: string, method: string): RouteResolution {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length < 2 || segments[0] !== "api" || segments[1] !== "v1") return { kind: "unmatched" };
  const rest = segments.slice(2);
  if (rest.length === 0) return { kind: "unmatched" };

  for (const route of REST_ROUTES) {
    if (route.segments.length !== rest.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < route.segments.length; index += 1) {
      const pattern = route.segments[index]!;
      const value = rest[index]!;
      if (pattern.kind === "literal") {
        if (pattern.value !== value) { matched = false; break; }
        continue;
      }
      if (pattern.values && !pattern.values.includes(value)) { matched = false; break; }
      params[pattern.name] = value;
    }
    if (!matched) continue;
    if (!route.methods.includes(method as HttpMethod)) {
      return { kind: "method_not_allowed", allow: route.methods.join(", "), id: route.id };
    }
    return { kind: "matched", id: route.id, params };
  }

  // An unknown path only answers 405 for non-GET methods, matching the previous
  // catch-all: reads fall through to the GET dispatch (and its 404), writes are
  // rejected before any handler runs.
  if (method !== "GET") return { kind: "method_not_allowed", allow: "GET" };
  return { kind: "unmatched" };
}
