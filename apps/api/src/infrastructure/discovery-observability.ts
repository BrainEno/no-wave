/**
 * Bounded-Cardinality Observability Collector for Literary Search & Discovery.
 *
 * Exports Prometheus-compatible text metrics tracking:
 * - Search queries by outcome (ok, zero_results, rejected) and locale
 * - Search query latency histogram buckets (ms)
 * - Recommendation impression & click counts by primary reason kind
 * - Reading trail export counts by format (markdown, opml, jsonld)
 */

export type SearchOutcome = 'ok' | 'zero_results' | 'rejected';
export type SearchLocaleBucket = 'zh' | 'en' | 'bilingual' | 'unknown';
export type TrailExportFormat = 'markdown' | 'opml' | 'jsonld';

const LATENCY_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000] as const;

export interface DiscoveryMetricsSnapshot {
  queriesTotal: Record<`${SearchOutcome}:${SearchLocaleBucket}`, number>;
  zeroResultRate: number;
  latencyBucketCounts: Record<string, number>;
  latencySumMs: number;
  latencyCount: number;
  recommendationImpressions: number;
  recommendationClicks: number;
  trailExports: Record<TrailExportFormat, number>;
}

export class DiscoveryObservabilityCollector {
  private readonly queriesByKey = new Map<string, number>();
  private readonly latencyBuckets = new Map<number, number>();
  private latencySumMs = 0;
  private latencyCount = 0;
  private recommendationImpressions = 0;
  private recommendationClicks = 0;
  private readonly trailExports: Record<TrailExportFormat, number> = {
    markdown: 0,
    opml: 0,
    jsonld: 0,
  };

  constructor() {
    for (const b of LATENCY_BUCKETS_MS) {
      this.latencyBuckets.set(b, 0);
    }
  }

  recordSearch(outcome: SearchOutcome, locale: SearchLocaleBucket, durationMs: number): void {
    const key = `${outcome}:${locale}`;
    this.queriesByKey.set(key, (this.queriesByKey.get(key) ?? 0) + 1);
    const boundedMs = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    this.latencySumMs += boundedMs;
    this.latencyCount += 1;
    for (const bucket of LATENCY_BUCKETS_MS) {
      if (boundedMs <= bucket) {
        this.latencyBuckets.set(bucket, (this.latencyBuckets.get(bucket) ?? 0) + 1);
      }
    }
  }

  recordRecommendationImpression(count = 1): void {
    this.recommendationImpressions += Math.max(0, Math.trunc(count));
  }

  recordRecommendationClick(): void {
    this.recommendationClicks += 1;
  }

  recordTrailExport(format: TrailExportFormat): void {
    this.trailExports[format] += 1;
  }

  snapshot(): DiscoveryMetricsSnapshot {
    const queriesTotal = {} as Record<`${SearchOutcome}:${SearchLocaleBucket}`, number>;
    let totalQueries = 0;
    let zeroQueries = 0;

    const outcomes: SearchOutcome[] = ['ok', 'zero_results', 'rejected'];
    const locales: SearchLocaleBucket[] = ['zh', 'en', 'bilingual', 'unknown'];
    for (const o of outcomes) {
      for (const l of locales) {
        const k = `${o}:${l}` as const;
        const v = this.queriesByKey.get(k) ?? 0;
        queriesTotal[k] = v;
        totalQueries += v;
        if (o === 'zero_results') zeroQueries += v;
      }
    }

    const latencyBucketCounts: Record<string, number> = {};
    for (const b of LATENCY_BUCKETS_MS) {
      latencyBucketCounts[String(b)] = this.latencyBuckets.get(b) ?? 0;
    }
    latencyBucketCounts['+Inf'] = this.latencyCount;

    return {
      queriesTotal,
      zeroResultRate: totalQueries > 0 ? Number((zeroQueries / totalQueries).toFixed(4)) : 0,
      latencyBucketCounts,
      latencySumMs: Number(this.latencySumMs.toFixed(2)),
      latencyCount: this.latencyCount,
      recommendationImpressions: this.recommendationImpressions,
      recommendationClicks: this.recommendationClicks,
      trailExports: { ...this.trailExports },
    };
  }

  toPrometheusText(): string {
    const snap = this.snapshot();
    const lines: string[] = [
      '# HELP nowave_discovery_queries_total Total literary discovery search queries by outcome and locale.',
      '# TYPE nowave_discovery_queries_total counter',
    ];

    for (const [key, val] of Object.entries(snap.queriesTotal)) {
      const [outcome, locale] = key.split(':');
      if (val > 0) {
        lines.push(`nowave_discovery_queries_total{outcome="${outcome}",locale="${locale}"} ${val}`);
      }
    }

    lines.push(
      '# HELP nowave_discovery_search_duration_ms Search query execution latency histogram in milliseconds.',
      '# TYPE nowave_discovery_search_duration_ms histogram',
    );
    for (const b of LATENCY_BUCKETS_MS) {
      lines.push(`nowave_discovery_search_duration_ms_bucket{le="${b}"} ${snap.latencyBucketCounts[String(b)]}`);
    }
    lines.push(`nowave_discovery_search_duration_ms_bucket{le="+Inf"} ${snap.latencyCount}`);
    lines.push(`nowave_discovery_search_duration_ms_sum ${snap.latencySumMs}`);
    lines.push(`nowave_discovery_search_duration_ms_count ${snap.latencyCount}`);

    lines.push(
      '# HELP nowave_discovery_zero_result_rate Ratio of zero-result searches over total searches.',
      '# TYPE nowave_discovery_zero_result_rate gauge',
      `nowave_discovery_zero_result_rate ${snap.zeroResultRate}`,
      '# HELP nowave_discovery_recommendation_impressions_total Total related-work recommendation impressions.',
      '# TYPE nowave_discovery_recommendation_impressions_total counter',
      `nowave_discovery_recommendation_impressions_total ${snap.recommendationImpressions}`,
      '# HELP nowave_discovery_recommendation_clicks_total Total related-work recommendation clicks.',
      '# TYPE nowave_discovery_recommendation_clicks_total counter',
      `nowave_discovery_recommendation_clicks_total ${snap.recommendationClicks}`,
      '# HELP nowave_discovery_trail_exports_total Curated reading trail exports by format.',
      '# TYPE nowave_discovery_trail_exports_total counter',
      `nowave_discovery_trail_exports_total{format="markdown"} ${snap.trailExports.markdown}`,
      `nowave_discovery_trail_exports_total{format="opml"} ${snap.trailExports.opml}`,
      `nowave_discovery_trail_exports_total{format="jsonld"} ${snap.trailExports.jsonld}`,
    );

    return `${lines.join('\n')}\n`;
  }
}
