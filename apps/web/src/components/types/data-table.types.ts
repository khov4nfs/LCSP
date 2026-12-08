/** Row heights of the LCSP Light data tables (Figma `LCSP Data / ... row` frames). */
export const DATA_TABLE_ROW_DENSITIES = {
  /** Single-line report and request rows (36px in Figma). */
  compact: "compact",
  /** Selectable rule rows (48px in Figma). */
  default: "default",
  /** Two-line assessment rows with a primary and secondary line (90px in Figma). */
  tall: "tall",
} as const;

export type DataTableRowDensity =
  (typeof DATA_TABLE_ROW_DENSITIES)[keyof typeof DATA_TABLE_ROW_DENSITIES];

/** Text roles of a data table cell: the row title, supporting values and the row action. */
export const DATA_TABLE_CELL_TONES = {
  primary: "primary",
  muted: "muted",
  action: "action",
  plain: "plain",
} as const;

export type DataTableCellTone =
  (typeof DATA_TABLE_CELL_TONES)[keyof typeof DATA_TABLE_CELL_TONES];
