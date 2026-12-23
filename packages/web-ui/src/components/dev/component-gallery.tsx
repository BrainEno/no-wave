import { useMemo, useState } from "react";

import { ComponentStatePreview } from "./component-state-preview.tsx";
import { ReportDialog } from "../moderation/report-dialog.tsx";
import {
  COLOR_TOKENS,
  COMPONENT_CATALOG_ENTRIES,
  DEV_GALLERY_COPY,
  GALLERY_VIEWPORTS,
  RADIUS_TOKENS,
  SPACING_TOKENS,
  filterCatalogEntries,
  type ComponentCategory,
  type GalleryLocale,
  type ViewportPreset,
} from "../../lib/component-catalog.ts";

export type ComponentGalleryProps = {
  initialLocale?: GalleryLocale;
};

const CATEGORY_KEYS: ReadonlyArray<ComponentCategory | "all"> = [
  "all",
  "editorial",
  "moderation",
  "authoring",
];

/**
 * Interactive Dev Component Gallery (issue #361).
 *
 * Mounted strictly behind the dev-only `/dev/components` guard so production
 * requests return 404. Renders live design tokens from `globals.css` and
 * interactive specimens for auditing visual & accessibility consistency.
 */
export function ComponentGallery({ initialLocale = "zh-CN" }: ComponentGalleryProps) {
  const [locale, setLocale] = useState<GalleryLocale>(initialLocale);
  const [viewportId, setViewportId] = useState<ViewportPreset["id"]>("fluid");
  const [category, setCategory] = useState<ComponentCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [reportOpen, setReportOpen] = useState(false);

  const copy = DEV_GALLERY_COPY[locale];
  const activeViewport =
    GALLERY_VIEWPORTS.find((v) => v.id === viewportId) ?? GALLERY_VIEWPORTS[3];

  const filteredEntries = useMemo(
    () => filterCatalogEntries(COMPONENT_CATALOG_ENTRIES, category, query),
    [category, query],
  );

  return (
    <main className="nw-dev-gallery" data-testid="dev-component-gallery">
      <header className="nw-dev-header">
        <div>
          <p className="nw-kicker">{copy.kicker}</p>
          <div className="nw-dev-title-row">
            <h1 className="nw-dev-title">{copy.heading}</h1>
            <span className="nw-dev-badge">{copy.devOnlyBadge}</span>
          </div>
          <p className="nw-dev-subtitle">{copy.subtitle}</p>
        </div>

        <div className="nw-dev-pill-group" role="group" aria-label="Locale">
          <button
            type="button"
            className="nw-dev-pill"
            aria-pressed={locale === "zh-CN"}
            onClick={() => setLocale("zh-CN")}
          >
            {copy.localeZhLabel}
          </button>
          <button
            type="button"
            className="nw-dev-pill"
            aria-pressed={locale === "en"}
            onClick={() => setLocale("en")}
          >
            EN
          </button>
        </div>
      </header>

      <section className="nw-dev-toolbar" aria-label={copy.viewportLabel}>
        <div className="nw-dev-pill-group" role="group" aria-label={copy.viewportLabel}>
          {GALLERY_VIEWPORTS.map((vp) => (
            <button
              key={vp.id}
              type="button"
              className="nw-dev-pill"
              aria-pressed={vp.id === viewportId}
              onClick={() => setViewportId(vp.id)}
            >
              {vp.label[locale]}
            </button>
          ))}
        </div>

        <div className="nw-dev-pill-group" role="group" aria-label={copy.componentsHeading}>
          {CATEGORY_KEYS.map((cat) => (
            <button
              key={cat}
              type="button"
              className="nw-dev-pill"
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}
            >
              {cat === "all" ? copy.categoryAll : cat}
            </button>
          ))}
        </div>

        <input
          type="search"
          className="nw-dev-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchPlaceholder}
        />
      </section>

      <section className="nw-dev-section" aria-labelledby="dev-tokens-heading">
        <h2 id="dev-tokens-heading" className="nw-dev-section-title">
          {copy.tokensHeading}
        </h2>
        <div className="nw-dev-token-grid">
          {COLOR_TOKENS.map((token) => (
            <article key={token.name} className="nw-dev-swatch-card">
              <div
                className="nw-dev-swatch-preview"
                // Dynamic design-token preview swatch driven by catalog entry.
                style={{ background: `var(${token.name})` }}
                aria-hidden="true"
              />
              <div className="nw-dev-swatch-meta">
                <code className="nw-dev-token-name">{token.name}</code>
                <span className="nw-dev-token-label">{token.label[locale]}</span>
                <p className="nw-dev-token-usage">{token.usage[locale]}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="nw-dev-section" aria-labelledby="dev-type-heading">
        <h2 id="dev-type-heading" className="nw-dev-section-title">
          {copy.typographyHeading}
        </h2>
        <div className="nw-dev-type-list">
          <div className="nw-dev-type-row">
            <code className="nw-dev-token-name">--f-zh</code>
            <p className="nw-zh nw-dev-specimen-zh">{copy.sampleChineseHeading}</p>
          </div>
          <div className="nw-dev-type-row">
            <code className="nw-dev-token-name">--f-sf</code>
            <p className="nw-sf nw-dev-specimen-sf">{copy.sampleEnglishHeading}</p>
          </div>
          <div className="nw-dev-type-row">
            <code className="nw-dev-token-name">--f-body</code>
            <p className="nw-dev-specimen-body">{copy.sampleBody}</p>
          </div>
          <div className="nw-dev-type-row">
            <code className="nw-dev-token-name">--f-mono</code>
            <p className="nw-dev-specimen-mono">{copy.sampleMono}</p>
          </div>
        </div>
      </section>

      <section className="nw-dev-section" aria-labelledby="dev-scale-heading">
        <h2 id="dev-scale-heading" className="nw-dev-section-title">
          {copy.spacingHeading}
        </h2>
        <div className="nw-dev-scale-row">
          {SPACING_TOKENS.map((sp) => (
            <div key={sp.name} className="nw-dev-scale-item">
              <div
                className="nw-dev-space-bar"
                // Dynamic spacing-token width bar driven by catalog entry.
                style={{ width: `var(${sp.name})` }}
                aria-hidden="true"
              />
              <code className="nw-dev-token-name">{sp.name}</code>
              <span className="nw-m">{sp.label[locale]}</span>
            </div>
          ))}
          {RADIUS_TOKENS.map((rd) => (
            <div key={rd.name} className="nw-dev-scale-item">
              <div
                className="nw-dev-radius-box"
                // Dynamic border-radius preview box driven by catalog entry.
                style={{ borderRadius: `var(${rd.name})` }}
                aria-hidden="true"
              />
              <code className="nw-dev-token-name">{rd.name}</code>
              <span className="nw-m">{rd.label[locale]}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="nw-dev-section" aria-labelledby="dev-components-heading">
        <h2 id="dev-components-heading" className="nw-dev-section-title">
          {copy.componentsHeading}
        </h2>

        <div
          className="nw-dev-stage-frame"
          // Dynamic responsive viewport preset width selected by the user.
          style={activeViewport.widthPx ? { maxWidth: `${activeViewport.widthPx}px` } : undefined}
          data-viewport={activeViewport.id}
        >
          {filteredEntries.length === 0 ? (
            <p className="nw-m">{copy.noMatches}</p>
          ) : (
            <div className="nw-dev-card-list">
              {filteredEntries.map((entry) => (
                <article key={entry.id} className="nw-dev-component-card" data-component-id={entry.id}>
                  <div className="nw-dev-component-head">
                    <div>
                      <h3 className="nw-dev-card-title">{entry.title[locale]}</h3>
                      <p className="nw-dev-component-meta">{entry.summary[locale]}</p>
                    </div>
                    <code className="nw-dev-token-name">{entry.id}</code>
                  </div>

                  <p className="nw-dev-component-meta">
                    <strong>{copy.a11yPrefix}</strong>
                    {entry.a11yContract[locale]}
                  </p>

                  <div className="nw-dev-state-chips" aria-label={copy.statesPrefix}>
                    {entry.states.map((st) => (
                      <span key={st} className="nw-dev-state-chip">
                        {st}
                      </span>
                    ))}
                  </div>

                  {entry.id === "editorial-kicker-seal" && (
                    <div className="nw-dev-demo-surface">
                      <div className="nw-dev-seal-row">
                        <span className="nw-seal" aria-hidden="true">
                          {copy.sealGlyph}
                        </span>
                        <p className="nw-kicker">{copy.kicker}</p>
                      </div>
                    </div>
                  )}

                  {entry.id === "moderation-report-dialog" && (
                    <div className="nw-dev-demo-surface">
                      <button
                        type="button"
                        className="nw-dev-pill"
                        onClick={() => setReportOpen(true)}
                      >
                        {copy.openReportDemo}
                      </button>
                    </div>
                  )}

                  {entry.id === "authoring-recovery-banner" && (
                    <div className="nw-dev-demo-surface">
                      <div className="nw-dev-recovery-demo" role="status">
                        <div>
                          <strong>{copy.sampleRecoveryTitle}</strong>
                          <p className="nw-dev-component-meta">{copy.sampleRecoveryBody}</p>
                        </div>
                        <button type="button" className="nw-dev-pill">
                          {copy.sampleRecoveryAction}
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      <ComponentStatePreview locale={locale} />

      <ReportDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        targetType="article"
        targetId="dev-sample-article-1"
        locale={locale}
      />
    </main>
  );
}
