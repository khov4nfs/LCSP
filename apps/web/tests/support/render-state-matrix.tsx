/**
 * Prints the static HTML of the Figma state matrix (PanelState x6 states, StatusBadge x6 tones) for the
 * LCSP-426 isolated capture (matrix rows R158..R171). Every element is wrapped in `data-capture-row` so the
 * Playwright spec can screenshot each row separately. Run: node --import tsx tests/support/render-state-matrix.tsx
 */
import { renderToStaticMarkup } from "react-dom/server";

import { STATUS_BADGE_TONES, StatusBadge } from "../../src/components/atoms/status-badge.tsx";
import { PANEL_STATES, PanelState } from "../../src/components/molecules/panel-state.tsx";
import { setAppLocale } from "../../src/lib/locale.ts";

setAppLocale("en");

const noop = () => {};
const PANEL_ROWS = [
  { row: "R159", props: { state: PANEL_STATES.populated, title: "Results available", description: "8 records match the selected filters.", actionLabel: "View all results", onAction: noop } },
  { row: "R160", props: { state: PANEL_STATES.populated, title: "1 result available", description: "Keep the same columns and filters; show the actual record.", actionLabel: "View result", onAction: noop } },
  { row: "R161", props: { state: PANEL_STATES.empty, title: "No assessments yet", description: "Create an assessment to see your repository and legal results here.", actionLabel: "New assessment", onAction: noop } },
  { row: "R162", props: { state: PANEL_STATES.filtered, title: "No matching records", description: "Try a different search or clear the active filters.", actionLabel: "Clear filters", onAction: noop } },
  { row: "R163", props: { state: PANEL_STATES.loading, title: "Loading results", description: "Keep existing layout while retrieving records." } },
  { row: "R164", props: { state: PANEL_STATES.error, title: "Could not load results", description: "Your last saved results are not changed. Try loading again.", actionLabel: "Retry", onAction: noop } },
  { row: "R165", props: { state: PANEL_STATES.stale, title: "Last updated 10 minutes ago", description: "Showing the last successful result. Refresh to check for updates.", actionLabel: "Refresh", onAction: noop } },
] as const;

const TONE_ROWS = [
  { row: "R166", tone: STATUS_BADGE_TONES.neutral },
  { row: "R167", tone: STATUS_BADGE_TONES.success },
  { row: "R168", tone: STATUS_BADGE_TONES.warning },
  { row: "R169", tone: STATUS_BADGE_TONES.danger },
  { row: "R170", tone: STATUS_BADGE_TONES.info },
  { row: "R171", tone: STATUS_BADGE_TONES.muted },
] as const;

const panels = PANEL_ROWS.map(({ row, props }) => (
  <div key={row} data-capture-row={row} style={{ width: 500, maxWidth: "100%" }}>
    <PanelState {...props} />
  </div>
));

process.stdout.write(
  renderToStaticMarkup(
    <div style={{ display: "flex", flexDirection: "column", gap: 24, alignItems: "flex-start" }}>
      <div data-capture-row="R158" style={{ display: "flex", flexWrap: "wrap", gap: 24, maxWidth: "100%" }}>
        {PANEL_ROWS.map(({ row, props }) => (
          <div key={row} style={{ width: 500, maxWidth: "100%" }}>
            <PanelState {...props} />
          </div>
        ))}
      </div>
      {panels}
      {TONE_ROWS.map(({ row, tone }) => (
        <div key={row} data-capture-row={row}>
          <StatusBadge tone={tone} label="Status" />
        </div>
      ))}
    </div>,
  ),
);
