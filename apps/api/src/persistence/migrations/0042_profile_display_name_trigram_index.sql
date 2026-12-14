-- Make the profile directory search indexable, and make it fold the same way
-- on every provider (issue #438).
--
-- `GET /users` and `GET /authors` are public reads: anybody can ask the
-- database to look for a name in every profile on the site. The name was
-- matched with `position(needle in lower(name))`, which is a function call
-- over a column — no index can serve it, so every search was a full scan of
-- the profile table, and the search was the cheapest way for an
-- unauthenticated caller to make the database do a whole table's worth of
-- work.
--
-- The comparison is now written as a `LIKE` pattern over the folded name,
-- which `pg_trgm` can serve: the trigram index answers "which names contain
-- this term" without reading the table. The pattern is escaped by the
-- application, so `%` and `_` in a term are still literal characters — the
-- same answer the SQLite provider's `instr` gives.
--
-- **The fold is a collation, not the database's default.** `lower()` follows
-- the database's own collation, so on a `C` cluster it folds exactly `A`–`Z`
-- and on a UTF-8 cluster it folds the whole Unicode range. The SQLite
-- provider folds with `nw_fold` (JavaScript's `toLowerCase`, the Unicode
-- simple case mapping), so a `C`-collation PostgreSQL and SQLite disagreed
-- about `Éclair` and `éclair` — the same name, two answers, depending on how
-- the database was created. The ICU root collation below folds the same
-- characters in the same way **on every cluster**, so the two providers now
-- answer a search the same way.
--
-- `und-u-ks-level3` is ICU's default strength: accents stay significant
-- (`e` and `é` are different names) and case is folded. `LIKE` compares with
-- the collation's like-weights, so the match stays accent-sensitive exactly
-- as the SQLite provider's `instr` is.
--
-- The index is over the *expression* `lower(display_name COLLATE nw_unicode)`
-- rather than the column, because that is the expression the query compares.
-- An index on the bare column would not serve the query.
--
-- `user_id` gets the same treatment for the same reason: a reader may search
-- for the account id a public profile is addressed by, and that path was the
-- second half of the same full scan.
--
-- ICU is a build-time requirement of the PostgreSQL server. A server built
-- without it cannot provide the collation, and the migration says so in
-- words rather than failing with a collation lookup error.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_collation WHERE collprovider = 'i') THEN
    RAISE EXCEPTION
      'The profile directory search needs a PostgreSQL built with ICU support (--with-icu).';
  END IF;
END
$$;

CREATE COLLATION IF NOT EXISTS nw_unicode (provider = icu, locale = 'und-u-ks-level3');

-- The two indexes are dropped and rebuilt rather than created only when
-- missing: the index is over an *expression*, and an index that exists
-- under this name with another expression would keep the old plan forever.
--
-- They are dropped **in the schema of their table**, and that is the whole
-- point of the `DO` block: a migration may run against a schema other than
-- `public` (the replay tests create a disposable schema and put `public`
-- behind it in the search path), and an unqualified `DROP INDEX` resolves
-- through the search path — so it would drop the *other* schema's index and
-- leave this one stale.
DO $$
DECLARE
  profile_schema text;
BEGIN
  -- `to_regclass` resolves the name through the search path, so this is the
  -- table *this* migration created — the one in the schema being migrated —
  -- and not the same-named table of a schema that merely happens to be
  -- visible behind it.
  SELECT n.nspname INTO profile_schema
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
   WHERE c.oid = to_regclass('user_profile_translations');
  IF profile_schema IS NULL THEN
    RAISE EXCEPTION 'The profile directory search needs the profile tables to exist.';
  END IF;
  EXECUTE format('DROP INDEX IF EXISTS %I.user_profile_translations_display_name_trgm_idx', profile_schema);
  EXECUTE format('DROP INDEX IF EXISTS %I.user_profiles_user_id_trgm_idx', profile_schema);
END
$$;

CREATE INDEX user_profile_translations_display_name_trgm_idx
  ON user_profile_translations USING gin (lower(display_name COLLATE nw_unicode) gin_trgm_ops);

CREATE INDEX user_profiles_user_id_trgm_idx
  ON user_profiles USING gin (lower(user_id COLLATE nw_unicode) gin_trgm_ops);
