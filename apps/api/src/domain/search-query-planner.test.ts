import assert from 'node:assert/strict';
import test from 'node:test';
import { DiscoveryObservabilityCollector } from '../infrastructure/discovery-observability.ts';
import { planBackendSearchQuery } from './search-query-planner.ts';

test('planBackendSearchQuery compiles safe FTS5 and PostgreSQL tsquery expressions', () => {
  const plan = planBackendSearchQuery('harbor "night rain" -draft author:lin year:2026');
  assert.equal(plan.accepted, true);
  assert.deepEqual(plan.sanitizedTerms, ['harbor']);
  assert.deepEqual(plan.sanitizedPhrases, ['night rain']);
  assert.deepEqual(plan.excludedTerms, ['draft']);
  assert.equal(plan.filters.author, 'lin');
  assert.equal(plan.filters.year, 2026);
  assert.equal(plan.sqliteFts5MatchExpr, '"harbor" AND "night rain" NOT "draft"');
  assert.equal(plan.postgresTsQueryText, 'harbor "night rain" -draft');
});

test('planBackendSearchQuery strips operator injection and rejects oversized queries', () => {
  const injected = planBackendSearchQuery('harbor* OR (title:secret); DROP');
  assert.equal(injected.accepted, true);
  assert.ok(!injected.sqliteFts5MatchExpr.includes('*'));
  assert.ok(!injected.sqliteFts5MatchExpr.includes(';'));

  const tooLong = planBackendSearchQuery('a'.repeat(400));
  assert.equal(tooLong.accepted, false);
  assert.ok(tooLong.rejectionReason?.startsWith('query_too_long:'));
});

test('DiscoveryObservabilityCollector exports bounded Prometheus metrics', () => {
  const collector = new DiscoveryObservabilityCollector();
  collector.recordSearch('ok', 'zh', 18);
  collector.recordSearch('zero_results', 'en', 42);
  collector.recordRecommendationImpression(5);
  collector.recordRecommendationClick();
  collector.recordTrailExport('opml');

  const snap = collector.snapshot();
  assert.equal(snap.zeroResultRate, 0.5);
  assert.equal(snap.recommendationImpressions, 5);
  assert.equal(snap.recommendationClicks, 1);
  assert.equal(snap.trailExports.opml, 1);

  const prom = collector.toPrometheusText();
  assert.ok(prom.includes('nowave_discovery_queries_total{outcome="ok",locale="zh"} 1'));
  assert.ok(prom.includes('nowave_discovery_search_duration_ms_bucket{le="25"} 1'));
  assert.ok(prom.includes('nowave_discovery_zero_result_rate 0.5'));
  assert.ok(prom.includes('nowave_discovery_trail_exports_total{format="opml"} 1'));
});
