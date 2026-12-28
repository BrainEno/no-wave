import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $createCodeNode, $isCodeNode } from "@lexical/code";
import { $isLinkNode } from "@lexical/link";
import {
  $isListNode,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
} from "@lexical/list";
import {
  $createHeadingNode,
  $createQuoteNode,
  $isHeadingNode,
  $isQuoteNode,
} from "@lexical/rich-text";
import { $setBlocksType } from "@lexical/selection";
import {
  $createParagraphNode,
  $createTextNode,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  FORMAT_TEXT_COMMAND,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  SELECTION_CHANGE_COMMAND,
  type ElementNode,
} from "lexical";
import {
  matchBlockMarkdownTrigger,
  matchInlineMarkdownTrigger,
} from "@/lib/editor-markdown-shortcuts.ts";
import {
  filterSlashCommands,
  matchSlashQuery,
  type SlashCommandId,
} from "@/lib/editor-slash-commands.ts";
import { countTextWords } from "@/lib/writing-autosave.ts";
import { FLOATING_TOOLBAR_COPY, SLASH_MENU_COPY } from "@/lib/creator-desk-copy.ts";

export type ActiveBlockType =
  | "paragraph"
  | "h2"
  | "h3"
  | "h4"
  | "quote"
  | "ul"
  | "ol"
  | "code";

export interface EditorFormatState {
  readonly blockType: ActiveBlockType;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikethrough: boolean;
  readonly code: boolean;
  readonly link: boolean;
}

export const INITIAL_EDITOR_FORMAT_STATE: EditorFormatState = {
  blockType: "paragraph",
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  code: false,
  link: false,
};

function sameFormatState(a: EditorFormatState, b: EditorFormatState): boolean {
  return (
    a.blockType === b.blockType &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strikethrough === b.strikethrough &&
    a.code === b.code &&
    a.link === b.link
  );
}

/**
 * Syncs live formatting state (#506), selection word count (#508), and
 * Paragraph Spotlight active-block attribute (#509) in a single Lexical listener.
 */
export function EditorFormatSyncPlugin({
  spotlightMode,
  onFormatChange,
  onSelectionWordsChange,
}: {
  spotlightMode: boolean;
  onFormatChange(state: EditorFormatState): void;
  onSelectionWordsChange(words: number): void;
}) {
  const [editor] = useLexicalComposerContext();
  const lastFormatRef = useRef<EditorFormatState>(INITIAL_EDITOR_FORMAT_STATE);
  const lastWordsRef = useRef(0);
  const activeBlockElRef = useRef<HTMLElement | null>(null);

  const clearSpotlightAttr = useCallback(() => {
    if (activeBlockElRef.current) {
      activeBlockElRef.current.removeAttribute("data-active-block");
      activeBlockElRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!spotlightMode) {
      clearSpotlightAttr();
    }
    return clearSpotlightAttr;
  }, [spotlightMode, clearSpotlightAttr]);

  const sync = useCallback(() => {
    editor.getEditorState().read(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) {
        if (lastWordsRef.current !== 0) {
          lastWordsRef.current = 0;
          onSelectionWordsChange(0);
        }
        return;
      }

      const anchorNode = selection.anchor.getNode();
      const topLevel =
        anchorNode.getKey() === "root"
          ? anchorNode
          : anchorNode.getTopLevelElementOrThrow();

      let blockType: ActiveBlockType = "paragraph";
      if ($isHeadingNode(topLevel)) {
        const tag = topLevel.getTag();
        if (tag === "h2" || tag === "h3" || tag === "h4") {
          blockType = tag;
        }
      } else if ($isQuoteNode(topLevel)) {
        blockType = "quote";
      } else if ($isListNode(topLevel)) {
        blockType = topLevel.getListType() === "number" ? "ol" : "ul";
      } else if ($isCodeNode(topLevel)) {
        blockType = "code";
      }

      const parent = anchorNode.getParent();
      const link = $isLinkNode(anchorNode) || (parent !== null && $isLinkNode(parent));

      const nextFormat: EditorFormatState = {
        blockType,
        bold: selection.hasFormat("bold"),
        italic: selection.hasFormat("italic"),
        underline: selection.hasFormat("underline"),
        strikethrough: selection.hasFormat("strikethrough"),
        code: selection.hasFormat("code"),
        link,
      };

      if (!sameFormatState(lastFormatRef.current, nextFormat)) {
        lastFormatRef.current = nextFormat;
        onFormatChange(nextFormat);
      }

      const nextWords = selection.isCollapsed()
        ? 0
        : countTextWords(selection.getTextContent());
      if (lastWordsRef.current !== nextWords) {
        lastWordsRef.current = nextWords;
        onSelectionWordsChange(nextWords);
      }

      if (spotlightMode && topLevel.getKey() !== "root") {
        const el = editor.getElementByKey(topLevel.getKey());
        if (el !== activeBlockElRef.current) {
          if (activeBlockElRef.current) {
            activeBlockElRef.current.removeAttribute("data-active-block");
          }
          if (el) {
            el.setAttribute("data-active-block", "true");
          }
          activeBlockElRef.current = el;
        }
      }
    });
  }, [editor, spotlightMode, onFormatChange, onSelectionWordsChange]);

  useEffect(() => {
    const unregisterUpdate = editor.registerUpdateListener(() => {
      sync();
    });
    const unregisterSelection = editor.registerCommand(
      SELECTION_CHANGE_COMMAND,
      () => {
        sync();
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );
    sync();
    return () => {
      unregisterUpdate();
      unregisterSelection();
    };
  }, [editor, sync]);

  return null;
}

/**
 * Live Markdown typing shortcuts (#505):
 * Converts `## `, `### `, `#### `, `> `, `- `, `* `, `1. `, ```` ``` ````,
 * `**bold**`, `*italic*`, `` `code` ``, and `~~strike~~` while respecting IME.
 */
export function MarkdownShortcutsPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    return editor.registerUpdateListener(({ editorState, dirtyLeaves, tags }) => {
      if (dirtyLeaves.size === 0 || tags.has("historic") || tags.has("markdown-shortcut")) {
        return;
      }
      if (editor.isComposing()) return;

      let pendingAction: (() => void) | null = null;

      editorState.read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
        const anchorNode = selection.anchor.getNode();
        if (!$isTextNode(anchorNode)) return;

        const offset = selection.anchor.offset;
        const text = anchorNode.getTextContent();
        const beforeCaret = text.slice(0, offset);
        const topLevel = anchorNode.getTopLevelElement();

        // 1. Block-level Markdown prefix at the beginning of a plain paragraph
        if (
          topLevel &&
          $isParagraphNode(topLevel) &&
          topLevel.getFirstChild() === anchorNode &&
          offset === text.length
        ) {
          const blockMatch = matchBlockMarkdownTrigger(text);
          if (blockMatch) {
            const nodeKey = anchorNode.getKey();
            pendingAction = () => {
              editor.update(
                () => {
                  const sel = $getSelection();
                  if (!$isRangeSelection(sel)) return;
                  const node = sel.anchor.getNode();
                  if (!$isTextNode(node) || node.getKey() !== nodeKey) return;
                  node.setTextContent(blockMatch.remainder);
                  node.select(blockMatch.remainder.length, blockMatch.remainder.length);

                  const freshSelection = $getSelection();
                  if (!$isRangeSelection(freshSelection)) return;

                  if (blockMatch.kind === "h2" || blockMatch.kind === "h3" || blockMatch.kind === "h4") {
                    $setBlocksType(freshSelection, () => $createHeadingNode(blockMatch.kind as "h2" | "h3" | "h4"));
                  } else if (blockMatch.kind === "quote") {
                    $setBlocksType(freshSelection, () => $createQuoteNode());
                  } else if (blockMatch.kind === "code") {
                    $setBlocksType(freshSelection, () => $createCodeNode());
                  } else if (blockMatch.kind === "ul") {
                    editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined);
                  } else if (blockMatch.kind === "ol") {
                    editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
                  }
                },
                { tag: "markdown-shortcut" },
              );
            };
            return;
          }
        }

        // 2. Inline Markdown delimiter pair ending right at the caret
        if (topLevel && $isCodeNode(topLevel)) return;
        const inlineMatch = matchInlineMarkdownTrigger(beforeCaret);
        if (inlineMatch) {
          const nodeKey = anchorNode.getKey();
          pendingAction = () => {
            editor.update(
              () => {
                const sel = $getSelection();
                if (!$isRangeSelection(sel)) return;
                const node = sel.anchor.getNode();
                if (!$isTextNode(node) || node.getKey() !== nodeKey) return;
                const full = node.getTextContent();
                const prefix = full.slice(0, inlineMatch.matchStart);
                const suffix = full.slice(inlineMatch.matchEnd);

                const formatted = $createTextNode(inlineMatch.content);
                formatted.toggleFormat(inlineMatch.format);
                const trailing = $createTextNode(suffix);

                if (prefix.length > 0) {
                  node.setTextContent(prefix);
                  node.insertAfter(formatted);
                } else {
                  node.replace(formatted);
                }
                formatted.insertAfter(trailing);
                trailing.select(0, 0);
              },
              { tag: "markdown-shortcut" },
            );
          };
        }
      });

      if (pendingAction) {
        queueMicrotask(pendingAction);
      }
    });
  }, [editor]);

  return null;
}

/**
 * Restrained, ink-styled floating selection formatting toolbar (#506).
 * Positioned above non-collapsed text selections using CSS custom properties.
 */
export function FloatingFormatToolbar({
  shellRef,
  formatState,
  onRequestLink,
}: {
  shellRef: RefObject<HTMLDivElement | null>;
  formatState: EditorFormatState;
  onRequestLink(): void;
}) {
  const [editor] = useLexicalComposerContext();
  const barRef = useRef<HTMLDivElement | null>(null);
  const coordsRef = useRef<{ top: number; left: number; placement: "above" | "below" } | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: "above" | "below" } | null>(null);

  const commitCoords = useCallback(
    (next: { top: number; left: number; placement: "above" | "below" } | null) => {
      coordsRef.current = next;
      setCoords(next);
    },
    [],
  );

  const updatePosition = useCallback(() => {
    const shell = shellRef.current;
    if (!shell || typeof window === "undefined" || editor.isComposing()) {
      commitCoords(null);
      return;
    }

    let hasSelection = false;
    editor.getEditorState().read(() => {
      const sel = $getSelection();
      if ($isRangeSelection(sel) && !sel.isCollapsed() && sel.getTextContent().trim().length > 0) {
        hasSelection = true;
      }
    });

    if (!hasSelection) {
      commitCoords(null);
      return;
    }

    const domSelection = window.getSelection();
    if (!domSelection || domSelection.rangeCount === 0 || domSelection.isCollapsed) {
      commitCoords(null);
      return;
    }

    const range = domSelection.getRangeAt(0);
    if (!shell.contains(range.commonAncestorContainer)) {
      commitCoords(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      commitCoords(null);
      return;
    }

    const halfWidth = Math.min(165, shellRect.width / 2 - 8);
    const centerX = rect.left - shellRect.left + rect.width / 2;
    const clampedX = Math.max(halfWidth, Math.min(shellRect.width - halfWidth, centerX));
    const roomAbove = rect.top - shellRect.top;
    const placement: "above" | "below" = roomAbove < 52 ? "below" : "above";
    const top =
      placement === "above"
        ? Math.max(8, roomAbove - 46)
        : Math.max(8, rect.bottom - shellRect.top + 8);
    commitCoords({ top, left: clampedX, placement });
  }, [editor, shellRef, commitCoords]);

  useEffect(() => {
    const unregUpdate = editor.registerUpdateListener(() => updatePosition());
    const unregSelection = editor.registerCommand(
      SELECTION_CHANGE_COMMAND,
      () => {
        updatePosition();
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );
    const unregEsc = editor.registerCommand(
      KEY_ESCAPE_COMMAND,
      () => {
        if (coordsRef.current) {
          commitCoords(null);
          return true;
        }
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );
    const onMouseUp = () => updatePosition();
    const onResize = () => {
      if (coordsRef.current) updatePosition();
    };
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      unregUpdate();
      unregSelection();
      unregEsc();
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("resize", onResize);
    };
  }, [editor, updatePosition, commitCoords]);

  useEffect(() => {
    const el = barRef.current;
    if (!el || !coords) return;
    el.style.setProperty("--nw-float-top", `${Math.round(coords.top)}px`);
    el.style.setProperty("--nw-float-left", `${Math.round(coords.left)}px`);
  }, [coords]);

  const setBlock = useCallback(
    (createNode: () => ElementNode) => {
      editor.update(() => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) $setBlocksType(selection, createNode);
      });
    },
    [editor],
  );

  if (!coords) return null;

  return (
    <div
      ref={barRef}
      className="nw-floating-toolbar"
      data-placement={coords.placement}
      role="toolbar"
      aria-label={FLOATING_TOOLBAR_COPY.ariaLabel}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.bold}
        title={FLOATING_TOOLBAR_COPY.bold}
        aria-pressed={formatState.bold}
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold")}
      >
        <strong aria-hidden="true">B</strong>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.italic}
        title={FLOATING_TOOLBAR_COPY.italic}
        aria-pressed={formatState.italic}
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "italic")}
      >
        <em aria-hidden="true">I</em>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.underline}
        title={FLOATING_TOOLBAR_COPY.underline}
        aria-pressed={formatState.underline}
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "underline")}
      >
        <u aria-hidden="true">U</u>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.strikethrough}
        title={FLOATING_TOOLBAR_COPY.strikethrough}
        aria-pressed={formatState.strikethrough}
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "strikethrough")}
      >
        <s aria-hidden="true">S</s>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.inlineCode}
        title={FLOATING_TOOLBAR_COPY.inlineCode}
        aria-pressed={formatState.code}
        onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "code")}
      >
        <span aria-hidden="true">&lt;/&gt;</span>
      </button>
      <span className="nw-floating-sep" aria-hidden="true" />
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.link}
        title={FLOATING_TOOLBAR_COPY.link}
        aria-pressed={formatState.link}
        onClick={onRequestLink}
      >
        <span aria-hidden="true">↗</span>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.quote}
        title={FLOATING_TOOLBAR_COPY.quote}
        aria-pressed={formatState.blockType === "quote"}
        onClick={() =>
          setBlock(() =>
            formatState.blockType === "quote" ? $createParagraphNode() : $createQuoteNode(),
          )
        }
      >
        <span aria-hidden="true">“</span>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.h2}
        title={FLOATING_TOOLBAR_COPY.h2}
        aria-pressed={formatState.blockType === "h2"}
        onClick={() =>
          setBlock(() =>
            formatState.blockType === "h2" ? $createParagraphNode() : $createHeadingNode("h2"),
          )
        }
      >
        <span aria-hidden="true">H2</span>
      </button>
      <button
        type="button"
        aria-label={FLOATING_TOOLBAR_COPY.h3}
        title={FLOATING_TOOLBAR_COPY.h3}
        aria-pressed={formatState.blockType === "h3"}
        onClick={() =>
          setBlock(() =>
            formatState.blockType === "h3" ? $createParagraphNode() : $createHeadingNode("h3"),
          )
        }
      >
        <span aria-hidden="true">H3</span>
      </button>
    </div>
  );
}

/**
 * Keyboard-first slash command menu (`/`) with bilingual filtering (#507).
 */
export function SlashCommandPlugin({
  shellRef,
  onRequestLink,
  onRequestImage,
}: {
  shellRef: RefObject<HTMLDivElement | null>;
  onRequestLink(): void;
  onRequestImage(): void;
}) {
  const [editor] = useLexicalComposerContext();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuState, setMenuState] = useState<{
    query: string;
    nodeKey: string;
    top: number;
    left: number;
    placement: "above" | "below";
  } | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const items = useMemo(
    () => (menuState ? filterSlashCommands(menuState.query) : []),
    [menuState],
  );

  const safeSelectedIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1);

  const executeCommand = useCallback(
    (id: SlashCommandId) => {
      const activeNodeKey = menuState?.nodeKey;
      setMenuState(null);
      setSelectedIndex(0);

      editor.update(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        const node = selection.anchor.getNode();
        if ($isTextNode(node) && (!activeNodeKey || node.getKey() === activeNodeKey)) {
          node.setTextContent("");
          node.select(0, 0);
        }
        const fresh = $getSelection();
        if (!$isRangeSelection(fresh)) return;

        if (id === "h2" || id === "h3" || id === "h4") {
          $setBlocksType(fresh, () => $createHeadingNode(id));
        } else if (id === "quote") {
          $setBlocksType(fresh, () => $createQuoteNode());
        } else if (id === "code") {
          $setBlocksType(fresh, () => $createCodeNode());
        } else if (id === "ul") {
          editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined);
        } else if (id === "ol") {
          editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
        }
      });

      if (id === "link") {
        onRequestLink();
      } else if (id === "image") {
        onRequestImage();
      }
    },
    [editor, menuState?.nodeKey, onRequestLink, onRequestImage],
  );

  useEffect(() => {
    return editor.registerUpdateListener(({ editorState }) => {
      if (editor.isComposing()) return;
      const shell = shellRef.current;
      if (!shell || typeof window === "undefined") {
        setMenuState(null);
        return;
      }

      let found: { query: string; nodeKey: string } | null = null;
      editorState.read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
        const anchorNode = selection.anchor.getNode();
        if (!$isTextNode(anchorNode)) return;
        const topLevel = anchorNode.getTopLevelElement();
        if (!topLevel || !$isParagraphNode(topLevel)) return;
        if (topLevel.getChildrenSize() !== 1 || topLevel.getFirstChild() !== anchorNode) return;

        const text = anchorNode.getTextContent();
        if (selection.anchor.offset !== text.length) return;
        const match = matchSlashQuery(text);
        if (match) {
          found = { query: match.query, nodeKey: anchorNode.getKey() };
        }
      });

      if (!found) {
        setMenuState(null);
        return;
      }

      const domSelection = window.getSelection();
      let top = 48;
      let left = 24;
      let placement: "above" | "below" = "below";
      if (domSelection && domSelection.rangeCount > 0) {
        const rect = domSelection.getRangeAt(0).getBoundingClientRect();
        const shellRect = shell.getBoundingClientRect();
        if (rect.height > 0 || rect.top > 0) {
          const roomBelow = window.innerHeight - rect.bottom;
          const roomAbove = rect.top - shellRect.top;
          if (roomBelow < 280 && roomAbove > 220) {
            placement = "above";
            top = Math.max(8, roomAbove - 8);
          } else {
            placement = "below";
            top = Math.max(24, rect.bottom - shellRect.top + 8);
          }
          left = Math.max(16, Math.min(shellRect.width - 280, rect.left - shellRect.left));
        }
      }

      const matched = found as { query: string; nodeKey: string };
      setMenuState((prev) => {
        if (prev && prev.query !== matched.query) {
          setSelectedIndex(0);
        }
        return { query: matched.query, nodeKey: matched.nodeKey, top, left, placement };
      });
    });
  }, [editor, shellRef]);

  useEffect(() => {
    const el = menuRef.current;
    if (!el || !menuState) return;
    el.style.setProperty("--nw-float-top", `${Math.round(menuState.top)}px`);
    el.style.setProperty("--nw-float-left", `${Math.round(menuState.left)}px`);
  }, [menuState]);

  // Keep the highlighted command visible when navigating via ArrowUp / ArrowDown.
  useEffect(() => {
    if (!menuState || !menuRef.current) return;
    const active = menuRef.current.querySelector<HTMLElement>('.nw-slash-menu-item[data-active="true"]');
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [menuState, safeSelectedIndex]);

  // Close the command palette when clicking outside the editor shell.
  useEffect(() => {
    if (!menuState) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (shellRef.current?.contains(target)) return;
      setMenuState(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [menuState, shellRef]);

  useEffect(() => {
    if (!menuState) return;
    const unregDown = editor.registerCommand(
      KEY_ARROW_DOWN_COMMAND,
      (event) => {
        if (items.length === 0) return false;
        event?.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % items.length);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const unregUp = editor.registerCommand(
      KEY_ARROW_UP_COMMAND,
      (event) => {
        if (items.length === 0) return false;
        event?.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const unregEnter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        const target = items[safeSelectedIndex];
        if (!target) return false;
        event?.preventDefault();
        executeCommand(target.id);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const unregTab = editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => {
        const target = items[safeSelectedIndex];
        if (!target) return false;
        event?.preventDefault();
        executeCommand(target.id);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const unregEsc = editor.registerCommand(
      KEY_ESCAPE_COMMAND,
      () => {
        setMenuState(null);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    return () => {
      unregDown();
      unregUp();
      unregEnter();
      unregTab();
      unregEsc();
    };
  }, [editor, menuState, items, safeSelectedIndex, executeCommand]);

  if (!menuState) return null;

  return (
    <div
      ref={menuRef}
      className="nw-slash-menu"
      data-placement={menuState.placement}
      role="listbox"
      aria-label={SLASH_MENU_COPY.ariaLabel}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="nw-slash-menu-head">{SLASH_MENU_COPY.header}</div>
      {items.length === 0 ? (
        <p className="nw-slash-menu-empty">{SLASH_MENU_COPY.empty}</p>
      ) : (
        <ul className="nw-slash-menu-list">
          {items.map((item, idx) => (
            <li key={item.id} role="option" aria-selected={idx === safeSelectedIndex}>
              <button
                type="button"
                className="nw-slash-menu-item"
                data-active={idx === safeSelectedIndex ? "true" : undefined}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => executeCommand(item.id)}
              >
                <span className="nw-slash-badge" aria-hidden="true">
                  {item.badge}
                </span>
                <span className="nw-slash-copy">
                  <span className="nw-slash-label">{item.label}</span>
                  <span className="nw-slash-hint">{item.hint}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="nw-slash-menu-foot">{SLASH_MENU_COPY.footerHint}</div>
    </div>
  );
}
