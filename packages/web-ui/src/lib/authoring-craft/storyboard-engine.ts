/**
 * Manuscript Storyboard & Narrative Architecture Engine.
 *
 * Gives serious literary writers Scrivener-class structural control directly
 * inside No Wave: scene cards, POV & timeline metadata, emotional tension arc
 * modeling, foreshadowing plant/resolve graph validation, bidirectional
 * Markdown parsing/compilation, and resilient LocalStorage persistence.
 */

import {
  countLiteraryUnits,
  normalizeStringList,
  resolveDefaultStorage,
  type StorageLike,
} from "./storage.ts";

export type SceneStatus = "outline" | "drafting" | "revising" | "polished";

export interface SceneCard {
  readonly id: string;
  readonly chapter: string;
  readonly title: string;
  readonly pov: string;
  readonly location: string;
  readonly timeAnchor: string;
  /** Emotional or dramatic tension from 1 (stillness) to 5 (climax). */
  readonly tension: number;
  readonly status: SceneStatus;
  readonly plantedThreads: readonly string[];
  readonly resolvedThreads: readonly string[];
  readonly synopsis: string;
  readonly body: string;
  readonly updatedAtIso: string;
}

export interface StoryboardDocument {
  readonly version: 1;
  readonly workKey: string;
  readonly title: string;
  readonly scenes: readonly SceneCard[];
  readonly updatedAtIso: string;
}

export type StoryboardAuditKind =
  | "dangling_thread"
  | "orphan_resolution"
  | "flat_tension"
  | "empty_scene"
  | "pov_imbalance"
  | "chapter_pacing_outlier";

export type AuditSeverity = "warn" | "info";

export interface StoryboardAuditFinding {
  readonly kind: StoryboardAuditKind;
  readonly severity: AuditSeverity;
  readonly sceneId?: string;
  readonly chapter?: string;
  readonly thread?: string;
  readonly detail: string;
}

export interface ThreadLifecycle {
  readonly thread: string;
  readonly plantedInSceneIds: readonly string[];
  readonly resolvedInSceneIds: readonly string[];
  readonly status: "closed" | "dangling" | "orphan";
}

export interface ChapterSummary {
  readonly chapter: string;
  readonly sceneCount: number;
  readonly wordUnits: number;
  readonly averageTension: number;
}

export interface StoryboardReport {
  readonly sceneCount: number;
  readonly totalWordUnits: number;
  readonly estimatedReadingMinutes: number;
  readonly chapters: readonly ChapterSummary[];
  readonly povDistribution: ReadonlyArray<{ readonly pov: string; readonly scenes: number; readonly share: number }>;
  readonly tensionCurve: readonly number[];
  readonly threads: readonly ThreadLifecycle[];
  readonly findings: readonly StoryboardAuditFinding[];
}

const STORAGE_PREFIX = "nw-storyboard-v1:";
const VALID_STATUSES = new Set<SceneStatus>(["outline", "drafting", "revising", "polished"]);

export function clampTension(value: number): number {
  if (!Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(5, Math.round(value)));
}

export function createSceneCard(
  input: Partial<SceneCard> & { readonly id?: string; readonly title: string },
  nowIso: string = new Date().toISOString(),
): SceneCard {
  const status = input.status && VALID_STATUSES.has(input.status) ? input.status : "drafting";
  return {
    id: input.id?.trim() || `scene-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    chapter: input.chapter?.trim() || "Chapter 1",
    title: input.title.trim() || "Untitled Scene",
    pov: input.pov?.trim() || "",
    location: input.location?.trim() || "",
    timeAnchor: input.timeAnchor?.trim() || "",
    tension: clampTension(input.tension ?? 3),
    status,
    plantedThreads: normalizeStringList(input.plantedThreads ?? []),
    resolvedThreads: normalizeStringList(input.resolvedThreads ?? []),
    synopsis: input.synopsis?.trim() ?? "",
    body: (input.body ?? "").replace(/\r\n?/g, "\n").trim(),
    updatedAtIso: nowIso,
  };
}

export function createEmptyStoryboard(
  workKey: string,
  title: string = "",
  nowIso: string = new Date().toISOString(),
): StoryboardDocument {
  return {
    version: 1,
    workKey: workKey.trim() || "default",
    title: title.trim(),
    scenes: [],
    updatedAtIso: nowIso,
  };
}

/**
 * Parses a Markdown or plain-text manuscript into structured scene cards.
 *
 * Recognizes:
 * - `#` / `##` headings as chapter markers
 * - `###` headings or scene break rules (`***`, `---`, `* * *`) as scene boundaries
 * - Optional inline metadata comments like `<!-- pov: Lin; loc: Pier; tension: 4; plant: iron key -->`
 */
export function parseManuscriptIntoScenes(
  manuscript: string,
  options?: { readonly defaultChapter?: string; readonly nowIso?: string },
): SceneCard[] {
  const normalized = manuscript.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const nowIso = options?.nowIso ?? new Date().toISOString();
  const defaultChapter = options?.defaultChapter?.trim() || "Chapter 1";
  const lines = normalized.split("\n");

  let currentChapter = defaultChapter;
  let currentTitle = "";
  let currentMeta: Partial<SceneCard> = {};
  let buffer: string[] = [];
  const scenes: SceneCard[] = [];
  let seq = 0;

  const flush = () => {
    const body = buffer.join("\n").trim();
    if (!body && !currentTitle) return;
    seq += 1;
    const firstSentence = body
      .split(/\n+/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("<!--")) ?? "";
    const synopsis = currentMeta.synopsis || firstSentence.slice(0, 96);
    scenes.push(
      createSceneCard(
        {
          id: `scene-${seq}`,
          chapter: currentChapter,
          title: currentTitle || `Scene ${seq}`,
          pov: currentMeta.pov ?? "",
          location: currentMeta.location ?? "",
          timeAnchor: currentMeta.timeAnchor ?? "",
          tension: currentMeta.tension ?? 3,
          status: body.length > 0 ? "drafting" : "outline",
          plantedThreads: currentMeta.plantedThreads ?? [],
          resolvedThreads: currentMeta.resolvedThreads ?? [],
          synopsis,
          body,
        },
        nowIso,
      ),
    );
    currentTitle = "";
    currentMeta = {};
    buffer = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const chapterMatch = /^(#{1,2})\s+(.+)$/.exec(trimmed);
    if (chapterMatch) {
      flush();
      currentChapter = chapterMatch[2]!.trim();
      continue;
    }

    const sceneHeadingMatch = /^###\s+(.+)$/.exec(trimmed);
    if (sceneHeadingMatch) {
      flush();
      currentTitle = sceneHeadingMatch[1]!.trim();
      continue;
    }

    if (/^(\*\s*\*\s*\*|-{3,}|_{3,})$/.test(trimmed)) {
      flush();
      continue;
    }

    const metaMatch = /^<!--\s*(.+?)\s*-->$/.exec(trimmed);
    if (metaMatch && buffer.length === 0) {
      const parsed = parseSceneMetaComment(metaMatch[1]!);
      currentMeta = { ...currentMeta, ...parsed };
      continue;
    }

    buffer.push(rawLine);
  }
  flush();

  return scenes;
}

function parseSceneMetaComment(commentBody: string): Partial<SceneCard> {
  const out: {
    pov?: string;
    location?: string;
    timeAnchor?: string;
    tension?: number;
    plantedThreads?: string[];
    resolvedThreads?: string[];
    synopsis?: string;
  } = {};
  for (const pair of commentBody.split(";")) {
    const idx = pair.indexOf(":");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim().toLowerCase();
    const val = pair.slice(idx + 1).trim();
    if (!val) continue;
    if (key === "pov") out.pov = val;
    else if (key === "loc" || key === "location") out.location = val;
    else if (key === "time" || key === "timeanchor") out.timeAnchor = val;
    else if (key === "tension") out.tension = clampTension(Number(val));
    else if (key === "plant" || key === "planted") out.plantedThreads = normalizeStringList(val.split(","));
    else if (key === "resolve" || key === "resolved") out.resolvedThreads = normalizeStringList(val.split(","));
    else if (key === "synopsis") out.synopsis = val;
  }
  return out;
}

/**
 * Compiles ordered scene cards back into a clean Markdown manuscript,
 * grouping contiguous scenes under chapter headings (`##`) and separating
 * scenes within the same chapter with `###` headings or `***` breaks.
 */
export function compileScenesToManuscript(
  scenes: readonly SceneCard[],
  options?: { readonly includeSceneHeadings?: boolean; readonly includeMetadataComments?: boolean },
): string {
  if (scenes.length === 0) return "";
  const includeSceneHeadings = options?.includeSceneHeadings ?? true;
  const includeMeta = options?.includeMetadataComments ?? false;

  const blocks: string[] = [];
  let activeChapter: string | null = null;

  for (const scene of scenes) {
    if (scene.chapter !== activeChapter) {
      blocks.push(`## ${scene.chapter}`);
      activeChapter = scene.chapter;
    } else if (!includeSceneHeadings) {
      blocks.push("***");
    }

    if (includeSceneHeadings && scene.title.trim()) {
      blocks.push(`### ${scene.title.trim()}`);
    }

    if (includeMeta) {
      const metaParts: string[] = [];
      if (scene.pov) metaParts.push(`pov: ${scene.pov}`);
      if (scene.location) metaParts.push(`loc: ${scene.location}`);
      if (scene.timeAnchor) metaParts.push(`time: ${scene.timeAnchor}`);
      metaParts.push(`tension: ${scene.tension}`);
      if (scene.plantedThreads.length > 0) metaParts.push(`plant: ${scene.plantedThreads.join(", ")}`);
      if (scene.resolvedThreads.length > 0) metaParts.push(`resolve: ${scene.resolvedThreads.join(", ")}`);
      blocks.push(`<!-- ${metaParts.join("; ")} -->`);
    }

    const bodyText = scene.body.trim();
    if (bodyText) {
      blocks.push(bodyText);
    } else if (scene.synopsis.trim()) {
      blocks.push(`> ${scene.synopsis.trim()}`);
    }
  }

  return blocks.join("\n\n");
}

/** Immutably moves a scene card from `fromIndex` to `toIndex`. */
export function reorderScenes(
  scenes: readonly SceneCard[],
  fromIndex: number,
  toIndex: number,
): SceneCard[] {
  if (
    fromIndex < 0 ||
    fromIndex >= scenes.length ||
    toIndex < 0 ||
    toIndex >= scenes.length ||
    fromIndex === toIndex
  ) {
    return [...scenes];
  }
  const next = [...scenes];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return next;
  next.splice(toIndex, 0, moved);
  return next;
}

/** Immutably updates a single scene card by id. */
export function updateSceneCard(
  scenes: readonly SceneCard[],
  sceneId: string,
  patch: Partial<Omit<SceneCard, "id">>,
  nowIso: string = new Date().toISOString(),
): SceneCard[] {
  return scenes.map((scene) => {
    if (scene.id !== sceneId) return scene;
    return createSceneCard(
      {
        ...scene,
        ...patch,
        id: scene.id,
      },
      nowIso,
    );
  });
}

/** Immutably deletes a scene card by id. */
export function removeSceneCard(scenes: readonly SceneCard[], sceneId: string): SceneCard[] {
  return scenes.filter((scene) => scene.id !== sceneId);
}

/**
 * Runs a full structural & narrative audit over an ordered scene list:
 * - Foreshadowing thread lifecycle (dangling plants, orphan resolutions)
 * - Flat tension plateau detection (>= 4 consecutive scenes with identical tension)
 * - Empty scene detection
 * - POV distribution dominance check (when multiple POVs exist and one exceeds 80%)
 * - Chapter pacing outlier detection (a chapter > 2.4x median word units across >= 3 chapters)
 */
export function auditStoryboard(scenes: readonly SceneCard[]): StoryboardReport {
  const findings: StoryboardAuditFinding[] = [];
  let totalWordUnits = 0;
  let totalMinutes = 0;

  const chapterBuckets = new Map<string, { scenes: number; words: number; tensionSum: number }>();
  const povCounts = new Map<string, number>();
  const plantedMap = new Map<string, { label: string; ids: string[] }>();
  const resolvedMap = new Map<string, { label: string; ids: string[] }>();
  const tensionCurve: number[] = [];

  for (const scene of scenes) {
    const metrics = countLiteraryUnits(scene.body);
    totalWordUnits += metrics.totalUnits;
    totalMinutes += metrics.estimatedMinutes;
    tensionCurve.push(scene.tension);

    const bucket = chapterBuckets.get(scene.chapter) ?? { scenes: 0, words: 0, tensionSum: 0 };
    bucket.scenes += 1;
    bucket.words += metrics.totalUnits;
    bucket.tensionSum += scene.tension;
    chapterBuckets.set(scene.chapter, bucket);

    if (scene.pov.trim()) {
      const povKey = scene.pov.trim();
      povCounts.set(povKey, (povCounts.get(povKey) ?? 0) + 1);
    }

    if (!scene.body.trim() && !scene.synopsis.trim()) {
      findings.push({
        kind: "empty_scene",
        severity: "warn",
        sceneId: scene.id,
        chapter: scene.chapter,
        detail: `Scene "${scene.title}" has neither body prose nor synopsis.`,
      });
    }

    for (const thread of scene.plantedThreads) {
      const key = thread.toLowerCase();
      const entry = plantedMap.get(key) ?? { label: thread, ids: [] };
      entry.ids.push(scene.id);
      plantedMap.set(key, entry);
    }

    for (const thread of scene.resolvedThreads) {
      const key = thread.toLowerCase();
      const entry = resolvedMap.get(key) ?? { label: thread, ids: [] };
      entry.ids.push(scene.id);
      resolvedMap.set(key, entry);
    }
  }

  // 1. Foreshadowing thread lifecycle audit
  const allKeys = new Set<string>([...plantedMap.keys(), ...resolvedMap.keys()]);
  const threads: ThreadLifecycle[] = [];
  for (const key of [...allKeys].sort()) {
    const planted = plantedMap.get(key);
    const resolved = resolvedMap.get(key);
    const label = planted?.label ?? resolved?.label ?? key;
    const plantedIds = planted?.ids ?? [];
    const resolvedIds = resolved?.ids ?? [];

    let status: ThreadLifecycle["status"] = "closed";
    if (plantedIds.length > 0 && resolvedIds.length === 0) {
      status = "dangling";
      findings.push({
        kind: "dangling_thread",
        severity: "warn",
        sceneId: plantedIds[0],
        thread: label,
        detail: `Foreshadowing thread "${label}" is planted but never resolved.`,
      });
    } else if (plantedIds.length === 0 && resolvedIds.length > 0) {
      status = "orphan";
      findings.push({
        kind: "orphan_resolution",
        severity: "warn",
        sceneId: resolvedIds[0],
        thread: label,
        detail: `Thread "${label}" is marked resolved without an earlier planted scene.`,
      });
    }

    threads.push({
      thread: label,
      plantedInSceneIds: plantedIds,
      resolvedInSceneIds: resolvedIds,
      status,
    });
  }

  // 2. Flat tension plateau check (>= 4 consecutive scenes with same tension)
  if (scenes.length >= 4) {
    let runStart = 0;
    for (let i = 1; i <= scenes.length; i += 1) {
      const same = i < scenes.length && scenes[i]!.tension === scenes[runStart]!.tension;
      if (!same) {
        const runLen = i - runStart;
        if (runLen >= 4) {
          findings.push({
            kind: "flat_tension",
            severity: "info",
            sceneId: scenes[runStart]!.id,
            detail: `${runLen} consecutive scenes stay at tension ${scenes[runStart]!.tension}/5.`,
          });
        }
        runStart = i;
      }
    }
  }

  // 3. POV distribution & dominance check
  const povTotal = [...povCounts.values()].reduce((sum, n) => sum + n, 0);
  const povDistribution = [...povCounts.entries()]
    .map(([pov, count]) => ({
      pov,
      scenes: count,
      share: povTotal > 0 ? count / povTotal : 0,
    }))
    .sort((a, b) => b.scenes - a.scenes || a.pov.localeCompare(b.pov));

  if (povDistribution.length >= 2 && povTotal >= 5) {
    const dominant = povDistribution[0]!;
    if (dominant.share > 0.8) {
      findings.push({
        kind: "pov_imbalance",
        severity: "info",
        detail: `POV "${dominant.pov}" carries ${Math.round(dominant.share * 100)}% of tagged scenes in a multi-POV work.`,
      });
    }
  }

  // 4. Chapter summaries & pacing outlier detection
  const chapters: ChapterSummary[] = [...chapterBuckets.entries()].map(([chapter, b]) => ({
    chapter,
    sceneCount: b.scenes,
    wordUnits: b.words,
    averageTension: b.scenes > 0 ? Number((b.tensionSum / b.scenes).toFixed(2)) : 0,
  }));

  if (chapters.length >= 3) {
    const sortedWords = chapters
      .map((c) => c.wordUnits)
      .filter((w) => w > 0)
      .sort((a, b) => a - b);
    if (sortedWords.length >= 3) {
      const mid = Math.floor(sortedWords.length / 2);
      const median =
        sortedWords.length % 2 === 0
          ? (sortedWords[mid - 1]! + sortedWords[mid]!) / 2
          : sortedWords[mid]!;
      if (median > 0) {
        for (const ch of chapters) {
          if (ch.wordUnits > median * 2.4) {
            findings.push({
              kind: "chapter_pacing_outlier",
              severity: "info",
              chapter: ch.chapter,
              detail: `Chapter "${ch.chapter}" (${ch.wordUnits} units) is over 2.4x the median chapter length (${Math.round(median)}).`,
            });
          }
        }
      }
    }
  }

  return {
    sceneCount: scenes.length,
    totalWordUnits,
    estimatedReadingMinutes: totalMinutes,
    chapters,
    povDistribution,
    tensionCurve,
    threads,
    findings,
  };
}

/** Persists a storyboard document under `nw-storyboard-v1:<workKey>`. */
export function saveStoryboard(
  doc: StoryboardDocument,
  storage?: StorageLike | null,
): boolean {
  const store = resolveDefaultStorage(storage);
  if (!store) return false;
  try {
    store.setItem(`${STORAGE_PREFIX}${doc.workKey}`, JSON.stringify(doc));
    return true;
  } catch {
    return false;
  }
}

/** Loads a storyboard document safely, returning null if absent or malformed. */
export function loadStoryboard(
  workKey: string,
  storage?: StorageLike | null,
): StoryboardDocument | null {
  const store = resolveDefaultStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(`${STORAGE_PREFIX}${workKey.trim() || "default"}`);
    if (!raw) return null;
    return parseStoryboardJson(raw);
  } catch {
    return null;
  }
}

/** Parses and validates a serialized StoryboardDocument JSON payload. */
export function parseStoryboardJson(raw: string): StoryboardDocument | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoryboardDocument>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.scenes)) {
      return null;
    }
    const workKey = typeof parsed.workKey === "string" && parsed.workKey.trim() ? parsed.workKey.trim() : "default";
    const title = typeof parsed.title === "string" ? parsed.title : "";
    const updatedAtIso = typeof parsed.updatedAtIso === "string" ? parsed.updatedAtIso : new Date().toISOString();
    const scenes = parsed.scenes
      .filter((item): item is Partial<SceneCard> => Boolean(item && typeof item === "object"))
      .map((item, idx) =>
        createSceneCard(
          {
            ...item,
            id: typeof item.id === "string" && item.id.trim() ? item.id : `scene-${idx + 1}`,
            title: typeof item.title === "string" ? item.title : `Scene ${idx + 1}`,
          },
          typeof item.updatedAtIso === "string" ? item.updatedAtIso : updatedAtIso,
        ),
      );
    return {
      version: 1,
      workKey,
      title,
      scenes,
      updatedAtIso,
    };
  } catch {
    return null;
  }
}
