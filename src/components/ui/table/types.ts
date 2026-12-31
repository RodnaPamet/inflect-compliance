/**
 * The types of the table platform.
 *
 * TanStack Table v9 puts a table's feature set first in nearly every one of its
 * types. Ours is always the one of `./features`, so the names below have it
 * filled in, and a page writes `ColumnDef<MyRow>`.
 */
import type {
  Cell as TanstackCell,
  Column as TanstackColumn,
  ColumnDef as TanstackColumnDef,
  ColumnPinningState,
  ColumnResizeMode,
  ColumnVisibilityState,
  PaginationState,
  Row as TanstackRow,
  RowData,
  RowSelectionState,
  Table as TanstackTable,
} from "@tanstack/react-table";
import type {
  Dispatch,
  HTMLAttributes,
  MouseEvent,
  ReactNode,
  SetStateAction,
} from "react";
import type { DataTableFeatures } from "./features";

export type {
  ColumnVisibilityState,
  ExpandedState,
  RowSelectionState,
} from "@tanstack/react-table";

// ── TanStack's types with our features ──────────────────────────────

/** What a row may hold: every `T` below extends it. */
export type TableRowData = RowData;

/**
 * The one `any` of the platform. The columns of a table hold values of
 * different types in one array, and a cell renderer paints what `getValue()`
 * gives it. With `unknown` here every renderer would need a cast.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ColumnDef<T extends TableRowData, TValue = any> = TanstackColumnDef<
  DataTableFeatures,
  T,
  TValue
>;

export type Column<T extends TableRowData, TValue = unknown> = TanstackColumn<
  DataTableFeatures,
  T,
  TValue
>;

export type Cell<T extends TableRowData, TValue = unknown> = TanstackCell<
  DataTableFeatures,
  T,
  TValue
>;

export type Row<T extends TableRowData> = TanstackRow<DataTableFeatures, T>;

export type TableInstance<T extends TableRowData> = TanstackTable<
  DataTableFeatures,
  T
>;

// ── Props ───────────────────────────────────────────────────────────

/**
 * The page is the caller's: with `pagination` it also gives the row count of
 * all pages and takes the new page. Without it there is no footer.
 */
type PaginationProps =
  | {
      /** `pageIndex` counts from 1. */
      pagination: PaginationState;
      onPaginationChange: Dispatch<SetStateAction<PaginationState>>;
      rowCount: number;
    }
  | {
      pagination?: undefined;
      onPaginationChange?: undefined;
      rowCount?: undefined;
    };

interface CommonTableProps<T extends TableRowData> {
  data: T[];
  columns: ColumnDef<T>[];
  /** Laid under every column definition, for sizes and flags they share. */
  defaultColumn?: Partial<ColumnDef<T>>;

  // ── What stands in place of the rows ──

  /** Lays a spinner over the table. */
  loading?: boolean;
  /** Shown instead of the rows. A text is set in the platform's error state. */
  error?: ReactNode;
  /** Shown when there are no rows. The default names `resourceName`. */
  emptyState?: ReactNode;
  /** What the rows are called, for the empty state and the footer. */
  resourceName?: (plural: boolean) => string;

  // ── Rows ──

  /** Needed for selection: a selected row is remembered by this id. */
  getRowId?: (row: T) => string;
  /**
   * Opens a row. It runs on a click when selection is off and on a double
   * click when it is on, because the click then selects.
   */
  onRowClick?: (row: Row<T>, event: MouseEvent) => void;
  /** A click with another button, to open the row in a new tab for example. */
  onRowAuxClick?: (row: Row<T>, event: MouseEvent) => void;
  /** Attributes for the `<tr>`, the same for all rows or made for each. */
  rowProps?:
    | HTMLAttributes<HTMLTableRowElement>
    | ((row: Row<T>) => HTMLAttributes<HTMLTableRowElement>);
  /** Gives a row a chevron that opens and closes it. */
  getRowCanExpand?: (row: Row<T>) => boolean;
  /**
   * The rows under an open row. They are `<tr>`s of the same table; the ids of
   * the visible columns say which cells they need.
   */
  renderAlignedSubRows?: (row: Row<T>, columnIds: string[]) => ReactNode;
  /** Called near the last row. Leave it out when there is nothing more to load. */
  onReachEnd?: () => void;

  // ── Sorting ──

  /** The ids of the columns whose header sorts. The caller sorts the data. */
  sortableColumns?: string[];
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  onSortChange?: (sort: { sortBy?: string; sortOrder?: "asc" | "desc" }) => void;

  // ── Selection ──

  /** The column of checkboxes. On unless this is false. */
  selectionEnabled?: boolean;
  /** The selected rows by id. A new value replaces the table's own state. */
  selectedRows?: RowSelectionState;
  onRowSelectionChange?: (rows: Row<T>[]) => void;
  /** What the toolbar over the header offers while rows are selected. */
  selectionControls?: (table: TableInstance<T>) => ReactNode;

  // ── Columns ──

  /** False hides a column. A new value replaces the table's own state. */
  columnVisibility?: ColumnVisibilityState;
  onColumnVisibilityChange?: (visibility: ColumnVisibilityState) => void;
  /** The ids of the columns that stay in view while the others scroll. */
  columnPinning?: Partial<ColumnPinningState>;
  /** Puts a handle on each header that drags the column's width. */
  enableColumnResizing?: boolean;
  /** Whether a drag resizes as it goes (the default) or when it ends. */
  columnResizeMode?: ColumnResizeMode;

  // ── Places for a class or an element ──

  /** On the `<table>`. */
  className?: string;
  /** On the frame around everything. */
  containerClassName?: string;
  /** On the region that scrolls. */
  scrollWrapperClassName?: string;
  /** On the box of the empty state and of the error. */
  emptyWrapperClassName?: string;
  thClassName?: string | ((columnId: string) => string);
  tdClassName?: string | ((columnId: string, row: Row<T>) => string);
  /** Set at the right end of each cell. */
  cellRight?: (cell: Cell<T>) => ReactNode;
  /** Under the table, inside the region that scrolls. */
  children?: ReactNode;
  /** Makes the row count in the footer a link to a page with all rows. */
  paginationAllRowsHref?: string;
  /** The name of the region that scrolls. */
  "aria-label"?: string;
}

/** What `useTable` takes. */
export type UseTableProps<T extends TableRowData> = CommonTableProps<T> &
  PaginationProps;

/** What `<Table>` takes: the same, and the instance that `useTable` made of it. */
export type TableProps<T extends TableRowData> = UseTableProps<T> & {
  table: TableInstance<T>;
};
