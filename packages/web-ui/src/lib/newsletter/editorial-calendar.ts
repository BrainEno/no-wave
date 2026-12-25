/**
 * Editorial Calendar, Embargo Conflict Detector & RFC 5545 (.ics) Engine.
 *
 * Features:
 * - Typed editorial milestones (draft_deadline, copyedit_review, translation_sync,
 *   issue_embargo, newsletter_send, public_event)
 * - Scheduling conflict detection (same-day newsletter collisions, translation sync
 *   scheduled after publication embargo, overloaded editorial weeks)
 * - RFC 5545 compliant iCalendar (.ics) serializer with CRLF endings, 75-octet
 *   folding, and character escaping (\, \; \\ \n)
 * - RFC 5545 .ics parser with line unfolding for round-trip import/verification
 */

export type EditorialEventKind =
  | 'draft_deadline'
  | 'copyedit_review'
  | 'translation_sync'
  | 'issue_embargo'
  | 'newsletter_send'
  | 'public_event';

export interface EditorialCalendarEvent {
  uid: string;
  title: string;
  kind: EditorialEventKind;
  startsAtIso: string;
  endsAtIso: string;
  ownerName: string;
  issueSlug?: string;
  description?: string;
  location?: string;
}

export interface CalendarConflict {
  code: 'NEWSLETTER_SAME_DAY_COLLISION' | 'TRANSLATION_AFTER_EMBARGO' | 'OVERLOADED_WEEK' | 'INVALID_TIME_RANGE';
  severity: 'error' | 'warning';
  eventUids: string[];
  message: string;
}

export interface MonthDayCell {
  dateIso: string; // YYYY-MM-DD
  inCurrentMonth: boolean;
  events: EditorialCalendarEvent[];
}

function escapeIcsText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function unescapeIcsText(input: string): string {
  return input
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function formatIcsUtcTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  const dt = Number.isFinite(ms) ? new Date(ms) : new Date(0);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}` +
    `T${pad(dt.getUTCHours())}${pad(dt.getUTCMinutes())}${pad(dt.getUTCSeconds())}Z`
  );
}

function parseIcsTimestampToIso(raw: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw.trim());
  if (!m) return raw.trim();
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
}

/**
 * Folds an iCalendar content line to <= 75 UTF-8 octets per RFC 5545 Section 3.1.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = 75;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join('\r\n');
}

/**
 * Serializes editorial calendar events to an RFC 5545 .ics calendar file.
 */
export function exportEditorialCalendarToIcs(
  events: EditorialCalendarEvent[],
  options?: { calendarName?: string; prodId?: string; generatedAtIso?: string },
): string {
  const calName = options?.calendarName ?? 'No Wave Editorial Calendar';
  const prodId = options?.prodId ?? '-//No Wave Press//Editorial Calendar 1.0//EN';
  const dtstamp = formatIcsUtcTimestamp(options?.generatedAtIso ?? '2026-12-25T00:00:00Z');

  const rawLines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  const sorted = [...events].sort((a, b) => a.startsAtIso.localeCompare(b.startsAtIso) || a.uid.localeCompare(b.uid));

  for (const ev of sorted) {
    rawLines.push('BEGIN:VEVENT');
    rawLines.push(`UID:${escapeIcsText(ev.uid)}`);
    rawLines.push(`DTSTAMP:${dtstamp}`);
    rawLines.push(`DTSTART:${formatIcsUtcTimestamp(ev.startsAtIso)}`);
    rawLines.push(`DTEND:${formatIcsUtcTimestamp(ev.endsAtIso)}`);
    rawLines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
    rawLines.push(`CATEGORIES:${ev.kind.toUpperCase()}`);
    if (ev.description) {
      rawLines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    }
    if (ev.location) {
      rawLines.push(`LOCATION:${escapeIcsText(ev.location)}`);
    }
    rawLines.push(`X-NOWAVE-OWNER:${escapeIcsText(ev.ownerName)}`);
    if (ev.issueSlug) {
      rawLines.push(`X-NOWAVE-ISSUE:${escapeIcsText(ev.issueSlug)}`);
    }
    rawLines.push('END:VEVENT');
  }

  rawLines.push('END:VCALENDAR');
  return `${rawLines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/**
 * Parses an RFC 5545 .ics string back into EditorialCalendarEvent objects.
 */
export function parseEditorialCalendarIcs(icsText: string): EditorialCalendarEvent[] {
  // Unfold CRLF + single space/tab continuations
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const events: EditorialCalendarEvent[] = [];
  let inEvent = false;
  let current: Partial<EditorialCalendarEvent> = {};

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      current = { kind: 'public_event', ownerName: 'Editorial Desk' };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (inEvent && current.uid && current.title && current.startsAtIso && current.endsAtIso) {
        events.push(current as EditorialCalendarEvent);
      }
      inEvent = false;
      current = {};
      continue;
    }
    if (!inEvent) continue;

    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const propKey = line.slice(0, colon).split(';')[0].toUpperCase();
    const rawVal = line.slice(colon + 1);

    if (propKey === 'UID') current.uid = unescapeIcsText(rawVal);
    else if (propKey === 'SUMMARY') current.title = unescapeIcsText(rawVal);
    else if (propKey === 'DTSTART') current.startsAtIso = parseIcsTimestampToIso(rawVal);
    else if (propKey === 'DTEND') current.endsAtIso = parseIcsTimestampToIso(rawVal);
    else if (propKey === 'DESCRIPTION') current.description = unescapeIcsText(rawVal);
    else if (propKey === 'LOCATION') current.location = unescapeIcsText(rawVal);
    else if (propKey === 'X-NOWAVE-OWNER') current.ownerName = unescapeIcsText(rawVal);
    else if (propKey === 'X-NOWAVE-ISSUE') current.issueSlug = unescapeIcsText(rawVal);
    else if (propKey === 'CATEGORIES') {
      const normalized = rawVal.trim().toLowerCase() as EditorialEventKind;
      if (
        normalized === 'draft_deadline' ||
        normalized === 'copyedit_review' ||
        normalized === 'translation_sync' ||
        normalized === 'issue_embargo' ||
        normalized === 'newsletter_send' ||
        normalized === 'public_event'
      ) {
        current.kind = normalized;
      }
    }
  }

  return events;
}

/**
 * Detects scheduling anomalies across editorial milestones.
 */
export function detectEditorialCalendarConflicts(
  events: EditorialCalendarEvent[],
  maxEventsPerWeek = 5,
): CalendarConflict[] {
  const conflicts: CalendarConflict[] = [];

  // 1. Invalid time ranges
  for (const ev of events) {
    const startMs = Date.parse(ev.startsAtIso);
    const endMs = Date.parse(ev.endsAtIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      conflicts.push({
        code: 'INVALID_TIME_RANGE',
        severity: 'error',
        eventUids: [ev.uid],
        message: `Event "${ev.title}" has an invalid or inverted start/end timestamp.`,
      });
    }
  }

  // 2. Same-day newsletter dispatch collisions
  const sendsByDay = new Map<string, EditorialCalendarEvent[]>();
  for (const ev of events) {
    if (ev.kind !== 'newsletter_send') continue;
    const day = ev.startsAtIso.slice(0, 10);
    const list = sendsByDay.get(day) ?? [];
    list.push(ev);
    sendsByDay.set(day, list);
  }
  for (const [day, list] of sendsByDay.entries()) {
    if (list.length > 1) {
      conflicts.push({
        code: 'NEWSLETTER_SAME_DAY_COLLISION',
        severity: 'error',
        eventUids: list.map((e) => e.uid),
        message: `${list.length} newsletter sends are scheduled on the same day (${day}).`,
      });
    }
  }

  // 3. Translation sync scheduled after the same issue's publication embargo
  const embargoesByIssue = new Map<string, EditorialCalendarEvent>();
  for (const ev of events) {
    if (ev.kind === 'issue_embargo' && ev.issueSlug) {
      embargoesByIssue.set(ev.issueSlug, ev);
    }
  }
  for (const ev of events) {
    if (ev.kind === 'translation_sync' && ev.issueSlug) {
      const embargo = embargoesByIssue.get(ev.issueSlug);
      if (embargo && Date.parse(ev.startsAtIso) > Date.parse(embargo.startsAtIso)) {
        conflicts.push({
          code: 'TRANSLATION_AFTER_EMBARGO',
          severity: 'error',
          eventUids: [ev.uid, embargo.uid],
          message: `Translation sync for ${ev.issueSlug} is scheduled after issue embargo (${embargo.startsAtIso.slice(0, 10)}).`,
        });
      }
    }
  }

  // 4. Overloaded ISO week check
  const byWeek = new Map<string, EditorialCalendarEvent[]>();
  for (const ev of events) {
    const ms = Date.parse(ev.startsAtIso);
    if (!Number.isFinite(ms)) continue;
    const d = new Date(ms);
    const mondayOffset = (d.getUTCDay() + 6) % 7;
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - mondayOffset));
    const weekKey = monday.toISOString().slice(0, 10);
    const list = byWeek.get(weekKey) ?? [];
    list.push(ev);
    byWeek.set(weekKey, list);
  }
  for (const [weekStart, list] of byWeek.entries()) {
    if (list.length > maxEventsPerWeek) {
      conflicts.push({
        code: 'OVERLOADED_WEEK',
        severity: 'warning',
        eventUids: list.map((e) => e.uid),
        message: `Week of ${weekStart} has ${list.length} editorial milestones (recommended <= ${maxEventsPerWeek}).`,
      });
    }
  }

  return conflicts;
}

/**
 * Generates a 6x7 (42-day) Monday-first UTC calendar grid for a given year and 1-based month.
 */
export function buildEditorialMonthGrid(
  year: number,
  month1Based: number,
  events: EditorialCalendarEvent[],
): MonthDayCell[] {
  const firstOfMonth = new Date(Date.UTC(year, month1Based - 1, 1));
  const startOffset = (firstOfMonth.getUTCDay() + 6) % 7;
  const gridStart = new Date(Date.UTC(year, month1Based - 1, 1 - startOffset));

  const byDay = new Map<string, EditorialCalendarEvent[]>();
  for (const ev of events) {
    const day = ev.startsAtIso.slice(0, 10);
    const list = byDay.get(day) ?? [];
    list.push(ev);
    byDay.set(day, list);
  }

  const cells: MonthDayCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const cur = new Date(Date.UTC(gridStart.getUTCFullYear(), gridStart.getUTCMonth(), gridStart.getUTCDate() + i));
    const iso = cur.toISOString().slice(0, 10);
    cells.push({
      dateIso: iso,
      inCurrentMonth: cur.getUTCMonth() === month1Based - 1,
      events: byDay.get(iso) ?? [],
    });
  }
  return cells;
}
