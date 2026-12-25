/**
 * Standards-compliant, zero-dependency ZIP (STORE / method 0) archive packer
 * and structural reader for EPUB 3.3 OCF packages and portable literary bundles.
 *
 * Design invariants:
 * - Supports UTF-8 filenames via General Purpose Bit Flag bit 11 (0x0800).
 * - Computes exact IEEE 802.3 CRC-32 checksums over every payload.
 * - Preserves deterministic entry ordering (required by EPUB OCF 3.3 §3.3 so
 *   `mimetype` is byte-0 uncompressed with zero extra fields).
 * - Enforces bounded entry counts, path traversal rejection, and duplicate path
 *   rejection so malformed caller inputs fail closed.
 */

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const VERSION_MADE_BY_UNIX_20 = 0x0314;
const VERSION_NEEDED_20 = 20;
const MAX_ZIP_ENTRIES = 2048;
const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024; // 64 MiB

export interface ZipEntryInput {
  /** Normalized POSIX path inside the archive (e.g. `OEBPS/content.opf`). */
  readonly path: string;
  /** Raw bytes or UTF-8 string content. */
  readonly data: Uint8Array | string;
  /** Optional modification timestamp; defaults to a deterministic epoch. */
  readonly modifiedAt?: Date;
}

export interface ParsedZipEntry {
  readonly path: string;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly compressionMethod: number;
  readonly flags: number;
  readonly localHeaderOffset: number;
  readonly extraFieldLength: number;
  readonly data: Uint8Array;
}

export interface ZipArchiveSummary {
  readonly entryCount: number;
  readonly totalUncompressedBytes: number;
  readonly archiveByteLength: number;
  readonly entries: readonly {
    readonly path: string;
    readonly byteLength: number;
    readonly crc32Hex: string;
  }[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

/** Precomputed IEEE 802.3 CRC-32 lookup table (polynomial 0xEDB88320). */
const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let bit = 0; bit < 8; bit += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Computes unsigned 32-bit IEEE 802.3 CRC-32 over a byte sequence. */
export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Formats an unsigned 32-bit CRC as lowercase 8-character hex. */
export function formatCrc32Hex(crc: number): string {
  return (crc >>> 0).toString(16).padStart(8, "0");
}

/**
 * Validates and normalizes an archive member path.
 * Rejects absolute paths, backslashes, NUL/control bytes, and `..` traversal.
 */
export function normalizeZipEntryPath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new Error("ZIP entry path must be a non-empty string.");
  }
  if (rawPath.length > 512) {
    throw new Error("ZIP entry path exceeds 512 characters.");
  }
  for (let i = 0; i < rawPath.length; i += 1) {
    const code = rawPath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new Error("ZIP entry path contains control characters.");
    }
  }
  if (rawPath.includes("\\")) {
    throw new Error("ZIP entry path must use forward slashes.");
  }
  if (rawPath.startsWith("/") || rawPath.endsWith("/")) {
    throw new Error("ZIP entry path must be a relative file path.");
  }
  const segments = rawPath.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`Invalid ZIP entry path segment in "${rawPath}".`);
    }
  }
  return segments.join("/");
}

/**
 * Encodes a JS Date into MS-DOS 16-bit time and date fields (UTC).
 * Clamps years to [1980, 2107] per PKWARE APPNOTE §4.4.6.
 */
export function encodeDosDateTime(date: Date): {
  readonly dosTime: number;
  readonly dosDate: number;
} {
  const valid = Number.isFinite(date.getTime());
  const year = valid
    ? Math.min(2107, Math.max(1980, date.getUTCFullYear()))
    : 2026;
  const month = valid ? date.getUTCMonth() + 1 : 1;
  const day = valid ? date.getUTCDate() : 1;
  const hours = valid ? date.getUTCHours() : 0;
  const minutes = valid ? date.getUTCMinutes() : 0;
  const seconds = valid ? Math.floor(date.getUTCSeconds() / 2) : 0;

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function toBytes(data: Uint8Array | string): Uint8Array {
  if (typeof data === "string") {
    return textEncoder.encode(data);
  }
  return data;
}

/**
 * Builds an uncompressed (STORE / method 0) ZIP archive from ordered entries.
 * Deterministic for identical inputs and timestamps.
 */
export function buildZipStoreArchive(
  entries: readonly ZipEntryInput[],
  defaultModifiedAt: Date = new Date("2026-01-01T00:00:00.000Z"),
): Uint8Array {
  if (entries.length === 0) {
    throw new Error("ZIP archive requires at least one entry.");
  }
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(
      `ZIP archive exceeds maximum entry limit (${MAX_ZIP_ENTRIES}).`,
    );
  }

  const seenPaths = new Set<string>();
  let totalPayloadBytes = 0;

  interface PreparedEntry {
    readonly path: string;
    readonly pathBytes: Uint8Array;
    readonly payload: Uint8Array;
    readonly crc32: number;
    readonly dosTime: number;
    readonly dosDate: number;
    readonly localHeaderOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let offset = 0;

  for (const entry of entries) {
    const normalizedPath = normalizeZipEntryPath(entry.path);
    if (seenPaths.has(normalizedPath)) {
      throw new Error(`Duplicate ZIP entry path: "${normalizedPath}".`);
    }
    seenPaths.add(normalizedPath);

    const pathBytes = textEncoder.encode(normalizedPath);
    const payload = toBytes(entry.data);
    totalPayloadBytes += payload.byteLength;
    if (totalPayloadBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(
        `ZIP archive payload exceeds ${MAX_ZIP_TOTAL_BYTES} bytes.`,
      );
    }

    const { dosTime, dosDate } = encodeDosDateTime(
      entry.modifiedAt ?? defaultModifiedAt,
    );
    const crc32 = computeCrc32(payload);

    prepared.push({
      path: normalizedPath,
      pathBytes,
      payload,
      crc32,
      dosTime,
      dosDate,
      localHeaderOffset: offset,
    });

    offset += 30 + pathBytes.byteLength + payload.byteLength;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const item of prepared) {
    centralDirSize += 46 + item.pathBytes.byteLength;
  }

  const totalArchiveBytes = centralDirOffset + centralDirSize + 22;
  const output = new Uint8Array(totalArchiveBytes);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);

  // 1. Local file headers + payloads
  let cursor = 0;
  for (const item of prepared) {
    view.setUint32(cursor, LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(cursor + 4, VERSION_NEEDED_20, true);
    view.setUint16(cursor + 6, UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true); // compression: STORE
    view.setUint16(cursor + 10, item.dosTime, true);
    view.setUint16(cursor + 12, item.dosDate, true);
    view.setUint32(cursor + 14, item.crc32, true);
    view.setUint32(cursor + 18, item.payload.byteLength, true);
    view.setUint32(cursor + 22, item.payload.byteLength, true);
    view.setUint16(cursor + 26, item.pathBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true); // extra field length = 0 (EPUB OCF safe)
    cursor += 30;

    output.set(item.pathBytes, cursor);
    cursor += item.pathBytes.byteLength;

    output.set(item.payload, cursor);
    cursor += item.payload.byteLength;
  }

  // 2. Central directory file headers
  for (const item of prepared) {
    view.setUint32(cursor, CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(cursor + 4, VERSION_MADE_BY_UNIX_20, true);
    view.setUint16(cursor + 6, VERSION_NEEDED_20, true);
    view.setUint16(cursor + 8, UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true); // compression: STORE
    view.setUint16(cursor + 12, item.dosTime, true);
    view.setUint16(cursor + 14, item.dosDate, true);
    view.setUint32(cursor + 16, item.crc32, true);
    view.setUint32(cursor + 20, item.payload.byteLength, true);
    view.setUint32(cursor + 24, item.payload.byteLength, true);
    view.setUint16(cursor + 28, item.pathBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true); // extra length
    view.setUint16(cursor + 32, 0, true); // file comment length
    view.setUint16(cursor + 34, 0, true); // disk number start
    view.setUint16(cursor + 36, 0, true); // internal file attrs
    view.setUint32(cursor + 38, 0o100644 << 16, true); // external attrs (-rw-r--r--)
    view.setUint32(cursor + 42, item.localHeaderOffset, true);
    cursor += 46;

    output.set(item.pathBytes, cursor);
    cursor += item.pathBytes.byteLength;
  }

  // 3. End of central directory record (EOCD)
  view.setUint32(cursor, END_OF_CENTRAL_DIR_SIG, true);
  view.setUint16(cursor + 4, 0, true); // disk number
  view.setUint16(cursor + 6, 0, true); // central dir start disk
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralDirSize, true);
  view.setUint32(cursor + 16, centralDirOffset, true);
  view.setUint16(cursor + 20, 0, true); // archive comment length

  return output;
}

/**
 * Parses and verifies a STORE ZIP archive by reading its EOCD, Central Directory,
 * Local File Headers, and verifying every entry's CRC-32 checksum.
 */
export function parseZipStoreArchive(bytes: Uint8Array): ParsedZipEntry[] {
  if (bytes.byteLength < 22) {
    throw new Error("Archive is too small to be a valid ZIP file.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD signature scanning backward up to max comment length (65535 + 22)
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === END_OF_CENTRAL_DIR_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Missing ZIP End of Central Directory record.");
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error("ZIP archive entry count exceeds safety limit.");
  }
  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new Error("ZIP Central Directory bounds exceed archive size.");
  }

  const parsed: ParsedZipEntry[] = [];
  let cursor = centralDirOffset;

  for (let idx = 0; idx < entryCount; idx += 1) {
    if (cursor + 46 > centralDirOffset + centralDirSize) {
      throw new Error("Truncated ZIP Central Directory entry.");
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error("Invalid ZIP Central Directory signature.");
    }

    const flags = view.getUint16(cursor + 8, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (compressionMethod !== 0) {
      throw new Error(
        `Unsupported ZIP compression method ${compressionMethod}; expected STORE (0).`,
      );
    }
    if (compressedSize !== uncompressedSize) {
      throw new Error("STORE ZIP entry has mismatched compressed/uncompressed sizes.");
    }

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > centralDirOffset + centralDirSize) {
      throw new Error("ZIP entry filename exceeds Central Directory bounds.");
    }
    const path = normalizeZipEntryPath(
      textDecoder.decode(bytes.subarray(nameStart, nameEnd)),
    );

    cursor = nameEnd + extraLen + commentLen;

    // Validate corresponding local file header
    if (localHeaderOffset + 30 > centralDirOffset) {
      throw new Error(`Invalid local header offset for "${path}".`);
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error(`Invalid local file header signature for "${path}".`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + uncompressedSize;
    if (dataEnd > centralDirOffset) {
      throw new Error(`ZIP entry payload out of bounds for "${path}".`);
    }

    const data = bytes.slice(dataStart, dataEnd);
    const actualCrc = computeCrc32(data);
    if (actualCrc !== crc32) {
      throw new Error(
        `CRC-32 mismatch for "${path}": expected ${formatCrc32Hex(crc32)}, got ${formatCrc32Hex(actualCrc)}.`,
      );
    }

    parsed.push({
      path,
      crc32,
      compressedSize,
      uncompressedSize,
      compressionMethod,
      flags,
      localHeaderOffset,
      extraFieldLength: localExtraLen,
      data,
    });
  }

  return parsed;
}

/** Builds a lightweight manifest summary for UI inspection or logging. */
export function summarizeZipArchive(
  bytes: Uint8Array,
): ZipArchiveSummary {
  const entries = parseZipStoreArchive(bytes);
  let totalUncompressedBytes = 0;
  const rows = entries.map((entry) => {
    totalUncompressedBytes += entry.uncompressedSize;
    return {
      path: entry.path,
      byteLength: entry.uncompressedSize,
      crc32Hex: formatCrc32Hex(entry.crc32),
    };
  });
  return {
    entryCount: entries.length,
    totalUncompressedBytes,
    archiveByteLength: bytes.byteLength,
    entries: rows,
  };
}
