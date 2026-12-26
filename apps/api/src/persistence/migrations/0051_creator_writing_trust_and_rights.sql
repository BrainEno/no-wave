-- Creator Writing Trust, Server-Side Manuscript Revisions, Originality Declarations
-- & Verifiable Authorship Timestamp Attestations (PostgreSQL).

CREATE TABLE article_revisions (
  id text PRIMARY KEY,
  article_id text NOT NULL,
  author_id text NOT NULL,
  locale text NOT NULL CHECK (locale IN ('zh-CN', 'zh-TW', 'en')),
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  title text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  work_type text NOT NULL DEFAULT 'other' CHECK (work_type IN ('novel', 'poetry', 'other')),
  content_json text NOT NULL,
  plain_text text NOT NULL DEFAULT '',
  word_count integer NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  char_count integer NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  content_sha256 text NOT NULL,
  snapshot_reason text NOT NULL CHECK (
    snapshot_reason IN ('autosave', 'manual_save', 'checkpoint', 'pre_publish', 'restore')
  ),
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  UNIQUE (article_id, locale, revision_number)
);

CREATE INDEX article_revisions_article_locale_idx
  ON article_revisions (article_id, locale, revision_number DESC);

CREATE INDEX article_revisions_author_idx
  ON article_revisions (author_id, created_at DESC);

CREATE TABLE article_rights_declarations (
  article_id text PRIMARY KEY,
  author_id text NOT NULL,
  slug text NOT NULL DEFAULT '',
  originality_kind text NOT NULL DEFAULT 'original_first' CHECK (
    originality_kind IN ('original_first', 'original_repost', 'translation', 'adaptation')
  ),
  license_code text NOT NULL DEFAULT 'ALL_RIGHTS_RESERVED' CHECK (
    license_code IN (
      'ALL_RIGHTS_RESERVED',
      'CC_BY_NC_ND_4_0',
      'CC_BY_NC_SA_4_0',
      'CC_BY_4_0',
      'CC0_1_0'
    )
  ),
  allow_reprint boolean NOT NULL DEFAULT false,
  allow_ai_training boolean NOT NULL DEFAULT false,
  first_published_note text NOT NULL DEFAULT '',
  source_attribution text NOT NULL DEFAULT '',
  rights_statement text NOT NULL DEFAULT '',
  declared_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX article_rights_declarations_author_idx
  ON article_rights_declarations (author_id, updated_at DESC);

CREATE INDEX article_rights_declarations_slug_idx
  ON article_rights_declarations (slug);

CREATE TABLE authorship_attestations (
  id text PRIMARY KEY,
  certificate_code text NOT NULL UNIQUE,
  article_id text NOT NULL,
  author_id text NOT NULL,
  author_display_name text NOT NULL DEFAULT '',
  locale text NOT NULL CHECK (locale IN ('zh-CN', 'zh-TW', 'en')),
  title text NOT NULL,
  content_sha256 text NOT NULL,
  payload_sha256 text NOT NULL,
  word_count integer NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  char_count integer NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  originality_kind text NOT NULL CHECK (
    originality_kind IN ('original_first', 'original_repost', 'translation', 'adaptation')
  ),
  license_code text NOT NULL CHECK (
    license_code IN (
      'ALL_RIGHTS_RESERVED',
      'CC_BY_NC_ND_4_0',
      'CC_BY_NC_SA_4_0',
      'CC_BY_4_0',
      'CC0_1_0'
    )
  ),
  allow_ai_training boolean NOT NULL DEFAULT false,
  issued_at timestamptz NOT NULL
);

CREATE INDEX authorship_attestations_article_idx
  ON authorship_attestations (article_id, issued_at DESC);

CREATE INDEX authorship_attestations_author_idx
  ON authorship_attestations (author_id, issued_at DESC);
