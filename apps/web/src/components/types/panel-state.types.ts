import type { ReactNode } from "react";

export const PANEL_STATES = {
  populated: "populated",
  empty: "empty",
  filtered: "filtered",
  loading: "loading",
  error: "error",
  stale: "stale",
} as const;

export type PanelStateKind =
  (typeof PANEL_STATES)[keyof typeof PANEL_STATES];

/** Loading placeholder geometry: the Figma card, or the legacy full-width blocks for pages that keep their own layout. */
export const PANEL_LOADING_LAYOUTS = {
  card: "card",
  blocks: "blocks",
} as const;

export type PanelLoadingLayout =
  (typeof PANEL_LOADING_LAYOUTS)[keyof typeof PANEL_LOADING_LAYOUTS];

export type PanelStateProps = {
  state: PanelStateKind;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  staleNotice?: string;
  /** Loading only: `card` (default, Figma) or `blocks` (two full-width skeletons that keep a page-level layout from shifting). */
  loadingLayout?: PanelLoadingLayout;
  children?: ReactNode;
  className?: string;
};
