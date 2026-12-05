"use client";

import { cn } from "@/lib/utils";
import {
  DASHBOARD_SURFACES,
  type CoverageDonutProps,
} from "../types/dashboard-primitives.types";

/**
 * Business purpose: Draw separated annular slices with subtle, consistent corners rather than semicircular stroke caps.
 * Business rules: Corners are at most 2px and shrink only when needed to preserve a tiny slice; angular shares remain unchanged.
 * Execution flow: 1. Trim the separation gap. 2. Compute inner and outer arc endpoints. 3. Join the arcs with four quadratic corners.
 * Failure cases: Caller supplies positive slices and radius; tiny slices clamp their gap and corner to avoid inverted paths.
 * Side effects: Pure SVG geometry; no external calls or persistence.
 */
function roundedSlice(center: number, radius: number, width: number, offset: number, length: number, gap: number) {
  const outer = radius + width / 2;
  const inner = radius - width / 2;
  const trim = Math.min(gap / radius, length / radius / 2);
  const start = -offset / radius + trim / 2;
  const end = (-offset + length) / radius - trim / 2;
  // Round corners in Cartesian space, so a thin slice never changes to square caps at an arbitrary size threshold.
  const corner = Math.min(2, width / 4, (end - start) * inner / 4);
  const point = (r: number, angle: number) => `${center + r * Math.cos(angle)},${center + r * Math.sin(angle)}`;
  const outerLarge = end - start - 2 * corner / outer > Math.PI ? 1 : 0;
  const innerLarge = end - start - 2 * corner / inner > Math.PI ? 1 : 0;
  return {
    corner,
    path: `M ${point(outer, start + corner / outer)} A ${outer},${outer} 0 ${outerLarge} 1 ${point(outer, end - corner / outer)} Q ${point(outer, end)} ${point(outer - corner, end)} L ${point(inner + corner, end)} Q ${point(inner, end)} ${point(inner, end - corner / inner)} A ${inner},${inner} 0 ${innerLarge} 0 ${point(inner, start + corner / inner)} Q ${point(inner, start)} ${point(inner + corner, start)} L ${point(outer - corner, start)} Q ${point(outer, start)} ${point(outer, start + corner / outer)} Z`,
  };
}

/**
 * Business purpose: Present proportional categories with a readable total and optional legend emphasis.
 * Business rules: Positive categories alone produce arcs; gaps preserve tiny slices and never change the displayed total.
 * Execution flow: 1. Calculate proportional arcs. 2. Apply optional separation and emphasis. 3. Render the total or neutral empty ring.
 * Failure cases: Empty or nonpositive totals render no colored slices.
 * Side effects: Pure presentation; no persistence or external calls.
 */
export function CoverageDonut({
  segments,
  total,
  centerValue,
  centerLabel,
  size = 176,
  strokeWidth = 22,
  surface = DASHBOARD_SURFACES.dark,
  ariaLabel,
  className,
  segmentGap = 0,
  activeSegmentKey,
}: CoverageDonutProps) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;

  // Precompute cumulative arc offsets so every segment starts cleanly where the previous ended.
  const arcs = segments.reduce<
    Array<{
      key: string;
      label: string;
      color: string;
      dashLength: number;
      dashOffset: number;
    }>
  >((acc, segment) => {
    if (total <= 0 || segment.count <= 0) {
      return acc;
    }
    const previousLength = acc.reduce((sum, item) => sum + item.dashLength, 0);
    const ratio = Math.min(1, segment.count / total);
    const dashLength = ratio * circumference;
    acc.push({
      key: segment.key,
      label: segment.label,
      color: segment.color,
      dashLength,
      dashOffset: -previousLength,
    });
    return acc;
  }, []);

  const isDark = surface === DASHBOARD_SURFACES.dark;

  return (
    <div
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        className,
      )}
      style={{ width: size, height: size }}
      role="img"
      aria-label={ariaLabel ?? `${centerValue} ${centerLabel}`}
      data-component="CoverageDonut"
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="size-full -rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="transparent"
          strokeWidth={strokeWidth}
          className={isDark ? "stroke-bento-border" : "stroke-muted"}
        />
        {arcs.map((arc) => {
          const opacity = activeSegmentKey && activeSegmentKey !== arc.key ? 0.25 : 1;
          // Use filled annular paths only for separated slices; existing continuous rings retain their geometry.
          if (segmentGap > 0 && arcs.length > 1) {
            const shape = roundedSlice(center, radius, strokeWidth, arc.dashOffset, arc.dashLength, segmentGap);
            return <path key={arc.key} d={shape.path} data-corner-radius={shape.corner} fill={arc.color} opacity={opacity} className="transition-opacity duration-200 motion-reduce:transition-none" />;
          }
          return <circle
            key={arc.key}
            cx={center}
            cy={center}
            r={radius}
            fill="transparent"
            stroke={arc.color}
            strokeWidth={strokeWidth}
            strokeDasharray={`${arc.dashLength} ${circumference}`}
            strokeDashoffset={arc.dashOffset}
            strokeLinecap="butt"
            opacity={opacity}
            className="transition-[stroke-dasharray,stroke-dashoffset,opacity] duration-200 motion-reduce:transition-none"
          />;
        })}
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
        <span
          className={cn(
            "text-3xl leading-none font-semibold tabular-nums tracking-tight",
            isDark ? "text-bento-heading" : "text-foreground",
          )}
        >
          {centerValue}
        </span>
        <span
          className={cn(
            "mt-1 text-xs leading-tight",
            isDark ? "text-bento-foreground" : "text-muted-foreground",
          )}
        >
          {centerLabel}
        </span>
      </div>
    </div>
  );
}
