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

/**
 * Sibling destination shown inside a breadcrumb item's dropdown menu so the admin can jump
 * directly to another page or tab at the same level.
 */
export type AdminBreadcrumbSiblingItem = {
  readonly key: string;
  readonly label: string;
  readonly href?: string;
  readonly onSelect?: () => void;
  readonly active?: boolean;
};

/**
 * One crumb contributed by a page for a level that the URL alone cannot describe
 * (a loaded version label, an open tab, an inspected rule...).
 */
export type AdminBreadcrumbTrailItem = {
  /** Stable identity inside one registration; also the React key. */
  readonly key: string;
  /** Already-resolved display text (localized copy or a data value such as a title). */
  readonly label: string;
  /** Navigates to another route when clicked. */
  readonly href?: string;
  /** In-page navigation (close a detail view, switch a tab) when there is no route to visit. */
  readonly onSelect?: () => void;
  /** Optional sibling pages/tabs rendered in a shadcn DropdownMenu on this crumb. */
  readonly siblings?: readonly AdminBreadcrumbSiblingItem[];
};

type Registration = {
  readonly order: number;
  readonly items: readonly AdminBreadcrumbTrailItem[];
};

type AdminBreadcrumbContextValue = {
  readonly items: readonly AdminBreadcrumbTrailItem[];
  readonly register: (id: string, registration: Registration) => void;
  readonly unregister: (id: string) => void;
};

const NOOP_CONTEXT: AdminBreadcrumbContextValue = {
  items: [],
  /**
   * Business purpose: Provide a safe no-op breadcrumb registration fallback outside the admin shell provider.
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
   * Business purpose: Provide a safe no-op breadcrumb unregistration fallback outside the admin shell provider.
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

const AdminBreadcrumbContext =
  createContext<AdminBreadcrumbContextValue>(NOOP_CONTEXT);

/**
 * Business purpose: Provide shared deeper breadcrumb trail registration state for the admin shell header.
 * Business rules:
 * - Mounted admin pages and nested views register deeper breadcrumb items ordered from outer to inner by `order`.
 * - Registrations are keyed by component instance id and removed automatically when the view unmounts.
 * Execution flow:
 * 1. Maintain a map of active breadcrumb registrations in React state.
 * 2. Expose stable `register` and `unregister` callbacks for child hooks.
 * 3. Sort active registrations by ascending `order` and flatten them into the context `items` array.
 * Failure cases:
 * - Unregistering an unknown id is a safe no-op and preserves current state.
 * Side effects:
 * - Updates React context state for the admin shell header when child views mount, update, or unmount.
 */
export function AdminBreadcrumbProvider({ children }: { children: ReactNode }) {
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

  const value = useMemo<AdminBreadcrumbContextValue>(() => {
    const items = Object.values(registrations)
      .sort((left, right) => left.order - right.order)
      .flatMap((registration) => registration.items);
    return { items, register, unregister };
  }, [registrations, register, unregister]);

  return (
    <AdminBreadcrumbContext.Provider value={value}>
      {children}
    </AdminBreadcrumbContext.Provider>
  );
}

/**
 * Business purpose: Read the ordered list of deeper admin breadcrumb items registered by currently mounted views.
 * Business rules:
 * - Returns items sorted by registration `order` from outer section to innermost active view.
 * Execution flow:
 * 1. Read `items` from `AdminBreadcrumbContext`.
 * 2. Return the readonly array of registered breadcrumb trail items.
 * Failure cases:
 * - Returns an empty array when called outside `AdminBreadcrumbProvider`.
 * Side effects:
 * - None; read-only React context selector.
 */
export function useAdminBreadcrumbItems(): readonly AdminBreadcrumbTrailItem[] {
  return useContext(AdminBreadcrumbContext).items;
}

/**
 * Business purpose: Let a page or nested view register the deeper navigation levels it opened into the admin header trail.
 * Business rules:
 * - A deeper level must register a larger `order` than its parent so the trail reads outer to inner.
 * - Passing `null` unregisters the level while it is closed or while required data is still loading.
 * Execution flow:
 * 1. Keep the latest `onSelect` callbacks in a ref so closure updates do not re-trigger registration.
 * 2. Re-register serialized trail items only when visible labels, hrefs, or sibling structure change.
 * 3. Unregister the hook's registration id on unmount or when `items` becomes `null`.
 * Failure cases:
 * - Outside `AdminBreadcrumbProvider`, `register` and `unregister` silently do nothing.
 * Side effects:
 * - Updates `AdminBreadcrumbProvider` state; performs no router navigation by itself.
 */
export function useAdminBreadcrumbTrail(
  order: number,
  items: readonly AdminBreadcrumbTrailItem[] | null,
): void {
  const { register, unregister } = useContext(AdminBreadcrumbContext);
  const id = useId();
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });

  // `onSelect` is excluded on purpose: callers pass fresh closures every render and the
  // ref above always resolves the newest one, so only visible changes trigger an update.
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
             * Business purpose: Invoke the latest `onSelect` handler for the registered breadcrumb item.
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
                     * Business purpose: Invoke the latest `onSelect` handler for a breadcrumb sibling option.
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
