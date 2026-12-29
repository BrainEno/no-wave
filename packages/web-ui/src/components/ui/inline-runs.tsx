import type { JSX, ReactNode } from "react";
import {
  inlineSegments,
  type InlineMark,
  type InlineRun,
} from "@/lib/content-inline.ts";

/**
 * The read side of inline formatting, shared by the article body and the
 * comment body.
 *
 * The rules — which marks exist, what makes a link safe — live in
 * `lib/content-inline.ts`, so they can be tested without a browser. This file
 * only draws what that module decided.
 *
 * A link an author wrote is user-generated content, so it is marked as such:
 * `rel="ugc nofollow noreferrer"` and a new tab, exactly as the comment body
 * has always done it.
 */
const MARK_ELEMENTS: Record<InlineMark, keyof JSX.IntrinsicElements> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strikethrough: "s",
  code: "code",
};

function marked(content: ReactNode, marks: readonly InlineMark[], key: string): ReactNode {
  let child: ReactNode = content;
  for (const mark of marks) {
    const Element = MARK_ELEMENTS[mark];
    child = <Element key={`${key}-${mark}`}>{child}</Element>;
  }
  return child;
}

/**
 * Draw the runs of one block. `idPrefix` keeps the React keys unique when a
 * block carries several runs. Optional `renderText` transforms non-code,
 * non-link text segments (used by the literary footnote renderer so inline
 * links never nest `<a>` tags and code spans remain literal).
 */
export function InlineRuns({
  runs,
  idPrefix,
  renderText,
}: {
  runs: readonly InlineRun[];
  idPrefix: string;
  renderText?: (text: string, keyPrefix: string) => ReactNode;
}): ReactNode {
  return inlineSegments(runs).map((segment, index) => {
    const key = `${idPrefix}-${index}`;
    if (segment.kind === "link") {
      const child = marked(segment.text, segment.marks, key);
      return (
        <a
          key={key}
          href={segment.href}
          rel="ugc nofollow noreferrer"
          target="_blank"
        >
          {child}
        </a>
      );
    }
    const content =
      renderText && !segment.marks.includes("code")
        ? renderText(segment.text, key)
        : segment.text;
    const child = marked(content, segment.marks, key);
    return <span key={key}>{child}</span>;
  });
}
