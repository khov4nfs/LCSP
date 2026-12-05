"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { ActionButton } from "@/components/molecules/action-button";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { AI_SETTINGS_PAGE_SIZE } from "../../config/admin-ai-configuration.config";
import type { ModelPricingAllowlistedModelView } from "@lcsp/contracts/billing";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { usageAgentLabel } from "../../utils/admin-usage-labels";

type AdminPricingAllowlistTableProps = {
  models: readonly ModelPricingAllowlistedModelView[];
};

/**
 * Business purpose: Show allowlisted pricing routes without growing the page for every configured model.
 * Business rules: Search and pagination only change the visible inventory; tariff resolution remains server-owned.
 * Execution flow: 1. Match route identities. 2. Clamp the selected page. 3. Show at most ten routes.
 * Failure cases: Empty inventory keeps its existing state; a search without matches renders an empty table.
 * Side effects: Local search and page state only; no provider calls or writes.
 */
export function AdminPricingAllowlistTable({
  models,
}: AdminPricingAllowlistTableProps) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const id = useId();
  // Bound the list independently from the number of configured model routes.
  const filtered = models.filter((entry) =>
    `${entry.role} ${entry.routeKey} ${entry.provider} ${entry.resolvedModel}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / AI_SETTINGS_PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = filtered.slice(
    current * AI_SETTINGS_PAGE_SIZE,
    (current + 1) * AI_SETTINGS_PAGE_SIZE,
  );
  return (
    <Card className="rounded-lg border border-border bg-card shadow-none">
      <CardHeader>
        <CardTitle className="text-base font-semibold">
          {resolveAppMessage("pages.admin.pricing.sections.allowlistTitle")}
        </CardTitle>
        <CardDescription>
          {resolveAppMessage(
            "pages.admin.pricing.sections.allowlistDescription",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="max-w-md space-y-1.5">
          <label htmlFor={id} className="text-sm font-medium">
            {resolveAppMessage("pages.admin.aiConfiguration.collection.search")}
          </label>
          <Input
            id={id}
            type="search"
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
          />
        </div>
        {models.length === 0 ? (
          <Empty
            className="border border-dashed border-border py-8"
            data-testid="admin-pricing-allowlist-empty"
          >
            <EmptyHeader>
              <EmptyTitle>
                {resolveAppMessage(
                  "pages.admin.pricing.emptyStates.noAllowlistTitle",
                )}
              </EmptyTitle>
              <EmptyDescription>
                {resolveAppMessage(
                  "pages.admin.pricing.emptyStates.noAllowlistDescription",
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div
            role="region"
            tabIndex={0}
            aria-label={resolveAppMessage(
              "pages.admin.pricing.sections.allowlistTableRegionAria",
            )}
            className="overflow-x-auto rounded-md border border-border focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <Table data-testid="admin-pricing-allowlist-table">
              <TableCaption className="sr-only">
                {resolveAppMessage(
                  "pages.admin.pricing.sections.allowlistCaption",
                )}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.role")}
                  </TableHead>
                  <TableHead scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.routeKey")}
                  </TableHead>
                  <TableHead scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.provider")}
                  </TableHead>
                  <TableHead scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.model")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((entry) => (
                  <TableRow key={`${entry.role}:${entry.routeKey}`}>
                    {/* Resolve internal agent role keys (e.g. claim-author, default) to human-readable localized labels. */}
                    <TableCell className="text-xs font-medium text-foreground">
                      {usageAgentLabel(entry.role)}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {entry.routeKey}
                    </TableCell>
                    <TableCell className="font-medium text-foreground">
                      {entry.provider}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-foreground">
                      {entry.resolvedModel}
                    </TableCell>
                  </TableRow>
                ))}
                {!visible.length ? (
                  <TableRow>
                    <TableCell
                      colSpan={4}
                      className="py-8 text-center text-muted-foreground"
                    >
                      {resolveAppMessage(
                        "pages.admin.aiConfiguration.collection.empty",
                      )}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        )}
        {/* Single-page results have no navigation action to display. */}
      {pages > 1 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p
              className="text-xs tabular-nums text-muted-foreground"
              role="status"
            >
              {formatAppMessage("pages.admin.aiConfiguration.collection.page", {
                page: current + 1,
                pages,
                count: filtered.length,
              })}
            </p>
            <div className="flex gap-1">
              <ActionButton
                type="button"
                variant="outline"
                size="icon"
                className="size-11"
                icon={ChevronLeftIcon}
                disabled={current === 0}
                aria-label={resolveAppMessage(
                  "pages.admin.aiConfiguration.collection.previous",
                )}
                onClick={() => setPage(current - 1)}
              />
              <ActionButton
                type="button"
                variant="outline"
                size="icon"
                className="size-11"
                icon={ChevronRightIcon}
                disabled={current + 1 >= pages}
                aria-label={resolveAppMessage(
                  "pages.admin.aiConfiguration.collection.next",
                )}
                onClick={() => setPage(current + 1)}
              />
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
