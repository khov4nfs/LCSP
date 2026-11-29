import type { MessageKey } from "@lcsp/i18n";

import { PANEL_STATES, type PanelStateKind } from "../types/panel-state.types";

type PanelStateCopyKeys = {
  title?: MessageKey;
  description?: MessageKey;
  action?: MessageKey;
};

/** Default copy keys per state; callers override any of them with domain-specific text. */
export const PANEL_STATE_COPY_KEYS: Partial<
  Record<PanelStateKind, PanelStateCopyKeys>
> = {
  [PANEL_STATES.loading]: {
    description: "common.states.loading.description",
  },
  [PANEL_STATES.empty]: {
    title: "common.states.empty.title",
    description: "common.states.empty.description",
  },
  [PANEL_STATES.filtered]: {
    title: "common.states.filtered.title",
    description: "common.states.filtered.description",
    action: "common.states.filtered.action",
  },
  [PANEL_STATES.error]: {
    title: "common.states.error.title",
    description: "common.states.error.description",
    action: "common.states.error.action",
  },
  [PANEL_STATES.stale]: {
    description: "common.states.stale.description",
    action: "common.states.stale.action",
  },
};
