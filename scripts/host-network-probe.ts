/**
 * Probe whether a host can reach an SMTP relay.
 *
 * The deployment question this answers is narrow and factual: *can the process
 * that will run the outbox drain open a TCP connection to an SMTP relay and
 * hold a conversation on it?* A zero-cost host may forbid that, and a relay
 * that is reachable in a browser is not necessarily reachable from a
 * container, a CI runner, or a scheduled job.
 *
 * The probe is deliberately a **conversation**, not a port scan. It connects,
 * reads the server's greeting, sends `EHLO`, reads the capability response,
 * and sends `QUIT`. That is exactly the sequence a real submission performs
 * up to the point where credentials are offered, so a host that passes this
 * probe can speak SMTP to that relay. It never sends `MAIL FROM`, `RCPT TO`,
 * `DATA`, or any credential, so it delivers no mail and cannot be mistaken
 * for a delivery.
 *
 * It is a probe, not a client: there is no retry, no TLS negotiation, and no
 * authentication. Those belong to `apps/api/src/infrastructure/smtp-client.ts`,
 * which is the code that actually sends mail.
 *
 * Every target is reported as a structured line so a CI run leaves a record
 * that can be compared against a later run. The exit code answers one
 * question — did *every* target complete the conversation? — and a target
 * that fails is reported, not hidden.
 */

import { connect } from "node:net";
import { isMainModule } from "../apps/api/src/infrastructure/entrypoint.ts";

export type ProbeTarget = { host: string; port: number; label: string };

export type ProbeResult = {
  label: string;
  host: string;
  port: number;
  outcome:
    | "smtp_conversation_completed"
    | "connection_failed"
    | "greeting_failed"
    | "ehlo_failed"
    | "quit_failed"
    | "timeout";
  greeting?: string;
  capabilities?: string[];
  errorName?: string;
  durationMs: number;
};

/** The greeting a relay sends when it is ready to speak SMTP. */
const GREETING = /^220[ -]/;
/** The last line of an `EHLO` answer. `250` may be preceded by feature lines. */
const EHLO_OK = /^(250|251)[ -]/;

function readLine(
  socket: import("node:net").Socket,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(
        Object.assign(new Error("SMTP read timed out."), {
          name: "TimeoutError",
        }),
      );
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      const index = buffer.indexOf("\r\n");
      if (index === -1) {
        // A reply that never ends in CRLF is not a reply this probe can use.
        if (buffer.length > 8192) {
          cleanup();
          reject(
            Object.assign(new Error("SMTP reply exceeded the line limit."), {
              name: "RangeError",
            }),
          );
        }
        return;
      }
      const line = buffer.slice(0, index);
      cleanup();
      resolve(line);
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onClose = (): void => {
      cleanup();
      reject(
        Object.assign(new Error("SMTP connection closed before the reply."), {
          name: "Error",
        }),
      );
    };
    function cleanup(): void {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    }
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

/**
 * Speak enough SMTP to prove the relay is reachable and willing.
 *
 * The conversation is: greeting, `EHLO`, capability reply, `QUIT`. Nothing
 * that could send mail is included.
 */
export async function probeSmtp(
  target: ProbeTarget,
  timeoutMs = 10_000,
): Promise<ProbeResult> {
  const startedAt = Date.now();
  const base = { label: target.label, host: target.host, port: target.port };
  return await new Promise<ProbeResult>((resolve) => {
    const socket = connect({ host: target.host, port: target.port });
    let settled = false;
    const finish = (
      result: Omit<ProbeResult, "durationMs" | "label" | "host" | "port">,
    ): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ...base, ...result, durationMs: Date.now() - startedAt });
    };
    const timer = setTimeout(() => {
      finish({ outcome: "timeout", errorName: "TimeoutError" });
    }, timeoutMs);
    timer.unref?.();

    socket.on("error", (error: Error) => {
      clearTimeout(timer);
      const name = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)
        ? error.name
        : "Error";
      finish({ outcome: "connection_failed", errorName: name });
    });

    void (async () => {
      try {
        const greeting = await readLine(socket, timeoutMs);
        if (!GREETING.test(greeting)) {
          clearTimeout(timer);
          finish({ outcome: "greeting_failed", greeting });
          return;
        }
        socket.write("EHLO probe.invalid\r\n");
        const ehlo = await readLine(socket, timeoutMs);
        if (!EHLO_OK.test(ehlo)) {
          clearTimeout(timer);
          finish({ outcome: "ehlo_failed", greeting, capabilities: [ehlo] });
          return;
        }
        socket.write("QUIT\r\n");
        clearTimeout(timer);
        finish({
          outcome: "smtp_conversation_completed",
          greeting,
          capabilities: [ehlo],
        });
      } catch (error: unknown) {
        clearTimeout(timer);
        const name =
          error instanceof Error &&
          /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)
            ? error.name
            : "Error";
        const outcome = name === "TimeoutError" ? "timeout" : "greeting_failed";
        finish({ outcome, errorName: name });
      }
    })();
  });
}

/** Report the outcome of one probe as a single structured line. */
export function renderProbeResult(result: ProbeResult): string {
  return JSON.stringify(result);
}

/**
 * The default targets: the relays the deployment documentation names.
 *
 * A probe is only evidence about the hosts it actually contacted, so the
 * target list is explicit and printed with the results.
 */
export function defaultTargets(): ProbeTarget[] {
  return [
    { label: "brevo", host: "smtp-relay.brevo.com", port: 587 },
    { label: "gmail", host: "smtp.gmail.com", port: 587 },
  ];
}

async function main(): Promise<void> {
  const timeoutMs = Number(process.env.PROBE_TIMEOUT_MS ?? 10_000);
  const targets = defaultTargets();
  const results: ProbeResult[] = [];
  for (const target of targets) {
    const result = await probeSmtp(target, timeoutMs);
    results.push(result);
    process.stdout.write(`${renderProbeResult(result)}\n`);
  }
  const complete = results.every(
    (result) => result.outcome === "smtp_conversation_completed",
  );
  process.exitCode = complete ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  await main();
}
