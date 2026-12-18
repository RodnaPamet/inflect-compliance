'use client';

/**
 * THE GROUPED REQUEST LIST (Infleqt Audit 4Ua, #6444; owner decisions 100-104).
 *
 * Shared by the auditor's evidence-request list and a client user's home, so
 * the two read alike:
 *
 *   - requests are grouped by audit, each group a folding section (a heading
 *     button with `aria-expanded`) with its count, every group open at first
 *     (decision 100);
 *   - a row reads "number - title" as one link, with the request's
 *     description beneath it while "Show details" is on, its default
 *     (decision 102);
 *   - "Show accepted" is off at first, so finished requests are out of the
 *     way (decision 101); a status filter that names a finished status shows
 *     it anyway, so filtering for accepted requests never reads as empty;
 *   - "My requests" and "Team requests" are one switch (decision 103).
 *
 * The switches live in the address (`accepted=1`, `details=0`, `view=mine`), so
 * a reload or a shared link keeps them. Everything here is presentation: the
 * rows come already scoped by the server.
 */
import type { RequestFirmField } from '@/lib/audit-evidence-requests/firm-fields-shape';
import { useCallback, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { ChevronDown } from 'lucide-react';

import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { DataTable, type ColumnDef, type DataTableProps, type Row } from '@/components/ui/table';

/** An act on rows chosen in one table, as `DataTable` takes it. */
type BatchAction<T extends GroupableRequest> = NonNullable<DataTableProps<T>['batchActions']>[number];
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';

// ─── Pure rules (exported for tests) ────────────────────────────────

export interface GroupableRequest {
    id: string;
    auditId: string;
    auditTitle: string;
    number: number;
    status: string;
}

export interface RequestGroup<T> {
    auditId: string;
    auditTitle: string;
    rows: T[];
}

/**
 * Rows grouped by audit: groups by audit title (then id, so two audits of one
 * name keep a stable order), requests within a group by number, as the
 * request list of an audit is read.
 */
export function groupRequestsByAudit<T extends GroupableRequest>(rows: readonly T[]): RequestGroup<T>[] {
    const byAudit = new Map<string, RequestGroup<T>>();
    for (const row of rows) {
        let group = byAudit.get(row.auditId);
        if (!group) {
            group = { auditId: row.auditId, auditTitle: row.auditTitle, rows: [] };
            byAudit.set(row.auditId, group);
        }
        group.rows.push(row);
    }
    const groups = [...byAudit.values()];
    for (const g of groups) g.rows.sort((a, b) => a.number - b.number);
    return groups.sort((a, b) => a.auditTitle.localeCompare(b.auditTitle) || a.auditId.localeCompare(b.auditId));
}

/**
 * The rows "Show accepted" leaves: with it off, a finished request is left out
 * unless the status filter names its status.
 */
export function withoutFinished<T extends { status: string }>(
    rows: readonly T[],
    showFinished: boolean,
    finished: readonly string[],
    statusFilter: readonly string[],
): T[] {
    if (showFinished) return [...rows];
    return rows.filter((r) => !finished.includes(r.status) || statusFilter.includes(r.status));
}

export type RequestListView = 'MINE' | 'TEAM';

/** The list's switches as the address holds them. */
export interface RequestListSwitches {
    showFinished: boolean;
    showDetails: boolean;
    view: RequestListView;
}

export function readRequestListSwitches(params: Pick<URLSearchParams, 'get'>, defaultView: RequestListView): RequestListSwitches {
    const view = params.get('view');
    return {
        showFinished: params.get('accepted') === '1',
        showDetails: params.get('details') !== '0',
        view: view === 'mine' ? 'MINE' : view === 'team' ? 'TEAM' : defaultView,
    };
}

/** The address with one switch moved, every other parameter kept. */
export function hrefWithParam(pathname: string, params: URLSearchParams, key: string, value: string | null): string {
    const next = new URLSearchParams(params.toString());
    if (value === null) next.delete(key);
    else next.set(key, value);
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
}

// ─── Hooks ──────────────────────────────────────────────────────────

export function useRequestListSwitches(defaultView: RequestListView) {
    const params = useSearchParams();
    const pathname = usePathname();
    const router = useRouter();
    const current = useMemo(() => new URLSearchParams(params?.toString() ?? ''), [params]);
    const switches = useMemo(() => readRequestListSwitches(current, defaultView), [current, defaultView]);
    const set = useCallback(
        (key: 'accepted' | 'details', on: boolean) => {
            // The defaults are absent from the address: accepted off, details on.
            const value = key === 'accepted' ? (on ? '1' : null) : on ? null : '0';
            router.replace(hrefWithParam(pathname, current, key, value), { scroll: false });
        },
        [router, pathname, current],
    );
    const viewHref = useCallback(
        (view: RequestListView) =>
            hrefWithParam(pathname, current, 'view', view === defaultView ? null : view === 'MINE' ? 'mine' : 'team'),
        [pathname, current, defaultView],
    );
    return { switches, setShowFinished: (on: boolean) => set('accepted', on), setShowDetails: (on: boolean) => set('details', on), viewHref };
}

// ─── Pieces ─────────────────────────────────────────────────────────

/** "number - title" as one link, the description beneath it while details are shown. */
export function RequestTitleCell({
    href,
    label,
    title,
    description,
    showDetails,
    detailsExtra,
}: {
    href: string;
    label: string;
    title: string;
    description: string | null;
    showDetails: boolean;
    /** Shown with the description while "Show details" is on (the auditor's notes count, 4Ue). */
    detailsExtra?: ReactNode;
}) {
    return (
        <div className="min-w-0 max-w-prose space-y-tight py-tight">
            <Link
                href={href}
                className="font-medium text-content-emphasis underline-offset-2 hover:underline wrap-anywhere"
            >
                {`${label} - ${title}`}
            </Link>
            {showDetails && description && (
                <p className="line-clamp-3 whitespace-pre-line text-sm text-content-muted wrap-anywhere">{description}</p>
            )}
            {showDetails && detailsExtra}
        </div>
    );
}

/**
 * The audit firm's named request fields of one request, as one line under its
 * title (Infleqt Audit 4Ug): "Area: Inventory · Line: Stock". The names and
 * values are the firm's own words; a field without a value is left out.
 */
export function FirmFieldsLine({ fields }: { fields?: ReadonlyArray<RequestFirmField> }) {
    const set = (fields ?? []).filter((f) => f.value);
    if (set.length === 0) return null;
    return (
        <p className="text-xs text-content-muted wrap-anywhere" data-testid="request-firm-fields">
            {set.map((f) => `${f.name}: ${f.value!.label}`).join(' · ')}
        </p>
    );
}

/** My requests / Team requests: one switch for the list and, on a client's home, its dashboard. */
export function RequestViewTabs({
    idPrefix,
    view,
    viewHref,
}: {
    idPrefix: string;
    view: RequestListView;
    viewHref: (view: RequestListView) => string;
}) {
    const t = useTranslations('requestGroups');
    return (
        <ToggleGroup
            ariaLabel={t('viewAria')}
            options={[
                { value: 'MINE', label: t('mine'), href: viewHref('MINE'), id: `${idPrefix}-view-mine` },
                { value: 'TEAM', label: t('team'), href: viewHref('TEAM'), id: `${idPrefix}-view-team` },
            ]}
            selected={view}
        />
    );
}

/** "Show accepted" and "Show details", for the filter toolbar's action slot. */
export function RequestListSwitchControls({
    idPrefix,
    switches,
    finishedLabel,
    onShowFinished,
    onShowDetails,
}: {
    idPrefix: string;
    switches: RequestListSwitches;
    finishedLabel: string;
    onShowFinished: (on: boolean) => void;
    onShowDetails: (on: boolean) => void;
}) {
    const t = useTranslations('requestGroups');
    return (
        <div className="flex flex-wrap items-center gap-default text-sm text-content-default">
            <label className="flex items-center gap-tight whitespace-nowrap" htmlFor={`${idPrefix}-show-accepted`}>
                <Switch id={`${idPrefix}-show-accepted`} size="sm" checked={switches.showFinished} onCheckedChange={onShowFinished} />
                {finishedLabel}
            </label>
            <label className="flex items-center gap-tight whitespace-nowrap" htmlFor={`${idPrefix}-show-details`}>
                <Switch id={`${idPrefix}-show-details`} size="sm" checked={switches.showDetails} onCheckedChange={onShowDetails} />
                {t('showDetails')}
            </label>
        </div>
    );
}

/**
 * One folding section per audit, each holding its requests' table. While
 * nothing is loaded, or nothing matches, it is one table carrying that state,
 * so the loading, error and empty chrome is the platform's own.
 */
export function RequestGroups<T extends GroupableRequest>({
    id,
    groups,
    columns,
    rowHref,
    onNavigate,
    loading,
    error,
    emptyState,
    resourceName,
    batchActions,
}: {
    /**
     * Acts on rows chosen within one audit's table (a release date, 4Uj).
     * Selection is per table, so an act is always one audit's. None: no
     * selection at all.
     */
    batchActions?: BatchAction<T>[];
    /** The list's id; each group's table is `<id>-<auditId>`. */
    id: string;
    groups: RequestGroup<T>[];
    columns: ColumnDef<T>[];
    rowHref: (row: T) => string;
    onNavigate: (href: string) => void;
    loading: boolean;
    error?: string;
    emptyState: ReactNode;
    resourceName: (plural: boolean) => string;
}) {
    const t = useTranslations('requestGroups');
    const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
    const toggle = useCallback(
        (auditId: string) =>
            setFolded((prev) => {
                const next = new Set(prev);
                if (next.has(auditId)) next.delete(auditId);
                else next.add(auditId);
                return next;
            }),
        [],
    );
    const getRowId = useCallback((r: T) => r.id, []);
    const onRowClick = useCallback(
        (row: Row<T>, e: MouseEvent) => {
            // The title is a link of its own; let it navigate once.
            if ((e.target as HTMLElement | null)?.closest('a')) return;
            onNavigate(rowHref(row.original));
        },
        [onNavigate, rowHref],
    );

    if (groups.length === 0) {
        return (
            <DataTable<T>
                data={[]}
                columns={columns}
                loading={loading}
                error={error}
                emptyState={emptyState}
                resourceName={resourceName}
                selectionEnabled={false}
                data-testid={id}
            />
        );
    }

    return (
        <div id={id} data-testid={id} className="md:min-h-0 md:flex-1 md:overflow-y-auto">
            {groups.map((g) => {
                // A plain disclosure, not the Radix accordion: the same
                // behaviour for a fold, without ~10 KB gzipped on both lists.
                const open = !folded.has(g.auditId);
                const bodyId = `${id}-${g.auditId}-body`;
                return (
                    <section
                        key={g.auditId}
                        data-audit-group={g.auditId}
                        className="border-b border-border-subtle py-compact last:border-none"
                    >
                        <Heading level={3} as="h2">
                            <button
                                type="button"
                                aria-expanded={open}
                                aria-controls={bodyId}
                                onClick={() => toggle(g.auditId)}
                                className="flex w-full min-w-0 items-center gap-compact rounded-sm px-tight py-tight text-left text-sm font-medium hover:bg-bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <ChevronDown
                                    aria-hidden
                                    className={cn('size-4 shrink-0 text-content-muted transition-transform', !open && '-rotate-90')}
                                />
                                <span className="truncate text-content-emphasis">{g.auditTitle}</span>
                                <StatusBadge size="sm" icon={null} className="shrink-0 tabular-nums" data-group-count={g.rows.length}>
                                    {t('count', { count: g.rows.length })}
                                </StatusBadge>
                            </button>
                        </Heading>
                        {open && (
                            <div id={bodyId} className="pt-compact">
                                <DataTable<T>
                                    data={g.rows}
                                    columns={columns}
                                    getRowId={getRowId}
                                    onRowClick={onRowClick}
                                    selectionEnabled={!!batchActions}
                                    batchActions={batchActions}
                                    resourceName={resourceName}
                                    data-testid={`${id}-${g.auditId}`}
                                />
                            </div>
                        )}
                    </section>
                );
            })}
        </div>
    );
}
