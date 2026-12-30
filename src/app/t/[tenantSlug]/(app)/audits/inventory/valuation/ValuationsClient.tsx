'use client';

/** THE VALUATIONS OF AN AUDIT (Infleqt Audit 7c): each with the list it judged and what it found. They are never added together. */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { Database, Plus, Scale } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { RunSummary, RunsView } from '@/app-layer/usecases/audit-inventory-runs';
import { foundOf } from '@/lib/audit-inventory/valuation';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../datasets/_components/AuditPicker';
import { standingOfConclusion } from '../counts/_components/count-ui';
import { ValuationsToConclude } from './_components/ValuationsToConclude';
import { newValuationHref, toConcludeOf, useValuationCrumbs, useValuationWords, valuationHref, valuationsHref, valuationsPath } from './_components/valuation-ui';

export function ValuationsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useValuationWords();
    const { t, tCount, tInventory, tData, number, day, moment, amount, items } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => valuationsHref(tenantSlug, id));
    const { data, error: failed } = useTenantSWR<RunsView>(auditId ? valuationsPath(auditId) : null, { keepPreviousData: false });
    const error = auditsFailed ?? (data ? undefined : failed);
    const noAudits = audits !== undefined && audits.length === 0;
    const crumbs = useValuationCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const runs = data?.runs;
    const mayMake = data?.can.make === true;

    const columns = useMemo(
        () =>
            createColumns<RunSummary>([
                { id: 'name', header: t('list.name'), accessorFn: (r) => r.number, cell: ({ row: { original: r } }) => <TableTitleCell href={valuationHref(tenantSlug, r.id)}>{words.name(r)}</TableTitleCell> },
                {
                    id: 'list',
                    header: t('list.stockList'),
                    accessorFn: (r) => r.list.label,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 text-content-default wrap-anywhere md:max-w-xs md:whitespace-normal">
                            {r.list.deleted ? t('result.deleted', { label: r.list.label }) : r.list.label}, {day(r.list.day)}
                            {r.parameters.groups !== null && <span className="block text-xs text-content-muted">{t('list.someGroups')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'above',
                    header: t('list.above'),
                    accessorFn: (r) => r.figures.selling?.above.items ?? -1,
                    cell: ({ row: { original: { figures, list } } }) => {
                        const { all, selling } = figures;
                        const [cost, own] = [foundOf(figures, 'ABOVE_LAST_PURCHASE'), foundOf(figures, 'DOES_NOT_MULTIPLY')];
                        const under = [
                            ...(selling && selling.above.items > 0 ? [items(selling.above.items)] : []),
                            ...(selling && selling.tested.items > 0 ? [t('list.testedOf', { items: number(selling.tested.items), all: number(all.items) })] : []),
                            ...(cost.items > 0 ? [t('list.aboveCost', { amount: amount(cost.amount, list.currency) })] : []),
                            ...(own.items > 0 ? [t('list.own', { amount: amount(own.amount, list.currency) })] : []),
                        ];
                        return (
                            <span className="block min-w-0 tabular-nums md:whitespace-normal">
                                {selling === null || selling.tested.items === 0 || selling.above.items === 0 ? (
                                    <span className="text-content-muted">{t(selling === null ? 'list.notCompared' : selling.tested.items === 0 ? 'list.nothingTested' : 'list.nothing')}</span>
                                ) : (
                                    <span className="text-content-emphasis">{amount(selling.above.amount, list.currency)}</span>
                                )}
                                {under.map((one) => (
                                    <span key={one} className="block text-xs text-content-muted">
                                        {one}
                                    </span>
                                ))}
                            </span>
                        );
                    },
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
        [t, tCount, tData, words, number, day, moment, amount, items, tenantSlug],
    );
    const getRowId = useCallback((r: RunSummary) => r.id, []);

    return (
        <EntityListPage<RunSummary>
            header={{
                back: { smart: true },
                breadcrumbs: [...crumbs.slice(0, -1), { label: t('title') }],
                title: t('title'),
                description: t('description'),
                actions:
                    mayMake && runs!.length > 0 ? (
                        <Link href={newValuationHref(tenantSlug, auditId)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="valuation-new">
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
                            <p className="text-sm text-content-muted" id="valuations-closed">
                                {t(data.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {runs && <ValuationsToConclude valuations={toConcludeOf(runs)} />}
                        <p className="text-sm text-content-muted" id="valuations-materials">
                            {t('materials')}
                        </p>
                    </div>
                )
            }
            table={{
                'data-testid': 'valuations-table',
                data: runs ?? [],
                columns,
                getRowId,
                onRowClick: (row) => push(valuationHref(tenantSlug, row.original.id)),
                selectionEnabled: false,
                loading: !noAudits && !error && !runs,
                error: error ? extractMutationError(error, tData('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={tInventory('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState
                        icon={Scale}
                        title={t('empty.title')}
                        description={mayMake ? t('empty.text') : data?.closed ? t('empty.closed') : t('empty.read')}
                        primaryAction={mayMake ? { label: t('newAction'), href: newValuationHref(tenantSlug, auditId) } : undefined}
                    />
                ),
            }}
        />
    );
}
