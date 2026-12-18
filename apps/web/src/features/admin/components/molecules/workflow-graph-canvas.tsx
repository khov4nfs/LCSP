"use client";

import { useRef, useState } from "react";
import {
  WORKFLOW_CHANNELS,
  WORKFLOW_PHASES,
  WORKFLOW_DELEGATE_KINDS,
  WORKFLOW_ROLES,
  WORKFLOW_STATUSES,
  type WorkflowNode,
  type WorkflowObservation,
} from "@lcsp/contracts/shared";
import { LCSPLogo } from "@/components/atoms/lcsp-logo";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { workflowLabel } from "../../utils/workflow-label";

const width = 192;
const height = 64;
const stride = 304;
const rowHeight = 132;

/**
 * Business purpose: Give each retained invocation a stable canvas position.
 * Business rules:
 * - Existing identities retain their lanes while new siblings occupy free lanes.
 * Execution flow:
 * 1. Resolve each depth from validated ancestry and preserve its previous lane if available.
 * 2. Assign empty lanes to new nodes and discard positions for evicted observations.
 * Failure cases:
 * - Roots start below the LCSP lockup; invalid ancestry has already been rejected at the boundary.
 * Side effects:
 * - Pure canvas projection.
 */
function placeNodes(
  nodes: readonly WorkflowNode[],
  previous: ReadonlyMap<string, number>,
) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const reserved = new Set(
    nodes.flatMap((node) =>
      previous.has(node.id) ? [previous.get(node.id)!] : [],
    ),
  );
  // Track occupied (lane, depth) cells so the first child stacks directly beneath its parent without wasting horizontal columns.
  const occupied = new Set<string>();
  const lanes = new Map<string, number>();
  let open = 0;
  const positions = new Map(
    nodes.map((node) => {
      let depth = 1;
      let current = byId.get(node.parentId ?? "");
      while (current) {
        depth++;
        current = byId.get(current.parentId ?? "");
      }
      let lane = previous.get(node.id);
      if (lane === undefined && node.parentId) {
        const parentLane = lanes.get(node.parentId);
        if (
          parentLane !== undefined &&
          !occupied.has(`${parentLane}:${depth}`)
        ) {
          lane = parentLane;
          reserved.add(lane);
        }
      }
      if (lane === undefined) {
        while (reserved.has(open)) open++;
        lane = open++;
        reserved.add(lane);
      }
      lanes.set(node.id, lane);
      occupied.add(`${lane}:${depth}`);
      return [node.id, { x: 20 + lane * stride, y: 20 + depth * rowHeight }];
    }),
  );
  return { lanes, positions };
}

/**
 * Business purpose: Show real call direction over the observed invocation tree.
 * Business rules:
 * - Only explicit live packets trigger motion and collapsed branches retain their positions.
 * Execution flow:
 * 1. Preserve node positions, draw the idle links and overlay the current event batch.
 * 2. Offer accessible node selection, viewport controls and branch disclosure.
 * Failure cases:
 * - Hidden or evicted endpoints produce no packet; fullscreen errors leave the inline canvas usable.
 * Side effects:
 * - Local viewport and selection interaction only.
 */
export function WorkflowGraphCanvas({
  nodes,
  packets,
  selectedId,
  onSelect,
}: {
  nodes: readonly WorkflowNode[];
  packets: readonly WorkflowObservation[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const signature = nodes.map((node) => node.id).join(",");
  const [layout, setLayout] = useState(() => ({
    signature,
    ...placeNodes(nodes, new Map()),
  }));
  if (layout.signature !== signature) {
    setLayout({ signature, ...placeNodes(nodes, layout.lanes) });
  }
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [zoom, setZoom] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visibleNodes = nodes.filter((node) => {
    let parent = node.parentId;
    while (parent) {
      if (collapsed.has(parent)) return false;
      parent = byId.get(parent)?.parentId ?? null;
    }
    return layout.positions.has(node.id);
  });
  const visible = new Set(visibleNodes.map((node) => node.id));
  const canvasWidth = Math.max(
    340,
    ...visibleNodes.map((node) => layout.positions.get(node.id)!.x + stride),
  );
  const canvasHeight = Math.max(
    300,
    ...visibleNodes.map((node) => layout.positions.get(node.id)!.y + 96),
  );
  const root = { x: 20, y: 20 };
  const edge = (
    to: { x: number; y: number },
    from: { x: number; y: number },
    reversed = false,
  ) => {
    const start = [from.x + width / 2, from.y + height];
    const end = [to.x + width / 2, to.y];
    const bend = (start[1]! + end[1]!) / 2;
    const path = [start, [start[0], bend], [end[0], bend], end];
    return (reversed ? path.reverse() : path)
      .map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`)
      .join(" ");
  };
  return (
    <section className="min-w-0 rounded-md border bg-background p-2">
      <div className="mb-2 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setZoom((value) => Math.min(2, value + 0.2))}
          aria-label={resolveAppMessage("pages.admin.observability.zoomIn")}
        >
          +
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setZoom((value) => Math.max(0.15, value - 0.2))}
          aria-label={resolveAppMessage("pages.admin.observability.zoomOut")}
        >
          −
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const target = viewport.current;
            if (!target) return;
            setZoom(
              Math.min(
                1,
                target.clientWidth / canvasWidth,
                target.clientHeight / canvasHeight,
              ),
            );
            target.scrollTo(0, 0);
          }}
        >
          {resolveAppMessage("pages.admin.observability.fit")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const target = viewport.current;
            if (!target) return;
            const operation = document.fullscreenElement
              ? document.exitFullscreen?.()
              : target.requestFullscreen?.();
            void operation?.catch(() => undefined);
          }}
        >
          {resolveAppMessage("pages.admin.observability.fullscreen")}
        </Button>
      </div>
      <div
        ref={viewport}
        className="h-120 max-h-dvh overflow-auto rounded border bg-background fullscreen:h-dvh"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as Element).closest("button"))
            return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: event.currentTarget.scrollLeft,
            top: event.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start)
            event.currentTarget.scrollTo(
              start.left + start.x - event.clientX,
              start.top + start.y - event.clientY,
            );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <div
          className="relative overflow-hidden"
          style={{ width: canvasWidth * zoom, height: canvasHeight * zoom }}
        >
          <div
            className="absolute origin-top-left"
            style={{
              width: canvasWidth,
              height: canvasHeight,
              transform: `scale(${zoom})`,
            }}
          >
            <svg
              className="pointer-events-none absolute inset-0 text-muted-foreground/50"
              width={canvasWidth}
              height={canvasHeight}
              aria-hidden="true"
            >
              {visibleNodes.map((node) => (
                <path
                  key={node.id}
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="2"
                  d={edge(
                    layout.positions.get(node.id)!,
                    layout.positions.get(node.parentId ?? "") ?? root,
                  )}
                />
              ))}
              {packets.map((packet) => {
                if (
                  !visible.has(packet.nodeId) ||
                  (packet.phase !== WORKFLOW_PHASES.request &&
                    packet.phase !== WORKFLOW_PHASES.response &&
                    packet.phase !== WORKFLOW_PHASES.error)
                )
                  return null;
                const position = layout.positions.get(packet.nodeId)!;
                const backward = packet.phase !== WORKFLOW_PHASES.request;
                const other =
                  layout.positions.get(packet.parentId ?? "") ?? root;
                const channelY =
                  position.y +
                  (packet.channel === WORKFLOW_CHANNELS.model ? 20 : 44);
                const local = position.x + width;
                const remote = local + 36;
                const route =
                  packet.channel === WORKFLOW_CHANNELS.agent
                    ? edge(position, other, backward)
                    : `M${backward ? remote : local},${channelY} H${backward ? local : remote}`;
                const color =
                  packet.phase === WORKFLOW_PHASES.error
                    ? "text-red-600"
                    : backward
                      ? "text-emerald-600"
                      : "text-blue-600";
                return (
                  <g
                    key={packet.id}
                    data-packet-phase={packet.phase}
                    data-packet-channel={packet.channel}
                    className={`motion-reduce:hidden ${color}`}
                  >
                    {packet.channel !== WORKFLOW_CHANNELS.agent && (
                      <>
                        <path d={route} stroke="currentColor" fill="none" />
                        <text
                          x={remote + 4}
                          y={channelY + 4}
                          fill="currentColor"
                          fontSize="11"
                        >
                          {resolveAppMessage(
                            packet.channel === WORKFLOW_CHANNELS.model
                              ? "pages.admin.observability.model"
                              : "pages.admin.observability.tool",
                          )}
                        </text>
                      </>
                    )}
                    <circle r="5" fill="currentColor">
                      <animateMotion dur="0.85s" path={route} fill="freeze" />
                    </circle>
                  </g>
                );
              })}
            </svg>
            <div className="absolute left-5 top-5 flex h-16 w-48 items-center justify-center rounded-md border bg-card">
              <LCSPLogo variant="lockup" size="sm" decorative={false} />
            </div>
            {visibleNodes.map((node) => {
              const position = layout.positions.get(node.id)!;
              const hasChildren = nodes.some(
                (child) => child.parentId === node.id,
              );
              const status =
                node.status === WORKFLOW_STATUSES.running
                  ? "border-blue-500 shadow-md shadow-blue-500/30 motion-safe:animate-pulse"
                  : node.status === WORKFLOW_STATUSES.failed
                    ? "border-red-600"
                    : node.status === WORKFLOW_STATUSES.waiting ||
                        node.status === WORKFLOW_STATUSES.interrupted
                      ? "border-amber-500"
                      : node.status === WORKFLOW_STATUSES.completed
                        ? "border-emerald-600"
                        : "border-border";
              return (
                <div
                  key={node.id}
                  className="absolute flex h-16 w-48 items-center gap-1"
                  style={{ left: position.x, top: position.y }}
                >
                  <button
                    type="button"
                    aria-pressed={node.id === selectedId}
                    onClick={() => onSelect(node.id)}
                    className={`h-16 min-w-0 flex-1 rounded-md border bg-card px-2 text-left text-sm ${status}`}
                  >
                    <span className="block font-semibold">
                      {workflowLabel(
                        node.delegateKind === WORKFLOW_DELEGATE_KINDS.tree
                          ? "treeResearcher"
                          : node.role === WORKFLOW_ROLES.assessmentAgent
                            ? "rootAgent"
                            : node.role,
                      )}{" "}
                      #{layout.lanes.get(node.id)! + 1}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {workflowLabel(node.status)}
                    </span>
                  </button>
                  {hasChildren && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-expanded={!collapsed.has(node.id)}
                      aria-label={resolveAppMessage(
                        collapsed.has(node.id)
                          ? "pages.admin.observability.expand"
                          : "pages.admin.observability.collapse",
                      )}
                      onClick={() =>
                        setCollapsed((current) => {
                          const next = new Set(current);
                          if (next.has(node.id)) next.delete(node.id);
                          else next.add(node.id);
                          return next;
                        })
                      }
                    >
                      {collapsed.has(node.id) ? "+" : "−"}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
