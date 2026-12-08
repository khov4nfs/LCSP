"use client";

import { resolveMessage } from "@lcsp/i18n";

import { LoadingText } from "@/components/atoms/loading-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PANEL_STATE_COPY_KEYS } from "@/components/config/panel-state.config";
import {
  PANEL_LOADING_LAYOUTS,
  PANEL_STATES,
  type PanelStateKind,
  type PanelStateProps,
} from "@/components/types/panel-state.types";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";

export { PANEL_LOADING_LAYOUTS, PANEL_STATES };
export type { PanelStateKind };

type ResolvedPanelCopy = {
  title?: string;
  description?: string;
  actionLabel?: string;
};

/**
 * Business purpose: Decide which title, description and action label a panel state shows, so every data surface speaks with the same standard wording unless the feature has a more specific message.
 * Business rules:
 * - Caller-provided copy always wins. Standard title and description are used only when the caller supplied neither, so a caller that words only one of them never gets a default that may contradict it; the default action label may still fill in when an action is wired.
 * - An action label is only meaningful when the caller wired an action, so no default label is produced without `hasAction`.
 * - Populated has no standard copy: it shows a summary header only when the caller supplies one.
 * Execution flow:
 * 1. Look up the default copy keys registered for the state.
 * 2. Resolve the standard title and description in the active app locale only when the caller supplied no copy; resolve a missing action label.
 * 3. Drop the action label when no action callback exists.
 * Failure cases:
 * - States without registered defaults return only the caller copy; nothing is fabricated.
 * Side effects:
 * - Pure; reads the active locale only.
 */
function resolvePanelCopy(
  state: PanelStateKind,
  copy: ResolvedPanelCopy,
  hasAction: boolean,
): ResolvedPanelCopy {
  const keys = PANEL_STATE_COPY_KEYS[state];
  const useStandardCopy = !copy.title && !copy.description;
  const title =
    copy.title ??
    (useStandardCopy && keys?.title
      ? resolveMessage(appLocale, keys.title)
      : undefined);
  const description =
    copy.description ??
    (useStandardCopy && keys?.description
      ? resolveMessage(appLocale, keys.description)
      : undefined);
  const actionLabel = hasAction
    ? (copy.actionLabel ??
      (keys?.action ? resolveMessage(appLocale, keys.action) : undefined))
    : undefined;
  return { title, description, actionLabel };
}

/** Loading placeholder line widths from the Figma Loading panel (280/380/220), capped for narrow screens. */
const LOADING_LINE_CLASSES = ["w-70", "w-95", "w-55"] as const;

type PanelCardProps = ResolvedPanelCopy & {
  state: PanelStateKind;
  onAction?: () => void;
  role?: "status" | "alert";
  ariaLabel?: string;
  busy?: boolean;
  danger?: boolean;
  primaryAction?: boolean;
  placeholderLines?: boolean;
  /** Stale and populated wrap the card around retained content, so they own the state attributes. */
  decorateRoot?: boolean;
  className?: string;
};

/** Shared Figma "LCSP Data / Panel state" card: title, description, optional placeholder lines and action. */
function PanelCard({
  state,
  title,
  description,
  actionLabel,
  onAction,
  role,
  ariaLabel,
  busy,
  danger,
  primaryAction,
  placeholderLines,
  decorateRoot = true,
  className,
}: PanelCardProps) {
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      aria-busy={busy ? true : undefined}
      className={cn(
        "flex flex-col items-start gap-3 rounded-lg border border-border bg-card px-6 py-5",
        className,
      )}
      {...(decorateRoot
        ? { "data-component": "PanelState", "data-state": state }
        : {})}
    >
      {title ? (
        <p
          data-slot="panel-state-title"
          className={cn(
            "text-lg leading-tight font-semibold",
            danger ? "text-destructive" : "text-foreground",
          )}
        >
          {/* Pair loading panel titles with a right-side spinner to avoid ellipsis-only loading copy. */}
          {state === PANEL_STATES.loading ? (
            <LoadingText text={title} />
          ) : (
            title
          )}
        </p>
      ) : null}
      {description ? (
        <p
          data-slot="panel-state-description"
          className="text-sm leading-tight text-muted-foreground"
        >
          {description}
        </p>
      ) : null}
      {placeholderLines
        ? LOADING_LINE_CLASSES.map((width) => (
            <Skeleton
              key={width}
              aria-hidden="true"
              className={cn("h-3 max-w-full rounded-full bg-skeleton", width)}
            />
          ))
        : null}
      {onAction && actionLabel ? (
        <Button
          type="button"
          variant={primaryAction ? "default" : "outline"}
          onClick={onAction}
          className={cn(
            "h-10 rounded-sm px-4 font-semibold",
            !primaryAction && "border-input bg-card text-foreground shadow-xs",
          )}
        >
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
}

// LCSP-426 (R158, R159, R161, R162, R165, R171): these states are verified only via jsdom + isolated capture; no production route mounts them. R160 is a DUPLICATE candidate of R159. See HANDOFF.md.
/**
 * Business purpose: Render standardized Populated, Empty, Filtered, Loading, Error, and Stale panel states aligned to Figma 1681:1307..1338 (Data UI State Matrix 1685:3275), so every data surface communicates availability, absence, failure and staleness the same way.
 * Business rules:
 * - Loading is a busy status; by default it is the Figma card (optional caller title and description plus placeholder lines), and pages that must not shift layout opt into `loadingLayout="blocks"` for two full-width skeletons. No default loading description is invented; Error is an alert whose title is danger-toned and whose action retries; Empty and Filtered are statuses (Empty offers the primary create action, Filtered an outline reset action).
 * - Stale keeps existing data visible beneath the notice card with an optional refresh action, never hiding real records.
 * - Populated renders its content unchanged unless the caller asks for a summary header (title, description or action).
 * Execution flow:
 * 1. Resolve copy (caller text, else shared defaults) for the requested state.
 * 2. Branch on state and render the shared panel card with the role, tone and action style of that state.
 * 3. For stale and populated, render the retained children after the card.
 * Failure cases:
 * - Missing copy or action callback renders cleanly without broken controls; unknown states fall back to populated pass-through.
 * Side effects:
 * - Invokes onAction when retry/refresh/reset/create is clicked; otherwise presentational.
 */
export function PanelState({
  state,
  title,
  description,
  actionLabel,
  onAction,
  staleNotice,
  loadingLayout = PANEL_LOADING_LAYOUTS.card,
  children,
  className,
}: PanelStateProps) {
  const copy = resolvePanelCopy(
    state,
    { title, description: staleNotice ?? description, actionLabel },
    Boolean(onAction),
  );

  if (state === PANEL_STATES.loading) {
    if (loadingLayout === PANEL_LOADING_LAYOUTS.blocks) {
      return (
        <div
          role="status"
          aria-label={title}
          aria-busy={true}
          className={cn("space-y-3", className)}
          data-component="PanelState"
          data-state="loading"
        >
          <Skeleton aria-hidden="true" className="h-24 w-full rounded-xl" />
          <Skeleton aria-hidden="true" className="h-48 w-full rounded-xl" />
        </div>
      );
    }
    return (
      <PanelCard
        {...copy}
        state={state}
        role="status"
        ariaLabel={title}
        busy
        placeholderLines
        className={className}
      />
    );
  }

  if (state === PANEL_STATES.error) {
    return (
      <PanelCard
        {...copy}
        state={state}
        role="alert"
        danger
        onAction={onAction}
        className={className}
      />
    );
  }

  if (state === PANEL_STATES.empty) {
    return (
      <PanelCard
        {...copy}
        state={state}
        role="status"
        primaryAction
        onAction={onAction}
        className={className}
      />
    );
  }

  if (state === PANEL_STATES.filtered) {
    return (
      <PanelCard
        {...copy}
        state={state}
        role="status"
        onAction={onAction}
        className={className}
      />
    );
  }

  if (state === PANEL_STATES.stale) {
    return (
      <div
        className={cn("space-y-4", className)}
        data-component="PanelState"
        data-state="stale"
      >
        <PanelCard
          {...copy}
          state={state}
          role="status"
          onAction={onAction}
          decorateRoot={false}
        />
        {children}
      </div>
    );
  }

  const hasSummary = Boolean(
    title || description || (onAction && actionLabel),
  );
  return (
    <div
      className={cn(hasSummary && "space-y-4", className)}
      data-component="PanelState"
      data-state="populated"
    >
      {hasSummary ? (
        <PanelCard
          {...copy}
          state={state}
          primaryAction
          onAction={onAction}
          decorateRoot={false}
        />
      ) : null}
      {children}
    </div>
  );
}
