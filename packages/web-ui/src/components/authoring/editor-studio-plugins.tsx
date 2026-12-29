import { useEffect, type RefObject } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $isCodeNode } from "@lexical/code";
import {
  $getRoot,
  $isTextNode,
  COMMAND_PRIORITY_LOW,
  SELECTION_CHANGE_COMMAND,
  type ElementNode,
  type LexicalNode,
} from "lexical";
import {
  polishWithSelectedRules,
  type QuoteStyle,
  type TypographyRuleId,
} from "@/lib/editorial/typography-polisher.ts";

/**
 * Typewriter Centering Scroll Plugin: keeps the active caret line comfortably
 * positioned around 42% of the viewport height while typing, without fighting
 * IME composition or reduced-motion preferences.
 */
export function TypewriterScrollPlugin({ enabled }: { enabled: boolean }) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!enabled) return;

    function recenterCaret() {
      if (editor.isComposing()) return;
      const domSelection = window.getSelection();
      if (
        !domSelection ||
        domSelection.rangeCount === 0 ||
        !domSelection.isCollapsed
      ) {
        return;
      }
      const rootEl = editor.getRootElement();
      if (!rootEl || !rootEl.contains(domSelection.anchorNode)) return;

      const range = domSelection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.top === 0 && rect.bottom === 0)) return;

      const targetY = window.innerHeight * 0.42;
      const delta = rect.top - targetY;
      if (Math.abs(delta) < 36) return;

      const reduced = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      window.scrollBy({
        top: delta,
        behavior: reduced ? "auto" : "smooth",
      });
    }

    const unregUpdate = editor.registerUpdateListener(
      ({ dirtyElements, dirtyLeaves }) => {
        if (dirtyElements.size > 0 || dirtyLeaves.size > 0) {
          requestAnimationFrame(recenterCaret);
        }
      },
    );
    const unregSel = editor.registerCommand(
      SELECTION_CHANGE_COMMAND,
      () => {
        requestAnimationFrame(recenterCaret);
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );

    return () => {
      unregUpdate();
      unregSel();
    };
  }, [editor, enabled]);

  return null;
}

export interface TypographyPolisherHandle {
  apply(
    enabledRules: ReadonlySet<TypographyRuleId>,
    quoteStyle: QuoteStyle,
    preserveLeadingIndent: boolean,
  ): number;
}

function collectEditableTextNodes(node: LexicalNode, out: LexicalNode[]): void {
  if ($isCodeNode(node)) return;
  if ($isTextNode(node)) {
    out.push(node);
    return;
  }
  if ("getChildren" in node && typeof node.getChildren === "function") {
    const children = (node as ElementNode).getChildren();
    for (const child of children) {
      collectEditableTextNodes(child, out);
    }
  }
}

/**
 * Exposes a Lexical-safe typography polisher handle that rewrites only non-code
 * TextNodes inside a single undoable editor.update() transaction.
 */
export function TypographyPolisherPlugin({
  actionsRef,
}: {
  actionsRef: RefObject<TypographyPolisherHandle | null>;
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    actionsRef.current = {
      apply(enabledRules, quoteStyle, preserveLeadingIndent) {
        let totalApplied = 0;
        editor.update(() => {
          const root = $getRoot();
          const nodes: LexicalNode[] = [];
          collectEditableTextNodes(root, nodes);
          for (const node of nodes) {
            if (!$isTextNode(node)) continue;
            const before = node.getTextContent();
            if (!before) continue;
            const report = polishWithSelectedRules(
              before,
              enabledRules,
              quoteStyle,
              preserveLeadingIndent,
            );
            if (report.totalChanges > 0 && report.polishedText !== before) {
              node.setTextContent(report.polishedText);
              totalApplied += report.totalChanges;
            }
          }
        });
        return totalApplied;
      },
    };
    return () => {
      actionsRef.current = null;
    };
  }, [editor, actionsRef]);

  return null;
}
