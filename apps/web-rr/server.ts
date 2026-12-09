import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { safeLogPath, writeLogLine } from "@no-wave/web-http/log";
import { runtimeIdentityFields } from "@no-wave/web-http/runtime";
import { closeConnectionAfterUnreadBody } from "@no-wave/web-http/connection";
import { createWebProtocolGuard, sendWebProtocolError } from "@no-wave/web-http/protocol";
import { createRequestListener } from "@react-router/node";
import { compressResponse } from "./compression.ts";
import { createWebClientAddressBridge } from "@no-wave/web-http/client-address";
import { browserSecurityHeaders } from "./document-security.ts";
import { createWebRefreshRuntime } from "./refresh/runtime.ts";
import { createRefreshMetricsHandler } from "./refresh/metrics-handler.ts";
import { createWebUpstreamRuntime } from "./upstream/runtime.ts";
import { createUpstreamMetricsHandler } from "./upstream/metrics-handler.ts";
import { createWebIntake } from "./upstream/intake.ts";

/**
 * Production server for the prototype: Node.js `http` only — no Vercel service
 * bindings, no platform adapter, no Express.
 *
 * ADR 0012 requires the Web app to start on "standard Node.js server/container".
 * This file is the executable form of that requirement: it serves the Vite client
 * build as static files and hands everything else to React Router's own request
 * listener. Any host that can run `node server.ts` can run this app.
 */
/**
 * The signals this process answers, and the window in which it may not.
 *
 * A host that wants a container replaced sends SIGTERM at any moment —
 * including the second while the process is still starting. Until the
 * handlers below are installed, the runtime's default disposition applies:
 * the process is killed by the signal, the container reports a signal death
 * (143) instead of a clean stop, and everything the process had already
 * built is left to the kernel.
 *
 * So the handlers are installed **first**, before the setup that takes
 * time. A signal that arrives before the server exists is recorded rather
 * than lost, and acted on as soon as there is something to stop.
 */
let stopRequested: string | null = null;
let stopHandler: ((signal: string) => void) | null = null;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopHandler) {
      stopHandler(signal);
      return;
    }
    stopRequested = signal;
  });
}

// Repository-root `.env.local`, same contract as the Next.js app: shell values win.
const rootEnvFile = fileURLToPath(new URL("../../.env.local", import.meta.url));
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);
const clientAddressBridge = createWebClientAddressBridge(process.env);
const refreshMetrics = createRefreshMetricsHandler(process.env);
const intake = createWebIntake(process.env);
const upstreamRuntime = createWebUpstreamRuntime(process.env);
const upstreamMetrics = createUpstreamMetricsHandler(process.env);
const refreshRuntime = await createWebRefreshRuntime(process.env, sample => writeLogLine("web_refresh_coordination", sample));

const buildDir = resolve(process.env.RR_BUILD_DIR ?? "build/client");
const serverBuildDir = resolve(process.env.RR_SERVER_BUILD_DIR ?? "build/server/index.js");
const port = Number(process.env.PORT ?? 3100);
const host = process.env.HOST ?? "0.0.0.0";

/**
 * The transport's guard for this server.
 *
 * It is created before the server exists, because a parser error can arrive
 * on a connection the server accepted before the guard was ready — and an
 * event with no listener is the runtime's answer, which is the thing this
 * whole arrangement exists to take away.
 */
const protocol = createWebProtocolGuard();

const MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  // Source maps are build artifacts, not a public asset type. Do not add
  // ".map" here: a production build that emits them must not expose them.
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};

/**
 * Serve a build asset. Returns `false` when the URL is not a file this server
 * owns, so the request falls through to the framework handler.
 */
async function serveStatic(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") return false;

  // A scanner or a broken link can send an invalid percent escape. Decoding it
  // outside the try used to reject this promise and turn a malformed request
  // into a 500 from the framework catch-all. It is a bad request, not a server
  // fault, and the framework handler must not see it afterwards.
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  } catch {
    response.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    response.end("Bad Request");
    return true;
  }
  if (pathname.includes("\0")) {
    response.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    response.end("Bad Request");
    return true;
  }
  if (pathname.endsWith("/")) return false;
  const extension = extname(pathname);
  if (!MIME[extension]) return false;

  // Contain the lookup inside the build directory: `..` segments must not escape.
  const candidate = resolve(join(buildDir, normalize(pathname)));
  if (!candidate.startsWith(buildDir + sep)) return false;

  try {
    const stats = await stat(candidate);
    if (!stats.isFile()) return false;
    const immutable = pathname.startsWith("/assets/");
    response.writeHead(200, {
      "content-type": MIME[extension] ?? "application/octet-stream",
      "content-length": stats.size,
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
    });
    if (method === "HEAD") {
      response.end();
      return true;
    }
  } catch {
    return false;
  }

  // A raw `.pipe()` left read errors and client aborts unhandled: an EIO could
  // surface as an uncaught exception and the file descriptor was not cleaned up
  // when the browser went away. pipeline destroys both sides on either event.
  try {
    await pipeline(createReadStream(candidate), response);
  } catch (error: unknown) {
    const errorName = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)
      ? error.name
      : "Error";
    writeLogLine("static_stream_failed", { errorName });
    if (!response.destroyed) response.destroy();
  }
  return true;
}

const build = (await import(serverBuildDir)) as unknown as Parameters<typeof createRequestListener>[0]["build"];
// This executable serves the compiled distribution, not Vite development.
// Keep Router's terminal error sanitization even if a host mislabels NODE_ENV.
const handleRequest = createRequestListener({ build, mode: "production" });

/**
 * How long an accepted request may still run after a stop signal.
 *
 * A host that wants a process gone sends SIGTERM and later SIGKILL, and the
 * grace window has to be shorter than that gap — otherwise the platform decides
 * when the last response is cut, which is exactly what "graceful" is meant to
 * avoid. Render's documented gap is 10 s; see
 * docs/operations/host-qualification.md.
 */
const SHUTDOWN_GRACE_MS = 8_000;

/** Requests that have been accepted and have not finished yet. */
let inFlight = 0;
let shuttingDown = false;

/**
 * A cheap liveness target for a host health check: no rendering, no upstream
 * call, and never a page a crawler should keep.
 */
function serveHealthCheck(response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
  });
  response.end(JSON.stringify({ status: "ok" }));
}

const server = createServer(intake.httpOptions, (request: IncomingMessage, response: ServerResponse) => {
  // The transport owns the protocol errors. Without this the *runtime* owns
  // them, and the two runtimes own them differently: the same bytes got a
  // bodyless `400` under Bun and the application's answer under Node. The
  // API took this over in ADR 0063; the Web tier is one tier up and had the
  // same gap.
  //
  // The guard is installed **first**, and that order is load-bearing. Both
  // it and the connection discipline below replace `response.writeHead`, and
  // each replacement calls the one it replaced. The connection discipline
  // must be *inside* the guard's replacement — the guard decides whether the
  // headers go out at all, and the discipline only adjusts a header set that
  // is going out. With the order reversed, the discipline's replacement would
  // call the runtime's own `writeHead` directly and the guard's decision
  // would be skipped.
  protocol.begin(request, response);
  // A refused write answers while the request body is still unread. The bytes
  // of that body are still in the socket, so the connection cannot be reused:
  // the next request on it would start in the middle of the last one. The
  // connection is closed, and the response says so — the same discipline the
  // API follows (ADR 0058), and the reason a Bun client sees a 403 rather
  // than a reset.
  closeConnectionAfterUnreadBody(request, response);
  const method = request.method ?? "GET";
  const target = request.url ?? "/";
  // The asterisk-form target asks for the server's capabilities, and this
  // Web tier has none to advertise: it answers the same canonical protocol
  // error the transport writes for a request the parser rejects. It has to
  // be answered here rather than left to the framework, because the two
  // runtimes disagree about the target itself — Node's parser accepts it and
  // hands it over, Bun's parser rejects it — and the answer must not depend
  // on which runtime is deployed.
  //
  // It is answered **before** the browser security headers are set, because
  // the answer has to be the same answer under both runtimes: under Bun the
  // transport writes it straight to the socket, where the application's
  // headers never appear. Setting them here would make the Node answer
  // carry four headers the Bun answer does not, and a client that compared
  // the two would find them different.
  if (target === "*") {
    sendWebProtocolError(response);
    return;
  }
  // Establish the fail-closed baseline before health, shutdown, malformed URL,
  // static-file or framework handling. HTML replaces only the resource CSP with
  // its sealed script hashes; media/feed resource policies remain intact.
  for (const [name, value] of Object.entries(browserSecurityHeaders(clientAddressBridge.isSecure(request)))) response.setHeader(name, value);
  response.setHeader("cache-control", "no-store");
  if (shuttingDown) {
    // Refuse new work outright: a draining process that keeps accepting is a
    // process whose shutdown never ends.
    response.writeHead(503, {
      "content-type": "text/plain; charset=utf-8",
      "retry-after": "1",
      connection: "close",
    });
    response.end("Shutting down");
    return;
  }
  if (refreshMetrics(request, response, () => refreshRuntime.metrics())) return;
  if (upstreamMetrics(request, response, () => upstreamRuntime.metrics() + intake.metrics())) return;
  if (target === "/healthz" || target.startsWith("/healthz?")) {
    // Deliberately not logged: a host probes this every few seconds, and health
    // checks would otherwise be the loudest and least interesting line in the
    // drain — enough of them to bury the requests that actually matter.
    serveHealthCheck(response);
    return;
  }

  if (target === "/readyz" || target.startsWith("/readyz?")) {
    const readiness = refreshRuntime.readiness();
    response.writeHead(readiness.ready ? 200 : 503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" });
    response.end(JSON.stringify(readiness));
    return;
  }

  if (intake.handle(request, response)) return;

  const startedAt = Date.now();
  inFlight += 1;
  let logged = false;
  const logCompletion = (): void => {
    if (logged) return;
    logged = true;
    // Only ever the path: query strings carry password-reset and verification
    // tokens, and a host's log retention is not where those belong.
    writeLogLine("http_request_completed", {
      method,
      path: safeLogPath(target),
      status: response.statusCode,
      durationMs: Date.now() - startedAt,
    });
  };
  response.on("close", () => {
    inFlight -= 1;
    logCompletion();
  });

  clientAddressBridge.run(request, () => refreshRuntime.run(() => upstreamRuntime.run(() => compressResponse(request, response, () => {
    serveStatic(request, response)
      .then((served) => {
        if (!served) handleRequest(request, response);
      })
      .catch(() => {
        if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        response.end("Internal Server Error");
      });
  }))));
});

// The parser rejected a request. The runtime would otherwise answer this
// event, and the two runtimes answer it differently — so the transport
// answers it instead, and the answer is the same under both. The socket is
// the raw socket: a request the parser rejected has no response object.
server.on("clientError", (error, socket) => {
  protocol.clientError(error, socket as unknown as import("node:net").Socket);
});

server.listen(port, host, () => {
  writeLogLine("web_refresh_coordination_configured", { mode: refreshRuntime.mode });
  // The runtime is stated by name. `node: process.version` used to be the
  // only runtime-ish field, and under Bun it carries Bun's *emulated* Node
  // version — a log line naming the wrong runtime.
  //
  // The port is the one the server is **actually** listening on, not the one
  // that was configured. They differ when the configured port is `0`, which
  // asks the kernel to choose — and a log line that said `port: 0` would
  // name a port nobody can connect to. A host that reads the log to learn
  // where the server is would read a lie.
  const address = server.address();
  const boundPort = address && typeof address !== "string" ? address.port : port;
  writeLogLine("server_listening", {
    host,
    port: boundPort,
    pid: process.pid,
    ...runtimeIdentityFields(),
    buildDir,
  });
  writeLogLine("client_address_forwarding_configured", { enabled: clientAddressBridge.enabled, trustedProxyHops: clientAddressBridge.trustedProxyHops });
});

function stop(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  intake.stop();
  const startedAt = Date.now();
  writeLogLine("server_shutdown_started", { signal, inFlight });

  // Stop accepting, then drop idle keep-alive sockets: waiting out their
  // timeouts is the usual reason a "graceful" shutdown looks like a hang.
  server.close();
  server.closeIdleConnections();

  let finishing = false;
  const finish = (forced: boolean): void => {
    if (finishing) return;
    finishing = true;
    server.closeAllConnections();
    let settled = false;
    const complete = (coordinationDrained: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(cleanupDeadline);
      writeLogLine("server_shutdown_complete", { signal, inFlight, durationMs: Date.now() - startedAt,
        forced, coordinationDrained });
      process.exitCode = coordinationDrained ? 0 : 1;
      if (forced || !coordinationDrained) process.exit(process.exitCode);
      setTimeout(() => process.exit(0), 500).unref();
    };
    // Closing the coordination pool shares the original absolute HTTP budget.
    const remaining = Math.max(1, SHUTDOWN_GRACE_MS - (Date.now() - startedAt));
    const cleanupDeadline = setTimeout(() => complete(false), remaining);
    void Promise.all([refreshRuntime.close(), upstreamRuntime.close(remaining)]).then(
      results => complete(results.every(Boolean)), () => complete(false));
  };

  if (inFlight === 0) {
    finish(false);
    return;
  }

  const deadline = setTimeout(() => finish(true), SHUTDOWN_GRACE_MS);
  deadline.unref();
  const drain = setInterval(() => {
    server.closeIdleConnections();
    if (inFlight > 0) return;
    clearInterval(drain);
    clearTimeout(deadline);
    finish(false);
  }, 25);
  drain.unref();
}

// SIGTERM is what a host sends before it stops or replaces the process; SIGINT
// is the developer at the keyboard. Both mean the same thing here.
//
// The handlers themselves were installed at the top of this file, before the
// setup that takes time; what happens here is that the server now exists and
// can be stopped. A signal that arrived during startup is replayed here, so
// a process that was asked to stop while it was starting still stops
// cleanly instead of being killed by the default disposition.
stopHandler = stop;
if (stopRequested !== null) {
  const signal = stopRequested;
  stopRequested = null;
  stop(signal);
}
