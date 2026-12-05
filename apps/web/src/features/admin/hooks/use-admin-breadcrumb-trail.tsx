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
  register: () => undefined,
  unregister: () => undefined,
};

const AdminBreadcrumbContext =
  createContext<AdminBreadcrumbContextValue>(NOOP_CONTEXT);

/**
 * Why: the header breadcrumb is derived from the URL, but admin screens go several levels
 * deeper without changing it (tabs, rule detail, batch runs), so the trail stopped at the
 * outer section. How: the shell owns this provider; every page/view that opens a deeper
 * level registers its crumbs and the header appends them, ordered by `order`, after the
 * route crumbs. Invariants: registrations are removed on unmount, so leaving a view (or a
 * route) drops its crumbs; outside the provider (isolated tests) the hook is a no-op.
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

/** Crumbs registered by the currently mounted pages/views, in display order. */
export function useAdminBreadcrumbItems(): readonly AdminBreadcrumbTrailItem[] {
  return useContext(AdminBreadcrumbContext).items;
}

/**
 * Business purpose: Let a page or nested view add the levels it opened to the admin header trail.
 * Business rules: A deeper level must register a larger `order` than its parent so the trail
 * reads outer to inner; pass `null` while the level is not open (or data is not loaded yet).
 * Execution flow: 1. Keep the latest `onSelect` callbacks in a ref. 2. Re-register only when
 * labels/targets change. 3. Unregister on unmount.
 * Failure cases: Outside `AdminBreadcrumbProvider` it silently does nothing.
 * Side effects: Updates shell breadcrumb state; no navigation by itself.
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
