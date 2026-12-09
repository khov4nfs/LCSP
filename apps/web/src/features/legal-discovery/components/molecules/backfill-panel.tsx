"use client";

import type { JobState } from "@lcsp/contracts/legal-discovery";

import { StatusBadge, STATUS_BADGE_TONES, type StatusBadgeTone } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";

import { BACKFILL_FILE_COUNT } from "../../config/legal-discovery.config";
import { BACKFILL_PANEL_MODES, type BackfillPanelMode } from "../../types/legal-discovery.types";
import {
  backfillPanelMode,
  failureCodeLabel,
  formatDiscoveryCount,
} from "../../utils/legal-discovery-display";

const t = resolveAppMessage;

const MODE_LABEL_KEYS = {
  [BACKFILL_PANEL_MODES.notStarted]: "pages.legalDiscovery.backfill.states.notStarted",
  [BACKFILL_PANEL_MODES.running]: "pages.legalDiscovery.backfill.states.running",
  [BACKFILL_PANEL_MODES.stalled]: "pages.legalDiscovery.backfill.states.running",
  [BACKFILL_PANEL_MODES.stopped]: "pages.legalDiscovery.backfill.states.stopped",
  [BACKFILL_PANEL_MODES.finished]: "pages.legalDiscovery.backfill.states.finished",
} as const satisfies Record<BackfillPanelMode, string>;

const MODE_TONES: Record<BackfillPanelMode, StatusBadgeTone> = {
  [BACKFILL_PANEL_MODES.notStarted]: STATUS_BADGE_TONES.muted,
  [BACKFILL_PANEL_MODES.running]: STATUS_BADGE_TONES.info,
  [BACKFILL_PANEL_MODES.stalled]: STATUS_BADGE_TONES.warning,
  [BACKFILL_PANEL_MODES.stopped]: STATUS_BADGE_TONES.neutral,
  [BACKFILL_PANEL_MODES.finished]: STATUS_BADGE_TONES.success,
};

const START_LABEL_KEYS = {
  [BACKFILL_PANEL_MODES.notStarted]: "pages.legalDiscovery.backfill.actions.start",
  [BACKFILL_PANEL_MODES.stalled]: "pages.legalDiscovery.backfill.actions.resume",
  [BACKFILL_PANEL_MODES.stopped]: "pages.legalDiscovery.backfill.actions.resume",
  [BACKFILL_PANEL_MODES.finished]: "pages.legalDiscovery.backfill.actions.startAgain",
} as const;

type BackfillPanelProps = {
  state: JobState | undefined;
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
};

/**
 * Business purpose: Let an administrator load the existing laws from the national legal database: start the
 * hours-long scan, watch how far it is, stop it, and resume it later.
 *
 * Business rules:
 * - Shows the run as plain words (not started, running, stopped, finished), never as an internal state or code.
 * - A running scan offers Stop; a stopped, stalled or lost run offers Resume; a finished one offers Start
 *   again; one that never ran offers Start. A run that looks stalled says so.
 * - While a run is stopped by a problem, the reason is shown in words.
 *
 * Execution flow:
 * 1. Work out the presentation mode from the job state.
 * 2. Render the title, the mode badge, the progress line, the problem if any, and the one action that applies.
 *
 * Failure cases:
 * - An unknown failure code shows generic copy.
 *
 * Side effects:
 * - None; Start and Stop are delegated to the callbacks.
 */
export function BackfillPanel({ state, busy, onStart, onStop }: BackfillPanelProps) {
  const mode = backfillPanelMode(state);
  const progress = state?.progress ?? null;
  const problemIsCurrent =
    mode === BACKFILL_PANEL_MODES.stopped &&
    state?.lastFailureAt != null &&
    (state.progressAt === null || state.lastFailureAt > state.progressAt);
  return (
    <section
      aria-label={t("pages.legalDiscovery.backfill.title")}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
      data-component="BackfillPanel"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("pages.legalDiscovery.backfill.title")}</h2>
        <StatusBadge tone={MODE_TONES[mode]} label={t(MODE_LABEL_KEYS[mode])} />
      </div>
      <p className="text-sm text-muted-foreground">{t("pages.legalDiscovery.backfill.description")}</p>
      {progress ? (
        <p className="text-sm">
          {formatAppMessage("pages.legalDiscovery.backfill.progress", {
            file: progress.fileIndex,
            total: BACKFILL_FILE_COUNT,
            scanned: formatDiscoveryCount(progress.scannedUrls),
            read: formatDiscoveryCount(progress.gatewayReads),
            found: formatDiscoveryCount(progress.candidatesFound),
          })}
        </p>
      ) : null}
      {mode === BACKFILL_PANEL_MODES.stalled ? (
        <p className="text-sm text-status-warning">{t("pages.legalDiscovery.backfill.states.stalled")}</p>
      ) : null}
      {problemIsCurrent ? (
        <p className="text-sm text-status-danger">
          {t("pages.legalDiscovery.backfill.problemLabel")}: {failureCodeLabel(state?.lastFailureCode ?? null)}
        </p>
      ) : null}
      <div>
        {mode === BACKFILL_PANEL_MODES.running ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onStop}>
            {t("pages.legalDiscovery.backfill.actions.stop")}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy} onClick={onStart}>
            {t(START_LABEL_KEYS[mode])}
          </Button>
        )}
      </div>
    </section>
  );
}
