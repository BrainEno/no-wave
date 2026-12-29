import assert from "node:assert/strict";
import test from "node:test";
import { PASSAGE_STORAGE_PREFIX, type Passage } from "../passages.ts";
import type { ShelfRecord } from "../reading-shelf.ts";
import { validateEpubArchive } from "../publishing/epub-validator.ts";
import {
  applyMetaToEntries,
  buildCommonplaceBackup,
  collectCommonplaceEntries,
  COMMONPLACE_META_STORAGE_KEY,
  commonplaceEntryKey,
  createEmptyMetaStore,
  inspectCommonplaceBackup,
  loadCommonplaceMetaStore,
  MAX_BACKUP_BYTES,
  MAX_DOSSIERS,
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_ENTRY,
  normalizeTagList,
  removeDossier,
  restoreCommonplaceBackup,
  saveCommonplaceMetaStore,
  updateEntryOverlay,
  upsertDossier,
  type StorageLike,
} from "./commonplace-store.ts";
import {
  computeCommonplaceFacets,
  DEFAULT_COMMONPLACE_QUERY,
  searchCommonplaceEntries,
  tokenizeBilingualQuery,
} from "./commonplace-search.ts";
import {
  applyResurfacingAction,
  buildDailyResurfacingDigest,
  RESURFACING_INTERVALS_DAYS,
} from "./commonplace-resurfacing.ts";
import {
  exportCommonplaceBibtex,
  exportCommonplaceCslJson,
  exportCommonplaceEpub,
  exportCommonplaceMarkdown,
  exportCommonplaceObsidianMarkdown,
} from "./commonplace-export.ts";

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function makePassage(id: string, text: string, note = "", ts = 1_700_000_000_000): Passage {
  return {
    id,
    start: 10,
    end: 10 + text.length,
    text,
    prefix: "before ",
    suffix: " after",
    note,
    createdAt: ts,
    updatedAt: ts,
  };
}

function makeShelf(slug: string, title: string, author: string, locale: "zh-CN" | "en" = "zh-CN"): ShelfRecord {
  return {
    version: 1,
    slug,
    locale,
    title,
    author,
    workType: "novel",
    state: "reading",
    savedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    revision: "rev-1",
    tracking: null,
    position: null,
  };
}

test("collectCommonplaceEntries aggregates passages across works and enriches shelf metadata", () => {
  const storage = new MemoryStorage();
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}harbor-fog`,
    JSON.stringify([makePassage("p1", "潮水退去后的石阶像未寄出的信。", "意象极好", 1000)]),
  );
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}winter-letters`,
    JSON.stringify([makePassage("p2", "Silence has its own architecture in winter.", "", 2000)]),
  );
  storage.setItem(`${PASSAGE_STORAGE_PREFIX}broken`, "{not-json");
  storage.setItem("unrelated-key", "ignored");

  const shelves = [
    makeShelf("harbor-fog", "港口雾录", "陈默", "zh-CN"),
    makeShelf("winter-letters", "Winter Letters", "A. Lind", "en"),
  ];

  const entries = collectCommonplaceEntries(storage, shelves, createEmptyMetaStore());
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.slug, "winter-letters");
  assert.equal(entries[0]?.authorName, "A. Lind");
  assert.equal(entries[1]?.slug, "harbor-fog");
  assert.equal(entries[1]?.workTitle, "港口雾录");
});

test("dossier CRUD, tag normalization, and overlay persistence work cleanly", () => {
  const storage = new MemoryStorage();
  let meta = createEmptyMetaStore();

  const emptyErr = upsertDossier(meta, { title: "   " });
  assert.ok("error" in emptyErr && emptyErr.error === "empty_title");

  const created = upsertDossier(meta, { id: "dos-1", title: "空间与记忆", description: "建筑与时间的碎片", nowMs: 100 });
  assert.ok("store" in created);
  meta = created.store;

  const key = commonplaceEntryKey("harbor-fog", "p1");
  meta = updateEntryOverlay(meta, key, 100, (cur) => ({
    ...cur,
    dossierIds: ["dos-1", "non-existent"],
    tags: [" 意象 ", "意象", "海港", ""],
    favorite: true,
  }));

  assert.deepEqual(meta.overlays[key]?.dossierIds, ["dos-1"]);
  assert.deepEqual(meta.overlays[key]?.tags, ["意象", "海港"]);
  assert.equal(meta.overlays[key]?.favorite, true);

  assert.equal(saveCommonplaceMetaStore(storage, meta), true);
  const reloaded = loadCommonplaceMetaStore(storage);
  assert.equal(reloaded.dossiers.length, 1);
  assert.deepEqual(reloaded.overlays[key]?.tags, ["意象", "海港"]);

  const afterRemove = removeDossier(reloaded, "dos-1");
  assert.equal(afterRemove.dossiers.length, 0);
  assert.deepEqual(afterRemove.overlays[key]?.dossierIds, []);

  // Enforce dossier cap
  let capped = createEmptyMetaStore();
  for (let i = 0; i < MAX_DOSSIERS; i += 1) {
    const res = upsertDossier(capped, { id: `d-${i}`, title: `Dossier ${i}` });
    assert.ok("store" in res);
    capped = res.store;
  }
  const overflow = upsertDossier(capped, { title: "Too Many" });
  assert.ok("error" in overflow && overflow.error === "limit_reached");
  assert.deepEqual(normalizeTagList(["A", "a", "B"]), ["A", "B"]);
});

test("bilingual CJK + Latin search scores quotes, notes, tags, and facets accurately", () => {
  assert.deepEqual(tokenizeBilingualQuery("港口雾录 harbor"), ["harbor", "港口", "口雾", "雾录"]);
  assert.deepEqual(tokenizeBilingualQuery("雾"), ["雾"]);

  const storage = new MemoryStorage();
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}harbor-fog`,
    JSON.stringify([
      makePassage("p1", "潮水退去后的石阶像未寄出的信。", "关于时间的隐喻", 1000),
      makePassage("p2", "远处的汽笛声在雾里拉长。", "", 2000),
    ]),
  );
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}winter-letters`,
    JSON.stringify([makePassage("p3", "Architecture of winter silence.", "spatial rhythm", 3000)]),
  );

  let meta = createEmptyMetaStore();
  const dos = upsertDossier(meta, { id: "dos-time", title: "时间" });
  assert.ok("store" in dos);
  meta = dos.store;
  meta = updateEntryOverlay(meta, commonplaceEntryKey("harbor-fog", "p1"), 1000, (c) => ({
    ...c,
    dossierIds: ["dos-time"],
    tags: ["隐喻"],
    favorite: true,
  }));

  const entries = collectCommonplaceEntries(
    storage,
    [makeShelf("harbor-fog", "港口雾录", "陈默"), makeShelf("winter-letters", "Winter Letters", "A. Lind", "en")],
    meta,
  );

  const cjkHits = searchCommonplaceEntries(entries, { ...DEFAULT_COMMONPLACE_QUERY, text: "未寄出" });
  assert.equal(cjkHits.length, 1);
  assert.equal(cjkHits[0]?.entry.passage.id, "p1");
  assert.ok(cjkHits[0]?.matchedFields.includes("text"));

  const noteHits = searchCommonplaceEntries(entries, { ...DEFAULT_COMMONPLACE_QUERY, hasNoteOnly: true });
  assert.equal(noteHits.length, 2);

  const favHits = searchCommonplaceEntries(entries, { ...DEFAULT_COMMONPLACE_QUERY, favoritesOnly: true });
  assert.equal(favHits.length, 1);

  const facets = computeCommonplaceFacets(entries);
  assert.equal(facets.total, 3);
  assert.equal(facets.withNotes, 2);
  assert.equal(facets.favorites, 1);
  assert.equal(facets.works.length, 2);
  assert.equal(facets.tags[0]?.tag, "隐喻");
});

test("spaced resurfacing follows literary interval curve and balances works in daily digest", () => {
  const now = 1_700_500_000_000;
  const storage = new MemoryStorage();
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}book-a`,
    JSON.stringify([
      makePassage("a1", "Quote A1", "note", now - 5 * 86_400_000),
      makePassage("a2", "Quote A2", "note", now - 4 * 86_400_000),
      makePassage("a3", "Quote A3", "note", now - 3 * 86_400_000),
    ]),
  );
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}book-b`,
    JSON.stringify([makePassage("b1", "Quote B1", "", now - 2 * 86_400_000)]),
  );

  const entries = collectCommonplaceEntries(
    storage,
    [makeShelf("book-a", "Book A", "Author A"), makeShelf("book-b", "Book B", "Author B")],
    createEmptyMetaStore(),
  );

  const digest = buildDailyResurfacingDigest(entries, { nowMs: now, limit: 2 });
  assert.equal(digest.dueCount, 4);
  assert.equal(digest.selected.length, 2);
  const selectedSlugs = new Set(digest.selected.map((e) => e.slug));
  assert.equal(selectedSlugs.size, 2, "round-robin diversity must pick both works before repeating");

  let review = entries[0]!.review;
  for (let i = 1; i < RESURFACING_INTERVALS_DAYS.length; i += 1) {
    review = applyResurfacingAction(review, "keep", now);
    assert.equal(review.intervalDays, RESURFACING_INTERVALS_DAYS[i]);
  }
  const soon = applyResurfacingAction(review, "resurface_soon", now);
  assert.equal(soon.intervalDays, 1);
  const archived = applyResurfacingAction(soon, "archive", now);
  assert.equal(archived.status, "archived");
  const restored = applyResurfacingAction(archived, "restore", now);
  assert.equal(restored.status, "active");
  assert.equal(restored.nextReviewAt, now);
});

test("multi-format exporters produce valid Obsidian, Markdown, BibTeX, CSL-JSON, and EPUB 3.3", () => {
  const storage = new MemoryStorage();
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}harbor-fog`,
    JSON.stringify([makePassage("p1", "潮水退去后的石阶像未寄出的信。", "时间与潮汐", 1_700_000_000_000)]),
  );
  let meta = createEmptyMetaStore();
  const dos = upsertDossier(meta, { id: "dos-1", title: "海港意象" });
  assert.ok("store" in dos);
  meta = dos.store;
  meta = updateEntryOverlay(meta, commonplaceEntryKey("harbor-fog", "p1"), 1_700_000_000_000, (c) => ({
    ...c,
    dossierIds: ["dos-1"],
    tags: ["海洋"],
    favorite: true,
  }));

  const entries = collectCommonplaceEntries(storage, [makeShelf("harbor-fog", "港口雾录", "陈默")], meta);

  const obsidian = exportCommonplaceObsidianMarkdown(entries, {
    dossiers: meta.dossiers,
    exportedAt: "2026-12-28T00:00:00.000Z",
  });
  assert.match(obsidian, /^---\n/);
  assert.match(obsidian, /> \[!quote\]/);
  assert.match(obsidian, /\[\[海港意象\]\]/);
  assert.match(obsidian, /#海洋/);

  const md = exportCommonplaceMarkdown(entries, { locale: "zh-CN" });
  assert.match(md, /## 港口雾录 — 陈默/);
  assert.match(md, /> 潮水退去后的石阶像未寄出的信。/);

  const bib = exportCommonplaceBibtex(entries);
  assert.match(bib, /@misc\{nowave_harbor_fog,/);
  assert.match(bib, /author = \{陈默\}/);

  const csl = JSON.parse(exportCommonplaceCslJson(entries)) as Array<Record<string, unknown>>;
  assert.equal(csl.length, 1);
  assert.equal(csl[0]?.title, "港口雾录");

  const epub = exportCommonplaceEpub(entries, { locale: "zh-CN", publicationDate: "2026-12-28" });
  const validation = validateEpubArchive(epub.archiveBytes);
  assert.equal(validation.valid, true, `EPUB validation errors: ${JSON.stringify(validation.issues)}`);
});

test("backup and restore round-trips passages, dossiers, and rejects oversized or malformed JSON", () => {
  const sourceStorage = new MemoryStorage();
  sourceStorage.setItem(
    `${PASSAGE_STORAGE_PREFIX}harbor-fog`,
    JSON.stringify([makePassage("p1", "测试摘录内容", "测试批注", 1_700_000_000_000)]),
  );
  let meta = createEmptyMetaStore();
  const dos = upsertDossier(meta, { id: "dos-1", title: "测试札记" });
  assert.ok("store" in dos);
  meta = updateEntryOverlay(dos.store, commonplaceEntryKey("harbor-fog", "p1"), 1_700_000_000_000, (c) => ({
    ...c,
    dossierIds: ["dos-1"],
    tags: ["文学"],
    favorite: true,
  }));

  const entries = collectCommonplaceEntries(sourceStorage, [makeShelf("harbor-fog", "港口雾录", "陈默")], meta);
  const backupJson = JSON.stringify(buildCommonplaceBackup(entries, meta, "2026-12-28T00:00:00.000Z"));

  const targetStorage = new MemoryStorage();
  const res = restoreCommonplaceBackup(backupJson, targetStorage, createEmptyMetaStore());
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.importedPassages, 1);
    assert.equal(res.importedDossiers, 1);
    const restored = collectCommonplaceEntries(targetStorage, [makeShelf("harbor-fog", "港口雾录", "陈默")], res.meta);
    assert.equal(restored.length, 1);
    assert.equal(restored[0]?.favorite, true);
    assert.deepEqual(restored[0]?.tags, ["文学"]);
  }

  const badJson = restoreCommonplaceBackup("{bad", targetStorage, createEmptyMetaStore());
  assert.deepEqual(badJson, { ok: false, reason: "invalid_json" });

  const tooBig = restoreCommonplaceBackup("x".repeat(MAX_BACKUP_BYTES + 10), targetStorage, createEmptyMetaStore());
  assert.deepEqual(tooBig, { ok: false, reason: "too_large" });
});

class FaultyStorage implements StorageLike {
  readonly data = new Map<string, string>();
  failOnKey: string | null = null;
  failWithQuota = false;

  get length(): number {
    return this.data.size;
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failOnKey && key === this.failOnKey) {
      if (this.failWithQuota) {
        const err = new Error("Quota exceeded");
        err.name = "QuotaExceededError";
        throw err;
      }
      throw new Error("Simulated mid-restore write failure");
    }
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

test("restore covers duplicate import, old/new conflict resolution, unsupported version, quota exceeded, and full atomic rollback", () => {
  // 1. Unsupported version rejected cleanly
  const emptyStorage = new FaultyStorage();
  const unsupported = restoreCommonplaceBackup(
    JSON.stringify({ version: 99, entries: [] }),
    emptyStorage,
    createEmptyMetaStore(),
  );
  assert.deepEqual(unsupported, { ok: false, reason: "unsupported_version" });

  // 2. Build backup with two works (slug-a and slug-b) + dossier
  const src = new FaultyStorage();
  const pA = makePassage("pa-1", "旧版摘录 A", "旧批注 A", 1_700_000_100_000);
  const pB = makePassage("pb-1", "新增摘录 B", "批注 B", 1_700_000_200_000);
  src.setItem(`${PASSAGE_STORAGE_PREFIX}work-a`, JSON.stringify([pA]));
  src.setItem(`${PASSAGE_STORAGE_PREFIX}work-b`, JSON.stringify([pB]));
  const srcDos = upsertDossier(createEmptyMetaStore(), { id: "dos-x", title: "旧主题", nowMs: 1_700_000_100_000 });
  assert.ok("store" in srcDos);
  let srcMeta = updateEntryOverlay(srcDos.store, commonplaceEntryKey("work-a", "pa-1"), pA.createdAt, (c) => ({
    ...c,
    dossierIds: ["dos-x"],
    tags: ["backup-tag"],
    favorite: true,
  }));
  srcMeta = updateEntryOverlay(srcMeta, commonplaceEntryKey("work-b", "pb-1"), pB.createdAt, (c) => ({
    ...c,
    tags: ["work-b-tag"],
  }));
  const srcEntries = collectCommonplaceEntries(
    src,
    [makeShelf("work-a", "作品甲", "作者甲"), makeShelf("work-b", "作品乙", "作者乙")],
    srcMeta,
  );
  const backupJson = JSON.stringify(buildCommonplaceBackup(srcEntries, srcMeta, "2026-12-28T00:00:00.000Z"));

  // 3. Target has NEWER version of work-a/pa-1 (conflict: local newer must win, tags merged non-destructively)
  const target = new FaultyStorage();
  const newerPA = { ...pA, text: "本地新版摘录 A", updatedAt: 1_700_000_999_000 };
  target.setItem(`${PASSAGE_STORAGE_PREFIX}work-a`, JSON.stringify([newerPA]));
  let targetMeta = updateEntryOverlay(createEmptyMetaStore(), commonplaceEntryKey("work-a", "pa-1"), newerPA.createdAt, (c) => ({
    ...c,
    tags: ["local-tag"],
  }));
  saveCommonplaceMetaStore(target, targetMeta);

  // Preview reports exact counts without mutating target
  const preview = inspectCommonplaceBackup(backupJson, target, targetMeta);
  assert.equal(preview.ok, true);
  if (preview.ok) {
    assert.equal(preview.newPassages, 1);
    assert.equal(preview.updatedPassages, 0);
    assert.equal(preview.skippedPassages, 1);
    assert.equal(preview.newDossiers, 1);
  }
  assert.equal(target.getItem(`${PASSAGE_STORAGE_PREFIX}work-b`), null, "preview must not mutate storage");

  // 4. QuotaExceededError on 2nd slug rolls back work-a and leaves target 100% intact
  const originalWorkA = target.getItem(`${PASSAGE_STORAGE_PREFIX}work-a`);
  const originalMetaRaw = target.getItem(COMMONPLACE_META_STORAGE_KEY);
  target.failOnKey = `${PASSAGE_STORAGE_PREFIX}work-b`;
  target.failWithQuota = true;
  const quotaRes = restoreCommonplaceBackup(backupJson, target, targetMeta);
  assert.deepEqual(quotaRes, { ok: false, reason: "quota_exceeded" });
  assert.equal(target.getItem(`${PASSAGE_STORAGE_PREFIX}work-a`), originalWorkA);
  assert.equal(target.getItem(`${PASSAGE_STORAGE_PREFIX}work-b`), null);
  assert.equal(target.getItem(COMMONPLACE_META_STORAGE_KEY), originalMetaRaw);

  // 5. Mid-restore generic write failure on meta key rolls back BOTH work-a and newly-created work-b
  target.failOnKey = COMMONPLACE_META_STORAGE_KEY;
  target.failWithQuota = false;
  const midFailRes = restoreCommonplaceBackup(backupJson, target, targetMeta);
  assert.deepEqual(midFailRes, { ok: false, reason: "storage_error" });
  assert.equal(target.getItem(`${PASSAGE_STORAGE_PREFIX}work-a`), originalWorkA);
  assert.equal(target.getItem(`${PASSAGE_STORAGE_PREFIX}work-b`), null, "newly created key must be removed on rollback");
  assert.equal(target.getItem(COMMONPLACE_META_STORAGE_KEY), originalMetaRaw);

  // 6. Normal restore succeeds; local newer work-a preserved while work-b imported; duplicate import is idempotent
  target.failOnKey = null;
  const okRes = restoreCommonplaceBackup(backupJson, target, targetMeta);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.importedPassages, 1);
    assert.equal(okRes.skippedPassages, 1);
    assert.equal(okRes.importedDossiers, 1);
    const merged = collectCommonplaceEntries(
      target,
      [makeShelf("work-a", "作品甲", "作者甲"), makeShelf("work-b", "作品乙", "作者乙")],
      okRes.meta,
    );
    const entryA = merged.find((e) => e.slug === "work-a");
    assert.equal(entryA?.passage.text, "本地新版摘录 A", "newer local passage text must win");
    assert.deepEqual(entryA?.tags, ["local-tag", "backup-tag"], "tags merge non-destructively");
    assert.equal(entryA?.favorite, true);

    // Duplicate re-import skips everything cleanly
    const dupRes = restoreCommonplaceBackup(backupJson, target, okRes.meta);
    assert.equal(dupRes.ok, true);
    if (dupRes.ok) {
      assert.equal(dupRes.importedPassages, 0);
      assert.equal(dupRes.skippedPassages, 2);
      assert.equal(dupRes.importedDossiers, 0);
    }
  }
});

test("tag dedup/limits, dossier delete cleanup, applyMetaToEntries, and deterministic search tie-breaking", () => {
  const tags = normalizeTagList([
    "  文学  ",
    "文学",
    "Literature",
    "literature",
    "a".repeat(MAX_TAG_LENGTH + 20),
    "t4",
    "t5",
    "t6",
    "t7",
    "t8",
    "t9-overflow",
  ]);
  assert.equal(tags.length, MAX_TAGS_PER_ENTRY);
  assert.equal(tags[2]?.length, MAX_TAG_LENGTH);

  const storage = new FaultyStorage();
  const ts = 1_700_000_000_000;
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}same-ts-a`,
    JSON.stringify([makePassage("p1", "Benjamin 漫游者", "", ts)]),
  );
  storage.setItem(
    `${PASSAGE_STORAGE_PREFIX}same-ts-b`,
    JSON.stringify([makePassage("p1", "Benjamin 漫游者", "", ts)]),
  );

  const dRes = upsertDossier(createEmptyMetaStore(), { id: "d-temp", title: "临时专题" });
  assert.ok("store" in dRes);
  const withDos = updateEntryOverlay(dRes.store, commonplaceEntryKey("same-ts-a", "p1"), ts, (c) => ({
    ...c,
    dossierIds: ["d-temp"],
  }));
  const cleaned = removeDossier(withDos, "d-temp");
  assert.equal(cleaned.dossiers.length, 0);
  assert.deepEqual(cleaned.overlays[commonplaceEntryKey("same-ts-a", "p1")]?.dossierIds, []);

  const initialEntries = collectCommonplaceEntries(
    storage,
    [makeShelf("same-ts-a", "甲", "A"), makeShelf("same-ts-b", "乙", "B")],
    withDos,
  );
  const projected = applyMetaToEntries(initialEntries, cleaned);
  assert.deepEqual(projected.find((e) => e.slug === "same-ts-a")?.dossierIds, []);

  // Deterministic tie-breaking on identical timestamps and scores
  const hits1 = searchCommonplaceEntries(projected, { ...DEFAULT_COMMONPLACE_QUERY, text: "Benjamin 漫游" });
  const hits2 = searchCommonplaceEntries([...projected].reverse(), { ...DEFAULT_COMMONPLACE_QUERY, text: "Benjamin 漫游" });
  assert.deepEqual(
    hits1.map((h) => h.entry.key),
    hits2.map((h) => h.entry.key),
  );
});
