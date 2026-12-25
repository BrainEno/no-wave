/**
 * Curated Reading Trails (Thematic Syllabi & Literary Paths).
 *
 * Allows editors and readers to assemble sequenced literary syllabi with:
 * - Prerequisite DAG validation (Kahn's topological sort + cycle detection)
 * - Reader progress tracking, estimated remaining time, and "Next Unlocked Stop"
 * - Export to Markdown syllabus, OPML 2.0 outline, and JSON-LD ItemList
 */

import type { SearchableWork } from './literary-search-index.ts';

export type TrailDifficulty = 'introductory' | 'intermediate' | 'deep-study';

export interface ReadingTrailStop {
  stopId: string;
  workId: string;
  order: number;
  curatorNote: string;
  discussionPrompt?: string;
  prerequisiteStopIds: string[];
  optional?: boolean;
}

export interface ReadingTrail {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  curatorName: string;
  difficulty: TrailDifficulty;
  tags: string[];
  updatedAt: string;
  stops: ReadingTrailStop[];
}

export interface TrailGraphValidation {
  valid: boolean;
  topologicalOrder: string[];
  cycleStopIds: string[];
  danglingPrerequisites: Array<{ stopId: string; missingPrerequisiteId: string }>;
  duplicateWorkIds: string[];
}

export interface TrailProgressSummary {
  totalStops: number;
  requiredStops: number;
  completedStops: number;
  completedRequiredStops: number;
  completionPercent: number;
  totalReadingMinutes: number;
  remainingReadingMinutes: number;
  unlockedStopIds: string[];
  nextRecommendedStopId: string | null;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Validates the prerequisite DAG of a reading trail using Kahn's algorithm.
 */
export function validateReadingTrailGraph(trail: ReadingTrail): TrailGraphValidation {
  const stopMap = new Map<string, ReadingTrailStop>();
  const workCounts = new Map<string, number>();

  for (const stop of trail.stops) {
    stopMap.set(stop.stopId, stop);
    workCounts.set(stop.workId, (workCounts.get(stop.workId) ?? 0) + 1);
  }

  const duplicateWorkIds = Array.from(workCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([workId]) => workId);

  const danglingPrerequisites: Array<{ stopId: string; missingPrerequisiteId: string }> = [];
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const stop of trail.stops) {
    inDegree.set(stop.stopId, 0);
    dependents.set(stop.stopId, []);
  }

  for (const stop of trail.stops) {
    for (const prereqId of stop.prerequisiteStopIds) {
      if (!stopMap.has(prereqId)) {
        danglingPrerequisites.push({ stopId: stop.stopId, missingPrerequisiteId: prereqId });
        continue;
      }
      inDegree.set(stop.stopId, (inDegree.get(stop.stopId) ?? 0) + 1);
      dependents.get(prereqId)!.push(stop.stopId);
    }
  }

  const orderedStops = [...trail.stops].sort((a, b) => a.order - b.order);
  const queue: string[] = [];
  for (const stop of orderedStops) {
    if ((inDegree.get(stop.stopId) ?? 0) === 0) {
      queue.push(stop.stopId);
    }
  }

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    const nexts = dependents.get(current) ?? [];
    for (const dep of nexts) {
      const nextDeg = (inDegree.get(dep) ?? 1) - 1;
      inDegree.set(dep, nextDeg);
      if (nextDeg === 0) {
        queue.push(dep);
      }
    }
  }

  const visitedSet = new Set(topologicalOrder);
  const cycleStopIds = trail.stops
    .map((s) => s.stopId)
    .filter((id) => !visitedSet.has(id));

  return {
    valid: cycleStopIds.length === 0 && danglingPrerequisites.length === 0 && duplicateWorkIds.length === 0,
    topologicalOrder,
    cycleStopIds,
    danglingPrerequisites,
    duplicateWorkIds,
  };
}

/**
 * Computes reader progress, unlocked stops, and remaining reading minutes for a trail.
 */
export function evaluateTrailProgress(
  trail: ReadingTrail,
  workLookup: Map<string, SearchableWork>,
  completedStopIds: Iterable<string>,
): TrailProgressSummary {
  const doneSet = new Set(completedStopIds);
  const sortedStops = [...trail.stops].sort((a, b) => a.order - b.order);

  let requiredStops = 0;
  let completedStops = 0;
  let completedRequiredStops = 0;
  let totalReadingMinutes = 0;
  let remainingReadingMinutes = 0;
  const unlockedStopIds: string[] = [];

  for (const stop of sortedStops) {
    const mins = workLookup.get(stop.workId)?.readingMinutes ?? 6;
    totalReadingMinutes += mins;

    const isDone = doneSet.has(stop.stopId);
    if (!stop.optional) requiredStops += 1;
    if (isDone) {
      completedStops += 1;
      if (!stop.optional) completedRequiredStops += 1;
    } else {
      remainingReadingMinutes += mins;
    }

    const prereqsMet = stop.prerequisiteStopIds.every((pid) => doneSet.has(pid));
    if (!isDone && prereqsMet) {
      unlockedStopIds.push(stop.stopId);
    }
  }

  const denom = requiredStops > 0 ? requiredStops : sortedStops.length;
  const numer = requiredStops > 0 ? completedRequiredStops : completedStops;
  const completionPercent = denom > 0 ? Math.round((numer / denom) * 100) : 0;

  // Prefer the earliest unlocked required stop, falling back to earliest unlocked optional stop
  let nextRecommendedStopId: string | null = null;
  for (const stop of sortedStops) {
    if (unlockedStopIds.includes(stop.stopId) && !stop.optional) {
      nextRecommendedStopId = stop.stopId;
      break;
    }
  }
  if (!nextRecommendedStopId && unlockedStopIds.length > 0) {
    nextRecommendedStopId = unlockedStopIds[0];
  }

  return {
    totalStops: sortedStops.length,
    requiredStops,
    completedStops,
    completedRequiredStops,
    completionPercent,
    totalReadingMinutes,
    remainingReadingMinutes,
    unlockedStopIds,
    nextRecommendedStopId,
  };
}

/**
 * Exports a Reading Trail as a clean Markdown syllabus document.
 */
export function exportTrailToMarkdown(
  trail: ReadingTrail,
  workLookup: Map<string, SearchableWork>,
  baseUrl = 'https://nowave.press',
): string {
  const sortedStops = [...trail.stops].sort((a, b) => a.order - b.order);
  const totalMinutes = sortedStops.reduce((sum, s) => sum + (workLookup.get(s.workId)?.readingMinutes ?? 6), 0);

  const lines: string[] = [
    `# ${trail.title}`,
    '',
    `> ${trail.subtitle}`,
    '',
    `- **Curator**: ${trail.curatorName}`,
    `- **Difficulty**: ${trail.difficulty}`,
    `- **Stops**: ${sortedStops.length} (~${totalMinutes} min)`,
    `- **Tags**: ${trail.tags.join(', ')}`,
    '',
    '## Reading Sequence',
    '',
  ];

  for (let i = 0; i < sortedStops.length; i += 1) {
    const stop = sortedStops[i];
    const work = workLookup.get(stop.workId);
    const title = work?.title ?? stop.workId;
    const author = work?.authorName ?? 'Unknown';
    const url = work ? `${baseUrl.replace(/\/$/, '')}/article/${work.slug}` : '';
    const optTag = stop.optional ? ' *(Optional)*' : '';
    lines.push(`${i + 1}. **${title}** — ${author}${optTag}`);
    if (url) lines.push(`   - Link: ${url}`);
    if (stop.curatorNote) lines.push(`   - Note: ${stop.curatorNote}`);
    if (stop.discussionPrompt) lines.push(`   - Prompt: ${stop.discussionPrompt}`);
    if (stop.prerequisiteStopIds.length > 0) {
      lines.push(`   - Prerequisites: ${stop.prerequisiteStopIds.join(', ')}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Exports a Reading Trail as an OPML 2.0 reading outline.
 */
export function exportTrailToOpml(
  trail: ReadingTrail,
  workLookup: Map<string, SearchableWork>,
  baseUrl = 'https://nowave.press',
): string {
  const sortedStops = [...trail.stops].sort((a, b) => a.order - b.order);
  const itemsXml = sortedStops
    .map((stop) => {
      const work = workLookup.get(stop.workId);
      const title = work?.title ?? stop.workId;
      const htmlUrl = work ? `${baseUrl.replace(/\/$/, '')}/article/${work.slug}` : baseUrl;
      const note = stop.curatorNote || work?.excerpt || '';
      return `      <outline type="link" text="${escapeXmlAttr(title)}" url="${escapeXmlAttr(htmlUrl)}" description="${escapeXmlAttr(note)}" />`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escapeXmlAttr(trail.title)}</title>`,
    `    <ownerName>${escapeXmlAttr(trail.curatorName)}</ownerName>`,
    `    <dateModified>${escapeXmlAttr(trail.updatedAt)}</dateModified>`,
    '  </head>',
    '  <body>',
    `    <outline text="${escapeXmlAttr(trail.title)}" description="${escapeXmlAttr(trail.subtitle)}">`,
    itemsXml,
    '    </outline>',
    '  </body>',
    '</opml>',
    '',
  ].join('\n');
}

/**
 * Exports a Reading Trail as Schema.org ItemList JSON-LD for structured discovery.
 */
export function buildTrailJsonLd(
  trail: ReadingTrail,
  workLookup: Map<string, SearchableWork>,
  baseUrl = 'https://nowave.press',
): Record<string, unknown> {
  const sortedStops = [...trail.stops].sort((a, b) => a.order - b.order);
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: trail.title,
    description: trail.subtitle,
    url: `${baseUrl.replace(/\/$/, '')}/discover?trail=${encodeURIComponent(trail.slug)}`,
    numberOfItems: sortedStops.length,
    itemListElement: sortedStops.map((stop, idx) => {
      const work = workLookup.get(stop.workId);
      return {
        '@type': 'ListItem',
        position: idx + 1,
        name: work?.title ?? stop.workId,
        url: work ? `${baseUrl.replace(/\/$/, '')}/article/${work.slug}` : undefined,
      };
    }),
  };
}
