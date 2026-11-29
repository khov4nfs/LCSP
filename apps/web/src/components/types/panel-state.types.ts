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

export type PanelStateProps = {
  state: PanelStateKind;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  staleNotice?: string;
  children?: ReactNode;
  className?: string;
};
