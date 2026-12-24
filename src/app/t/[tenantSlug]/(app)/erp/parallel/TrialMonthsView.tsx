'use client';

/**
 * The months of a book that ran beside the former system (Inflect Business
 * P27.2), newest first. A row opens the comparison. Only a rehearsal workspace
 * starts one.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { PARALLEL_RUN_VARIANT, parallelRunHref, type ParallelRunRow, type ParallelRunsWire } from '@/lib/erp/cutover/parallel-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useClosePeople } from '../close/use-people';
import { OpenRunModal } from './OpenRunModal';
import type { ParallelViewProps } from './ParallelClient';

export function TrialMonthsView({ bookId, rehearsal, archived, userId, loading, filterDefs, strip, notice, refresh, data, months }: ParallelViewProps & {
    data: ParallelRunsWire | null;
    months: readonly string[];
}) {
    const t = useTranslations('modules');
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const { search } = useFilters();
    const [opening, setOpening] = useState(false);
    const runs = useMemo(() => data?.runs ?? [], [data]);
    const term = search.trim();
    const rows = useMemo(() => runs.filter((r) => !term || r.periodCode.includes(term)), [runs, term]);
    // A month runs beside the former system once; one that was given up may start again.
    const startable = useMemo(() => {
        const taken = new Set(runs.filter((r) => r.runStatus !== 'ABANDONED').map((r) => r.periodCode));
        return [...months].filter((m) => !taken.has(m)).sort().reverse();
    }, [months, runs]);

    const columns = useMemo(
        () =>
            createColumns<ParallelRunRow>([
                {
                    id: 'month',
                    header: t('erp.parallel.months.colMonth'),
                    accessorFn: (r) => r.periodCode,
                    cell: ({ row }) => <span className="font-medium tabular-nums text-content-emphasis">{row.original.periodCode}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.parallel.months.colState'),
                    accessorFn: (r) => r.runStatus,
                    cell: ({ row }) => <StatusBadge variant={PARALLEL_RUN_VARIANT[row.original.runStatus]}>{t(`erp.parallel.runStatus.${row.original.runStatus}`)}</StatusBadge>,
                },
                { id: 'former', header: t('erp.parallel.months.colFormer'), accessorFn: (r) => r.formerSystemLabel },
                {
                    id: 'startedBy',
                    header: t('erp.parallel.months.colStartedBy'),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.openedByUserId)}</span>,
                },
                {
                    id: 'ended',
                    header: t('erp.parallel.months.colEnded'),
                    cell: ({ row }) => {
                        const { signedOffAt, abandonedAt, approvedAlone } = row.original;
                        const at = signedOffAt ?? abandonedAt;
                        if (!at) return <span className="text-content-muted">—</span>;
                        return (
                            <span className="text-content-muted">
                                <span className="whitespace-nowrap">{formatDate(at)}</span>
                                {approvedAlone && ` · ${t('erp.parallel.onePerson')}`}
                            </span>
                        );
                    },
                },
            ]),
        [t, nameOf],
    );
    const empty = !bookId
        ? { title: t('erp.parallel.noBooks'), description: t(rehearsal ? 'erp.parallel.bookNeeded.rehearsal' : 'erp.parallel.bookNeeded.real') }
        : term
          ? { title: t('erp.parallel.months.noMatch'), description: t('erp.parallel.noMatchDesc') }
          : { title: t('erp.parallel.months.noRuns'), description: t(rehearsal ? 'erp.parallel.months.startHere' : 'erp.parallel.months.startThere') };

    return (
        <EntityListPage<ParallelRunRow>
            header={{
                back: { smart: true },
                title: t('erp.parallel.title'),
                description: t('erp.parallel.description'),
                actions:
                    data?.can.open && !archived ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setOpening(true)} disabled={startable.length === 0} id="erp-parallel-new">
                            {t('erp.parallel.months.new')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-parallel-months-search', searchPlaceholder: t('erp.parallel.months.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => push(parallelRunHref(tenantSlug, row.original.id)),
                'data-testid': 'erp-parallel-months-table',
                resourceName: (plural) => t(plural ? 'erp.parallel.months.resourcePlural' : 'erp.parallel.months.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {opening && bookId && (
                <OpenRunModal bookId={bookId} months={startable} onClose={() => setOpening(false)} onDone={(runId) => { refresh(); push(parallelRunHref(tenantSlug, runId)); }} />
            )}
        </EntityListPage>
    );
}
