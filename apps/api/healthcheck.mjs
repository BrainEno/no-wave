/**
 * The container readiness probe.
 *
 * This is the script the API image's health check runs. It lives in a file
 * rather than inline in the Dockerfile for two reasons:
 *
 *   1. **The image can run under either runtime.** The health check runs the
 *      same binary that serves the API, so a container that serves under Bun
 *      is probed under Bun. The Dockerfile's health check is
 *      `exec "${RUNTIME:-node}" apps/api/healthcheck.mjs`.
 *   2. **The probe is testable without Docker.** The repository's guard reads
 *      this file and runs it under every runtime the machine has, so the
 *      behaviour that matters — fail closed, bounded, quiet — is proven by the
 *      same file the image runs.
 *
 * The rules it keeps:
 *
 *   - only the role's own readiness port is probed, so a worker's health does
 *     not depend on the API's listener;
 *   - an unknown role fails: a typo must not pass silently;
 *   - an unusable port fails closed, and no environment value is printed;
 *   - a redirect is not a readiness answer, so redirects are not followed;
 *   - a stalled endpoint is bounded by the timeout, never by the container's
 *     own start period.
 */

const role = process.env.SERVICE_ROLE || "api";
if (role !== "api" && role !== "notification-worker") process.exit(1);

const configured =
  role === "notification-worker"
    ? process.env.OUTBOX_HEALTH_PORT || "4001"
    : process.env.PORT || "4000";
const port = Number(configured);
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);

fetch(`http://127.0.0.1:${port}/ready`, {
  signal: AbortSignal.timeout(2000),
  redirect: "manual",
})
  .then((response) => process.exit(response.ok ? 0 : 1))
  .catch(() => process.exit(1));
