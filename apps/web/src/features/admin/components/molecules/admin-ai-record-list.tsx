"use client";
import { useId, useState } from "react";
import { PencilIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ActionButton } from "@/components/molecules/action-button";
import {
  Table,
  TableHeader,
  TableHead,
  TableRow,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { AI_SETTINGS_PAGE_SIZE } from "../../config/admin-ai-configuration.config";
import type { AdminAiRecordListProps } from "../../types/admin-ai-collection.types";

/**
 * Business purpose: Keep model and connection inventories scannable as their configuration grows.
 * Business rules: Search covers display names and routing details; pagination never removes form values.
 * Execution flow: 1. Filter the safe records. 2. Bound the current page. 3. Open an editor only on explicit selection.
 * Failure cases: No matches render an empty row; shrinking lists clamp to the last available page.
 * Side effects: Local navigation state and an explicit editor-selection callback only; no saves or provider calls.
 */
export function AdminAiRecordList({ records, onEdit }: AdminAiRecordListProps) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const id = useId();
  const t = (key: string) =>
    resolveAppMessage(
      `pages.admin.aiConfiguration.collection.${key}` as MessageKey,
    );
  const filtered = records.filter((record) =>
    `${record.name} ${record.detail}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / AI_SETTINGS_PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  // Page changes affect safe summary rows only; RHF owns every unsaved field outside this list.
  const visible = filtered.slice(
    current * AI_SETTINGS_PAGE_SIZE,
    (current + 1) * AI_SETTINGS_PAGE_SIZE,
  );
  return (
    <div className="min-w-0 space-y-3" data-testid="ai-record-list">
      <div className="max-w-md space-y-1.5">
        <label htmlFor={id} className="text-sm font-medium">
          {t("search")}
        </label>
        <Input
          id={id}
          type="search"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          value={search}
          className="h-11 sm:h-10"
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(0);
          }}
        />
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead>
                {resolveAppMessage("pages.admin.aiConfiguration.name")}
              </TableHead>
              <TableHead className="w-24">{t("status")}</TableHead>
              <TableHead className="w-14">
                <span className="sr-only">{t("edit")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((record) => (
              <TableRow key={record.key}>
                <TableCell className="whitespace-normal">
                  <span className="block break-words font-medium">
                    {record.name}
                  </span>
                  <span className="mt-0.5 block break-all text-xs text-muted-foreground">
                    {record.detail}
                  </span>
                </TableCell>
                <TableCell className="text-xs whitespace-normal">
                  {t(record.enabled ? "enabled" : "disabled")}
                </TableCell>
                <TableCell>
                  <ActionButton
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-11"
                    icon={PencilIcon}
                    aria-label={`${t("edit")}: ${record.name}`}
                    onClick={() => onEdit(record.key)}
                  />
                </TableCell>
              </TableRow>
            ))}
            {!visible.length ? (
              <TableRow>
                <TableCell
                  colSpan={3}
                  className="py-8 text-center text-muted-foreground"
                >
                  {t("empty")}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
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
              aria-label={t("previous")}
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            />
            <ActionButton
              type="button"
              variant="outline"
              size="icon"
              className="size-11"
              icon={ChevronRightIcon}
              aria-label={t("next")}
              disabled={current + 1 >= pages}
              onClick={() => setPage(current + 1)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
