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
  /**
   * Business purpose: Provide a safe no-op breadcrumb registration fallback outside the workspace shell provider.
   * Business rules:
   * - Accepts any registration payload without mutating state when no provider is mounted.
   * Execution flow:
   * 1. Return undefined immediately without storing the registration.
   * Failure cases:
   * - None; isolated renders without a provider intentionally ignore trail updates.
   * Side effects:
   * - None; pure no-op fallback.
   */
  register: () => undefined,
  /**
   * Business purpose: Provide a safe no-op breadcrumb unregistration fallback outside the workspace shell provider.
   * Business rules:
   * - Accepts any registration id without mutating state when no provider is mounted.
   * Execution flow:
   * 1. Return undefined immediately without removing any registration.
   * Failure cases:
   * - None; isolated renders without a provider intentionally ignore cleanup calls.
   * Side effects:
   * - None; pure no-op fallback.
   */
  unregister: () => undefined,
};

const WorkspaceBreadcrumbContext =
  createContext<WorkspaceBreadcrumbContextValue>(NOOP_CONTEXT);

/**
 * Business purpose: Provide shared deeper breadcrumb trail registration state for the workspace shell header.
 * Business rules:
 * - Mounted workspace pages and nested views register deeper crumbs ordered from outer to inner by `order`.
 * - Registrations are keyed by component instance id and removed automatically when the view unmounts.
 * Execution flow:
 * 1. Maintain a map of active workspace breadcrumb registrations in React state.
 * 2. Expose stable `register` and `unregister` callbacks for child hooks.
 * 3. Sort active registrations by ascending `order` and flatten them into the context `items` array.
 * Failure cases:
 * - Unregistering an unknown id is a safe no-op and preserves current state.
 * Side effects:
 * - Updates React context state for the workspace shell header when child views mount, update, or unmount.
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

/**
 * Business purpose: Read the ordered list of deeper workspace breadcrumb items registered by mounted views.
 * Business rules:
 * - Returns items sorted by registration `order` from section crumb to innermost active view.
 * Execution flow:
 * 1. Read `items` from `WorkspaceBreadcrumbContext`.
 * 2. Return the readonly array of registered workspace breadcrumb items.
 * Failure cases:
 * - Returns an empty array when called outside `WorkspaceBreadcrumbProvider`.
 * Side effects:
 * - None; read-only React context selector.
 */
export function useWorkspaceBreadcrumbItems(): readonly WorkspaceBreadcrumbTrailItem[] {
  return useContext(WorkspaceBreadcrumbContext).items;
}

/**
 * Business purpose: Register deeper workspace navigation levels in the shared shell header breadcrumb.
 * Business rules:
 * - Deeper views must pass a higher `order` than their parent so the trail reads outer to inner.
 * - Passing `null` unregisters the level while closed or awaiting data.
 * Execution flow:
 * 1. Keep latest `onSelect` callbacks in a ref so closure identity changes do not re-trigger registration.
 * 2. Re-register serialized trail items only when visible labels, hrefs, or sibling structure change.
 * 3. Unregister on unmount or when `items` becomes `null`.
 * Failure cases:
 * - No-op outside `WorkspaceBreadcrumbProvider` (e.g., isolated unit tests).
 * Side effects:
 * - Updates shell breadcrumb context state; performs no router navigation by itself.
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
            /**
             * Business purpose: Invoke the latest `onSelect` handler for the registered workspace breadcrumb item.
             * Business rules:
             * - Always resolves through `latest.current` so stale closures are never invoked.
             * Execution flow:
             * 1. Look up the matching item by `key` in `latest.current` and call its `onSelect`.
             * Failure cases:
             * - Safely no-ops if the item was unregistered or no longer has `onSelect`.
             * Side effects:
             * - Triggers the caller-provided view transition callback.
             */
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
                    /**
                     * Business purpose: Invoke the latest `onSelect` handler for a workspace breadcrumb sibling option.
                     * Business rules:
                     * - Always resolves both the parent item and sibling by `key` from `latest.current`.
                     * Execution flow:
                     * 1. Find the current item and matching sibling in `latest.current` and call `onSelect`.
                     * Failure cases:
                     * - Safely no-ops if the item or sibling is no longer present.
                     * Side effects:
                     * - Triggers the caller-provided sibling navigation or tab-switch callback.
                     */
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
