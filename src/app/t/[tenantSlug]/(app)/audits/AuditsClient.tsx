'use client';

/**
 * Internal Audit — the list of fieldwork audits.
 *
 * The page has the same shape as every other register: a header, a strip of
 * KPI cards that filter the table, the filter toolbar (search inside the
 * Filter menu, status / framework / cycle facets), a "Views ▾" menu holding
 * every other audit surface, and a table. A row opens the audit in a side
 * sheet (`AuditDetailSheet`), which is also what `?selected=<auditId>` opens —
 * the address the findings register and the calendar link to.
 *
 * It replaced a master/detail page whose header carried six link buttons, a
 * lifecycle panel of seven more and six numbered step cards, a cycle picker of
 * its own and a card list beside the open audit (owner decisions, 2026-12-09):
 * the links moved into the Views menu, the cycle picker became the `cycleId`
 * facet, and the six steps show only while the workspace has no audit.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { unwrapCappedList, type CappedList } from '@/lib/list-backfill-cap';
import { uiStorageKey } from '@/lib/ui-storage';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { KpiFilterCard } from '@/components/ui/kpi-filter-card';
import { KpiStrip } from '@/components/ui/kpi-strip';
import { useKpiFilter, type KpiFilterDef } from '@/components/ui/kpi-filter';
import { ViewsMenu } from '@/components/ui/views-menu';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { createColumns, useColumnsDropdown } from '@/components/ui/table';
import { cardVariants } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { AppIcon } from '@/components/icons/AppIcon';
import {
    FilterProvider,
    useFilterContext,
    useFilters,
} from '@/components/ui/filter';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { useCreateQueryParam } from '@inflect/ui/components/ui/hooks/use-create-query-param';
import { formatDate } from '@inflect/ui/lib/format-date';
import { cn } from '@inflect/ui/lib/cn';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useEdition, useEditionAdmits } from '@/lib/edition/use-edition';
import { membershipOpensAdminConsole } from '@/lib/auth/edge-admin-roles';
import { mayOpenDsarRegister } from '@/lib/auth/dsar-register-access';
import { mayOpenExternalAuditorsPane } from '@/lib/external-audit/pane-access';
import { AUDIT_STATUS_VARIANT, DEFAULT_STATUS_VARIANT } from './_lib/status-variants';
import {
    AUDIT_FILTER_KEYS,
    NONE_VALUE,
    auditMatches,
    buildAuditFilterDefs,
    buildAuditStatusLabels,
} from './filter-defs';
import { NewAuditModal } from './NewAuditModal';
import { AuditDetailSheet } from './AuditDetailSheet';

/** listAudits → AuditRepository.list (`auditListSelect`). */
export interface AuditListRow {
    id: string;
    title: string;
    status: string;
    frameworkKey?: string | null;
    auditCycleId?: string | null;
    schedule?: string | null;
    createdAt?: string;
    _count: { checklist: number; findings: number };
}

/** listAuditCycles row — the list needs the id and name only. */
interface CycleRow {
    id: string;
    name: string;
    frameworkKey: string;
    status: string;
}

interface AuditsClientProps {
    initialAudits: AuditListRow[];
    tenantSlug: string;
    /** The URL's filter params at SSR time, so the first paint is filtered. */
    initialFilters?: Record<string, string>;
    /** True when NIS2 is in use — gates the NIS2 gap assessment entry. */
    hasNis2: boolean;
    /**
     * `ctx.permissions.canWrite` — the coarse tier `createAudit` and
     * `updateAudit` assert (`assertCanWrite`) for the audit's own fields. The
     * create button (and `?create=1`), the status buttons and Edit follow it.
     */
    canWrite: boolean;
    /**
     * The audit fieldwork floor (#6035, `mayDoAuditFieldwork`): `canWrite`, or
     * `canRead` and `audits.fieldwork`. The checklist result pickers follow it.
     * Defaults to `canWrite`.
     */
    mayDoFieldwork?: boolean;
    /**
     * May raise a finding from the audit: `findings.create` and the fieldwork
     * floor (#6035). Decides the Finding button. Defaults to `canWrite`.
     */
    mayRaiseFindings?: boolean;
}

/** The deep link into one audit: `/audits?selected=<auditId>`. */
const SELECTED_PARAM = 'selected';

type AuditKpiId = 'total' | 'planned' | 'inProgress' | 'completed';

export function AuditsClient(props: AuditsClientProps) {
    // The provider wraps the inner tree, which reads it through `useFilters()`.
    // Options are patched in by the inner component, where the rows are.
    const filterCtx = useFilterContext([], [...AUDIT_FILTER_KEYS], {
        serverFilters: props.initialFilters,
    });
    return (
        <FilterProvider value={filterCtx}>
            <AuditsPageInner {...props} />
        </FilterProvider>
    );
}

function AuditsPageInner({
    initialAudits,
    tenantSlug,
    hasNis2,
    canWrite,
    mayDoFieldwork = canWrite,
    mayRaiseFindings = canWrite,
}: AuditsClientProps) {
    const t = useTranslations('audits');
    const tGroup = useTranslations('common.filterGroups');
    const tCommon = useTranslations('common');
    const tc = useContentText();
    const href = (path: string) => `/t/${tenantSlug}${path}`;

    // ─── Data ───
    // PR-5 — the API answers `{ rows, truncated }`; the SSR seed is below the
    // cap, so it is never "truncated".
    const listKey = CACHE_KEYS.audits.list();
    const auditsQuery = useTenantSWR<CappedList<AuditListRow> | AuditListRow[]>(listKey, {
        fallbackData: { rows: initialAudits, truncated: false },
    });
    const audits = auditsQuery.data ? unwrapCappedList(auditsQuery.data) : initialAudits;
    const truncated =
        auditsQuery.data && !Array.isArray(auditsQuery.data) ? auditsQuery.data.truncated : false;

    const cyclesQuery = useTenantSWR<CycleRow[]>(CACHE_KEYS.audits.cycles());
    const cycles = useMemo(() => (Array.isArray(cyclesQuery.data) ? cyclesQuery.data : []), [cyclesQuery.data]);
    const frameworksQuery = useTenantSWR<Array<{ key: string; name: string }>>(CACHE_KEYS.frameworks.list());
    const frameworks = useMemo(
        () => (Array.isArray(frameworksQuery.data) ? frameworksQuery.data : []),
        [frameworksQuery.data],
    );

    const cycleName = useCallback((id: string) => cycles.find((c) => c.id === id)?.name, [cycles]);
    // A framework the catalogue does not carry is named by its key.
    const frameworkName = useCallback(
        (key: string) => tc(frameworks.find((f) => f.key === key)?.name) ?? key,
        [frameworks, tc],
    );

    const statusLabels = useMemo(
        () => buildAuditStatusLabels((k) => t(k as Parameters<typeof t>[0])),
        [t],
    );
    const statusLabel = useCallback(
        (status: string) => (statusLabels as Record<string, string>)[status] ?? status,
        [statusLabels],
    );

    // ─── Filters ───
    const { state, search, hasActive, clearAll } = useFilters();
    const filterDefs = useMemo(() => {
        // Only the frameworks the audits name: a facet listing every framework
        // Inflect carries would offer choices that match nothing.
        const keys = Array.from(
            new Set(audits.map((a) => a.frameworkKey).filter((k): k is string => !!k)),
        );
        const frameworkOptions = [
            ...keys
                .map((k) => ({ value: k, label: frameworkName(k) }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            { value: NONE_VALUE, label: t('list.filters.noFramework') },
        ];
        const cycleOptions = [
            ...cycles.map((c) => ({ value: c.id, label: c.name })),
            { value: NONE_VALUE, label: t('list.filters.noCycle') },
        ];
        return buildAuditFilterDefs(
            (k, v) => t(k as Parameters<typeof t>[0], v as Parameters<typeof t>[1]),
            (k) => tGroup(k as Parameters<typeof tGroup>[0]),
            { frameworks: frameworkOptions, cycles: cycleOptions },
        ).filters;
    }, [audits, cycles, frameworkName, t, tGroup]);

    const filtered = useMemo(
        () => audits.filter((a) => auditMatches(a, state, search ?? '')),
        [audits, state, search],
    );

    // ─── KPI cards ───
    // Counted over the rows every OTHER filter admits, so a card says how many
    // audits of that status the current view holds whichever card is active.
    const kpiCounts = useMemo(() => {
        const base = audits.filter((a) => auditMatches(a, state, search ?? '', 'status'));
        const count = (s: string) => base.filter((a) => a.status === s).length;
        return {
            total: base.length,
            planned: count('PLANNED'),
            inProgress: count('IN_PROGRESS'),
            completed: count('COMPLETED'),
        };
    }, [audits, state, search]);

    const kpiDefs: ReadonlyArray<KpiFilterDef<AuditKpiId>> = useMemo(() => {
        const only = (status: string) => (s: Record<string, string[] | undefined>) =>
            (s.status ?? []).length === 1 && s.status![0] === status;
        const byStatus = (id: AuditKpiId, status: string): KpiFilterDef<AuditKpiId> => ({
            id,
            apply: (ctx) => ctx.set('status', status),
            isActive: only(status),
            clear: (ctx) => ctx.removeAll('status'),
        });
        return [
            {
                id: 'total',
                apply: (ctx) => ctx.removeAll('status'),
                isActive: (s) => (s.status ?? []).length === 0,
                clear: (ctx) => ctx.removeAll('status'),
            },
            byStatus('planned', 'PLANNED'),
            byStatus('inProgress', 'IN_PROGRESS'),
            byStatus('completed', 'COMPLETED'),
        ];
    }, []);
    const { activeKpiId, toggle: toggleKpi } = useKpiFilter(kpiDefs);

    // ─── Columns ───
    const columnList = useMemo(
        () => [
            { id: 'title', label: t('list.col.title'), alwaysVisible: true },
            { id: 'status', label: t('list.col.status') },
            { id: 'framework', label: t('list.col.framework') },
            { id: 'cycle', label: t('list.col.cycle') },
            { id: 'schedule', label: t('list.col.schedule') },
            { id: 'checklist', label: t('list.col.checklist') },
            { id: 'findings', label: t('list.col.findings') },
            { id: 'createdAt', label: t('list.col.created'), defaultVisible: false },
        ],
        [t],
    );
    const {
        columnVisibility,
        setColumnVisibility,
        orderColumns,
        dropdown: columnsDropdown,
    } = useColumnsDropdown({ storageKey: uiStorageKey('col-vis', 'audits'), columns: columnList });

    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<AuditListRow>([
                    {
                        id: 'title',
                        accessorKey: 'title',
                        header: t('list.col.title'),
                        cell: ({ row }) => <TableTitleCell>{row.original.title}</TableTitleCell>,
                    },
                    {
                        id: 'status',
                        accessorKey: 'status',
                        header: t('list.col.status'),
                        cell: ({ row }) => (
                            <StatusBadge variant={AUDIT_STATUS_VARIANT[row.original.status] ?? DEFAULT_STATUS_VARIANT}>
                                {statusLabel(row.original.status)}
                            </StatusBadge>
                        ),
                    },
                    {
                        id: 'framework',
                        header: t('list.col.framework'),
                        accessorFn: (r) => (r.frameworkKey ? frameworkName(r.frameworkKey) : ''),
                        cell: ({ row }) =>
                            row.original.frameworkKey ? (
                                frameworkName(row.original.frameworkKey)
                            ) : (
                                <span className="text-content-subtle">—</span>
                            ),
                    },
                    {
                        id: 'cycle',
                        header: t('list.col.cycle'),
                        accessorFn: (r) => (r.auditCycleId ? cycleName(r.auditCycleId) ?? '' : ''),
                        cell: ({ row }) => {
                            const id = row.original.auditCycleId;
                            const name = id ? cycleName(id) : undefined;
                            if (!id || !name) return <span className="text-content-subtle">—</span>;
                            // The cycle opens on its own page; the click stays
                            // off the row, which opens the audit.
                            return (
                                <Link
                                    href={href(`/audits/cycles/${id}`)}
                                    className="text-content-default underline-offset-2 hover:underline"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    {name}
                                </Link>
                            );
                        },
                    },
                    {
                        id: 'schedule',
                        header: t('list.col.schedule'),
                        accessorFn: (r) => r.schedule ?? '',
                        cell: ({ row }) =>
                            row.original.schedule ? (
                                formatDate(row.original.schedule)
                            ) : (
                                <span className="text-content-subtle">—</span>
                            ),
                    },
                    {
                        id: 'checklist',
                        header: t('list.col.checklist'),
                        accessorFn: (r) => r._count?.checklist ?? 0,
                        cell: ({ row }) => (
                            <span className="tabular-nums">
                                {t('list.itemsCount', { count: row.original._count?.checklist ?? 0 })}
                            </span>
                        ),
                    },
                    {
                        id: 'findings',
                        header: t('list.col.findings'),
                        accessorFn: (r) => r._count?.findings ?? 0,
                        cell: ({ row }) => (
                            <span className="tabular-nums">
                                {t('list.findingsCount', { count: row.original._count?.findings ?? 0 })}
                            </span>
                        ),
                    },
                    {
                        id: 'createdAt',
                        header: t('list.col.created'),
                        accessorFn: (r) => r.createdAt ?? '',
                        cell: ({ row }) => (row.original.createdAt ? formatDate(row.original.createdAt) : '—'),
                    },
                ]),
            ),
        // `href` is a pure string builder over tenantSlug.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [t, statusLabel, frameworkName, cycleName, orderColumns, tenantSlug],
    );

    // ─── The open audit ───
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const linkedAuditId = searchParams?.get(SELECTED_PARAM) ?? null;
    const [chosenAuditId, setChosenAuditId] = useState<string | null>(null);
    // The link opens its audit until the sheet is closed, which drops it.
    const openAuditId = chosenAuditId ?? linkedAuditId;
    const closeAudit = useCallback(() => {
        setChosenAuditId(null);
        // Drop the deep-link parameter so a reload or Back does not reopen the
        // sheet the user has just closed. Other parameters (the filters) stay.
        if (searchParams?.has(SELECTED_PARAM)) {
            const next = new URLSearchParams(searchParams.toString());
            next.delete(SELECTED_PARAM);
            const qs = next.toString();
            router.replace(`${pathname}${qs ? `?${qs}` : ''}`, { scroll: false });
        }
    }, [pathname, router, searchParams]);
    const getRowId = useCallback((row: AuditListRow) => row.id, []);
    const handleRowClick = useCallback(
        (row: { original: AuditListRow }) => setChosenAuditId(row.original.id),
        [],
    );

    // ─── Create ───
    const [isCreateOpen, setIsCreateOpen] = useState(false);
    // Only for a viewer who may create — otherwise an old `/audits/new`
    // bookmark opened a form whose submit the server refuses. The param is
    // stripped either way.
    useCreateQueryParam(() => {
        if (canWrite) setIsCreateOpen(true);
    }, `/t/${tenantSlug}/audits`);

    // ─── Views menu ───
    // Every other audit surface, offered on the rule each page's own gate
    // reads, so a link is shown exactly where it opens.
    const tenantCtx = useTenantContext();
    const editionAdmits = useEditionAdmits();
    const edition = useEdition();
    // #6033 — the DSAR register, for a member with no admin console to reach
    // it from (an Auditor).
    const offersDsarRegister =
        mayOpenDsarRegister(tenantCtx) && !membershipOpensAdminConsole(tenantCtx.membershipRole);
    // #6034 — audits.manage or its read half audits.workpaper_view.
    const offersWorkpapers =
        tenantCtx.appPermissions?.audits?.manage === true ||
        tenantCtx.appPermissions?.audits?.workpaper_view === true;
    // #6045 — the External auditors pane replaced the retired auditor list.
    const offersExternalAuditors = mayOpenExternalAuditorsPane(tenantCtx);

    const viewsMenu = (
        <ViewsMenu
            id="audits-views-menu"
            groups={[
                {
                    id: 'lifecycle',
                    label: t('hub.lifecycleTitle'),
                    items: [
                        { id: 'audits-cycles-link', label: t('hub.cycles'), icon: <AppIcon name="refresh" size={16} />, href: href('/audits/cycles') },
                        { id: 'audits-readiness-link', label: t('hub.readiness'), icon: <AppIcon name="checkCircle" size={16} />, href: href('/audits/readiness') },
                        // #6039 — what the auditors have asked the client for.
                        { id: 'audits-evidence-requests-link', label: t('hub.evidenceRequests'), icon: <AppIcon name="evidence" size={16} />, href: href('/audits/requests') },
                        // Infleqt Audit 6b — the client's files as data; an audit firm's only.
                        edition === 'AUDIT' && { id: 'audits-client-data-link', label: t('hub.clientData'), icon: <AppIcon name="fileSpreadsheet" size={16} />, href: href('/audits/datasets') },
                        // #3677 — internal audit's queue of sampled workpapers.
                        { id: 'audits-workpaper-reviews-link', label: t('hub.workpaperReviews'), icon: <AppIcon name="preview" size={16} />, href: href('/audits/workpaper-reviews') },
                        offersWorkpapers && { id: 'audits-workpapers-link', label: t('hub.workpapers'), icon: <AppIcon name="fileArchive" size={16} />, href: href('/audits/workpapers') },
                        offersExternalAuditors && { id: 'audits-external-auditors-link', label: t('hub.externalAuditors'), icon: <AppIcon name="userCheck" size={16} />, href: href('/admin/external-auditors') },
                        offersDsarRegister && { id: 'audits-dsar-register-link', label: t('hub.dsarRegister'), icon: <AppIcon name="lock" size={16} />, href: href('/admin/dsar-requests') },
                    ],
                },
                {
                    // The two assessments routed under /audits.
                    id: 'assessments',
                    label: t('hub.assessments'),
                    items: [
                        // Only while NIS2 is in use, in an edition that has it:
                        // the button is absent, not disabled, otherwise.
                        hasNis2 && editionAdmits(href('/audits/nis2-gap')) && { id: 'audits-nis2-gap-link', label: t('nav.nis2Gap'), icon: <AppIcon name="shield" size={16} />, href: href('/audits/nis2-gap') },
                        { id: 'audits-business-continuity-link', label: t('nav.businessContinuity'), icon: <AppIcon name="activity" size={16} />, href: href('/audits/business-continuity') },
                    ],
                },
                {
                    // Separate top-level registers whose records feed the audit.
                    id: 'related',
                    label: t('hub.related'),
                    items: [
                        { id: 'audits-frameworks-link', label: t('nav.frameworks'), icon: <AppIcon name="frameworks" size={16} />, href: href('/frameworks') },
                        editionAdmits(href('/security-testing')) && { id: 'audits-scans-link', label: t('nav.scans'), icon: <AppIcon name="bug" size={16} />, href: href('/security-testing') },
                        { id: 'findings-link-btn', label: t('findingsTab'), icon: <AppIcon name="warning" size={16} />, href: href('/findings') },
                        editionAdmits(href('/incidents')) && { id: 'audits-incidents-link', label: t('nav.incidents'), icon: <AppIcon name="alertCircle" size={16} />, href: href('/incidents') },
                    ],
                },
            ]}
        />
    );

    const emptyState = hasActive ? (
        <EmptyState
            size="sm"
            variant="no-results"
            title={t('list.emptyFilteredTitle')}
            description={t('list.emptyFilteredDesc')}
            secondaryAction={{ label: t('list.clearFilters'), onClick: clearAll }}
        />
    ) : (
        <div className="space-y-section p-default">
            <EmptyState
                size="sm"
                variant="no-records"
                title={t('hub.emptyTitle')}
                description={canWrite ? t('hub.emptyDesc') : t('hub.emptyDescReadOnly')}
                primaryAction={canWrite ? { label: t('newAudit'), onClick: () => setIsCreateOpen(true) } : undefined}
            />
            <AuditLifecycleSteps tenantSlug={tenantSlug} />
        </div>
    );

    return (
        <EntityListPage<AuditListRow>
            className="animate-fadeIn gap-section"
            header={{
                breadcrumbs: [
                    { label: t('crumb.dashboard'), href: href('/dashboard') },
                    { label: t('title') },
                ],
                title: t('title'),
                description: t('listDescription') || undefined,
            }}
            kpis={
                <KpiStrip>
                    <KpiFilterCard
                        id="audits-kpi-total"
                        label={t('list.kpi.total')}
                        value={kpiCounts.total}
                        onClick={() => toggleKpi('total')}
                        selected={activeKpiId === 'total'}
                    />
                    <KpiFilterCard
                        id="audits-kpi-planned"
                        label={t('planned')}
                        value={kpiCounts.planned}
                        onClick={() => toggleKpi('planned')}
                        selected={activeKpiId === 'planned'}
                    />
                    <KpiFilterCard
                        id="audits-kpi-in-progress"
                        label={t('inProgress')}
                        value={kpiCounts.inProgress}
                        tone={kpiCounts.inProgress > 0 ? 'attention' : 'default'}
                        onClick={() => toggleKpi('inProgress')}
                        selected={activeKpiId === 'inProgress'}
                    />
                    <KpiFilterCard
                        id="audits-kpi-completed"
                        label={t('completed')}
                        value={kpiCounts.completed}
                        tone={kpiCounts.completed > 0 ? 'success' : 'default'}
                        onClick={() => toggleKpi('completed')}
                        selected={activeKpiId === 'completed'}
                    />
                </KpiStrip>
            }
            // Past the cap, the cycle facet is the way to narrow the list.
            banner={
                <TruncationBanner
                    truncated={truncated}
                    hint={cycles.length > 0 && (state.cycleId ?? []).length === 0 ? t('hub.truncatedHint') : false}
                />
            }
            filters={{
                defs: filterDefs,
                searchId: 'audits-search',
                searchPlaceholder: t('list.searchPlaceholder'),
                toolbarLeading: canWrite ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setIsCreateOpen(true)} id="new-audit-btn">
                        {t('newAudit')}
                    </Button>
                ) : undefined,
                toolbarActions: (
                    <>
                        {viewsMenu}
                        {columnsDropdown}
                    </>
                ),
            }}
            table={{
                data: filtered,
                columns,
                loading: auditsQuery.isLoading && !auditsQuery.data,
                getRowId,
                onRowClick: handleRowClick,
                // No bulk action acts on ticked rows, so a click opens the audit.
                selectionEnabled: false,
                columnVisibility,
                onColumnVisibilityChange: setColumnVisibility,
                emptyState,
                resourceName: (plural) => (plural ? t('list.resourceMany') : t('list.resourceOne')),
                'data-testid': 'audits-table',
            }}
        >
            <NewAuditModal
                open={isCreateOpen}
                setOpen={setIsCreateOpen}
                tenantSlug={tenantSlug}
                onCreated={(a) => setChosenAuditId(a.id)}
                labels={{
                    auditTitle: t('auditTitle'),
                    auditors: t('auditors'),
                    scope: t('scope'),
                    cancel: tCommon('cancel'),
                    createAudit: t('createAudit'),
                    newAudit: t('newAudit'),
                }}
            />

            <AuditDetailSheet
                auditId={openAuditId}
                onClose={closeAudit}
                tenantSlug={tenantSlug}
                listKey={listKey}
                cycleName={cycleName}
                frameworkName={frameworkName}
                canWrite={canWrite}
                mayDoFieldwork={mayDoFieldwork}
                mayRaiseFindings={mayRaiseFindings}
                onChanged={() => void auditsQuery.mutate()}
            />
        </EntityListPage>
    );
}

/**
 * The six steps of an audit, shown while the workspace has no audit yet: the
 * first audit is when somebody needs to be told where each step happens.
 */
function AuditLifecycleSteps({ tenantSlug }: { tenantSlug: string }) {
    const t = useTranslations('audits');
    const steps = [
        { title: t('hub.step1Title'), desc: t('hub.step1Desc'), href: `/t/${tenantSlug}/audits/cycles` },
        { title: t('hub.step2Title'), desc: t('hub.step2Desc'), href: `/t/${tenantSlug}/audits/cycles` },
        { title: t('hub.step3Title'), desc: t('hub.step3Desc'), href: `/t/${tenantSlug}/audits/cycles` },
        { title: t('hub.step4Title'), desc: t('hub.step4Desc'), href: `/t/${tenantSlug}/audits/cycles` },
        { title: t('hub.step5Title'), desc: t('hub.step5Desc'), href: `/t/${tenantSlug}/findings` },
        { title: t('hub.step6Title'), desc: t('hub.step6Desc'), href: `/t/${tenantSlug}/tasks` },
    ];
    return (
        <section className="space-y-tight text-left" aria-labelledby="audit-lifecycle-heading" id="audit-lifecycle">
            <div>
                <Heading level={3} id="audit-lifecycle-heading">{t('hub.startTitle')}</Heading>
                <p className="text-sm text-content-muted">{t('hub.startSubtitle')}</p>
            </div>
            <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-tight">
                {steps.map((step, i) => (
                    <li key={i}>
                        <Link
                            href={step.href}
                            id={`audit-step-${i + 1}`}
                            className={cn(
                                cardVariants({ density: 'compact' }),
                                'flex items-start gap-compact hover:bg-bg-muted/50 hover:border-border-emphasis transition h-full',
                            )}
                        >
                            <span
                                className="flex-shrink-0 flex h-7 w-7 items-center justify-center rounded-full border border-border-subtle bg-bg-elevated text-sm font-semibold text-content-default"
                                aria-label={t('hub.stepLabel', { n: i + 1 })}
                            >
                                {i + 1}
                            </span>
                            <span className="min-w-0">
                                <span className="block text-sm font-medium text-content-default">{step.title}</span>
                                <span className="block text-xs text-content-subtle mt-0.5">{step.desc}</span>
                            </span>
                        </Link>
                    </li>
                ))}
            </ol>
        </section>
    );
}
