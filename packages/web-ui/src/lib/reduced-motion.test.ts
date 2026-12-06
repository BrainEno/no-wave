import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const cssUrl = new URL("../styles/globals.css", import.meta.url);

/**
 * The body of the `@media (prefers-reduced-motion: no-preference)` block.
 *
 * Brace matching, not a regular expression: the block nests `@keyframes` inside
 * itself, so the end of the block is not the first `}`.
 */
function noPreferenceBlock(css: string): string {
  const start = css.indexOf("@media (prefers-reduced-motion: no-preference)");
  assert.notEqual(start, -1, "the stylesheet keeps a reduced-motion opt-in block");
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, index);
    }
  }
  throw new Error("the reduced-motion opt-in block is never closed");
}

/**
 * The surfaces that fade in must only fade in for a reader who did not ask
 * for reduced motion.
 *
 * An entrance animation that fades a surface from transparent is not a
 * cosmetic detail: half way through the fade the surface is a *blend* of its
 * own colours and the page behind it, so anything that measures the rendered
 * colours — an accessibility scan, a contrast checker — reads a colour that
 * exists nowhere in the design. The notification panel's own text measured
 * 3.6:1 that way, against a designed 4.5:1, and the accessibility suite
 * failed on a panel that was perfectly legible to a human.
 *
 * The stylesheet already says this out loud — "动效：只在读者没有要求减少动态
 * 时出现" — so the entrance animations belong inside that block, with the
 * rest of the motion. This test is what keeps them there.
 */
test("the surfaces that fade in only animate when the reader has not asked for reduced motion", async () => {
  const css = await readFile(cssUrl, "utf8");
  const block = noPreferenceBlock(css);
  const outside = css.replace(block, "");

  for (const animation of ["nw-drop", "nw-curtain"]) {
    assert.match(
      block,
      new RegExp(`animation: ${animation}\\b`),
      `${animation} must still run for a reader who did not ask for reduced motion`,
    );
    assert.doesNotMatch(
      outside,
      new RegExp(`animation: ${animation}\\b`),
      `${animation} must not run for a reader who asked for reduced motion`,
    );
  }
  assert.match(block, /@keyframes nw-drop \{/, "the drop keyframes travel with the animation");
  assert.match(block, /@keyframes nw-curtain \{/, "the curtain keyframes travel with the animation");

  for (const selector of [
    ".nw-np",
    ".nw-menu",
    ".nw-desk-help",
    ".nw-reader-find form",
  ]) {
    assert.ok(
      block.includes(selector),
      `${selector} keeps its entrance animation inside the reduced-motion opt-in block`,
    );
  }
});
