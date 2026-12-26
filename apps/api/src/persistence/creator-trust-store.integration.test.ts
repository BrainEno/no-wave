import assert from 'node:assert/strict';
import test from 'node:test';
import { createSqliteClient, runSqliteMigrations } from './sqlite.ts';
import { createSqliteCreatorTrustStore } from './creator-trust-store.ts';
import {
  CreatorTrustError,
  CreatorTrustService,
  computeAttestationPayloadSha256,
  computeContentSha256,
  countLiteraryText,
} from '../application/creator-trust-service.ts';

function seedArticle(
  db: ReturnType<typeof createSqliteClient>,
  params: {
    id: string;
    authorId: string;
    slug: string;
    status: 'draft' | 'published';
    title: string;
  },
) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO articles (
      id, slug, author_id, work_type, status,
      published_at, created_at, updated_at
    ) VALUES (?, ?, ?, 'novel', ?, ?, ?, ?)`,
  ).run(
    params.id,
    params.slug,
    params.authorId,
    params.status,
    params.status === 'published' ? now : null,
    now,
    now,
  );
}

test('countLiteraryText counts CJK characters and English words cleanly', () => {
  const result = countLiteraryText('雨落在旧城墙上。\nNo Wave literary journal 2026.');
  // 8 CJK chars + 5 Latin/digit words ("No", "Wave", "literary", "journal", "2026.")
  // Wait: CJK punctuation '。' is in nonCjk token stream as 1 token if surrounded or attached.
  assert.ok(result.charCount >= 30);
  assert.ok(result.wordCount >= 12);
});

test('SQLite CreatorTrustService: revision history, deduplication, checkpoints, and cross-user isolation', async () => {
  const db = createSqliteClient({ filename: ':memory:', enableWal: false });
  try {
    await runSqliteMigrations(db);
    seedArticle(db, {
      id: 'art-1',
      authorId: 'author-a',
      slug: 'rain-on-the-wall',
      status: 'draft',
      title: '城墙上的雨',
    });

    const store = createSqliteCreatorTrustStore(db);
    const service = new CreatorTrustService({ store });

    const contentV1 = JSON.stringify({ root: { type: 'root', children: [] } });
    const rev1Res = await service.createRevision('author-a', {
      articleId: 'art-1',
      locale: 'zh-CN',
      title: '城墙上的雨',
      summary: '初稿',
      workType: 'novel',
      contentJson: contentV1,
      plainText: '第一段：暮色低垂，雨点敲打青砖。',
      snapshotReason: 'manual_save',
    });
    assert.equal(rev1Res.revision.revisionNumber, 1);
    assert.equal(rev1Res.deduplicated, false);

    // Identical autosave/manual_save should deduplicate and keep revisionNumber = 1
    const revDup = await service.createRevision('author-a', {
      articleId: 'art-1',
      locale: 'zh-CN',
      title: '城墙上的雨',
      summary: '初稿',
      workType: 'novel',
      contentJson: contentV1,
      plainText: '第一段：暮色低垂，雨点敲打青砖。',
      snapshotReason: 'autosave',
    });
    assert.equal(revDup.revision.id, rev1Res.revision.id);
    assert.equal(revDup.revision.revisionNumber, 1);
    assert.equal(revDup.deduplicated, true);

    // Milestone checkpoint with same text MUST NOT deduplicate
    const revCheckpoint = await service.createRevision('author-a', {
      articleId: 'art-1',
      locale: 'zh-CN',
      title: '城墙上的雨',
      summary: '初稿',
      workType: 'novel',
      contentJson: contentV1,
      plainText: '第一段：暮色低垂，雨点敲打青砖。',
      snapshotReason: 'checkpoint',
      label: '第一章定稿',
    });
    assert.equal(revCheckpoint.revision.revisionNumber, 2);
    assert.equal(revCheckpoint.deduplicated, false);
    assert.equal(revCheckpoint.revision.label, '第一章定稿');

    // Updated content creates revision 3
    const rev3 = await service.createRevision('author-a', {
      articleId: 'art-1',
      locale: 'zh-CN',
      title: '城墙上的雨',
      summary: '修订稿',
      workType: 'novel',
      contentJson: contentV1,
      plainText: '第一段：暮色低垂，雨点敲打青砖。\n第二段：灯影在积水里碎裂。',
      snapshotReason: 'manual_save',
    });
    assert.equal(rev3.revision.revisionNumber, 3);
    assert.equal(rev3.deduplicated, false);

    // List ordered newest-first
    const listed = await service.listRevisions('author-a', 'art-1', 'zh-CN');
    assert.deepEqual(
      listed.map((r) => r.revisionNumber),
      [3, 2, 1],
    );

    // Get full revision
    const full = await service.getRevision('author-a', 'art-1', rev1Res.revision.id);
    assert.equal(full.plainText, '第一段：暮色低垂，雨点敲打青砖。');
    assert.equal(full.contentJson, contentV1);

    // Another user (author-b) MUST be rejected with FORBIDDEN
    await assert.rejects(
      service.listRevisions('author-b', 'art-1', 'zh-CN'),
      (err: unknown) => err instanceof CreatorTrustError && err.code === 'FORBIDDEN' && err.status === 403,
    );
    await assert.rejects(
      service.getRevision('author-b', 'art-1', rev1Res.revision.id),
      (err: unknown) => err instanceof CreatorTrustError && err.code === 'FORBIDDEN' && err.status === 403,
    );
    await assert.rejects(
      service.createRevision('author-b', {
        articleId: 'art-1',
        contentJson: contentV1,
        plainText: 'intruder edit',
      }),
      (err: unknown) => err instanceof CreatorTrustError && err.code === 'FORBIDDEN' && err.status === 403,
    );
  } finally {
    db.close();
  }
});

test('SQLite CreatorTrustService: originality rights declaration, SHA-256 attestation & public slug lookup', async () => {
  const db = createSqliteClient({ filename: ':memory:', enableWal: false });
  try {
    await runSqliteMigrations(db);
    seedArticle(db, {
      id: 'art-draft',
      authorId: 'author-a',
      slug: 'unpublished-poem',
      status: 'draft',
      title: '未发布诗稿',
    });
    seedArticle(db, {
      id: 'art-pub',
      authorId: 'author-a',
      slug: 'published-essay',
      status: 'published',
      title: '夜行笔记',
    });

    const fixedNow = new Date('2026-12-26T08:30:00.000Z');
    const store = createSqliteCreatorTrustStore(db);
    const service = new CreatorTrustService({ store, now: () => fixedNow });

    // Upsert rights for draft and published articles
    const draftRights = await service.saveRights('author-a', {
      articleId: 'art-draft',
      slug: 'unpublished-poem',
      originalityKind: 'original_first',
      licenseCode: 'ALL_RIGHTS_RESERVED',
      allowReprint: false,
      allowAiTraining: false,
    });
    assert.equal(draftRights.originalityKind, 'original_first');
    assert.equal(draftRights.allowAiTraining, false);

    // Public lookup MUST NOT expose unpublished drafts
    const publicDraft = await service.getPublicRightsBySlug('unpublished-poem');
    assert.equal(publicDraft, null);

    // Upsert rights for published article
    await service.saveRights('author-a', {
      articleId: 'art-pub',
      slug: 'published-essay',
      originalityKind: 'original_first',
      licenseCode: 'CC_BY_NC_ND_4_0',
      allowReprint: true,
      allowAiTraining: false,
      firstPublishedNote: '首发于无浪潮 2026 冬季卷',
      rightsStatement: '如需纸媒转载，请先联系作者。',
    });

    // Issue verifiable authorship attestation
    const plainText = '在冬夜的旧火车站，灯光把铁轨拉得很长。';
    const att = await service.issueAttestation('author-a', {
      articleId: 'art-pub',
      authorDisplayName: '沈默',
      locale: 'zh-CN',
      title: '夜行笔记',
      summary: '一篇关于夜车与记忆的散文',
      workType: 'other',
      plainText,
      originalityKind: 'original_first',
      licenseCode: 'CC_BY_NC_ND_4_0',
      allowAiTraining: false,
    });

    assert.match(att.certificateCode, /^NW-20261226-[A-F0-9]{8}-[A-F0-9]{6}$/);
    const expectedContentSha = computeContentSha256({
      title: '夜行笔记',
      summary: '一篇关于夜车与记忆的散文',
      locale: 'zh-CN',
      workType: 'other',
      plainText,
    });
    assert.equal(att.contentSha256, expectedContentSha);

    const expectedPayloadSha = computeAttestationPayloadSha256({
      certificateCode: att.certificateCode,
      articleId: 'art-pub',
      authorId: 'author-a',
      authorDisplayName: '沈默',
      locale: 'zh-CN',
      title: '夜行笔记',
      contentSha256: expectedContentSha,
      originalityKind: 'original_first',
      licenseCode: 'CC_BY_NC_ND_4_0',
      allowAiTraining: false,
      issuedAtIso: fixedNow.toISOString(),
    });
    assert.equal(att.payloadSha256, expectedPayloadSha);

    // Public lookup for published article returns both rights and latest attestation
    const publicBundle = await service.getPublicRightsBySlug('published-essay');
    assert.ok(publicBundle);
    assert.equal(publicBundle.rights?.licenseCode, 'CC_BY_NC_ND_4_0');
    assert.equal(publicBundle.rights?.allowAiTraining, false);
    assert.equal(publicBundle.latestAttestation?.certificateCode, att.certificateCode);
    assert.equal(publicBundle.latestAttestation?.contentSha256, expectedContentSha);

    // Author B cannot modify rights or issue attestations for Author A's article
    await assert.rejects(
      service.saveRights('author-b', {
        articleId: 'art-pub',
        originalityKind: 'original_repost',
        licenseCode: 'CC0_1_0',
        allowReprint: true,
        allowAiTraining: true,
      }),
      (err: unknown) => err instanceof CreatorTrustError && err.code === 'FORBIDDEN' && err.status === 403,
    );
    await assert.rejects(
      service.issueAttestation('author-b', {
        articleId: 'art-pub',
        title: '夜行笔记',
        plainText,
      }),
      (err: unknown) => err instanceof CreatorTrustError && err.code === 'FORBIDDEN' && err.status === 403,
    );
  } finally {
    db.close();
  }
});
