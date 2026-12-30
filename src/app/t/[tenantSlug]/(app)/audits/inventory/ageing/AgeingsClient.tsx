'use client';

/** THE AGEINGS OF AN AUDIT (Infleqt Audit 7d): each with the list it aged and what it found. They are never added together. */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { Database, Hourglass, Plus } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { AgeingRunSummary, AgeingRunsView } from '@/app-layer/usecases/audit-inventory-ageing';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../datasets/_components/AuditPicker';
import { standingOfConclusion } from '../counts/_components/count-ui';
import { toConcludeOf } from '../valuation/_components/valuation-ui';
import { ageingHref, ageingsHref, ageingsPath, newAgeingHref, thresholdsSaid, useAgeingCrumbs, useAgeingWords } from './_components/ageing-ui';

export function AgeingsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useAgeingWords();
    const { t, tCount, tInventory, tData, day, moment, cents, items } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => ageingsHref(tenantSlug, id));
    const { data, error: failed } = useTenantSWR<AgeingRunsView>(auditId ? ageingsPath(auditId) : null, { keepPreviousData: false });
    const error = auditsFailed ?? (data ? undefined : failed);
    const noAudits = audits !== undefined && audits.length === 0;
    const crumbs = useAgeingCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const runs = data?.runs;
    const mayMake = data?.can.make === true;
    const open = runs && toConcludeOf(runs);

    const columns = useMemo(
        () =>
            createColumns<AgeingRunSummary>([
                { id: 'name', header: t('list.name'), accessorFn: (r) => r.number, cell: ({ row: { original: r } }) => <TableTitleCell href={ageingHref(tenantSlug, r.id)}>{words.name(r)}</TableTitleCell> },
                {
                    id: 'list',
                    header: t('list.stockList'),
                    accessorFn: (r) => r.list.label,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 text-content-default wrap-anywhere md:max-w-xs md:whitespace-normal">
                            {r.list.deleted ? t('result.deleted', { label: r.list.label }) : r.list.label}, {day(r.list.day)}
                            <span className="block text-xs text-content-muted">{t(r.parameters.source.from === 'LIST' ? 'list.fromList' : 'list.fromMovements')}</span>
                            {r.parameters.groups !== null && <span className="block text-xs text-content-muted">{t('list.someGroups')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'found',
                    header: t('list.found'),
                    accessorFn: (r) => r.figures.found.OBSOLETE.items,
                    cell: ({ row: { original: { figures, list, parameters } } }) => (
                        <span className="block min-w-0 tabular-nums md:whitespace-normal">
                            <span className="block text-content-emphasis">{t('list.obsolete', { items: items(figures.found.OBSOLETE.items), value: cents(figures.found.OBSOLETE.value, list.currency) })}</span>
                            <span className="block text-xs text-content-muted">{t('list.slow', { items: items(figures.found.SLOW.items), value: cents(figures.found.SLOW.value, list.currency) })}</span>
                            <span className="block text-xs text-content-muted">{thresholdsSaid({ parameters }, words)}</span>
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
        [t, tCount, tData, words, day, moment, cents, items, tenantSlug],
    );
    const getRowId = useCallback((r: AgeingRunSummary) => r.id, []);

    return (
        <EntityListPage<AgeingRunSummary>
            header={{
                back: { smart: true },
                breadcrumbs: [...crumbs.slice(0, -1), { label: t('title') }],
                title: t('title'),
                description: t('description'),
                actions:
                    mayMake && runs!.length > 0 ? (
                        <Link href={newAgeingHref(tenantSlug, auditId)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="ageing-new">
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
                            <p className="text-sm text-content-muted" id="ageings-closed">
                                {t(data.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {open && open.all > 0 && (open.withoutConclusion > 0 || open.conclusionOutOfDate > 0 || open.notReviewed > 0) && (
                            <ul className="space-y-1 text-sm text-content-default" id="ageings-to-conclude">
                                {(['withoutConclusion', 'conclusionOutOfDate', 'notReviewed'] as const).filter((one) => open[one] > 0).map((one) => (
                                    <li key={one}>{t(`howMany.${one}`, { count: open[one] })}</li>
                                ))}
                            </ul>
                        )}
                        <p className="text-sm text-content-muted" id="ageings-yours">
                            {t('yours')}
                        </p>
                    </div>
                )
            }
            table={{
                'data-testid': 'ageings-table',
                data: runs ?? [],
                columns,
                getRowId,
                onRowClick: (row) => push(ageingHref(tenantSlug, row.original.id)),
                selectionEnabled: false,
                loading: !noAudits && !error && !runs,
                error: error ? extractMutationError(error, tData('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={tInventory('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState
                        icon={Hourglass}
                        title={t('empty.title')}
                        description={mayMake ? t('empty.text') : data?.closed ? t('empty.closed') : t('empty.read')}
                        primaryAction={mayMake ? { label: t('newAction'), href: newAgeingHref(tenantSlug, auditId) } : undefined}
                    />
                ),
            }}
        />
    );
}
