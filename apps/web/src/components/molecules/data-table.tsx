import type { ComponentProps, ReactNode } from "react";

import {
  Table,
  TableCell,
  TableHead,
  TableRow,
} from "@/components/ui/table";
import {
  DATA_TABLE_CELL_TONES,
  DATA_TABLE_ROW_DENSITIES,
  type DataTableCellTone,
  type DataTableRowDensity,
} from "@/components/types/data-table.types";
import { cn } from "@/lib/utils";

const ROW_DENSITY_CLASSES: Record<DataTableRowDensity, string> = {
  [DATA_TABLE_ROW_DENSITIES.compact]: "h-9",
  [DATA_TABLE_ROW_DENSITIES.default]: "h-12",
  [DATA_TABLE_ROW_DENSITIES.tall]: "h-22.5",
};

const CELL_TONE_CLASSES: Record<DataTableCellTone, string> = {
  [DATA_TABLE_CELL_TONES.primary]: "font-semibold text-foreground",
  [DATA_TABLE_CELL_TONES.muted]: "text-muted-foreground",
  [DATA_TABLE_CELL_TONES.action]: "font-medium text-brand-deep",
  [DATA_TABLE_CELL_TONES.plain]: "text-foreground",
};

/**
 * Business purpose: Give every customer data list (assessments, reports, requests, selectable rules) the same Figma Light table chrome: a white bordered card with a canvas-tinted header band and divider-separated rows.
 * Business rules:
 * - Domain-neutral: it knows nothing about assessments or reports, only layout and typography roles.
 * - Wide tables scroll inside the card instead of clipping, so every column stays reachable at narrow widths.
 * Execution flow:
 * 1. Render the bordered card that clips its rounded corners.
 * 2. Render the shared `Table` primitive (which provides the horizontal scroll container) inside it.
 * Failure cases:
 * - None; an empty body renders just the header band.
 * Side effects:
 * - Pure presentational component.
 */
export function DataTable({
  className,
  tableClassName,
  children,
}: {
  className?: string;
  tableClassName?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="data-table"
      className={cn(
        "overflow-hidden rounded-lg border border-border bg-card",
        className,
      )}
    >
      <Table className={tableClassName}>{children}</Table>
    </div>
  );
}

/** Header row of a `DataTable`: the canvas-tinted band that carries the column titles. */
export function DataTableHeaderRow({
  className,
  ...props
}: ComponentProps<typeof TableRow>) {
  return (
    <TableRow
      className={cn("bg-background hover:bg-background", className)}
      {...props}
    />
  );
}

/** Column title cell: 12px medium muted text on the header band. */
export function DataTableHead({
  className,
  ...props
}: ComponentProps<typeof TableHead>) {
  return (
    <TableHead
      className={cn(
        "h-9 px-4 text-xs font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** Body row of a `DataTable`; `density` selects the Figma row height and is exposed as `data-density`. */
export function DataTableRow({
  density = DATA_TABLE_ROW_DENSITIES.default,
  className,
  ...props
}: ComponentProps<typeof TableRow> & { density?: DataTableRowDensity }) {
  return (
    <TableRow
      data-density={density}
      className={cn("bg-card", ROW_DENSITY_CLASSES[density], className)}
      {...props}
    />
  );
}

/** Body cell; `tone` selects the text role (row title, supporting value, row action) and is exposed as `data-tone`. */
export function DataTableCell({
  tone = DATA_TABLE_CELL_TONES.plain,
  className,
  ...props
}: ComponentProps<typeof TableCell> & { tone?: DataTableCellTone }) {
  return (
    <TableCell
      data-tone={tone}
      className={cn("px-4 py-2 text-sm", CELL_TONE_CLASSES[tone], className)}
      {...props}
    />
  );
}
