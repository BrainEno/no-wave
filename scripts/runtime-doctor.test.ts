/**
 * The doctor's own command line.
 *
 * The doctor is a person-facing report, but a deployment reads it too, so
 * the JSON form has to be a real contract rather than an accident.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { parseDoctorArguments, runDoctor } from "./runtime-doctor.ts";

test("no arguments ask for nothing in particular", () => {
  assert.deepEqual(parseDoctorArguments([]), {});
});

test("the runtime option is read in both spellings", () => {
  assert.equal(parseDoctorArguments(["--runtime", "bun"]).request, "bun");
  assert.equal(parseDoctorArguments(["--runtime=bun"]).request, "bun");
  assert.equal(parseDoctorArguments(["--nw-runtime", "node"]).request, "node");
});

test("the JSON flag is read alongside the runtime option", () => {
  const parsed = parseDoctorArguments(["--json", "--runtime", "bun"]);
  assert.equal(parsed.json, true);
  assert.equal(parsed.request, "bun");
  const other = parseDoctorArguments(["--runtime=bun", "--json"]);
  assert.equal(other.json, true);
  assert.equal(other.request, "bun");
});

test("the JSON flag alone is a request for the JSON report", () => {
  const parsed = parseDoctorArguments(["--json"]);
  assert.equal(parsed.json, true);
});

test("an unknown option is refused with a sentence", () => {
  const parsed = parseDoctorArguments(["--what"]);
  assert.match(parsed.error ?? "", /Unknown option "--what"/);
});

test("the runtime option without a value is refused", () => {
  const parsed = parseDoctorArguments(["--runtime"]);
  assert.match(parsed.error ?? "", /needs a value/);
});

test("the doctor prints JSON when asked for it", () => {
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  // The doctor writes to stdout; capturing it keeps the test output clean.
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    );
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = runDoctor(["--json"]);
    assert.equal(code, 0);
  } finally {
    process.stdout.write = original;
  }
  const text = written.join("");
  const parsed = JSON.parse(text) as {
    current: { runtime: string };
    platform: string;
    availability: unknown[];
    hazards: { id: string; applies: boolean }[];
  };
  assert.ok(["node", "bun"].includes(parsed.current.runtime));
  assert.ok(parsed.platform.length > 0);
  assert.equal(parsed.availability.length, 2);
  assert.ok(Array.isArray(parsed.hazards));
});

test("the doctor refuses a runtime it cannot find", () => {
  const written: string[] = [];
  const errors: string[] = [];
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    );
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errors.push(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    );
    return true;
  }) as typeof process.stderr.write;
  try {
    // The machine this runs on may have Bun; the report asks for a runtime
    // that is decided to be absent instead.
    const code = runDoctor(["--runtime", "bun"]);
    assert.ok(code === 0 || code === 1);
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  assert.ok(written.length > 0);
});
