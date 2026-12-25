/**
 * Observability telemetry collector & Prometheus formatter for literary issue
 * curation, EPUB packaging, and monograph export workflows.
 *
 * Strictly bounded label cardinality (fixed enum formats & outcomes only;
 * never embeds user IDs, titles, or slugs in metric labels).
 */

export type PublishingExportFormat = "epub" | "print_html" | "bibtex" | "colophon_md";
export type PublishingOperationOutcome = "ok" | "rejected" | "error";

export interface PublishingMetricsSnapshot {
  readonly exportsTotal: Record<
    `${PublishingExportFormat}:${PublishingOperationOutcome}`,
    number
  >;
  readonly totalExportedBytes: number;
  readonly totalDurationMs: number;
  readonly sampleCount: number;
  readonly maxDurationMs: number;
  readonly lastErrorCode: string | null;
}

const FORMATS: readonly PublishingExportFormat[] = [
  "epub",
  "print_html",
  "bibtex",
  "colophon_md",
];
const OUTCOMES: readonly PublishingOperationOutcome[] = [
  "ok",
  "rejected",
  "error",
];

export class PublishingObservabilityCollector {
  private readonly counts = new Map<string, number>();
  private totalExportedBytes = 0;
  private totalDurationMs = 0;
  private sampleCount = 0;
  private maxDurationMs = 0;
  private lastErrorCode: string | null = null;

  constructor() {
    for (const fmt of FORMATS) {
      for (const out of OUTCOMES) {
        this.counts.set(`${fmt}:${out}`, 0);
      }
    }
  }

  recordExport(params: {
    readonly format: PublishingExportFormat;
    readonly outcome: PublishingOperationOutcome;
    readonly durationMs: number;
    readonly byteLength?: number;
    readonly errorCode?: string;
  }): void {
    const key = `${params.format}:${params.outcome}`;
    if (!this.counts.has(key)) return;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);

    const safeDuration =
      Number.isFinite(params.durationMs) && params.durationMs >= 0
        ? params.durationMs
        : 0;
    this.totalDurationMs += safeDuration;
    this.sampleCount += 1;
    if (safeDuration > this.maxDurationMs) {
      this.maxDurationMs = safeDuration;
    }

    if (
      params.outcome === "ok" &&
      typeof params.byteLength === "number" &&
      Number.isFinite(params.byteLength) &&
      params.byteLength >= 0
    ) {
      this.totalExportedBytes += Math.floor(params.byteLength);
    }

    if (params.outcome === "error" && params.errorCode) {
      this.lastErrorCode = params.errorCode.replace(/[^A-Z0-9_]/g, "").slice(0, 48) || "UNKNOWN";
    }
  }

  snapshot(): PublishingMetricsSnapshot {
    const exportsTotal = {} as Record<
      `${PublishingExportFormat}:${PublishingOperationOutcome}`,
      number
    >;
    for (const fmt of FORMATS) {
      for (const out of OUTCOMES) {
        const k = `${fmt}:${out}` as const;
        exportsTotal[k] = this.counts.get(k) ?? 0;
      }
    }
    return {
      exportsTotal,
      totalExportedBytes: this.totalExportedBytes,
      totalDurationMs: Math.round(this.totalDurationMs),
      sampleCount: this.sampleCount,
      maxDurationMs: Math.round(this.maxDurationMs),
      lastErrorCode: this.lastErrorCode,
    };
  }

  formatPrometheus(): string {
    const snap = this.snapshot();
    const lines: string[] = [
      "# HELP nowave_publishing_exports_total Total literary issue export operations by format and outcome.",
      "# TYPE nowave_publishing_exports_total counter",
    ];
    for (const fmt of FORMATS) {
      for (const out of OUTCOMES) {
        const val = snap.exportsTotal[`${fmt}:${out}`];
        lines.push(
          `nowave_publishing_exports_total{format="${fmt}",outcome="${out}"} ${val}`,
        );
      }
    }
    lines.push(
      "# HELP nowave_publishing_export_bytes_total Cumulative bytes produced by successful issue exports.",
      "# TYPE nowave_publishing_export_bytes_total counter",
      `nowave_publishing_export_bytes_total ${snap.totalExportedBytes}`,
      "# HELP nowave_publishing_export_duration_ms_max Maximum observed export duration in milliseconds.",
      "# TYPE nowave_publishing_export_duration_ms_max gauge",
      `nowave_publishing_export_duration_ms_max ${snap.maxDurationMs}`,
    );
    return `${lines.join("\n")}\n`;
  }
}
