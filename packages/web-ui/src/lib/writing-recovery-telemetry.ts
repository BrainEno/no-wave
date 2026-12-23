/**
 * Privacy-safe client telemetry & diagnostics ring-buffer for writing recovery (#418).
 *
 * Records structured operational events (save latency, quota pressure,
 * corrupt-entry skips, explicit restores, exports, and sign-out clears) while
 * guaranteeing that NO draft title, body prose, excerpt, or user identifier
 * ever enters diagnostic logs or exported support summaries.
 */

export type RecoveryTelemetryEventKind =
  | "recovery_enabled"
  | "recovery_disabled"
  | "snapshot_written"
  | "snapshot_write_failed"
  | "quota_pressure"
  | "corrupt_entry_quarantined"
  | "restore_previewed"
  | "restore_applied"
  | "export_downloaded"
  | "clear_all_completed";

export type RecoveryTelemetryRecord = Readonly<{
  seq: number;
  kind: RecoveryTelemetryEventKind;
  timestampMs: number;
  durationMs: number | null;
  byteSize: number | null;
  errorCode: string | null;
}>;

export type RecoveryDiagnosticsSummary = Readonly<{
  totalEvents: number;
  retainedEvents: number;
  writesSucceeded: number;
  writesFailed: number;
  quotaPressureCount: number;
  corruptEntriesQuarantined: number;
  restoresApplied: number;
  exportsDownloaded: number;
  maxWriteDurationMs: number;
  lastEventAtMs: number | null;
}>;

const SAFE_ERROR_CODE_RE = /^[A-Z0-9_:-]{1,48}$/;

export function sanitizeTelemetryErrorCode(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const normalized = raw.trim().toUpperCase().replace(/[^A-Z0-9_:-]/g, "_").slice(0, 48);
  return SAFE_ERROR_CODE_RE.test(normalized) ? normalized : "UNKNOWN_ERROR";
}

export class WritingRecoveryTelemetryBuffer {
  private readonly capacity: number;
  private readonly records: RecoveryTelemetryRecord[] = [];
  private nextSeq = 1;
  private totalRecorded = 0;

  constructor(capacity = 64) {
    this.capacity = Math.max(8, Math.min(512, Math.floor(capacity)));
  }

  record(params: {
    kind: RecoveryTelemetryEventKind;
    timestampMs?: number;
    durationMs?: number | null;
    byteSize?: number | null;
    errorCode?: string | null;
  }): RecoveryTelemetryRecord {
    const durationMs =
      typeof params.durationMs === "number" &&
      Number.isFinite(params.durationMs) &&
      params.durationMs >= 0
        ? Math.round(params.durationMs)
        : null;

    const byteSize =
      typeof params.byteSize === "number" &&
      Number.isFinite(params.byteSize) &&
      params.byteSize >= 0
        ? Math.floor(params.byteSize)
        : null;

    const entry: RecoveryTelemetryRecord = Object.freeze({
      seq: this.nextSeq++,
      kind: params.kind,
      timestampMs: params.timestampMs ?? Date.now(),
      durationMs,
      byteSize,
      errorCode: sanitizeTelemetryErrorCode(params.errorCode),
    });

    this.totalRecorded += 1;
    this.records.push(entry);
    if (this.records.length > this.capacity) {
      this.records.shift();
    }

    return entry;
  }

  getRecords(): readonly RecoveryTelemetryRecord[] {
    return Object.freeze([...this.records]);
  }

  summarize(): RecoveryDiagnosticsSummary {
    let writesSucceeded = 0;
    let writesFailed = 0;
    let quotaPressureCount = 0;
    let corruptEntriesQuarantined = 0;
    let restoresApplied = 0;
    let exportsDownloaded = 0;
    let maxWriteDurationMs = 0;

    for (const r of this.records) {
      if (r.kind === "snapshot_written") {
        writesSucceeded += 1;
        if (r.durationMs !== null && r.durationMs > maxWriteDurationMs) {
          maxWriteDurationMs = r.durationMs;
        }
      } else if (r.kind === "snapshot_write_failed") {
        writesFailed += 1;
      } else if (r.kind === "quota_pressure") {
        quotaPressureCount += 1;
      } else if (r.kind === "corrupt_entry_quarantined") {
        corruptEntriesQuarantined += 1;
      } else if (r.kind === "restore_applied") {
        restoresApplied += 1;
      } else if (r.kind === "export_downloaded") {
        exportsDownloaded += 1;
      }
    }

    const last = this.records[this.records.length - 1];
    return Object.freeze({
      totalEvents: this.totalRecorded,
      retainedEvents: this.records.length,
      writesSucceeded,
      writesFailed,
      quotaPressureCount,
      corruptEntriesQuarantined,
      restoresApplied,
      exportsDownloaded,
      maxWriteDurationMs,
      lastEventAtMs: last ? last.timestampMs : null,
    });
  }

  clear(): void {
    this.records.length = 0;
  }
}
