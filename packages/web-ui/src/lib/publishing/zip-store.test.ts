import assert from "node:assert/strict";
import test from "node:test";
import {
  buildZipStoreArchive,
  computeCrc32,
  encodeDosDateTime,
  formatCrc32Hex,
  normalizeZipEntryPath,
  parseZipStoreArchive,
  summarizeZipArchive,
} from "./zip-store.ts";

test("computeCrc32 matches standard IEEE 802.3 test vector 123456789", () => {
  const bytes = new TextEncoder().encode("123456789");
  assert.equal(formatCrc32Hex(computeCrc32(bytes)), "cbf43926");
  assert.equal(formatCrc32Hex(computeCrc32(new Uint8Array(0))), "00000000");
});

test("normalizeZipEntryPath rejects traversal, backslashes, control bytes, and leading slashes", () => {
  assert.equal(normalizeZipEntryPath("OEBPS/content.opf"), "OEBPS/content.opf");
  assert.throws(() => normalizeZipEntryPath(""), /non-empty/);
  assert.throws(() => normalizeZipEntryPath("/etc/passwd"), /relative/);
  assert.throws(() => normalizeZipEntryPath("a\\b.txt"), /forward slashes/);
  assert.throws(() => normalizeZipEntryPath("a/../b.txt"), /Invalid ZIP/);
  assert.throws(() => normalizeZipEntryPath("a/./b.txt"), /Invalid ZIP/);
  assert.throws(() => normalizeZipEntryPath("bad\x00name.txt"), /control/);
});

test("buildZipStoreArchive and parseZipStoreArchive round-trip UTF-8 filenames and binary payloads deterministically", () => {
  const fixedDate = new Date("2026-06-15T12:30:20.000Z");
  const binary = new Uint8Array([0, 1, 2, 255, 128, 64, 32]);
  const archiveA = buildZipStoreArchive(
    [
      { path: "mimetype", data: "application/epub+zip" },
      { path: "OEBPS/第一章.xhtml", data: "<p>无浪潮文学</p>" },
      { path: "OEBPS/raw.bin", data: binary },
    ],
    fixedDate,
  );
  const archiveB = buildZipStoreArchive(
    [
      { path: "mimetype", data: "application/epub+zip" },
      { path: "OEBPS/第一章.xhtml", data: "<p>无浪潮文学</p>" },
      { path: "OEBPS/raw.bin", data: binary },
    ],
    fixedDate,
  );

  assert.deepEqual(archiveA, archiveB);

  const parsed = parseZipStoreArchive(archiveA);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]!.path, "mimetype");
  assert.equal(parsed[0]!.localHeaderOffset, 0);
  assert.equal(parsed[0]!.extraFieldLength, 0);
  assert.equal(parsed[0]!.compressionMethod, 0);
  assert.equal(
    new TextDecoder().decode(parsed[0]!.data),
    "application/epub+zip",
  );
  assert.equal(parsed[1]!.path, "OEBPS/第一章.xhtml");
  assert.equal(new TextDecoder().decode(parsed[1]!.data), "<p>无浪潮文学</p>");
  assert.deepEqual(parsed[2]!.data, binary);

  const summary = summarizeZipArchive(archiveA);
  assert.equal(summary.entryCount, 3);
  assert.equal(summary.archiveByteLength, archiveA.byteLength);
  assert.equal(summary.entries[0]!.path, "mimetype");
});

test("buildZipStoreArchive rejects duplicate paths and empty entry lists", () => {
  assert.throws(() => buildZipStoreArchive([]), /at least one entry/);
  assert.throws(
    () =>
      buildZipStoreArchive([
        { path: "a.txt", data: "one" },
        { path: "a.txt", data: "two" },
      ]),
    /Duplicate ZIP entry/,
  );
});

test("parseZipStoreArchive detects corrupted payload bytes via CRC-32 check", () => {
  const archive = buildZipStoreArchive([{ path: "hello.txt", data: "hello world" }]);
  // Flip one byte inside the stored payload ("hello world" starts at offset 30 + 9 = 39)
  const corrupted = archive.slice();
  corrupted[40] = corrupted[40]! ^ 0xff;
  assert.throws(() => parseZipStoreArchive(corrupted), /CRC-32 mismatch/);
});

test("encodeDosDateTime clamps out-of-range years and handles invalid dates safely", () => {
  const early = encodeDosDateTime(new Date("1970-01-01T00:00:00Z"));
  const late = encodeDosDateTime(new Date("2200-12-31T23:59:58Z"));
  const invalid = encodeDosDateTime(new Date("not-a-date"));
  assert.equal(early.dosDate >>> 9, 0);
  assert.equal(late.dosDate >>> 9, 2107 - 1980);
  assert.equal(invalid.dosDate >>> 9, 2026 - 1980);
});
