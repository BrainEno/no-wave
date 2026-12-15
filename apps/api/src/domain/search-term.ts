/**
 * The one place a search term becomes a SQL pattern.
 *
 * This is a domain rule with a persistence expression: a term is a *literal*
 * substring, and the two providers express that differently — SQLite with
 * `instr`, PostgreSQL with a `LIKE` pattern it can serve from an index.
 *
 * The directory searches match a term *literally*: a reader who types `100%`
 * is looking for the name that contains `100%`, not for every name. The
 * substring functions that express that (`instr`, `position`) cannot use an
 * index, so the PostgreSQL provider writes the same comparison as a `LIKE`
 * pattern — and a `LIKE` pattern gives `%` and `_` a meaning they must not
 * have here.
 *
 * These helpers therefore escape the two characters a pattern would otherwise
 * interpret, and nothing else. The escaped term still matches the literal
 * characters: `\%` in a pattern is a percent sign, not a wildcard.
 *
 * The escape character is the backslash, and it is the one PostgreSQL's
 * `LIKE ... ESCAPE '\'` and SQLite's `LIKE ... ESCAPE '\'` agree on.
 *
 * The providers also have to **fold** the same way, or the same name is two
 * names. The fold is Unicode's default case conversion, and it is spelled
 * differently on each side: PostgreSQL with the ICU collation of migration
 * 0042, SQLite with the registered `nw_fold` function. Both fold a needle the
 * same way — {@link foldSearchTerm} — and both sort the folded name the same
 * way, so a directory reads the same in the same order on either provider.
 */

/** The escape character both providers' `LIKE` clauses use. */
export const LIKE_ESCAPE = "\\";

/**
 * The PostgreSQL collation that folds a name the way `nw_fold` does.
 *
 * `lower()` without an explicit collation follows the *database's* collation,
 * which folds exactly `A`–`Z` on a `C` cluster and the whole Unicode range on
 * a UTF-8 one — so the answer depended on how the database was created. The
 * ICU root collation folds the same characters in the same way everywhere.
 */
export const POSTGRES_FOLD_COLLATION = "nw_unicode";

/**
 * Fold a search term the way both providers fold the names they search.
 *
 * The mapping is Unicode's default case conversion (`toLowerCase`), not a
 * locale's: the names are stored as their author typed them, and the fold is
 * only ever a comparison key. A locale-sensitive fold would make the needle
 * and the column disagree about a letter — `toLocaleLowerCase("tr")` maps `I`
 * to a dotless `ı` — which is exactly the bug the plain mapping avoids.
 */
export function foldSearchTerm(term: string): string {
  return term.toLowerCase();
}

/**
 * The PostgreSQL expression that folds a column the way `nw_fold` does.
 *
 * The sort key adds `COLLATE "C"`: the ICU collation sorts by its own rules,
 * while SQLite sorts the folded name by its bytes, and a directory that reads
 * in a different order on each provider is a directory that pages differently.
 */
export function postgresFolded(column: string): string {
  return `lower(${column} COLLATE ${POSTGRES_FOLD_COLLATION})`;
}

/** The same folded value, ordered by bytes rather than by the collation's rules. */
export function postgresFoldedSortKey(column: string): string {
  return `(${postgresFolded(column)}) COLLATE "C"`;
}

/**
 * Escape the characters a `LIKE` pattern would otherwise interpret.
 *
 * The backslash itself is escaped first, so a term that contains one cannot
 * escape the characters that follow it.
 */
export function escapeSearchTerm(term: string): string {
  return term.replace(/[\\%_]/g, (character) => `${LIKE_ESCAPE}${character}`);
}

/** The pattern that matches a name containing the term. */
export function searchContainsPattern(term: string): string {
  return `%${escapeSearchTerm(term)}%`;
}

/** The pattern that matches a name starting with the term. */
export function searchPrefixPattern(term: string): string {
  return `${escapeSearchTerm(term)}%`;
}
