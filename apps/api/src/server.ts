import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRestHandler } from "./transport/rest/handler.ts";
import { createProtocolGuard, sendProtocolError } from "./transport/rest/protocol.ts";
import { collectionReadTimeout } from "./transport/rest/collection-read-budget.ts";
import { configureJsonCollectionOutput, jsonCollectionOutputSettings } from "./transport/rest/json-collection-budget.ts";
import { createApplicationServices } from "./application/services.ts";
import { assertPersistenceAdapter, type PersistenceAdapterContract } from "./application/persistence-ports.ts";
import { createPersistenceRuntime, describePersistenceRuntime } from "./infrastructure/persistence-runtime.ts";
import { createNewsletterStudioRuntime, type NewsletterStudioRuntime } from "./infrastructure/newsletter-studio-runtime.ts";
import { describeRuntimeIdentity, runtimeIdentityLogEvent } from "./infrastructure/runtime-identity.ts";
import { sqliteRuntimeLogEvent } from "./infrastructure/runtime-sqlite.ts";
import { createHttpObservability, writeStructuredLog } from "./infrastructure/http-observability.ts";
import { createSocialObservability, type SocialObservability } from "./infrastructure/social-observability.ts";
import type { NewsletterStudioService } from "./application/newsletter-studio-service.ts";
import { flushOutput } from "./infrastructure/process-output.ts";
import { redactDiagnostic, secretValues } from "./infrastructure/log-redaction.ts";
import { createMediaAssetService } from "./application/media-assets.ts";
import type { ApplicationServices } from "./application/services.ts";
import { createMediaObjectStorage } from "./infrastructure/media-storage.ts";
import { accessIssuerConfiguration } from "./security/authentication.ts";
import { createApiReadiness } from "./infrastructure/api-readiness.ts";
import { HttpCollectionAdmission, httpCollectionAdmissionSettings } from "./infrastructure/http-collection-admission.ts";
import { createHttpLifecycle } from "./infrastructure/http-lifecycle.ts";
import { apiHttpSettings, readinessSettings, shutdownSettings } from "./infrastructure/service-settings.ts";
import { isMainModule } from "./infrastructure/entrypoint.ts";
import { notionJobSettings, notionWorkerSettings } from "./infrastructure/notion-job-settings.ts";
import { createNotionJobService, type NotionJobImageCopier } from "./application/notion-job-service.ts";
import { createNotionImportWorker, type NotionImportWorker } from "./application/notion-import-worker.ts";
import { buildNotionBacklogObservabilitySnapshot, buildUnavailableNotionObservabilitySnapshot, formatNotionImportPrometheusMetrics } from "./application/notion-import-metrics.ts";
import { fetchNotionImage } from "./infrastructure/notion-image-fetch.ts";
import { guardProcessFailures } from "./infrastructure/process-failures.ts";
import { createStartupDeadline } from "./infrastructure/startup-deadline.ts";

const apiRuntimes = new WeakMap<Server, { lifecycle: ReturnType<typeof createHttpLifecycle>; readiness: ReturnType<typeof createApiReadiness>; collections: HttpCollectionAdmission; closeImportRequests(): void; drainImportRequests(): Promise<void>; notionWorker: NotionImportWorker | null }>();

/** REST is the only business HTTP transport exposed by this API. */
export function createApiServer({
  env = process.env,
  store = null,
  applicationServices = null,
  logger = writeStructuredLog,
  observability: suppliedObservability = null,
  socialObservability: suppliedSocialObservability = null,
  mediaAssets = null,
  newsletterStudio = null,
  notionWorker: suppliedNotionWorker = null,
  copyNotionImage,
}: {
  env?: NodeJS.ProcessEnv;
  store?: PersistenceAdapterContract | null;
  applicationServices?: ApplicationServices | null;
  logger?: typeof writeStructuredLog;
  observability?: ReturnType<typeof createHttpObservability> | null;
  socialObservability?: SocialObservability | null;
  mediaAssets?: ReturnType<typeof createMediaAssetService> | null;
  newsletterStudio?: NewsletterStudioService | null;
  notionWorker?: NotionImportWorker | null;
  copyNotionImage?: NotionJobImageCopier;
} = {}) {
  const observability = suppliedObservability ?? createHttpObservability({ logger });
  const socialObservability = suppliedSocialObservability ?? createSocialObservability();
  // Audit F-22: the cleanup sweeps and the deletion notices are background work,
  // so their failures have no status code to appear in. They go to the same
  // counter and log line as account mail — one call, so the two cannot disagree —
  // and the log carries the error *class* only: a driver message can contain a
  // connection string.
  const onBackgroundFailure = observability.observeBackgroundFailure;
  // The environment reaches the service facade too: the retention window for
  // deleted works is read there, and a test (or an embedded host) that supplies
  // its own `env` must see its own value, not the process's.
  const services = applicationServices ?? (store
    ? createApplicationServices({
        persistence: store,
        onPersistenceOperation: observability.observePersistenceOperation,
        onBackgroundFailure,
        env,
      })
    : null);
  // Mail delivery is invisible in the HTTP status code by design (a recovery
  // request answers 202 whether or not the mail went out), so the counter is the
  // only thing an alert can rule on.
  // Per-request observations, so the transport can name the route that matched.
  // A WeakMap keyed by the request: nothing to clean up, and a finished request
  // cannot keep an observation alive.
  const observations = new WeakMap<IncomingMessage, ReturnType<typeof observability.beginRequest>>();
  const collections = new HttpCollectionAdmission(httpCollectionAdmissionSettings(env));
  const workerSettings = notionWorkerSettings(env);
  const jobSettings = notionJobSettings(env);
  const resolvedCopyNotionImage: NotionJobImageCopier = copyNotionImage ?? (async (url, previousSrc, ownerId) => {
    if (!mediaAssets) return { ok: false, reason: "media storage is not configured" };
    const fetched = await fetchNotionImage(url);
    if (!fetched.ok) return fetched;
    try {
      const reuseId = /^\/api\/media\/([0-9a-f-]{36})$/i.exec(previousSrc ?? "")?.[1];
      const asset = await mediaAssets.upload({ ownerId, bytes: fetched.bytes, contentType: fetched.contentType,
        ...(reuseId ? { reuseId } : {}) });
      return { ok: true, src: asset.src };
    } catch { return { ok: false, reason: "image could not be validated or stored" }; }
  });
  let notionWorker: NotionImportWorker | null = suppliedNotionWorker;
  if (!notionWorker && services && jobSettings && workerSettings.enabled) {
    const workerJobs = createNotionJobService({ store: services, deps: services, env });
    if (workerJobs) {
      notionWorker = createNotionImportWorker({
        jobs: workerJobs,
        store: services,
        deps: services,
        settings: workerSettings,
        copyImage: resolvedCopyNotionImage,
        logger: entry => logger(entry),
        onBackgroundFailure,
      });
    }
  }
  let fallbackNotionMetricsFailures = 0;
  async function renderNotionMetrics(): Promise<string> {
    if (notionWorker) return notionWorker.renderMetrics();
    if (!services || !jobSettings) return "";
    try {
      const backlog = await services.notionImportJobBacklog();
      return formatNotionImportPrometheusMetrics(
        buildNotionBacklogObservabilitySnapshot(backlog, Date.now(), undefined, undefined, fallbackNotionMetricsFailures),
      );
    } catch {
      fallbackNotionMetricsFailures += 1;
      return formatNotionImportPrometheusMetrics(
        buildUnavailableNotionObservabilitySnapshot({ telemetryCollectionFailures: fallbackNotionMetricsFailures }),
      );
    }
  }
  const handleRest = createRestHandler({
    collectionAdmission: collections,
    services,
    env,
    mediaAssets,
    onMailDelivery: observability.observeMailDelivery,
    onBackgroundFailure,
    onRouteMatched: (request, routeId) => observations.get(request)?.assignRoute(routeId),
    onNotionJobEnqueued: () => notionWorker?.notify(),
    socialObservability,
    newsletterStudio,
  });

  const readiness = createApiReadiness({ services, env });
  const http = apiHttpSettings(env);
  const collectionOutput = jsonCollectionOutputSettings(env);
  // The transport contract: an answer for a request whose body nobody read
  // closes the connection, and a request the parser rejected is answered with
  // the API's own protocol error rather than with the runtime's. See
  // `transport/rest/protocol.ts`.
  const protocol = createProtocolGuard();
  const handleRequest = async (request: IncomingMessage, response: ServerResponse) => {
    const startedAt = process.hrtime.bigint();
    const observation = observability.beginRequest(request, response);
    configureJsonCollectionOutput(response, collectionOutput);
    observations.set(request, observation);
    let errorName: string | undefined;
    const finish = (statusCode = response.statusCode) => observation.finish({
      statusCode,
      durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
      ...(errorName ? { errorName } : {}),
    });
    response.once("finish", () => finish());
    response.once("close", () => {
      if (!response.writableFinished) finish(499);
    });
    if (!lifecycle.admit(request, response)) return;
    try {
      // The asterisk-form target asks for the server's capabilities, and this
      // API has none to advertise: it answers the same canonical protocol
      // error the transport writes for a request the parser rejects. It has
      // to be answered here rather than left to the router, because the two
      // runtimes disagree about the target itself — Node's parser accepts it
      // and hands it over, Bun's parser rejects it — and the answer must not
      // depend on which runtime is deployed.
      if (request.url === "*") {
        sendProtocolError(response);
        return;
      }
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      const probeMethod = request.method === "GET" || request.method === "HEAD";
      if (probeMethod && pathname === "/health") {
        response.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify({ status: "ok", service: "api" }));
        return;
      }
      if (probeMethod && pathname === "/metrics") {
        if (env.API_METRICS_ENABLED !== "true") {
          response.writeHead(404, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end(JSON.stringify({
            error: { code: "NOT_FOUND", message: "The requested route was not found." },
          }));
          return;
        }
        response.writeHead(200, {
          "content-type": "text/plain; version=0.0.4; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(observability.renderMetrics() + collections.renderMetrics() + await readiness.renderMetrics() + await renderNotionMetrics() + socialObservability.renderMetrics());
        return;
      }
      if (probeMethod && pathname === "/ready") {
        const status = await readiness.read();
        const ready = status.status === "ready";
        response.writeHead(ready ? 200 : 503, {
          "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
          ...(ready ? {} : { "retry-after": "1" }),
        });
        response.end(JSON.stringify(status));
        return;
      }
      if (await handleRest(request, response)) return;

      // Unknown non-versioned paths are not routed to another transport.
      response.writeHead(404, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify({
        error: { code: "NOT_FOUND", message: "The requested route was not found." },
      }));
    } catch (error) {
      errorName = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)
        ? error.name
        : "Error";
      if (!response.headersSent) {
        response.writeHead(500, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify({
          error: { code: "INTERNAL_SERVER_ERROR", message: "The request could not be completed." },
        }));
      } else {
        response.destroy();
      }
    }
  };
  // The request listener cannot return the handler's promise to anyone: a throw
  // outside its try (admission, observation setup) or while writing the 500
  // would be an unhandled rejection, which ends the whole process. The last
  // resort is local instead: log it and drop only this connection.
  const server = createServer({ ...http, connectionsCheckingInterval: Math.min(1000, http.headersTimeout, http.requestTimeout) }, (request, response) => {
    protocol.begin(request, response);
    handleRequest(request, response).catch((error: unknown) => {
      logger({
        level: "error",
        event: "api_request_handler_failed",
        errorName: error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : "Error",
      });
      response.destroy();
    });
  });
  // The transport owns the answer for a request the parser rejected. Without
  // this handler the runtime owns it, and the two runtimes own it differently:
  // Node writes a bodyless `400` and drops the connection, Bun writes nothing
  // and lets the application's answer through. The same malformed request
  // would then get two different contracts depending on the runtime — and,
  // under Bun, a second answer on a connection that already had one.
  server.on("clientError", (error, socket) => {
    protocol.clientError(error, socket as unknown as import("node:net").Socket);
  });
  const lifecycle = createHttpLifecycle(server, { env, log: logger });
  apiRuntimes.set(server, { lifecycle, readiness, collections, closeImportRequests: handleRest.close, drainImportRequests: handleRest.drain, notionWorker });
  server.once("listening", () => { notionWorker?.start(); });
  server.once("close", () => { readiness.close(); handleRest.close(); void notionWorker?.stop(); });
  return server;
}

export function shutdownApiServer(server: Server, {
  closePersistence = () => {}, closeMedia = () => {}, signal = "requested",
}: { closePersistence?: () => unknown; closeMedia?: () => unknown; signal?: string } = {}) {
  const runtime = apiRuntimes.get(server);
  if (!runtime) throw new TypeError("The server must be created by createApiServer.");
  runtime.readiness.close();
  runtime.collections.stop();
  runtime.closeImportRequests();
  return runtime.lifecycle.stop([
    { name: "readiness", close: runtime.readiness.close },
    { name: "notion-worker", close: () => runtime.notionWorker?.stop() },
    { name: "persistence", close: closePersistence },
    { name: "media", close: closeMedia },
  ], signal, async () => { await Promise.all([runtime.collections.drain(), runtime.drainImportRequests(), runtime.notionWorker?.stop()]); });
}

export async function runApiProcess(env: NodeJS.ProcessEnv = process.env): Promise<Server> {
  accessIssuerConfiguration(env);
  notionJobSettings(env);
  notionWorkerSettings(env);
  apiHttpSettings(env);
  jsonCollectionOutputSettings(env);
  collectionReadTimeout(env);
  httpCollectionAdmissionSettings(env);
  readinessSettings(env);
  const shutdown = shutdownSettings(env);
  type Runtime = Awaited<ReturnType<typeof createPersistenceRuntime>>;
  let runtime: Runtime | null = null;
  let newsletterRuntime: NewsletterStudioRuntime | null = null;
  let acquisition: Promise<Runtime> | null = null;
  let acquisitionFailed = false;
  let mediaStorage: ReturnType<typeof createMediaObjectStorage> = null;
  let server: Server | null = null;
  let stopPromise: ReturnType<ReturnType<typeof createHttpLifecycle>["stop"]> | null = null;
  let termination: Promise<never> | null = null;
  let fatalFailure = false;
  let cancelStartupDeadline = () => {};

  function stop(signal: string) {
    if (stopPromise) return stopPromise;
    cancelStartupDeadline();
    if (server) {
      stopPromise = shutdownApiServer(server, { closePersistence: async () => { try { await newsletterRuntime?.close(); } finally { await runtime?.close(); } }, closeMedia: () => mediaStorage?.close(), signal });
    } else {
      // A signal can arrive before the provider returns its teardown function.
      // Allow acquisition only the drain share, then reserve time for closing
      // an acquired pool. Never log a successful close for an unknown resource.
      const startup = createHttpLifecycle(null, { env, log: writeStructuredLog });
      stopPromise = startup.stop([
        ...(!acquisitionFailed ? [{ name: "persistence" as const, close: () => {
          if (!runtime) throw new Error("Persistence was not acquired before the shutdown deadline.");
          return runtime.close();
        } }] : []),
        ...(mediaStorage ? [{ name: "media" as const, close: () => mediaStorage?.close() }] : []),
      ], signal, () => acquisition?.then(() => {}));
    }
    return stopPromise;
  }
  function terminate(signal: string, failed = false): void {
    fatalFailure ||= failed;
    // The shutdown report has to leave the process before the process ends:
    // `process.exit()` ends the process immediately, and whatever the runtime
    // still had buffered goes with it. The wait is bounded by the API's own
    // cleanup budget, so it can never outlive the supervisor that is waiting
    // for this process.
    if (!termination) termination = stop(signal).then(async report => {
      await flushOutput(shutdown.cleanupMs);
      process.exit(fatalFailure ? 1 : report.exitCode);
    });
  }
  const onInt = () => terminate("SIGINT"), onTerm = () => terminate("SIGTERM");
  // Install before the first asynchronous provider step, not after listen().
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  const failures = guardProcessFailures({ prefix: "api", deadlineMs: shutdown.deadlineMs, log: writeStructuredLog,
    shutdown: source => { terminate(source, true); return termination; } });
  const detachSignals = () => {
    process.off("SIGINT", onInt); process.off("SIGTERM", onTerm); failures.dispose();
  };
  try {
    cancelStartupDeadline = createStartupDeadline({ env, prefix: "api", log: writeStructuredLog,
      onTimeout: () => terminate("startup-timeout", true) });
    acquisition = createPersistenceRuntime({ env }).then(value => { runtime = value; return value; }, error => {
      acquisitionFailed = true;
      throw error;
    });
    const acquired = await acquisition;
    if (termination) return await termination;
    assertPersistenceAdapter(acquired.adapter);
    const observability = createHttpObservability();
    mediaStorage = createMediaObjectStorage(env);
    const mediaAssets = mediaStorage ? createMediaAssetService({ store: acquired.adapter, storage: mediaStorage }) : null;
    const services = createApplicationServices({
      persistence: acquired.adapter, env,
      onPersistenceOperation: observability.observePersistenceOperation,
      onBackgroundFailure: observability.observeBackgroundFailure,
    });
    await services.health();
    if (termination) return await termination;
    const port = Number(env.PORT ?? 4000);
    const host = env.HOST ?? "0.0.0.0";
    newsletterRuntime = await createNewsletterStudioRuntime({ env, provider: acquired.provider });
    server = createApiServer({ env, applicationServices: services, observability, mediaAssets, newsletterStudio: newsletterRuntime?.service ?? null });
    const running = server;
    await new Promise<void>((resolve, reject) => {
      const error = (failure: Error) => { running.off("listening", listening); reject(failure); };
      const listening = () => { running.off("error", error); resolve(); };
      running.once("error", error);
      running.once("listening", listening);
      running.listen(port, host);
    });
    if (termination) return await termination;
    running.on("error", error => {
      writeStructuredLog({ level: "error", event: "api_listener_failed", errorName: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : "Error" });
      terminate("listener-error", true);
    });
    running.once("close", () => {
      if (stopPromise) return;
      writeStructuredLog({ level: "error", event: "api_listener_closed", activeRequests: apiRuntimes.get(running)?.lifecycle.activeRequests() ?? 0 });
      terminate("listener-closed", true);
    });
    const address = server.address();
    const actualPort = address && typeof address !== "string" ? address.port : port;
    cancelStartupDeadline();
    writeStructuredLog(runtimeIdentityLogEvent(describeRuntimeIdentity()));
    // What this runtime's SQLite driver offers, measured at startup. The
    // event name is the same under both runtimes; only its fields differ.
    if (acquired.sqliteCapabilities) {
      writeStructuredLog(sqliteRuntimeLogEvent(acquired.sqliteCapabilities));
    }
    writeStructuredLog({ ...describePersistenceRuntime({ provider: acquired.provider }), host, port: actualPort });
    return running;
  } catch (error) {
    if (termination) return await termination;
    await stop("startup-failure");
    detachSignals();
    throw error;
  }
}

export function reportApiStartupFailure(error: unknown): void {
  const errorName = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : "Error";
  const errorMessage = error instanceof Error ? redactDiagnostic(error.message, { secrets: secretValues() }) : null;
  writeStructuredLog({ level: "error", event: "api_startup_failed", errorName, ...(errorMessage ? { errorMessage } : {}) });
  process.exitCode = 1;
}

if (isMainModule(import.meta.url)) {
  runApiProcess().catch(error => { reportApiStartupFailure(error); process.exit(1); });
}
