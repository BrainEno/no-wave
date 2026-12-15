import assert from "node:assert/strict";
import test from "node:test";
import { escapeSearchTerm, searchContainsPattern, searchPrefixPattern } from "./search-term.ts";

/**
 * A search term is a literal substring (#438).
 *
 * The PostgreSQL provider matches a term with a `LIKE` pattern, so that the
 * trigram index of migration 0042 can serve it — and a pattern gives `%` and
 * `_` a meaning a reader's term must not have. These helpers are what keep
 * `100%` a name that contains `100%` rather than a pattern that matches
 * everything.
 */
test("a term keeps the characters a pattern would interpret", () => {
  assert.equal(escapeSearchTerm("100%"), "100\\%");
  assert.equal(escapeSearchTerm("a_b"), "a\\_b");
  assert.equal(escapeSearchTerm("back\\slash"), "back\\\\slash");
  // The backslash is escaped first, so a term cannot escape what follows it.
  assert.equal(escapeSearchTerm("\\%"), "\\\\\\%");
  // A term without them is untouched.
  assert.equal(escapeSearchTerm("林晚"), "林晚");
  assert.equal(escapeSearchTerm(""), "");
});

test("the patterns are the two shapes a search needs", () => {
  assert.equal(searchContainsPattern("林晚"), "%林晚%");
  assert.equal(searchPrefixPattern("林晚"), "林晚%");
  assert.equal(searchContainsPattern("100%"), "%100\\%%");
  assert.equal(searchPrefixPattern("100%"), "100\\%%");
});
