/**
 * The Web container's liveness probe.
 *
 * This is the script the Web image's health check runs. It lives in a file
 * rather than inline in the Dockerfile for the same two reasons the API's
 * probe does (see `apps/api/healthcheck.mjs`):
 *
 *   1. **The image can run under either runtime.** The health check runs the
 *      same binary that serves the Web tier, so a container that serves under
 *      Bun is probed under Bun.
 *   2. **The probe is testable without Docker.** The repository's guard reads
 *      this file and runs it under every runtime the machine has, so the
 *      behaviour that matters — fail closed, bounded, quiet — is proven by the
 *      same file the image runs.
 *
 * The rules it keeps:
 *
 *   - only the server's own liveness path is probed (`/healthz`), never a
 *     route that depends on the API: the Web tier must not be reported
 *     unhealthy because another service is down;
 *   - an unusable port fails closed, and no environment value is printed;
 *   - a redirect is not a liveness answer, so redirects are not followed;
 *   - a stalled endpoint is bounded by the timeout, never by the container's
 *     own start period.
 */

const configured = process.env.PORT || "3100";
const port = Number(configured);
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);

fetch(`http://127.0.0.1:${port}/healthz`, {
  signal: AbortSignal.timeout(2000),
  redirect: "manual",
})
  .then((response) => process.exit(response.ok ? 0 : 1))
  .catch(() => process.exit(1));
