import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { Locale } from "@/lib/content.ts";
import { useRouter } from "@/lib/framework/navigation.ts";
import { getCommandPaletteCopy } from "@/lib/command-palette/command-palette-copy.ts";
import {
  buildPaletteCommands,
  COMMAND_PALETTE_OPEN_EVENT,
  rankPaletteCommands,
  type CommandGroupId,
  type PaletteCommand,
  type RankedPaletteCommand,
} from "@/lib/command-palette/command-registry.ts";
import {
  clearRecentCommands,
  readRecentCommands,
  recordRecentCommand,
  type RecentCommandEntry,
} from "@/lib/command-palette/recent-history.ts";

export interface GlobalCommandPaletteProps {
  readonly locale: Locale;
  readonly pathname: string;
  readonly alternateHref: string;
  readonly signedIn: boolean | null;
}

interface GroupedResults {
  readonly group: CommandGroupId;
  readonly items: readonly {
    readonly entry: RankedPaletteCommand;
    readonly flatIndex: number;
  }[];
}

function hasActiveSelectionInsideEditor(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    !target.isContentEditable &&
    !target.closest('[contenteditable="true"]')
  ) {
    return false;
  }
  const selection = window.getSelection();
  return Boolean(
    selection &&
    !selection.isCollapsed &&
    selection.toString().trim().length > 0,
  );
}

/**
 * Global keyboard-first Command Palette (Cmd/Ctrl+K) mounted in SiteChrome.
 * Provides instant navigation across public reading routes, all 18 writing-desk
 * workbenches, and context-sensitive editor studio actions.
 */
export function GlobalCommandPalette({
  locale,
  pathname,
  alternateHref,
  signedIn,
}: GlobalCommandPaletteProps) {
  const copy = getCommandPaletteCopy(locale);
  const router = useRouter();
  const listboxId = useId();
  const titleId = useId();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentEntries, setRecentEntries] = useState<
    readonly RecentCommandEntry[]
  >([]);
  const [statusMessage, setStatusMessage] = useState("");

  const inputRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);

  const openPalette = useCallback(() => {
    if (
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
    ) {
      returnFocusRef.current = document.activeElement;
    }
    setRecentEntries(readRecentCommands());
    setQuery("");
    setActiveIndex(0);
    setStatusMessage("");
    setOpen(true);
  }, []);

  const closePalette = useCallback((restoreFocus = true) => {
    setOpen(false);
    setQuery("");
    setActiveIndex(0);
    if (restoreFocus) {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      if (target && target.isConnected) {
        requestAnimationFrame(() => {
          target.focus();
        });
      }
    } else {
      returnFocusRef.current = null;
    }
  }, []);

  // Global keyboard shortcut (Cmd/Ctrl+K or Cmd/Ctrl+Shift+P) & custom open event
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const isMod = event.metaKey || event.ctrlKey;
      const isCmdK =
        isMod &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k";
      const isCmdShiftP =
        isMod &&
        !event.altKey &&
        event.shiftKey &&
        event.key.toLowerCase() === "p";

      if (isCmdK || isCmdShiftP) {
        if (isCmdK && !open && hasActiveSelectionInsideEditor(event.target)) {
          return;
        }
        event.preventDefault();
        if (open) {
          closePalette(true);
        } else {
          openPalette();
        }
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        closePalette(true);
      }
    }

    function onOpenEvent() {
      openPalette();
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpenEvent);
    };
  }, [open, openPalette, closePalette]);

  // Focus input when opened
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Close palette automatically on route change
  const prevPathnameRef = useRef(pathname);
  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      setOpen(false);
      setQuery("");
      setActiveIndex(0);
    }
  }, [pathname]);

  const commands = useMemo(
    () =>
      buildPaletteCommands({
        locale,
        pathname,
        alternateHref,
        signedIn,
      }),
    [locale, pathname, alternateHref, signedIn],
  );

  const recentIds = useMemo(
    () => recentEntries.map((entry) => entry.id),
    [recentEntries],
  );

  const ranked = useMemo(
    () => rankPaletteCommands(commands, query, recentIds, 42),
    [commands, query, recentIds],
  );

  // Clamp active index when filtered list shrinks
  const clampedActiveIndex =
    ranked.length === 0 ? 0 : Math.min(activeIndex, ranked.length - 1);

  useEffect(() => {
    if (open && activeOptionRef.current) {
      activeOptionRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [open, clampedActiveIndex]);

  const grouped = useMemo<readonly GroupedResults[]>(() => {
    const groups: GroupedResults[] = [];
    const byGroup = new Map<
      CommandGroupId,
      { entry: RankedPaletteCommand; flatIndex: number }[]
    >();
    ranked.forEach((entry, flatIndex) => {
      let bucket = byGroup.get(entry.displayGroup);
      if (!bucket) {
        bucket = [];
        byGroup.set(entry.displayGroup, bucket);
        groups.push({ group: entry.displayGroup, items: bucket });
      }
      bucket.push({ entry, flatIndex });
    });
    return groups;
  }, [ranked]);

  const executeCommand = useCallback(
    (command: PaletteCommand) => {
      const updatedRecent = recordRecentCommand(command.id);
      setRecentEntries(updatedRecent);

      if (command.actionKind === "navigate" && command.href) {
        closePalette(false);
        router.push(command.href);
        return;
      }

      if (command.actionKind === "event" && command.customEventName) {
        closePalette(false);
        window.dispatchEvent(
          new CustomEvent(command.customEventName, {
            detail: command.customEventDetail ?? {},
          }),
        );
        return;
      }

      if (command.actionKind === "copy-url") {
        const href = window.location.href;
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(href).catch(() => {});
        }
        setStatusMessage(copy.status.copiedLink);
        closePalette(true);
        return;
      }

      if (command.actionKind === "scroll-top") {
        window.scrollTo({ top: 0, behavior: "smooth" });
        setStatusMessage(copy.status.scrolledTop);
        closePalette(true);
      }
    },
    [closePalette, router, copy.status.copiedLink, copy.status.scrolledTop],
  );

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (ranked.length > 0) {
        setActiveIndex((prev) => (prev + 1) % ranked.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (ranked.length > 0) {
        setActiveIndex((prev) => (prev - 1 + ranked.length) % ranked.length);
      }
    } else if (event.key === "Home") {
      if (ranked.length > 0) {
        event.preventDefault();
        setActiveIndex(0);
      }
    } else if (event.key === "End") {
      if (ranked.length > 0) {
        event.preventDefault();
        setActiveIndex(ranked.length - 1);
      }
    } else if (event.key === "Enter") {
      const selected = ranked[clampedActiveIndex];
      if (selected) {
        event.preventDefault();
        executeCommand(selected.command);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePalette(true);
    }
  }

  function handleClearRecent() {
    clearRecentCommands();
    setRecentEntries([]);
  }

  const activeOptionId = ranked[clampedActiveIndex]
    ? `${listboxId}-opt-${clampedActiveIndex}`
    : undefined;

  if (!open) {
    return statusMessage ? (
      <span className="nw-sr-only" role="status" aria-live="polite">
        {statusMessage}
      </span>
    ) : null;
  }

  return (
    <div
      className="nw-cmdk-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          closePalette(true);
        }
      }}
    >
      <div
        className="nw-cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        lang={locale}
      >
        <div className="nw-cmdk-head">
          <h2 id={titleId} className="nw-sr-only">
            {copy.dialogLabel}
          </h2>
          <input
            ref={inputRef}
            type="search"
            className="nw-cmdk-input"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-label={copy.inputAriaLabel}
            placeholder={copy.inputPlaceholder}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
          />
          {query ? (
            <button
              type="button"
              className="nw-cmdk-clear"
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
            >
              {copy.clearQueryLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="nw-cmdk-close"
            onClick={() => closePalette(true)}
          >
            {copy.closeLabel}
          </button>
        </div>

        <div
          id={listboxId}
          className="nw-cmdk-list"
          role="listbox"
          aria-label={copy.dialogLabel}
        >
          {ranked.length === 0 ? (
            <div className="nw-cmdk-empty">
              <p className="nw-cmdk-empty-title">
                {copy.emptyState(query.trim())}
              </p>
              <p className="nw-cmdk-empty-hint">{copy.emptyHint}</p>
            </div>
          ) : (
            grouped.map((section) => (
              <div
                key={section.group}
                className="nw-cmdk-group"
                role="group"
                aria-label={copy.groups[section.group]}
              >
                <div className="nw-cmdk-group-head">
                  <span className="nw-cmdk-group-title">
                    {copy.groups[section.group]}
                  </span>
                  {section.group === "recent" && !query.trim() ? (
                    <button
                      type="button"
                      className="nw-cmdk-group-action"
                      onClick={handleClearRecent}
                    >
                      {copy.clearRecentLabel}
                    </button>
                  ) : null}
                </div>
                {section.items.map(({ entry, flatIndex }) => {
                  const isActive = flatIndex === clampedActiveIndex;
                  return (
                    <button
                      key={entry.command.id}
                      id={`${listboxId}-opt-${flatIndex}`}
                      ref={isActive ? activeOptionRef : null}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className="nw-cmdk-item"
                      data-active={isActive ? "true" : undefined}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => executeCommand(entry.command)}
                    >
                      <span className="nw-cmdk-item-main">
                        <span className="nw-cmdk-item-title">
                          {entry.titleSegments.map((seg, idx) =>
                            seg.matched ? (
                              <mark key={idx} className="nw-cmdk-mark">
                                {seg.text}
                              </mark>
                            ) : (
                              <span key={idx}>{seg.text}</span>
                            ),
                          )}
                        </span>
                        <span className="nw-cmdk-item-sub">
                          {entry.command.subtitle}
                        </span>
                      </span>
                      {entry.command.shortcut ? (
                        <kbd className="nw-cmdk-kbd">
                          {entry.command.shortcut}
                        </kbd>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <footer className="nw-cmdk-foot">
          <span className="nw-cmdk-count" aria-live="polite">
            {copy.resultCount(ranked.length)}
          </span>
          <span className="nw-cmdk-hints" aria-hidden="true">
            <span>{copy.hints.navigate}</span>
            <span>{copy.hints.select}</span>
            <span>{copy.hints.close}</span>
          </span>
        </footer>
      </div>
    </div>
  );
}
