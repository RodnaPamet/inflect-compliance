"use client";

/**
 * `EntityListPage` — composition shell for entity list pages.
 *
 * Wraps the standard `<ListPageShell>` (Epic 52) +
 * `<FilterToolbar>` (Epic 53) + `<DataTable>` (Epic 52) arrangement
 * every list page uses, so consumers stop hand-writing the same
 * 30-line `<ListPageShell.Header>...<ListPageShell.Body>` block.
 *
 * Inspiration: CISO-Assistant's `ModelTable.svelte` shows the value
 * of one shell across every entity list. Inflect already has the
 * underlying primitives (DataTable + ListPageShell + FilterToolbar);
 * what was missing was the higher-level composition that bundles
 * them. This file is that bundle.
 *
 * What stays in the page:
 *
 *   - Column definitions (typed via `createColumns<TRow>()` so the
 *     row shape isn't erased)
 *   - Filter definitions (`buildXFilters` from each page's
 *     `filter-defs.ts`)
 *   - Data fetching, mutations, optimistic updates
 *   - Detail / create modals + sheets (rendered as children — they
 *     live next to the page state that drives them)
 *   - Permission gates on header actions
 *   - URL sync (handled by `<FilterProvider>` from the page)
 *
 * What the shell carries:
 *
 *   - The 3-slot ListPageShell layout (header + filters + body)
 *   - Header chrome: title + count line + right-aligned actions
 *   - FilterToolbar wiring (defs + searchId + searchPlaceholder
 *     + the right-side actions slot for the ColumnsDropdown)
 *   - DataTable wiring (every prop the consumer cares about
 *     surfaces; nothing forced)
 *   - Children passthrough so modals/sheets sit at the page-state
 *     level, not nested in the shell's tree
 *
 * What this is NOT:
 *
 *   - A JSON-driven generic table. Columns are typed React nodes
 *     the page builds with full TanStack power.
 *   - A data fetcher. Pages run their queries — see
 *     `ControlsClient` for the canonical React Query shape.
 *   - A wrapper that hides DataTable's prop surface. Most table
 *     props pass through directly so a feature added to DataTable
 *     (sorting, batch actions, column visibility) is reachable
 *     without a shell change.
 */

import { type ReactNode } from 'react';

import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { DataTable, type DataTableProps, type TableRowData } from '@/components/ui/table';
import type { FilterType } from '@/components/ui/filter';
import { type BreadcrumbItem } from '@/components/ui/breadcrumbs';

// ─── Header ────────────────────────────────────────────────────────

export interface EntityListPageHeader {
    /**
     * Optional breadcrumb trail rendered ABOVE the title. Pass an array
     * of `{ label, href? }` items; the last item is automatically
     * marked as the current page. See `<Breadcrumbs>` for the full
     * shape (truncation, separators, custom current).
     */
    breadcrumbs?: ReadonlyArray<BreadcrumbItem>;
    /**
     * Optional back affordance rendered above the title. Pass
     * `{ smart: true }` (RQ4-4) on a subpage so the page mounts
     * `<BackAffordance>` — it resolves the in-tab referrer first, then
     * the IA-canonical parent from `resolveCanonicalParent`. Forwarded
     * verbatim to `<PageHeader back=…>`.
     */
    back?: PageHeaderBack;
    /**
     * Optional uppercase eyebrow rendered above the title (v2-PR-12).
     * Conventionally the resource name in screaming-quiet caps —
     * e.g. "Controls" above a "Compliance register" title. The trio
     * (eyebrow + title + description) gives every list page the same
     * 3-line composition signature.
     */
    eyebrow?: ReactNode;
    /** Title rendered in the page header (string or ReactNode). */
    title: ReactNode;
    /**
     * Optional count / subtitle line beneath the title. Threaded
     * through to the PageHeader's `description` slot — the v2 polish
     * convention is one sentence ≤ 80 chars, ending with an action
     * prompt or a count summary.
     */
    count?: ReactNode;
    /**
     * Optional descriptive sentence below the title (v2-PR-12).
     * Distinct from `count` — `description` carries narrative
     * context ("Track and treat enterprise risk in one register"),
     * `count` is the rolling tally. When both are passed,
     * `description` wins; when neither is, the line is omitted.
     */
    description?: ReactNode;
    /** Right-side action area (create button, dashboard nav, etc.). */
    actions?: ReactNode;
}

// ─── Filters ──────────────────────────────────────────────────────

export interface EntityListPageFilters {
    /** Filter definitions (typically resolved via `useFilters` + buildXFilters). */
    defs: FilterType[];
    /**
     * Stable id for the search input. Required ONLY when
     * `searchPlaceholder` is also provided.
     */
    searchId?: string;
    /**
     * Search placeholder copy. **Omit to hide the search input.**
     * The global ⌘K palette is the canonical cross-page search;
     * per-page text-search is legacy. Locked by
     * `tests/guards/r14-no-page-searchbars.test.ts`.
     */
    searchPlaceholder?: string;
    /** Optional override for the FilterSelect trigger label. */
    triggerLabel?: ReactNode;
    /**
     * Secondary cluster inside the toolbar — typically a
     * `<ColumnsDropdown>`, bulk-edit / export icons. Same shape as
     * `<FilterToolbar actions>`.
     */
    toolbarActions?: ReactNode;
    /**
     * Primary action inside the toolbar (right edge — v2-PR-7).
     * Reserved for the SINGLE primary action of the page (the
     * "Create X" button). Pages should prefer this over
     * `header.actions` so headers stay navigational and the toolbar
     * is the only place that mutates the list.
     */
    toolbarPrimary?: ReactNode;
    /**
     * Leading slot inside the toolbar (LEFT of the Filter trigger). The
     * page's primary "+ Entity" create button lives here so it sits to
     * the left of the filter.
     */
    toolbarLeading?: ReactNode;
}

// ─── Public props ────────────────────────────────────────────────

/**
 * Table props mirror `<DataTable>`'s public surface (see
 * `data-table.tsx`). `data + columns` are required; everything
 * else is optional and threads through. Adding a new DataTable
 * prop doesn't require a shell change — it surfaces here via the
 * `Pick` type below.
 */
export type EntityListPageTable<TRow extends TableRowData> = Pick<
    DataTableProps<TRow>,
    | 'data'
    | 'columns'
    | 'loading'
    | 'error'
    | 'emptyState'
    | 'resourceName'
    | 'sortableColumns'
    | 'sortBy'
    | 'sortOrder'
    | 'onSortChange'
    | 'onRowClick'
    | 'onRowPrefetch'
    | 'getRowId'
    | 'getRowCanExpand'
    | 'renderAlignedSubRows'
    | 'onReachEnd'
    | 'onRowSelectionChange'
    | 'selectedRows'
    | 'selectionControls'
    // The select column is DEFAULT-ON in `<DataTable>` and its own docs name
    // `selectionEnabled={false}` as the opt-out "for tables that are
    // deliberately read-only at the row level". Until this entry existed the
    // shell could not express that, so every page that adopted `EntityListPage`
    // was forced into the default — including read-only ones, where the
    // checkboxes are a control that does nothing AND the row action silently
    // moves from single click to double click, because selection takes the
    // single one.
    | 'selectionEnabled'
    | 'batchActions'
    | 'columnVisibility'
    | 'onColumnVisibilityChange'
    | 'pagination'
    | 'onPaginationChange'
    | 'rowCount'
    | 'className'
    | 'scrollWrapperClassName'
    | 'virtualize'
    | 'virtualRowHeight'
    | 'virtualHeight'
> & {
    /** Test id forwarded to the DataTable. */
    'data-testid'?: string;
    /**
     * Default true. Override to opt out of viewport-fitting (rare —
     * the shell is built for the standard list-page layout).
     */
    fillBody?: boolean;
};

interface EntityListPageBaseProps {
    header: EntityListPageHeader;
    /** Omit when the page doesn't have any filter UI. */
    filters?: EntityListPageFilters;
    /**
     * PR-5 — optional render slot above the table, below the filters.
     * Used by the SWR-backed pages to surface
     * `<TruncationBanner truncated={...} />` when the backfill cap
     * fired. Renders nothing when omitted.
     */
    banner?: ReactNode;
    /**
     * R23-PR-D — optional KPI strip rendered ABOVE the filter
     * toolbar (inside the same `<Filters>` slot, so spacing and
     * scroll behaviour stay consistent with the Risks-page reference
     * layout). Pass a row of `<KpiFilterCard>`s wrapped in the
     * standard `grid grid-cols-2 md:grid-cols-4 gap-default`. Omit
     * for pages that don't need a KPI strip.
     */
    kpis?: ReactNode;
    /**
     * Children render below the body inside the same `<ListPageShell>`
     * — typically modals / sheets that sit at the page-state level.
     * They're a render-time concern of the page, not the shell, so
     * they pass through verbatim.
     */
    children?: ReactNode;
    /**
     * Right-rail roadmap Phase 2 — optional aside slot. Threaded to
     * `<ListPageShell.Body aside>`: docks as a third column at `xl`+,
     * stacks below the table under `xl`. The canonical use is the
     * multi-select selection summary — pass an `<AsidePanel>` wrapping
     * a `<SelectionSummaryPanel>`, conditionally (only when rows are
     * selected). Omit it and the page is single-column as before.
     */
    aside?: ReactNode;
    /**
     * B7 — optional left orientation rail. Pass a
     * `<LeftAccordionRail>` (or anything that fits a docked
     * left-column shape). The shell renders it OUTSIDE the table
     * card's natural border with a `gap-section` separation —
     * the rail reads as a sibling, not embedded chrome. Below
     * `xl` it stacks above the table.
     */
    leftRail?: ReactNode;
    /**
     * PR-1 — rendered inside `<ListPageShell.Body>` AFTER the
     * `<DataTable>`. Canonical use: the shared
     * `<TableLoadMoreFooter>` driven by `useThresholdLoadMore`, so
     * tenant list pages can match the org-level "Load more …"
     * pattern without dropping into bespoke layout. Pure passthrough
     * — the shell doesn't reach inside.
     */
    tableFooter?: ReactNode;
    /** Forwarded to the outer ListPageShell. */
    className?: string;
}

/**
 * The page's body is EITHER its one table, OR (`body`) content the page
 * draws itself inside the same clamped body slot, for a list that is not one
 * table: the evidence-request lists are a folding section of tables per audit
 * (Infleqt Audit 4Ua). Keeping those pages on this shell, rather than on a
 * hand-composed `ListPageShell`, keeps one shape for every list page; a body
 * that scrolls should be `md:min-h-0 md:flex-1 md:overflow-y-auto`, because
 * the slot clips.
 */
export type EntityListPageProps<TRow extends TableRowData> = EntityListPageBaseProps &
    ({ table: EntityListPageTable<TRow>; body?: never } | { body: ReactNode; table?: never });

// ─── Component ──────────────────────────────────────────────────

export function EntityListPage<TRow extends TableRowData>(
    props: EntityListPageProps<TRow>,
) {
    const {
        header,
        filters,
        table,
        body,
        banner,
        kpis,
        aside,
        leftRail,
        tableFooter,
        children,
        className,
    } = props;

    return (
        <ListPageShell
            className={className}
            data-entity-list-page
        >
            <ListPageShell.Header>
                <PageHeader
                    breadcrumbs={header.breadcrumbs}
                    back={header.back}
                    eyebrow={header.eyebrow}
                    title={header.title}
                    // v2-PR-12 — `description` wins over `count` so
                    // pages migrating to the new trio (eyebrow +
                    // title + description) drop into the slot
                    // cleanly. Pages that still pass only `count`
                    // keep their current rendering until they
                    // migrate.
                    description={header.description ?? header.count}
                    actions={header.actions}
                    data-testid="entity-list-header"
                />
            </ListPageShell.Header>

            {(filters || kpis || banner) && (
                <ListPageShell.Filters className="space-y-section">
                    {kpis}
                    {filters && (
                        <FilterToolbar
                            filters={filters.defs}
                            searchId={filters.searchId}
                            searchPlaceholder={filters.searchPlaceholder}
                            triggerLabel={filters.triggerLabel}
                            actions={filters.toolbarActions}
                            primary={filters.toolbarPrimary}
                            leading={filters.toolbarLeading}
                        />
                    )}
                    {/* ── THE BANNER IS SHRINK-0 CHROME, NOT TABLE CONTENT (#3524) ──
                        It used to render inside `<ListPageShell.Body>`, above
                        the `<DataTable fillBody>`. The body is the
                        VIEWPORT-CLAMPED region with `overflow-hidden`, and
                        `fillBody` makes the table `flex-1` inside it — so a
                        banner there takes its natural height FIRST and the
                        table gets the remainder.

                        MEASURED on `/agents` at 1280x720, with three notice
                        panels in the banner:

                          listBody   y303  394px tall
                          table      y663   34px tall   <- the remainder
                          thead      y664   37px        <- taller than its box
                          row        y701   61px        <- y701..762
                          viewport         720px
                          click point      (774, 731)   -> OFF SCREEN
                          elementFromPoint null

                        The row is pushed past the fold, so the click point
                        Playwright computes has nothing at it and the hit test
                        can never pass. The row is still "visible, enabled and
                        stable" because it has a real box. #3518 added the third
                        panel; the arithmetic was waiting for it.

                        Moved to the END of this slot, which is `flex-shrink-0`
                        and sits outside the clamp, so the clamped region
                        belongs to the table alone. The rendered ORDER is
                        unchanged -- kpis, filters, banner, table -- because
                        this is the last child here and the table is the first
                        child of the body. `kpis` was already in this slot for
                        the same reason.

                        It also makes the whole-row clip honest: that
                        measurement reads `[data-list-page-body]`'s
                        clientHeight as the table's allocation, which is only
                        true once nothing else is competing for it. */}
                    {banner}
                </ListPageShell.Filters>
            )}

            <ListPageShell.Body aside={aside} leftRail={leftRail}>
                {table ? (
                    <DataTable<TRow>
                        fillBody={table.fillBody ?? true}
                        {...table}
                    />
                ) : (
                    body
                )}
                {/* PR-1 — Load-more footer slot. Pass a
                    `<TableLoadMoreFooter>` driven by either
                    `useThresholdLoadMore` (tenant in-memory) or
                    `useCursorPagination` (org server cursor) and the
                    footer matches the org table experience. */}
                {tableFooter}
            </ListPageShell.Body>

            {children}
        </ListPageShell>
    );
}
