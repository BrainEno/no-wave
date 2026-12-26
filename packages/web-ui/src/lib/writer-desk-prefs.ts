/**
 * Per-browser physical sanctuary preferences for the Writer's Desk:
 * paper atmosphere (宣纸 / 素白 / 暖灯 / 夜读), typeface voice, type scale,
 * and column measure. Stored locally so each writer's desk feels immediately
 * familiar the moment they sit down.
 */

export type PaperTone = 'paper' | 'clean' | 'warm' | 'night';
export type FontVoice = 'serif' | 'sans';
export type TypeScale = 'compact' | 'comfortable' | 'spacious';
export type PaperMeasure = 'standard' | 'wide';

export interface WriterDeskPrefs {
  readonly paperTone: PaperTone;
  readonly fontVoice: FontVoice;
  readonly typeScale: TypeScale;
  readonly measure: PaperMeasure;
}

export const WRITER_DESK_PREFS_STORAGE_KEY = 'nw:writer-desk-prefs:v1';

export const DEFAULT_WRITER_DESK_PREFS: WriterDeskPrefs = {
  paperTone: 'paper',
  fontVoice: 'serif',
  typeScale: 'comfortable',
  measure: 'standard',
};

const VALID_PAPER_TONES = new Set<PaperTone>(['paper', 'clean', 'warm', 'night']);
const VALID_FONT_VOICES = new Set<FontVoice>(['serif', 'sans']);
const VALID_TYPE_SCALES = new Set<TypeScale>(['compact', 'comfortable', 'spacious']);
const VALID_MEASURES = new Set<PaperMeasure>(['standard', 'wide']);

export interface DeskPrefsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function sanitizeWriterDeskPrefs(input: unknown): WriterDeskPrefs {
  if (!input || typeof input !== 'object') {
    return DEFAULT_WRITER_DESK_PREFS;
  }
  const raw = input as Record<string, unknown>;
  const paperTone =
    typeof raw.paperTone === 'string' && VALID_PAPER_TONES.has(raw.paperTone as PaperTone)
      ? (raw.paperTone as PaperTone)
      : DEFAULT_WRITER_DESK_PREFS.paperTone;
  const fontVoice =
    typeof raw.fontVoice === 'string' && VALID_FONT_VOICES.has(raw.fontVoice as FontVoice)
      ? (raw.fontVoice as FontVoice)
      : DEFAULT_WRITER_DESK_PREFS.fontVoice;
  const typeScale =
    typeof raw.typeScale === 'string' && VALID_TYPE_SCALES.has(raw.typeScale as TypeScale)
      ? (raw.typeScale as TypeScale)
      : DEFAULT_WRITER_DESK_PREFS.typeScale;
  const measure =
    typeof raw.measure === 'string' && VALID_MEASURES.has(raw.measure as PaperMeasure)
      ? (raw.measure as PaperMeasure)
      : DEFAULT_WRITER_DESK_PREFS.measure;

  return { paperTone, fontVoice, typeScale, measure };
}

export function readWriterDeskPrefs(
  storage: DeskPrefsStorageLike | null | undefined,
): WriterDeskPrefs {
  if (!storage) return DEFAULT_WRITER_DESK_PREFS;
  try {
    const raw = storage.getItem(WRITER_DESK_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_WRITER_DESK_PREFS;
    return sanitizeWriterDeskPrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_WRITER_DESK_PREFS;
  }
}

export function writeWriterDeskPrefs(
  storage: DeskPrefsStorageLike | null | undefined,
  prefs: WriterDeskPrefs,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      WRITER_DESK_PREFS_STORAGE_KEY,
      JSON.stringify(sanitizeWriterDeskPrefs(prefs)),
    );
    return true;
  } catch {
    return false;
  }
}

export interface DeskOptionMeta<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly hint: string;
}

export const PAPER_TONE_OPTIONS: readonly DeskOptionMeta<PaperTone>[] = [
  { value: 'paper', label: '宣纸', hint: '温润书刊纸色（默认）' },
  { value: 'clean', label: '素白', hint: '高对比明净白纸' },
  { value: 'warm', label: '暖灯', hint: '柔和羊皮纸暖调' },
  { value: 'night', label: '夜读', hint: '低眩光深墨夜色' },
];

export const FONT_VOICE_OPTIONS: readonly DeskOptionMeta<FontVoice>[] = [
  { value: 'serif', label: '书卷宋体', hint: '文学纸刊衬线质感' },
  { value: 'sans', label: '利落黑体', hint: '现代无衬线清爽排版' },
];

export const TYPE_SCALE_OPTIONS: readonly DeskOptionMeta<TypeScale>[] = [
  { value: 'compact', label: '紧凑', hint: '16px · 同屏容纳更多段落' },
  { value: 'comfortable', label: '适中', hint: '18px · 长时间写作舒适字号' },
  { value: 'spacious', label: '朗阔', hint: '20px · 舒展护眼大字号' },
];

export const PAPER_MEASURE_OPTIONS: readonly DeskOptionMeta<PaperMeasure>[] = [
  { value: 'standard', label: '标准书宽', hint: '约 36–40 字/行，最适合阅读韵律' },
  { value: 'wide', label: '宽幅稿纸', hint: '更宽视野，适合长论与对照修改' },
];
