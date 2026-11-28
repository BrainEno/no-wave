# Accessibility: what is covered and how it is proved

Status: active

This document is the accessibility bar. It says which surfaces the product
holds to it, what a blocking finding is, and where the proof lives. It exists
because the bar used to be re-decided per page: three surfaces were scanned
and the rest were not, and a bar that only applies to the pages somebody
remembered is not a bar.

The rule set itself is written once, in code, in
[`e2e/support/accessibility.ts`](../../e2e/support/accessibility.ts). This
document says why it is what it is; that file is what the tests run.

## The bar

A surface fails when an axe scan of the whole document reports:

| Finding                                           | Why it blocks                                                                                                                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| any violation with impact `serious` or `critical` | These are the findings that make a surface unusable for somebody rather than untidy: a control nobody can find, a name that lies about the control, a contrast that cannot be read. |
| `heading-order`                                   | A heading level that skips a step (an `h1` followed by an `h3`) breaks the outline a screen reader navigates by. The document can be read, but it cannot be _walked_.               |
| `page-has-heading-one`                            | A page without a level-one heading gives a reader no way to know what the page is. Every surface here is a document with a title, and the title is the heading.                     |

Nothing else blocks. A `moderate` finding that is not one of the two rules
above is reported by the scan but does not fail the build, because a bar that
fails for everything fails for nothing.

There is no per-surface relaxation anywhere: no axe rule is disabled, no
element is excluded, no `exclude` or `disableRules` option is passed to any
scan, and there is no known-issues list. A finding the product has decided to
live with is either fixed or written down here as an open question.

## The surfaces

Every surface the product owns is scanned. The list is written out in
[`e2e/accessibility.spec.ts`](../../e2e/accessibility.spec.ts) rather than
generated from the route table, because a generated list would scan whatever
the router happens to have, and a forgotten surface would be indistinguishable
from a passing one.

| Group          | Surfaces                                                                                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public reading | home (both languages), archive, search, tag index, tag detail, category index, category detail, author directory, author profile, article (both languages, with the comment composer present) |
| Accounts       | sign-in, forgot password, reset password, verify email, account, reading shelf                                                                                                                |
| Private        | conversation list, message thread, notifications, following feed                                                                                                                              |
| Writing        | writing desk, work library, media library, Notion import, collections, overlap, terms, cadence, parallel, merge, vault, featured shelf                                                        |
| Overlays       | mobile menu, notification panel, the editor's link prompt, the destructive-action confirmation                                                                                                |

Two surfaces cannot be reached the way a reader reaches them, and the scan
says so rather than pretending otherwise:

- **A category detail page.** A category is an editorial structure and the API
  has no route that creates one — that decision is still open (U-01 in the
  [unresolved behaviour register](../audit/unresolved-product-behavior.md)).
  The scan writes the category row into the private database of its own stack,
  which is what the editorial tool would eventually do.
- **A private surface.** The private surfaces need a signed-in reader, so the
  scan opens an account the way a reader does, through the sign-in form.

## Beyond the scan

A scan cannot see everything an accessibility bar has to cover, so three more
checks run beside it, in the same file:

- **The first keyboard stop.** On the home page, an article page and the
  writing desk, the first `Tab` reaches the skip link, and the link moves the
  focus to the `main` landmark.
- **Touch targets.** The navigation, the reader settings, the author link, the
  comment toolbar, the mobile menu, the follow control and the editor's
  formatting toolbar are at least 44 by 44 CSS pixels, at both a desktop and a
  phone width.
- **Nameable controls.** The brand rail's accessible name contains its visible
  text in both languages, and the editor's formatting controls are named for a
  screen reader.

## What is still not covered

- **Screen-reader passes.** Everything here is an automated scan of the
  accessibility tree. What a screen reader _says_ — the order, the wording, the
  announcements — is still a manual check, and the phase-gate disposition
  records it as an open gap.
- **The comment editor's IME composition.** The editor's keyboard operation is
  covered (`e2e/comment-formatting.spec.ts`); the composition events of a real
  input method are not, and the phase-gate disposition records that too.
- **Zoom and forced colours.** The scans run at the default colour scheme and
  the default zoom. A browser's own zoom and a forced-colours theme change
  what a reader sees, and no scan here proves either.

## Why a scan is not the whole answer

An axe scan reads the accessibility tree. It cannot tell whether a control's
name is the name a reader would use, whether a heading describes the section
it introduces, or whether a dialog returns the focus where it came from. Those
questions are answered by the journeys around this one — the editor contract,
the comment journey, the save-and-reload journey — and by reading the screen.
What this document fixes is the part that can be decided by the repository: the
same bar, on the same list of surfaces, with the same rule set, proved by a
test that fails when a surface breaks.
