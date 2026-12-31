'use client';

/** THE COUNTS OF AN AUDIT BROUGHT TO ANOTHER DAY (Infleqt Audit 7e): each with its count, the list it was brought to and what it found. */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { CalendarClock, Database, Plus } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { ComparisonRunSummary, ComparisonRunsView } from '@/app-layer/usecases/audit-inventory-comparison';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../datasets/_components/AuditPicker';
import { standingOfConclusion } from '../counts/_components/count-ui';
import { toConcludeOf } from '../valuation/_components/valuation-ui';
import { comparisonHref, comparisonsHref, comparisonsPath, newComparisonHref, useComparisonCrumbs, useComparisonWords } from './_components/comparison-ui';

export function ComparisonsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useComparisonWords();
    const { t, tCount, tInventory, tData, day, moment, number } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => comparisonsHref(tenantSlug, id));
    const { data, error: failed } = useTenantSWR<ComparisonRunsView>(auditId ? comparisonsPath(auditId) : null, { keepPreviousData: false });
    const error = auditsFailed ?? (data ? undefined : failed);
    const noAudits = audits !== undefined && audits.length === 0;
    const crumbs = useComparisonCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const runs = data?.runs;
    const mayMake = data?.can.make === true;
    const open = runs && toConcludeOf(runs);

    const columns = useMemo(
        () =>
            createColumns<ComparisonRunSummary>([
                { id: 'name', header: t('list.name'), accessorFn: (r) => r.number, cell: ({ row: { original: r } }) => <TableTitleCell href={comparisonHref(tenantSlug, r.id)}>{words.name(r)}</TableTitleCell> },
                {
                    id: 'count',
                    header: t('list.count'),
                    accessorFn: (r) => r.count.number,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 text-content-default wrap-anywhere md:max-w-xs md:whitespace-normal">
                            {words.countName(r.count)}
                            {r.madeBeforeLastChange && <span className="block text-xs text-content-warning">{t('list.changed')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'list',
                    header: t('list.stockList'),
                    accessorFn: (r) => r.list.label,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 text-content-default wrap-anywhere md:max-w-xs md:whitespace-normal">
                            {r.list.deleted ? t('result.deleted', { label: r.list.label }) : r.list.label}, {day(r.list.day)}
                            {!r.parameters.listIsCountsOwn && <span className="block text-xs text-content-muted">{t('list.anotherList')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'found',
                    header: t('list.found'),
                    accessorFn: (r) => r.figures.outcomes.SHORTAGE.lines + r.figures.outcomes.SURPLUS.lines,
                    cell: ({ row: { original: { figures } } }) => (
                        <span className="block min-w-0 tabular-nums md:whitespace-normal">
                            <span className="block text-content-emphasis">{t('list.differences', { shortage: number(figures.outcomes.SHORTAGE.lines), surplus: number(figures.outcomes.SURPLUS.lines) })}</span>
                            {figures.outcomes.NOT_COMPARED.lines > 0 && <span className="block text-xs text-content-muted">{t('list.notCompared', { lines: number(figures.outcomes.NOT_COMPARED.lines) })}</span>}
                        </span>
                    ),
                },
                {
                    id: 'conclusion',
                    header: tCount('conclusion.title'),
                    accessorFn: (r) => standingOfConclusion(r.conclusion).key,
                    cell: ({ row: { original: r } }) => {
                        const { key, variant } = standingOfConclusion(r.conclusion);
                        return (
                            <StatusBadge size="sm" variant={r.setAside ? 'neutral' : variant}>
                                {r.setAside ? t('list.setAside') : tCount(`conclusion.state.${key}`)}
                            </StatusBadge>
                        );
                    },
                },
                {
                    id: 'made',
                    header: t('list.made'),
                    meta: { cardHidden: true },
                    accessorFn: (r) => r.madeAt,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 tabular-nums text-content-muted md:whitespace-normal">
                            {moment(r.madeAt)}
                            <span className="block wrap-anywhere">{r.madeBy.name ?? tData('someone')}</span>
                        </span>
                    ),
                },
            ]),
        [t, tCount, tData, words, day, moment, number, tenantSlug],
    );
    const getRowId = useCallback((r: ComparisonRunSummary) => r.id, []);

    return (
        <EntityListPage<ComparisonRunSummary>
            header={{
                back: { smart: true },
                breadcrumbs: [...crumbs.slice(0, -1), { label: t('title') }],
                title: t('title'),
                description: t('description'),
                actions:
                    mayMake && runs!.length > 0 ? (
                        <Link href={newComparisonHref(tenantSlug, auditId)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="comparison-new">
                            <Plus className="size-4 shrink-0" aria-hidden="true" />
                            {t('newAction')}
                        </Link>
                    ) : undefined,
            }}
            kpis={
                noAudits ? undefined : (
                    <div className="space-y-default">
                        <AuditPicker audits={audits} auditId={auditId} onChoose={choose} />
                        {data?.closed && (
                            <p className="text-sm text-content-muted" id="comparisons-closed">
                                {t(data.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {open && open.all > 0 && (open.withoutConclusion > 0 || open.conclusionOutOfDate > 0 || open.notReviewed > 0) && (
                            <ul className="space-y-1 text-sm text-content-default" id="comparisons-to-conclude">
                                {(['withoutConclusion', 'conclusionOutOfDate', 'notReviewed'] as const).filter((one) => open[one] > 0).map((one) => (
                                    <li key={one}>{t(`howMany.${one}`, { count: open[one] })}</li>
                                ))}
                            </ul>
                        )}
                    </div>
                )
            }
            table={{
                'data-testid': 'comparisons-table',
                data: runs ?? [],
                columns,
                getRowId,
                onRowClick: (row) => push(comparisonHref(tenantSlug, row.original.id)),
                selectionEnabled: false,
                loading: !noAudits && !error && !runs,
                error: error ? extractMutationError(error, tData('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={tInventory('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState
                        icon={CalendarClock}
                        title={t('empty.title')}
                        description={mayMake ? t('empty.text') : data?.closed ? t('empty.closed') : t('empty.read')}
                        primaryAction={mayMake ? { label: t('newAction'), href: newComparisonHref(tenantSlug, auditId) } : undefined}
                    />
                ),
            }}
        />
    );
}
