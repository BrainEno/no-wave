import { OUTLINE_COPY } from "@/lib/creator-desk-copy.ts";
import type { OutlineHeading } from "@/lib/writing-outline.ts";

export type ManuscriptOutlineDrawerProps = {
  outline: readonly OutlineHeading[];
  onJumpToHeading: (headingIndex: number) => void;
  onClose: () => void;
};

export function ManuscriptOutlineDrawer({
  outline,
  onJumpToHeading,
  onClose,
}: ManuscriptOutlineDrawerProps) {
  return (
    <section
      className="nw-trust-drawer"
      aria-label={OUTLINE_COPY.ariaSection}
    >
      <div className="nw-trust-drawer-head">
        <div>
          <h3>{OUTLINE_COPY.title}</h3>
          <p className="nw-m">{OUTLINE_COPY.subtitle}</p>
        </div>
        <button
          type="button"
          className="nw-whisper-btn"
          onClick={onClose}
        >
          {OUTLINE_COPY.close}
        </button>
      </div>
      {outline.length === 0 ? (
        <p className="nw-m">{OUTLINE_COPY.empty}</p>
      ) : (
        <ul className="nw-outline-list">
          {outline.map((heading) => (
            <li key={heading.headingIndex} data-level={heading.level}>
              <button
                type="button"
                className="nw-outline-btn"
                onClick={() => onJumpToHeading(heading.headingIndex)}
              >
                <span>{heading.text}</span>
                <small>{OUTLINE_COPY.sectionWords(heading.sectionWords)}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
