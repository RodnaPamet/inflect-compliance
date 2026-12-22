'use client';

/**
 * EVIDENCE REQUESTS (#6039; Infleqt Audit 4Ua, #6444).
 *
 * Every request the viewer may see, grouped by audit in folding sections (one
 * list for Inflect Compliance and Infleqt Audit, owner decision 104): each row
 * "number - title" with the description beneath it, its status, due date, who
 * is asked and the evidence linked. Accepted and cancelled requests are out of
 * the way until "Show accepted and cancelled" is on. "My requests" are those
 * the viewer asks or is asked; "Team requests" every one they may see.
 * Someone not doing audit fieldwork lands on "My requests". Drafts are listed
 * only for people doing fieldwork; the API leaves them out for everyone else.
 *
 * "Export to Excel" saves the requests on screen with their details (4Un);
 * the CSV export takes one audit: choose it in the audit filter.
 *
 * My Day, tags, primary people, release dates, the notes count and the Excel
 * export are the audit edition's only (decision 168); Inflect Compliance
 * shows the same list without them (`useAuditRequestFeatures`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import {
    RequestGroups,
    RequestListSwitchControls,
    RequestTitleCell,
    RequestViewTabs,
    groupRequestsByAudit,
    useRequestListSwitches,
    type RequestListView,
} from '@/components/evidence-requests/RequestGroups';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, type DataTableProps } from '@/components/ui/table';
import { FileContent, Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { Download, Upload } from 'lucide-react';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useCurrentUserId, useTenantApiUrl } from '@/lib/tenant-context-provider';

import {
    EVIDENCE_REQUESTS_ENDPOINT,
    REQUEST_LIST_READ,
    STATUS_VARIANT,
    refusalMessage,
    personName,
    useRequestStatusLabel,
    type EvidenceRequestListPayload,
    type EvidenceRequestRow,
} from './_components/request-types';
import {
    REQUEST_FILTER_KEYS,
    SHARED_REQUEST_FILTER_KEYS,
    buildRequestFilters,
    type FirmFieldFilter,
    type PrimaryPeopleFilter,
} from './filter-defs';
import { requestFormHref } from './_components/RequestFormPage';
import { ReleaseModal } from './_components/ReleaseFields';
import { useToast } from '@/components/ui/hooks';
import type { MyDay } from '@/app-layer/usecases/evidence-request-my-day';
import { MyDayRail, MyDaySummary } from '@/components/evidence-requests/MyDayPanel';
import { ExportExcelButton } from '@/components/evidence-requests/ExportExcelButton';
import { sharedRequestRow, useAuditRequestFeatures } from '@/components/evidence-requests/use-audit-request-features';
import {
    FINISHED_STATUSES,
    filterRequests,
    listExportQuery,
    listNarrowing,
    listNarrowingQuery,
    primaryOf,
} from '@/lib/audit-evidence-requests/list-filter';

/**
 * The list's narrowing (filters, search, My/Team, "Show accepted and
 * cancelled") is shared with the Excel export (4Un), so the file holds exactly
 * the requests on screen. Re-exported for tests.
 */
export { filterRequests, primaryOf };

/**
 * The firm's named fields (4Ug) as the rows carry them, each with the values
 * the rows hold, by label. Every row carries the same names: they are the
 * firm's, read with the list. Exported for tests.
 */
export function firmFieldFilters(rows: readonly EvidenceRequestRow[]): FirmFieldFilter[] {
    const out = new Map<number, FirmFieldFilter & { seen: Map<string, string> }>();
    for (const r of rows) {
        for (const f of r.firmFields ?? []) {
            const entry = out.get(f.slot) ?? { slot: f.slot, name: f.name, values: [], seen: new Map() };
            if (f.value) entry.seen.set(f.value.id, f.value.label);
            out.set(f.slot, entry);
        }
    }
    return [...out.values()]
        .sort((a, b) => a.slot - b.slot)
        .map(({ slot, name, seen }) => ({
            slot,
            name,
            values: [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label)),
        }));
}

/** The primary owners and primary requestees the rows carry (4Ui), each once, by name. Exported for tests. */
export function rowPrimaries(rows: readonly EvidenceRequestRow[], fallback: string): PrimaryPeopleFilter {
    const collect = (side: 'requesters' | 'requestees') => {
        const seen = new Map<string, string>();
        for (const r of rows) {
            const p = primaryOf(r[side]);
            if (p && !seen.has(p.id)) seen.set(p.id, personName(p, fallback));
        }
        return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    };
    return { owners: collect('requesters'), requestees: collect('requestees') };
}

/** The tags the rows carry (4Uh), each once by key, sorted by label. Exported for tests. */
export function rowTags(rows: readonly EvidenceRequestRow[]): Array<{ key: string; label: string }> {
    const seen = new Map<string, string>();
    for (const r of rows) for (const x of r.tags ?? []) if (!seen.has(x.key)) seen.set(x.key, x.label);
    return [...seen].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** A read's rows as this edition's list shows them. */
function rowsFor(auditFeatures: boolean, page: EvidenceRequestListPayload | undefined): EvidenceRequestRow[] {
    const rows = page?.requests ?? [];
    return auditFeatures ? rows : rows.map(sharedRequestRow);
}

export function RequestsClient({
    tenantSlug,
    startOnMine,
    mayImport = false,
    myDay,
}: {
    tenantSlug: string;
    /** The viewer's My Day (4Ud), read on the server; absent in tests that leave it out. */
    myDay?: MyDay;
    /** Open on "My requests": the viewer does no fieldwork and named no filter. */
    startOnMine: boolean;
    /** The viewer does audit fieldwork, so may import requests from a CSV. */
    mayImport?: boolean;
}) {
    const tAudits = useTranslations('audits');
    const tGroup = useTranslations('common.filterGroups');
    const auditFeatures = useAuditRequestFeatures();
    const query = useTenantSWR<EvidenceRequestListPayload>(EVIDENCE_REQUESTS_ENDPOINT, REQUEST_LIST_READ);
    const rows = useMemo(() => rowsFor(auditFeatures, query.data), [auditFeatures, query.data]);
    const audits = useMemo(() => {
        // A list cut at the read cap names its audits apart: the rows miss the oldest.
        const seen = new Map<string, string>((query.data?.audits ?? []).map((a) => [a.id, a.title]));
        for (const r of rows) seen.set(r.auditId, r.auditTitle);
        return [...seen].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title));
    }, [query.data, rows]);
    // The people, tags and field values the filters offer: those of every row
    // read, the rows a cut list read again for a filter included.
    const [narrowedRows, setNarrowedRows] = useState<readonly EvidenceRequestRow[]>([]);
    const offered = useMemo(() => (narrowedRows.length > 0 ? [...rows, ...narrowedRows] : rows), [rows, narrowedRows]);
    const firmFields = useMemo(() => firmFieldFilters(offered), [offered]);
    const tags = useMemo(() => rowTags(offered), [offered]);
    const primaries = useMemo(
        () => (auditFeatures ? rowPrimaries(offered, tAudits('evidenceRequests.detail.someone')) : undefined),
        [auditFeatures, offered, tAudits],
    );
    const filters = useMemo(
        () =>
            buildRequestFilters(
                (k, v) => tAudits(k as Parameters<typeof tAudits>[0], v as Parameters<typeof tAudits>[1]),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
                audits,
                firmFields,
                tags,
                primaries,
            ),
        [tAudits, tGroup, audits, firmFields, tags, primaries],
    );
    const filterKeys = auditFeatures ? REQUEST_FILTER_KEYS : SHARED_REQUEST_FILTER_KEYS;
    const filterCtx = useFilterContext(filters, [...filterKeys]);
    // Read once: a filter moved later re-renders the server page, and the
    // default must not flip under the person while they work.
    const [defaultView] = useState<RequestListView>(startOnMine ? 'MINE' : 'TEAM');
    return (
        <FilterProvider value={filterCtx}>
            <RequestsInner
                tenantSlug={tenantSlug}
                query={query}
                rows={rows}
                onNarrowedRows={setNarrowedRows}
                filters={filters}
                mayImport={mayImport}
                defaultView={defaultView}
                auditFeatures={auditFeatures}
                myDay={auditFeatures ? myDay : undefined}
            />
        </FilterProvider>
    );
}

function RequestsInner({
    tenantSlug,
    query,
    rows: readRows,
    onNarrowedRows,
    filters,
    mayImport,
    defaultView,
    auditFeatures,
    myDay,
}: {
    tenantSlug: string;
    mayImport: boolean;
    defaultView: RequestListView;
    /** The workspace is an audit firm's: the list offers what decision 168 keeps to it. */
    auditFeatures: boolean;
    myDay?: MyDay;
    query: ReturnType<typeof useTenantSWR<EvidenceRequestListPayload>>;
    rows: EvidenceRequestRow[];
    /** The rows a cut list read again for the filters chosen (4UH). */
    onNarrowedRows: (rows: readonly EvidenceRequestRow[]) => void;
    filters: ReturnType<typeof buildRequestFilters>;
}) {
    const t = useTranslations('audits');
    const statusLabel = useRequestStatusLabel();
    const guardedPush = useGuardedPush();
    const apiUrl = useTenantApiUrl();
    const me = useCurrentUserId();
    const { state, search } = useFilters();
    const { switches, setShowFinished, setShowDetails, viewHref } = useRequestListSwitches(defaultView);
    const searchParams = useSearchParams();
    // The form returns here, filters and switches included (4Uc).
    const listQuery = searchParams?.toString() ?? '';
    const listHref = `/t/${tenantSlug}/audits/requests` + (listQuery ? '?' + listQuery : '');
    const showDetails = switches.showDetails;
    const toast = useToast();
    const router = useRouter();

    // Past the read cap (4UH) the browser holds only part of the requests, so
    // the audits and statuses chosen are read again from the server: a filter
    // then brings back rows the first read left out. Below it, one read does.
    const cut = query.data?.truncated === true;
    const narrowing = cut ? listNarrowingQuery(listNarrowing(state, switches.showFinished, FINISHED_STATUSES)) : '';
    const narrowed = useTenantSWR<EvidenceRequestListPayload>(narrowing ? `${EVIDENCE_REQUESTS_ENDPOINT}?${narrowing}` : null, {
        ...REQUEST_LIST_READ,
        // Never the last filter's answer under this one: it would read as "no requests".
        keepPreviousData: false,
    });
    const narrowedRows = useMemo(
        () => (narrowing && narrowed.data ? rowsFor(auditFeatures, narrowed.data) : undefined),
        [auditFeatures, narrowing, narrowed.data],
    );
    const allRows = narrowedRows ?? readRows;
    const stillCut = cut && (narrowedRows ? narrowed.data?.truncated === true : true);
    const loading = query.isLoading || (narrowing !== '' && narrowed.isLoading);
    const failed = query.error ?? (narrowing ? narrowed.error : undefined);
    useEffect(() => {
        if (narrowedRows) onNarrowedRows(narrowedRows);
    }, [narrowedRows, onNarrowedRows]);

    // A release date for drafts chosen in one audit's table (4Uj). Only drafts
    // the viewer may open now are sent; the server asks again, all or none.
    const [releaseIds, setReleaseIds] = useState<string[] | null>(null);
    const [releaseBusy, setReleaseBusy] = useState(false);
    const [releaseError, setReleaseError] = useState('');
    const batchActions = useMemo<DataTableProps<EvidenceRequestRow>['batchActions']>(
        () =>
            auditFeatures && mayImport
                ? [
                      {
                          label: t('evidenceRequests.release.scheduleAction'),
                          onClick: (chosen) => {
                              const ids = chosen.map((r) => r.original).filter((r) => r.actions.transitions.includes('OPEN')).map((r) => r.id);
                              if (ids.length === 0) {
                                  toast.error(t('evidenceRequests.release.nothingToSchedule'));
                                  return;
                              }
                              setReleaseError('');
                              setReleaseIds(ids);
                          },
                      },
                  ]
                : undefined,
        [auditFeatures, mayImport, t, toast],
    );
    async function scheduleRelease(release: { on: string; notifyByEmail: boolean }) {
        if (!releaseIds) return;
        setReleaseBusy(true);
        setReleaseError('');
        try {
            const res = await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/release`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestIds: releaseIds, release }),
            });
            if (!res.ok) {
                setReleaseError(await refusalMessage(res, t('evidenceRequests.act.failed')));
                return;
            }
            toast.success(t('evidenceRequests.release.scheduled', { count: releaseIds.length }));
            setReleaseIds(null);
            void query.mutate();
            if (narrowing) void narrowed.mutate();
            router.refresh();
        } catch {
            setReleaseError(t('evidenceRequests.act.failed'));
        } finally {
            setReleaseBusy(false);
        }
    }

    const rows = useMemo(
        () => filterRequests(allRows, state, search, me, { view: switches.view, showFinished: switches.showFinished }),
        [allRows, state, search, me, switches.view, switches.showFinished],
    );
    const groups = useMemo(() => groupRequestsByAudit(rows), [rows]);
    const rowHref = useCallback(
        (r: EvidenceRequestRow) => `/t/${tenantSlug}/audits/requests/${encodeURIComponent(r.id)}`,
        [tenantSlug],
    );
    const myDayHref = useCallback(
        (id: string) => `/t/${tenantSlug}/audits/requests/${encodeURIComponent(id)}`,
        [tenantSlug],
    );
    const exportAudit = state.audit?.length === 1 ? state.audit[0] : null;
    const importHref = `/t/${tenantSlug}/audits/requests/import${exportAudit ? `?audit=${encodeURIComponent(exportAudit)}` : ''}`;
    const csvLink = useRef<HTMLAnchorElement>(null);
    const csvHref = apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/export?auditId=${encodeURIComponent(exportAudit ?? '')}`);

    // The firm's named fields, as every row carries them (4Ug).
    const fieldNames = useMemo(() => firmFieldFilters(allRows).map(({ slot, name }) => ({ slot, name })), [allRows]);
    // A tags column only while some request carries one (4Uh).
    const anyTags = useMemo(() => allRows.some((r) => (r.tags?.length ?? 0) > 0), [allRows]);
    const columns = useMemo(
        () =>
            createColumns<EvidenceRequestRow>([
                {
                    id: 'request',
                    header: t('evidenceRequests.colRequest'),
                    accessorFn: (r) => r.number,
                    cell: ({ row }) => (
                        <RequestTitleCell
                            href={rowHref(row.original)}
                            label={row.original.label}
                            title={row.original.title}
                            description={row.original.description}
                            showDetails={showDetails}
                            detailsExtra={
                                row.original.noteCount ? (
                                    <p className="text-xs text-content-muted" data-note-count={row.original.noteCount}>
                                        {t('evidenceRequests.notes.count', { count: row.original.noteCount })}
                                    </p>
                                ) : undefined
                            }
                        />
                    ),
                },
                // The firm's named fields (4Ug), one column each; the header is the firm's own name.
                ...fieldNames.map((f) => ({
                    id: `field${f.slot}`,
                    minSize: 160,
                    maxSize: 160,
                    header: f.name,
                    accessorFn: (r: EvidenceRequestRow) => r.firmFields?.find((x) => x.slot === f.slot)?.value?.label ?? '',
                    cell: ({ row }: { row: { original: EvidenceRequestRow } }) => {
                        const v = row.original.firmFields?.find((x) => x.slot === f.slot)?.value;
                        return v ? (
                            <span className="text-content-muted wrap-anywhere">{v.label}</span>
                        ) : (
                            <span className="text-content-subtle">{t('evidenceRequests.firmFields.none')}</span>
                        );
                    },
                })),
                // The firm's tags (4Uh).
                ...(anyTags
                    ? [
                          {
                              id: 'tags',
                              minSize: 180,
                              maxSize: 180,
                              header: t('evidenceRequests.tags.column'),
                              accessorFn: (r: EvidenceRequestRow) => (r.tags ?? []).map((x) => x.label).join(', '),
                              cell: ({ row }: { row: { original: EvidenceRequestRow } }) =>
                                  (row.original.tags?.length ?? 0) > 0 ? (
                                      <span className="flex flex-wrap gap-tight">
                                          {(row.original.tags ?? []).map((x) => (
                                              <StatusBadge key={x.id} variant="info" tone="subtle" icon={null}>
                                                  {x.label}
                                              </StatusBadge>
                                          ))}
                                      </span>
                                  ) : (
                                      <span className="text-content-subtle">{t('evidenceRequests.tags.none')}</span>
                                  ),
                          },
                      ]
                    : []),
                {
                    id: 'status',
                    // Fixed, so every audit's table lines up under the one before it.
                    minSize: 140,
                    maxSize: 140,
                    header: t('evidenceRequests.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <div className="space-y-tight">
                            <StatusBadge variant={STATUS_VARIANT[row.original.status]}>{statusLabel(row.original.status)}</StatusBadge>
                            {/* A draft's release date, or that it was not released (4Uj). */}
                            {row.original.release ? (
                                <span
                                    className="block whitespace-nowrap text-xs text-content-muted"
                                    data-testid="evidence-request-releases-on"
                                >
                                    {t('evidenceRequests.release.chip', { date: formatDate(row.original.release.on) })}
                                </span>
                            ) : row.original.releaseFailure ? (
                                <span className="block whitespace-nowrap text-xs text-content-warning" data-testid="evidence-request-not-released">
                                    {t('evidenceRequests.release.notReleased')}
                                </span>
                            ) : null}
                        </div>
                    ),
                },
                {
                    id: 'due',
                    minSize: 210,
                    maxSize: 210,
                    header: t('evidenceRequests.colDue'),
                    accessorFn: (r) => r.dueDate ?? '',
                    cell: ({ row }) =>
                        row.original.dueDate ? (
                            <span className="whitespace-nowrap text-content-muted">
                                {formatDate(row.original.dueDate)}
                                {row.original.overdue && (
                                    <StatusBadge variant="error" size="sm" className="ml-tight">
                                        {t('evidenceRequests.overdue')}
                                    </StatusBadge>
                                )}
                            </span>
                        ) : (
                            <span className="text-content-subtle">{t('evidenceRequests.noDue')}</span>
                        ),
                },
                // The primary owner (4Ui): sorts and filters with the list.
                ...(auditFeatures
                    ? [
                          {
                              id: 'owner',
                              minSize: 180,
                              maxSize: 180,
                              header: t('evidenceRequests.primary.ownerColumn'),
                              accessorFn: (r: EvidenceRequestRow) => primaryOf(r.requesters)?.name ?? '',
                              cell: ({ row }: { row: { original: EvidenceRequestRow } }) => {
                                  const owner = primaryOf(row.original.requesters);
                                  return (
                                      <span className="text-content-muted">
                                          {owner
                                              ? personName(owner, t('evidenceRequests.detail.someone'))
                                              : t('evidenceRequests.nobody')}
                                      </span>
                                  );
                              },
                          },
                      ]
                    : []),
                {
                    id: 'requestees',
                    minSize: 220,
                    maxSize: 220,
                    header: t('evidenceRequests.colRequestees'),
                    // Sorted by the primary requestee (4Ui), who is listed first.
                    accessorFn: (r) => primaryOf(r.requestees)?.name ?? '',
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {row.original.requestees.length > 0
                                ? row.original.requestees.map((p) => personName(p, t('evidenceRequests.detail.someone'))).join(', ')
                                : t('evidenceRequests.nobody')}
                        </span>
                    ),
                },
                {
                    id: 'evidence',
                    minSize: 110,
                    maxSize: 110,
                    header: t('evidenceRequests.colEvidence'),
                    accessorFn: (r) => r.evidence.length,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.evidence.length}</span>,
                },
            ]),
        [t, statusLabel, rowHref, showDetails, fieldNames, anyTags, auditFeatures],
    );

    const loadError = failed ? extractMutationError(failed, t('evidenceRequests.loadFailed')) : undefined;

    return (
        <EntityListPage<EvidenceRequestRow>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('evidenceRequests.crumb') },
                ],
                title: t('evidenceRequests.title'),
                count: cut
                    ? t('evidenceRequests.countCut', { shown: readRows.length })
                    : t('evidenceRequests.count', { total: allRows.length }),
                // Shown only when there is one: an empty slot would keep its height.
                actions:
                    mayImport || exportAudit || (auditFeatures && allRows.length > 0) ? (
                        <>
                            {/* Somebody doing fieldwork asks for evidence from here
                                too, choosing the audit on the form's page (3d, 4Uc).
                                A phone keeps it in the row and the files in its menu. */}
                            {mayImport && (
                                <PrimaryAction>
                                    <Link
                                        href={requestFormHref(tenantSlug, { back: listHref })}
                                        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'gap-tight')}
                                        id="evidence-requests-new"
                                    >
                                        <Plus aria-hidden className="size-4" />
                                        {t('evidenceRequests.panel.new')}
                                    </Link>
                                </PrimaryAction>
                            )}
                            {mayImport && (
                                <OverflowAction
                                    label={t('evidenceRequests.importCsv')}
                                    href={importHref}
                                    icon={Upload}
                                    data-testid="evidence-requests-import-menu-item"
                                >
                                    <Link
                                        href={importHref}
                                        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
                                        id="evidence-requests-import"
                                    >
                                        {t('evidenceRequests.importCsv')}
                                    </Link>
                                </OverflowAction>
                            )}
                            {exportAudit && (
                                <OverflowAction
                                    label={t('evidenceRequests.exportCsv')}
                                    // A file, not a page: the menu's own link would navigate to it.
                                    onSelect={() => csvLink.current?.click()}
                                    icon={Download}
                                    data-testid="evidence-requests-export-menu-item"
                                >
                                    <a
                                        ref={csvLink}
                                        href={csvHref}
                                        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
                                        id="evidence-requests-export"
                                        download
                                    >
                                        {t('evidenceRequests.exportCsv')}
                                    </a>
                                </OverflowAction>
                            )}
                            {/* The requests on screen, with their details (4Un). */}
                            {auditFeatures && allRows.length > 0 && (
                                <ExportExcelButton
                                    id="evidence-requests-export-xlsx"
                                    disabled={rows.length === 0}
                                    href={apiUrl(
                                        `${EVIDENCE_REQUESTS_ENDPOINT}/export/xlsx?${listExportQuery(REQUEST_FILTER_KEYS, {
                                            state,
                                            search,
                                            view: switches.view,
                                            showFinished: switches.showFinished,
                                        })}`,
                                    )}
                                />
                            )}
                        </>
                    ) : undefined,
            }}
            kpis={
                <div className="space-y-default">
                    <RequestViewTabs idPrefix="evidence-requests" view={switches.view} viewHref={viewHref} />
                    {myDay && <MyDaySummary idPrefix="evidence-requests" myDay={myDay} hrefOf={myDayHref} />}
                </div>
            }
            aside={myDay ? <MyDayRail idPrefix="evidence-requests" myDay={myDay} hrefOf={myDayHref} /> : undefined}
            filters={{
                defs: filters,
                searchId: 'evidence-requests-search',
                searchPlaceholder: t('evidenceRequests.searchPlaceholder'),
                toolbarActions: (
                    <RequestListSwitchControls
                        idPrefix="evidence-requests"
                        switches={switches}
                        finishedLabel={t('evidenceRequests.showFinished')}
                        onShowFinished={setShowFinished}
                        onShowDetails={setShowDetails}
                    />
                ),
            }}
            banner={
                <div className="space-y-default">
                    <InlineNotice variant="info" data-testid="evidence-requests-about">
                        {t('evidenceRequests.about')}
                        {!exportAudit && allRows.length > 0 && <> {t('evidenceRequests.exportHint')}</>}
                    </InlineNotice>
                    {stillCut && (
                        <InlineNotice variant="warning" data-testid="evidence-requests-truncated">
                            {t('evidenceRequests.truncated', { shown: allRows.length })}
                        </InlineNotice>
                    )}
                    {/* The rows of the first read stay when the narrowed one fails, so the failure is said beside them. */}
                    {!query.error && failed && rows.length > 0 && (
                        <InlineNotice variant="error" data-testid="evidence-requests-narrow-failed">
                            {loadError}
                        </InlineNotice>
                    )}
                </div>
            }
            body={
                <RequestGroups<EvidenceRequestRow>
                    id="evidence-requests-table"
                    groups={groups}
                    columns={columns}
                    rowHref={rowHref}
                    onNavigate={guardedPush}
                    batchActions={batchActions}
                    loading={loading}
                    error={loadError}
                    resourceName={(plural) =>
                        plural ? t('evidenceRequests.resourcePlural') : t('evidenceRequests.resourceSingular')
                    }
                    emptyState={
                        <EmptyState
                            icon={FileContent}
                            title={t('evidenceRequests.emptyTitle')}
                            description={t('evidenceRequests.emptyDesc')}
                        />
                    }
                />
            }
        >
            {auditFeatures && (
                <ReleaseModal
                    // A fresh dialog each time it opens, so no earlier choice lingers.
                    key={releaseIds ? releaseIds.join(',') : 'closed'}
                    open={releaseIds !== null}
                    count={releaseIds?.length ?? 0}
                    busy={releaseBusy}
                    error={releaseError}
                    onSchedule={(release) => void scheduleRelease(release)}
                    onClose={() => setReleaseIds(null)}
                />
            )}
        </EntityListPage>
    );
}

/** The hub's link to this page, for an audit. */
export function requestsHref(tenantSlug: string, auditId?: string): string {
    return `/t/${tenantSlug}/audits/requests${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
}

