/**
 * Shared local-first storage, deterministic fingerprinting, and bilingual
 * literary word/character counting utilities for the Authoring Craft Studio.
 *
 * Pure TypeScript with zero `node:` imports and zero browser-global hard
 * requirements so every engine runs identically in browsers, Node 24, and Bun.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** In-memory StorageLike implementation for tests and SSR fallback. */
export class MemoryStorage implements StorageLike {
  readonly #map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.#map.has(key) ? (this.#map.get(key) ?? null) : null;
  }

  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }

  removeItem(key: string): void {
    this.#map.delete(key);
  }

  keys(): string[] {
    return [...this.#map.keys()];
  }
}

/** Resolves a safe browser localStorage handle, or null during SSR / restricted contexts. */
export function resolveDefaultStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function" &&
      typeof candidate.removeItem === "function"
    ) {
      return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Deterministic 64-bit-like hex fingerprint (dual 32-bit FNV-1a lanes) for
 * synchronous client-side deduplication and manuscript provenance stamps.
 */
export function computeContentFingerprint(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code + i) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g;
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

export interface LiteraryWordMetrics {
  readonly cjkChars: number;
  readonly latinWords: number;
  readonly totalUnits: number;
  readonly paragraphs: number;
  readonly estimatedMinutes: number;
}

/**
 * Computes bilingual literary word units: each CJK ideograph counts as 1 unit
 * and each Latin/alphanumeric word counts as 1 unit.
 */
export function countLiteraryUnits(text: string): LiteraryWordMetrics {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return {
      cjkChars: 0,
      latinWords: 0,
      totalUnits: 0,
      paragraphs: 0,
      estimatedMinutes: 0,
    };
  }
  const cjkMatches = normalized.match(CJK_CHAR_RE);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = normalized.replace(CJK_CHAR_RE, " ");
  const latinMatches = withoutCjk.match(LATIN_WORD_RE);
  const latinWords = latinMatches ? latinMatches.length : 0;
  const totalUnits = cjkChars + latinWords;
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0).length;
  // Standard literary reading speed: ~380 CJK chars/min or ~220 English words/min.
  const minutesRaw = cjkChars / 380 + latinWords / 220;
  const estimatedMinutes = totalUnits === 0 ? 0 : Math.max(1, Math.ceil(minutesRaw));

  return {
    cjkChars,
    latinWords,
    totalUnits,
    paragraphs,
    estimatedMinutes,
  };
}

/** Escapes HTML special characters strictly for offline export templates. */
export function escapeHtmlStrict(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Normalizes a tag/thread list by trimming, deduplicating, and dropping empties. */
export function normalizeStringList(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export type CraftLocale = "zh-CN" | "en";

/** Returns total bilingual literary word/character units for a text block. */
export function countLiteraryWords(text: string): number {
  return countLiteraryUnits(text).totalUnits;
}

/** Alias for computeContentFingerprint for concise caller usage. */
export const computeFingerprint = computeContentFingerprint;

/** Creates a fresh in-memory StorageLike instance for tests and SSR. */
export function createMemoryStorage(): MemoryStorage {
  return new MemoryStorage();
}

/** Resolves the browser localStorage adapter safely (returns null in SSR). */
export function createLocalStorageAdapter(): StorageLike | null {
  return resolveDefaultStorage();
}

/** Sanitizes an arbitrary work key into a safe localStorage key segment. */
export function sanitizeStorageSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 64) || "default-manuscript";
}

/** Safely reads and parses a JSON record from StorageLike. */
export function readJsonStorage<T>(storage: StorageLike | null, key: string): T | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Safely serializes and writes a JSON record into StorageLike. */
export function writeJsonStorage(storage: StorageLike | null, key: string, value: unknown): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * Strips HTML comments iteratively until a fixed point so nested or malformed
 * `<!-- ... -->` sequences cannot reconstruct a comment delimiter.
 */
export function stripHtmlComments(input: string): string {
  let current = input;
  for (let pass = 0; pass < 16; pass += 1) {
    const start = current.indexOf("<!--");
    if (start === -1) break;
    const end = current.indexOf("-->", start + 4);
    if (end === -1) {
      current = current.slice(0, start) + current.slice(start + 4);
    } else {
      current = current.slice(0, start) + current.slice(end + 3);
    }
  }
  return current;
}

