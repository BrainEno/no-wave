import { useMemo, useState } from "react";
import {
  COMPONENT_STATE_MATRIX,
  STATE_MATRIX_COPY,
  filterComponentStateMatrix,
  type ComponentStateId,
  type MatrixComponentGroup,
  type MatrixLocale,
} from "../../lib/component-state-matrix.ts";

export type ComponentStatePreviewProps = Readonly<{
  locale?: MatrixLocale;
}>;

const GROUPS: ReadonlyArray<MatrixComponentGroup | "all"> = [
  "all",
  "editorial",
  "authoring",
  "moderation",
];

const STATES: ReadonlyArray<ComponentStateId | "all"> = [
  "all",
  "default",
  "loading",
  "empty",
  "error",
  "disabled",
];

export function ComponentStatePreview({
  locale = "zh-CN",
}: ComponentStatePreviewProps) {
  const [group, setGroup] = useState<MatrixComponentGroup | "all">("all");
  const [stateId, setStateId] = useState<ComponentStateId | "all">("all");

  const copy = STATE_MATRIX_COPY[locale];
  const entries = useMemo(
    () => filterComponentStateMatrix(COMPONENT_STATE_MATRIX, group, stateId),
    [group, stateId],
  );

  return (
    <section
      className="nw-state-matrix"
      aria-labelledby="nw-state-matrix-heading"
    >
      <header className="nw-state-matrix__header">
        <h2 id="nw-state-matrix-heading" className="nw-state-matrix__title">
          {copy.heading}
        </h2>
        <p className="nw-state-matrix__subtitle">{copy.subtitle}</p>
      </header>

      <div className="nw-state-matrix__filters">
        <div
          className="nw-state-matrix__pill-group"
          role="group"
          aria-label={copy.allGroupsLabel}
        >
          {GROUPS.map((item) => (
            <button
              key={item}
              type="button"
              className="nw-state-matrix__pill"
              aria-pressed={group === item}
              onClick={() => setGroup(item)}
            >
              {item === "all" ? copy.allGroupsLabel : copy.groupLabels[item]}
            </button>
          ))}
        </div>

        <div
          className="nw-state-matrix__pill-group"
          role="group"
          aria-label={copy.allStatesLabel}
        >
          {STATES.map((item) => (
            <button
              key={item}
              type="button"
              className="nw-state-matrix__pill"
              aria-pressed={stateId === item}
              onClick={() => setStateId(item)}
            >
              {item === "all" ? copy.allStatesLabel : copy.stateLabels[item]}
            </button>
          ))}
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="nw-state-matrix__empty" role="status">
          {copy.emptyFilterMessage}
        </p>
      ) : (
        <div className="nw-state-matrix__list">
          {entries.map((entry) => (
            <article key={entry.id} className="nw-state-matrix__card">
              <div className="nw-state-matrix__card-head">
                <div>
                  <h3 className="nw-state-matrix__card-title">
                    {entry.title[locale]}
                  </h3>
                  <p className="nw-state-matrix__card-desc">
                    {entry.description[locale]}
                  </p>
                </div>
                <span className="nw-state-matrix__group-tag">
                  {copy.groupLabels[entry.group]}
                </span>
              </div>

              <div className="nw-state-matrix__routes">
                <span className="nw-state-matrix__meta-label">
                  {copy.routesLabel}:
                </span>
                {entry.routeExamples.map((route) => (
                  <code key={route} className="nw-state-matrix__code">
                    {route}
                  </code>
                ))}
              </div>

              <div className="nw-state-matrix__specimens">
                {entry.specimens.map((specimen) => (
                  <div
                    key={specimen.stateId}
                    className={`nw-state-matrix__specimen nw-state-matrix__specimen--${specimen.stateId}`}
                  >
                    <div className="nw-state-matrix__specimen-head">
                      <span className="nw-state-matrix__badge">
                        {specimen.badge[locale]}
                      </span>
                      <span className="nw-state-matrix__role">
                        role={specimen.expectedAriaRole} ·{" "}
                        {copy.touchTargetLabel} {specimen.minTouchTargetPx}px
                      </span>
                    </div>
                    <p className="nw-state-matrix__specimen-summary">
                      {specimen.summary[locale]}
                    </p>
                    <div className="nw-state-matrix__tokens">
                      <span className="nw-state-matrix__meta-label">
                        {copy.tokensLabel}:
                      </span>
                      {specimen.requiredTokens.map((token) => (
                        <code key={token} className="nw-state-matrix__token">
                          {token}
                        </code>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
