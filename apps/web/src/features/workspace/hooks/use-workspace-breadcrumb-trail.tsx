"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Sibling destination shown inside a workspace breadcrumb separator dropdown. */
export type WorkspaceBreadcrumbSiblingItem = {
  readonly key: string;
  readonly label: string;
  readonly href?: string;
  readonly onSelect?: () => void;
  readonly active?: boolean;
};

/** One crumb contributed by a workspace page/view for a level beyond the top-level nav. */
export type WorkspaceBreadcrumbTrailItem = {
  readonly key: string;
  readonly label: string;
  readonly href?: string;
  readonly onSelect?: () => void;
  readonly siblings?: readonly WorkspaceBreadcrumbSiblingItem[];
};

type Registration = {
  readonly order: number;
  readonly items: readonly WorkspaceBreadcrumbTrailItem[];
};

type WorkspaceBreadcrumbContextValue = {
  readonly items: readonly WorkspaceBreadcrumbTrailItem[];
  readonly register: (id: string, registration: Registration) => void;
  readonly unregister: (id: string) => void;
};

const NOOP_CONTEXT: WorkspaceBreadcrumbContextValue = {
  items: [],
  register: () => undefined,
  unregister: () => undefined,
};

const WorkspaceBreadcrumbContext =
  createContext<WorkspaceBreadcrumbContextValue>(NOOP_CONTEXT);

/**
 * Why: workspace pages navigate deeper (document reader, compliance tabs, selected assessment)
 * while the shell header only knew the top-level section.
 * How: scopes a registration map to the workspace shell so mounted pages/views append ordered
 * crumbs after the section crumb and automatically clean them up on unmount.
 */
export function WorkspaceBreadcrumbProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [registrations, setRegistrations] = useState<
    Readonly<Record<string, Registration>>
  >({});

  const register = useCallback((id: string, registration: Registration) => {
    setRegistrations((current) => ({ ...current, [id]: registration }));
  }, []);

  const unregister = useCallback((id: string) => {
    setRegistrations((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);

  const value = useMemo<WorkspaceBreadcrumbContextValue>(() => {
    const items = Object.values(registrations)
      .sort((left, right) => left.order - right.order)
      .flatMap((registration) => registration.items);
    return { items, register, unregister };
  }, [registrations, register, unregister]);

  return (
    <WorkspaceBreadcrumbContext.Provider value={value}>
      {children}
    </WorkspaceBreadcrumbContext.Provider>
  );
}

/** Crumbs registered by the currently mounted workspace views, in display order. */
export function useWorkspaceBreadcrumbItems(): readonly WorkspaceBreadcrumbTrailItem[] {
  return useContext(WorkspaceBreadcrumbContext).items;
}

/**
 * Business purpose: Register deeper workspace navigation levels in the shared shell header breadcrumb.
 * Business rules: Deeper views pass a higher `order`; passing `null` unregisters the level.
 * Execution flow: 1. Keep latest callbacks in ref. 2. Re-register when labels/targets change. 3. Unregister on unmount.
 * Failure cases: No-op outside WorkspaceBreadcrumbProvider (e.g., isolated unit tests).
 * Side effects: Updates shell breadcrumb context state.
 */
export function useWorkspaceBreadcrumbTrail(
  order: number,
  items: readonly WorkspaceBreadcrumbTrailItem[] | null,
): void {
  const { register, unregister } = useContext(WorkspaceBreadcrumbContext);
  const id = useId();
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });

  const signature = items
    ? JSON.stringify(
        items.map((item) => [
          item.key,
          item.label,
          item.href ?? "",
          Boolean(item.onSelect),
          item.siblings?.map((sibling) => [
            sibling.key,
            sibling.label,
            sibling.href ?? "",
            Boolean(sibling.onSelect),
            Boolean(sibling.active),
          ]) ?? null,
        ]),
      )
    : null;

  useEffect(() => {
    if (signature === null) {
      unregister(id);
      return;
    }
    const resolved = (latest.current ?? []).map((item) => ({
      ...item,
      ...(item.onSelect
        ? {
            onSelect: () =>
              latest.current?.find((entry) => entry.key === item.key)?.onSelect?.(),
          }
        : {}),
      ...(item.siblings
        ? {
            siblings: item.siblings.map((sibling) =>
              sibling.onSelect
                ? {
                    ...sibling,
                    onSelect: () =>
                      latest.current
                        ?.find((entry) => entry.key === item.key)
                        ?.siblings?.find((s) => s.key === sibling.key)
                        ?.onSelect?.(),
                  }
                : sibling,
            ),
          }
        : {}),
    }));
    register(id, { order, items: resolved });
  }, [id, order, register, signature, unregister]);

  useEffect(() => () => unregister(id), [id, unregister]);
}
