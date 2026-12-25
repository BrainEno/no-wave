import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEditorialMonthGrid,
  detectEditorialCalendarConflicts,
  exportEditorialCalendarToIcs,
  foldIcsLine,
  parseEditorialCalendarIcs,
  type EditorialCalendarEvent,
} from './editorial-calendar.ts';

const SAMPLE_EVENTS: EditorialCalendarEvent[] = [
  {
    uid: 'ev-1@nowave.press',
    title: 'Issue 12 Embargo; Final Release, Part 1',
    kind: 'issue_embargo',
    startsAtIso: '2026-12-20T09:00:00.000Z',
    endsAtIso: '2026-12-20T10:00:00.000Z',
    ownerName: 'Lin Wanzhao',
    issueSlug: 'issue-12',
    description: 'Line one\nLine two with, commas; and \\slashes',
  },
  {
    uid: 'ev-2@nowave.press',
    title: 'Issue 12 English Translation Sync',
    kind: 'translation_sync',
    startsAtIso: '2026-12-22T09:00:00.000Z',
    endsAtIso: '2026-12-22T11:00:00.000Z',
    ownerName: 'Elena Rostova',
    issueSlug: 'issue-12',
  },
  {
    uid: 'ev-3@nowave.press',
    title: 'Newsletter Digest #12A',
    kind: 'newsletter_send',
    startsAtIso: '2026-12-25T08:00:00.000Z',
    endsAtIso: '2026-12-25T08:30:00.000Z',
    ownerName: 'Editorial Desk',
  },
  {
    uid: 'ev-4@nowave.press',
    title: 'Newsletter Digest #12B',
    kind: 'newsletter_send',
    startsAtIso: '2026-12-25T14:00:00.000Z',
    endsAtIso: '2026-12-25T14:30:00.000Z',
    ownerName: 'Editorial Desk',
  },
];

test('exportEditorialCalendarToIcs and parseEditorialCalendarIcs round-trip with CRLF folding and escaping', () => {
  const ics = exportEditorialCalendarToIcs(SAMPLE_EVENTS, {
    generatedAtIso: '2026-12-25T00:00:00Z',
  });
  assert.ok(ics.includes('\r\n'));
  assert.ok(ics.includes('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.includes('SUMMARY:Issue 12 Embargo\\; Final Release\\, Part 1'));

  const parsed = parseEditorialCalendarIcs(ics);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].uid, 'ev-1@nowave.press');
  assert.equal(parsed[0].title, 'Issue 12 Embargo; Final Release, Part 1');
  assert.equal(parsed[0].description, 'Line one\nLine two with, commas; and \\slashes');
  assert.equal(parsed[0].kind, 'issue_embargo');
  assert.equal(parsed[0].issueSlug, 'issue-12');
});

test('foldIcsLine folds lines exceeding 75 UTF-8 octets cleanly', () => {
  const longLine = `SUMMARY:${'无浪潮文学期刊编辑部排期节点'.repeat(4)}`;
  const folded = foldIcsLine(longLine);
  const encoder = new TextEncoder();
  const physicalLines = folded.split('\r\n');
  assert.ok(physicalLines.length >= 2);
  for (const pl of physicalLines) {
    assert.ok(encoder.encode(pl).length <= 75);
  }
});

test('detectEditorialCalendarConflicts catches same-day newsletter collisions and late translation syncs', () => {
  const conflicts = detectEditorialCalendarConflicts(SAMPLE_EVENTS);
  const codes = new Set(conflicts.map((c) => c.code));
  assert.ok(codes.has('NEWSLETTER_SAME_DAY_COLLISION'));
  assert.ok(codes.has('TRANSLATION_AFTER_EMBARGO'));
});

test('buildEditorialMonthGrid produces a 42-day Monday-first calendar grid', () => {
  const grid = buildEditorialMonthGrid(2026, 12, SAMPLE_EVENTS);
  assert.equal(grid.length, 42);
  const dec25 = grid.find((c) => c.dateIso === '2026-12-25');
  assert.ok(dec25);
  assert.equal(dec25.inCurrentMonth, true);
  assert.equal(dec25.events.length, 2);
});
