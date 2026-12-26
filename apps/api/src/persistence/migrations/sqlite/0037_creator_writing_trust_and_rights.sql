-- Creator Writing Trust, Server-Side Manuscript Revisions, Originality Declarations
-- & Verifiable Authorship Timestamp Attestations (SQLite).

CREATE TABLE article_revisions (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'zh-TW', 'en')),
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  work_type TEXT NOT NULL DEFAULT 'other' CHECK (work_type IN ('novel', 'poetry', 'other')),
  content_json TEXT NOT NULL,
  plain_text TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  char_count INTEGER NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  content_sha256 TEXT NOT NULL,
  snapshot_reason TEXT NOT NULL CHECK (
    snapshot_reason IN ('autosave', 'manual_save', 'checkpoint', 'pre_publish', 'restore')
  ),
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (article_id, locale, revision_number)
);

CREATE INDEX article_revisions_article_locale_idx
  ON article_revisions (article_id, locale, revision_number DESC);

CREATE INDEX article_revisions_author_idx
  ON article_revisions (author_id, created_at DESC);

CREATE TABLE article_rights_declarations (
  article_id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  originality_kind TEXT NOT NULL DEFAULT 'original_first' CHECK (
    originality_kind IN ('original_first', 'original_repost', 'translation', 'adaptation')
  ),
  license_code TEXT NOT NULL DEFAULT 'ALL_RIGHTS_RESERVED' CHECK (
    license_code IN (
      'ALL_RIGHTS_RESERVED',
      'CC_BY_NC_ND_4_0',
      'CC_BY_NC_SA_4_0',
      'CC_BY_4_0',
      'CC0_1_0'
    )
  ),
  allow_reprint INTEGER NOT NULL DEFAULT 0 CHECK (allow_reprint IN (0, 1)),
  allow_ai_training INTEGER NOT NULL DEFAULT 0 CHECK (allow_ai_training IN (0, 1)),
  first_published_note TEXT NOT NULL DEFAULT '',
  source_attribution TEXT NOT NULL DEFAULT '',
  rights_statement TEXT NOT NULL DEFAULT '',
  declared_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX article_rights_declarations_author_idx
  ON article_rights_declarations (author_id, updated_at DESC);

CREATE INDEX article_rights_declarations_slug_idx
  ON article_rights_declarations (slug);

CREATE TABLE authorship_attestations (
  id TEXT PRIMARY KEY,
  certificate_code TEXT NOT NULL UNIQUE,
  article_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_display_name TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'zh-TW', 'en')),
  title TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  char_count INTEGER NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  originality_kind TEXT NOT NULL CHECK (
    originality_kind IN ('original_first', 'original_repost', 'translation', 'adaptation')
  ),
  license_code TEXT NOT NULL CHECK (
    license_code IN (
      'ALL_RIGHTS_RESERVED',
      'CC_BY_NC_ND_4_0',
      'CC_BY_NC_SA_4_0',
      'CC_BY_4_0',
      'CC0_1_0'
    )
  ),
  allow_ai_training INTEGER NOT NULL DEFAULT 0 CHECK (allow_ai_training IN (0, 1)),
  issued_at TEXT NOT NULL
);

CREATE INDEX authorship_attestations_article_idx
  ON authorship_attestations (article_id, issued_at DESC);

CREATE INDEX authorship_attestations_author_idx
  ON authorship_attestations (author_id, issued_at DESC);
