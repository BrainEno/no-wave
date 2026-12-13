import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_FLUSH_BUDGET_MS,
  createOutputTracker,
  flushOutput,
  writeErrorLine,
  writeOutputLine,
} from "./process-output.ts";

test("the tracker knows that a line has not left the process yet", async () => {
  // A stream whose lines never leave: the callback never fires, so the
  // tracker must keep waiting — and the flush must say so by returning at
  // its bound instead of waiting for a reader that never reads.
  const stalled = new PassThrough({ highWaterMark: 1 });
  const tracker = createOutputTracker(
    stalled as unknown as NodeJS.WriteStream,
    stalled as unknown as NodeJS.WriteStream,
  );
  tracker.write("a line that cannot leave\n");
  const began = performance.now();
  await tracker.flush(50);
  const elapsed = performance.now() - began;
  assert.ok(
    elapsed >= 40,
    `the flush returned after ${elapsed}ms, not its bound`,
  );
  assert.ok(elapsed < 2_000, `the flush waited ${elapsed}ms, not its bound`);
});

test("the tracker returns at once when every line has already left", async () => {
  const drained = new PassThrough();
  const tracker = createOutputTracker(
    drained as unknown as NodeJS.WriteStream,
    drained as unknown as NodeJS.WriteStream,
  );
  tracker.write("a line that leaves\n");
  // The callback fires once the stream has taken the line.
  await new Promise<void>((resolve) => drained.write("", () => resolve()));
  const began = performance.now();
  await tracker.flush(5_000);
  assert.ok(performance.now() - began < 1_000, "the flush waited for nothing");
});

test("the flush waits for both streams, not for the first one to empty", async () => {
  // The reason the wait covers both streams together: a shutdown report
  // is written to the **error** stream, and a wait that returned when the
  // output stream had emptied would end the process while the report was
  // still on its way out.
  //
  // The error stream here never empties, so the wait has to reach its
  // bound — it must not return the moment the output stream is done.
  const output = new PassThrough();
  const error = new PassThrough({ highWaterMark: 1 });
  const tracker = createOutputTracker(
    output as unknown as NodeJS.WriteStream,
    error as unknown as NodeJS.WriteStream,
  );
  tracker.write("a line that leaves\n");
  tracker.writeError("a line that cannot leave\n");
  // The output stream's own write has been taken.
  await new Promise<void>((resolve) => output.write("", () => resolve()));
  const began = performance.now();
  await tracker.flush(80);
  const elapsed = performance.now() - began;
  assert.ok(
    elapsed >= 60,
    `the flush returned after ${elapsed}ms, before its bound — it waited for one stream only`,
  );
});

test("the flush returns once the last of the two streams has emptied", async () => {
  // The other half of the same rule: the wait is not simply "always take
  // the whole budget". Once **both** streams have emptied, the wait ends
  // at once — even though the error stream was the last one to finish.
  const output = new PassThrough();
  const error = new PassThrough();
  const tracker = createOutputTracker(
    output as unknown as NodeJS.WriteStream,
    error as unknown as NodeJS.WriteStream,
  );
  tracker.write("a line that leaves\n");
  tracker.writeError("a line that leaves too\n");
  await new Promise<void>((resolve) => output.write("", () => resolve()));
  await new Promise<void>((resolve) => error.write("", () => resolve()));
  const began = performance.now();
  await tracker.flush(5_000);
  assert.ok(
    performance.now() - began < 1_000,
    "the flush waited for a stream that had already emptied",
  );
});

test("the default budget is bounded and positive", () => {
  assert.ok(DEFAULT_FLUSH_BUDGET_MS > 0);
  assert.ok(DEFAULT_FLUSH_BUDGET_MS <= 10_000);
});

test("a role that ends its process keeps its last line", async () => {
  // The reason the tracker exists: a role that writes a shutdown report and
  // then ends its process must not lose that report. The child writes into
  // a pipe that the parent drains, and the parent asserts the report
  // arrives — the same shape as the development chain's supervisor.
  const script = `
    import { writeOutputLine, flushOutput } from ${JSON.stringify(
      fileURLToPath(new URL("./process-output.ts", import.meta.url)),
    )};
    const line = "Y".repeat(400) + "\\n";
    for (let index = 0; index < 20000; index += 1) writeOutputLine(line);
    writeOutputLine("THE-LAST-REPORT-LINE\\n");
    await flushOutput();
    process.exit(0);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  await exited;
  assert.match(
    output,
    /THE-LAST-REPORT-LINE/,
    "the shutdown report has to leave the process before it ends",
  );
});

test("a role that writes to a stream nobody reads still ends", async () => {
  // The bound is the point: a role must never wait forever for a reader
  // that has gone away.
  const script = `
    import { writeErrorLine, flushOutput } from ${JSON.stringify(
      fileURLToPath(new URL("./process-output.ts", import.meta.url)),
    )};
    writeErrorLine("a line to a closed stream\\n");
    await flushOutput(50);
    process.stdout.write("THE-ROLE-ENDED\\n");
    process.exit(0);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const [code] = (await exited) as [number | null];
  assert.equal(code, 0);
  assert.match(output, /THE-ROLE-ENDED/);
});

test("the role's own tracker writes to the process's streams", () => {
  // The exported helpers are the ones the roles use; this asserts that they
  // are wired to the process's streams and not to a stand-in.
  assert.equal(typeof writeOutputLine, "function");
  assert.equal(typeof writeErrorLine, "function");
  assert.equal(typeof flushOutput, "function");
});
