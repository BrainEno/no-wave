/**
 * Creator Originality Declarations, Copyright Licenses, Authorship Attestations,
 * and Manuscript Revision Diff Helpers.
 */

export type OriginalityKind =
  | 'original_first'
  | 'original_repost'
  | 'translation'
  | 'adaptation';

export type LicenseCode =
  | 'ALL_RIGHTS_RESERVED'
  | 'CC_BY_NC_ND_4_0'
  | 'CC_BY_NC_SA_4_0'
  | 'CC_BY_4_0'
  | 'CC0_1_0';

export type SnapshotReason =
  | 'autosave'
  | 'manual_save'
  | 'checkpoint'
  | 'pre_publish'
  | 'restore';

export interface ArticleRevisionSummary {
  readonly id: string;
  readonly articleId: string;
  readonly authorId: string;
  readonly locale: 'zh-CN' | 'zh-TW' | 'en';
  readonly revisionNumber: number;
  readonly title: string;
  readonly summary: string;
  readonly workType: 'novel' | 'poetry' | 'other';
  readonly wordCount: number;
  readonly charCount: number;
  readonly contentSha256: string;
  readonly snapshotReason: SnapshotReason;
  readonly label: string;
  readonly createdAtIso: string;
}

export interface ArticleRevisionFull extends ArticleRevisionSummary {
  readonly contentJson: string;
  readonly plainText: string;
}

export interface ArticleRightsDeclaration {
  readonly articleId: string;
  readonly authorId: string;
  readonly slug: string;
  readonly originalityKind: OriginalityKind;
  readonly licenseCode: LicenseCode;
  readonly allowReprint: boolean;
  readonly allowAiTraining: boolean;
  readonly firstPublishedNote: string;
  readonly sourceAttribution: string;
  readonly rightsStatement: string;
  readonly declaredAtIso: string;
  readonly updatedAtIso: string;
}

export interface AuthorshipAttestation {
  readonly id: string;
  readonly certificateCode: string;
  readonly articleId: string;
  readonly authorId: string;
  readonly authorDisplayName: string;
  readonly locale: 'zh-CN' | 'zh-TW' | 'en';
  readonly title: string;
  readonly contentSha256: string;
  readonly payloadSha256: string;
  readonly wordCount: number;
  readonly charCount: number;
  readonly originalityKind: OriginalityKind;
  readonly licenseCode: LicenseCode;
  readonly allowAiTraining: boolean;
  readonly issuedAtIso: string;
}

export const ORIGINALITY_OPTIONS: readonly {
  readonly value: OriginalityKind;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly hintZh: string;
}[] = [
  {
    value: 'original_first',
    labelZh: '原创首发',
    labelEn: 'Original · First Published Here',
    hintZh: '由本人独立创作，并在此首次公开发表。',
  },
  {
    value: 'original_repost',
    labelZh: '本人原创',
    labelEn: 'Original Work',
    hintZh: '由本人独立创作，此前曾在其他刊物或个人站点发表。',
  },
  {
    value: 'translation',
    labelZh: '文学译作',
    labelEn: 'Literary Translation',
    hintZh: '由本人翻译整理，保留原作署名与出处说明。',
  },
  {
    value: 'adaptation',
    labelZh: '整理与改写',
    labelEn: 'Edited / Adapted',
    hintZh: '基于已有文本或口述史料整理、注释或改写。',
  },
];

export const LICENSE_OPTIONS: readonly {
  readonly value: LicenseCode;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly summaryZh: string;
}[] = [
  {
    value: 'ALL_RIGHTS_RESERVED',
    labelZh: '保留所有权利（All Rights Reserved）',
    labelEn: 'All Rights Reserved',
    summaryZh: '著作权归作者所有，未经书面许可不得转载、节选或作商业使用。',
  },
  {
    value: 'CC_BY_NC_ND_4_0',
    labelZh: '署名-非商业性-禁止演绎 4.0（CC BY-NC-ND）',
    labelEn: 'CC BY-NC-ND 4.0',
    summaryZh: '允许保留署名与原文链接的非商业分享，禁止修改或用于商业用途。',
  },
  {
    value: 'CC_BY_NC_SA_4_0',
    labelZh: '署名-非商业性-相同方式共享 4.0（CC BY-NC-SA）',
    labelEn: 'CC BY-NC-SA 4.0',
    summaryZh: '允许非商业转载与改编，须保留署名并沿用相同许可协议。',
  },
  {
    value: 'CC_BY_4_0',
    labelZh: '署名 4.0（CC BY 4.0）',
    labelEn: 'CC BY 4.0',
    summaryZh: '只要清晰署名并注明出处，允许以任何媒介转发与引用。',
  },
  {
    value: 'CC0_1_0',
    labelZh: '公共领域奉献（CC0 1.0）',
    labelEn: 'CC0 1.0 Public Domain',
    summaryZh: '作者放弃相关版权限制，将文本献入公共领域。',
  },
];

export const SNAPSHOT_REASON_LABELS: Readonly<Record<SnapshotReason, string>> = {
  autosave: '自动保存',
  manual_save: '手动保存',
  checkpoint: '里程碑版本',
  pre_publish: '发布前留档',
  restore: '版本恢复前',
};

export function originalityLabel(kind: OriginalityKind, locale: string = 'zh-CN'): string {
  const found = ORIGINALITY_OPTIONS.find((item) => item.value === kind);
  if (!found) return locale === 'en' ? 'Original Work' : '本人原创';
  return locale === 'en' ? found.labelEn : found.labelZh;
}

export function licenseLabel(code: LicenseCode, locale: string = 'zh-CN'): string {
  const found = LICENSE_OPTIONS.find((item) => item.value === code);
  if (!found) return locale === 'en' ? 'All Rights Reserved' : '保留所有权利';
  return locale === 'en' ? found.labelEn : found.labelZh;
}

export interface ParagraphDiffEntry {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

/**
 * Computes a clean paragraph-level diff between an older revision's plain text
 * and the current manuscript's plain text using LCS.
 */
export function diffParagraphs(
  revisionText: string,
  currentText: string,
): readonly ParagraphDiffEntry[] {
  const oldLines = revisionText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const newLines = currentText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  // Guard against extreme pathological sizes by falling back to simple block compare.
  if (oldLines.length * newLines.length > 250_000) {
    return [
      ...oldLines.slice(0, 60).map((text) => ({ kind: 'removed' as const, text })),
      ...newLines.slice(0, 60).map((text) => ({ kind: 'added' as const, text })),
    ];
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const result: ParagraphDiffEntry[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push({ kind: 'same', text: oldLines[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      result.push({ kind: 'removed', text: oldLines[i]! });
      i++;
    } else {
      result.push({ kind: 'added', text: newLines[j]! });
      j++;
    }
  }
  while (i < m) {
    result.push({ kind: 'removed', text: oldLines[i]! });
    i++;
  }
  while (j < n) {
    result.push({ kind: 'added', text: newLines[j]! });
    j++;
  }
  return result;
}

export function buildAttestationReceiptJson(attestation: AuthorshipAttestation): string {
  return JSON.stringify(
    {
      schema: 'no-wave.authorship-attestation.v1',
      platform: '无浪潮 No Wave',
      certificateCode: attestation.certificateCode,
      issuedAt: attestation.issuedAtIso,
      articleId: attestation.articleId,
      title: attestation.title,
      locale: attestation.locale,
      authorDisplayName: attestation.authorDisplayName,
      originalityKind: attestation.originalityKind,
      licenseCode: attestation.licenseCode,
      allowAiTraining: attestation.allowAiTraining,
      wordCount: attestation.wordCount,
      charCount: attestation.charCount,
      contentSha256: attestation.contentSha256,
      payloadSha256: attestation.payloadSha256,
    },
    null,
    2,
  );
}

export interface CreatorRightsDraft {
  readonly originalityKind: OriginalityKind;
  readonly licenseCode: LicenseCode;
  readonly allowReprint: boolean;
  readonly allowAiTraining: boolean;
  readonly firstPublishedNote: string;
  readonly sourceAttribution: string;
  readonly rightsStatement: string;
}

export const DEFAULT_CREATOR_RIGHTS_DRAFT: CreatorRightsDraft = Object.freeze({
  originalityKind: 'original_first',
  licenseCode: 'ALL_RIGHTS_RESERVED',
  allowReprint: false,
  allowAiTraining: false,
  firstPublishedNote: '',
  sourceAttribution: '',
  rightsStatement: '',
});

const AUTHOR_RIGHTS_DEFAULTS_PREFIX = 'nw:author-rights-defaults:v1:';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isOriginalityKind(value: unknown): value is OriginalityKind {
  return ORIGINALITY_OPTIONS.some((option) => option.value === value);
}

function isLicenseCode(value: unknown): value is LicenseCode {
  return LICENSE_OPTIONS.some((option) => option.value === value);
}

export function creatorRightsDraftFromDeclaration(
  declaration: ArticleRightsDeclaration,
): CreatorRightsDraft {
  return {
    originalityKind: declaration.originalityKind,
    licenseCode: declaration.licenseCode,
    allowReprint: declaration.allowReprint,
    allowAiTraining: declaration.allowAiTraining,
    firstPublishedNote: declaration.firstPublishedNote,
    sourceAttribution: declaration.sourceAttribution,
    rightsStatement: declaration.rightsStatement,
  };
}

/**
 * Reads the author's saved default originality & copyright preferences from
 * browser storage, scoped by account id. Falls back cleanly on SSR, private
 * browsing, or malformed data.
 */
export function readAuthorRightsDefaults(
  storage: StorageLike | null | undefined,
  viewerId: string | null | undefined,
): CreatorRightsDraft {
  if (!storage || !viewerId) return DEFAULT_CREATOR_RIGHTS_DRAFT;
  try {
    const raw = storage.getItem(`${AUTHOR_RIGHTS_DEFAULTS_PREFIX}${viewerId}`);
    if (!raw) return DEFAULT_CREATOR_RIGHTS_DRAFT;
    const parsed = JSON.parse(raw) as Partial<CreatorRightsDraft> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_CREATOR_RIGHTS_DRAFT;
    return {
      originalityKind: isOriginalityKind(parsed.originalityKind)
        ? parsed.originalityKind
        : DEFAULT_CREATOR_RIGHTS_DRAFT.originalityKind,
      licenseCode: isLicenseCode(parsed.licenseCode)
        ? parsed.licenseCode
        : DEFAULT_CREATOR_RIGHTS_DRAFT.licenseCode,
      allowReprint:
        typeof parsed.allowReprint === 'boolean'
          ? parsed.allowReprint
          : DEFAULT_CREATOR_RIGHTS_DRAFT.allowReprint,
      allowAiTraining:
        typeof parsed.allowAiTraining === 'boolean'
          ? parsed.allowAiTraining
          : DEFAULT_CREATOR_RIGHTS_DRAFT.allowAiTraining,
      firstPublishedNote: '',
      sourceAttribution: '',
      rightsStatement:
        typeof parsed.rightsStatement === 'string'
          ? parsed.rightsStatement.slice(0, 500)
          : '',
    };
  } catch {
    return DEFAULT_CREATOR_RIGHTS_DRAFT;
  }
}

/**
 * Persists the author's default originality & copyright preferences for future
 * new drafts on this device. Returns true when storage accepted the write.
 */
export function writeAuthorRightsDefaults(
  storage: StorageLike | null | undefined,
  viewerId: string | null | undefined,
  draft: CreatorRightsDraft,
): boolean {
  if (!storage || !viewerId) return false;
  try {
    storage.setItem(
      `${AUTHOR_RIGHTS_DEFAULTS_PREFIX}${viewerId}`,
      JSON.stringify({
        originalityKind: draft.originalityKind,
        licenseCode: draft.licenseCode,
        allowReprint: draft.allowReprint,
        allowAiTraining: draft.allowAiTraining,
        rightsStatement: draft.rightsStatement.slice(0, 500),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Compact one-line summary of the active originality & copyright terms shown
 * near the publish action so writers never publish without knowing their rights.
 */
export function formatRightsBadgeSummary(
  draft: Pick<CreatorRightsDraft, 'originalityKind' | 'licenseCode' | 'allowAiTraining'>,
): string {
  const shortLicense: Record<LicenseCode, string> = {
    ALL_RIGHTS_RESERVED: '保留所有权利',
    CC_BY_NC_ND_4_0: 'CC BY-NC-ND 4.0',
    CC_BY_NC_SA_4_0: 'CC BY-NC-SA 4.0',
    CC_BY_4_0: 'CC BY 4.0',
    CC0_1_0: 'CC0 1.0',
  };
  const parts = [
    originalityLabel(draft.originalityKind, 'zh-CN'),
    shortLicense[draft.licenseCode],
  ];
  if (!draft.allowAiTraining) {
    parts.push('谢绝 AI 训练');
  }
  return parts.join(' · ');
}
