'use client';

/** THE TEST COUNTS OF AN AUDIT (Infleqt Audit 7b): the auditor's own, not the client's inventory. */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { ClipboardList, Database, Plus } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { CountSummary, CountsView } from '@/app-layer/usecases/audit-inventory-counts';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../datasets/_components/AuditPicker';
import { ToConclude } from './_components/ToConclude';
import { countHref, countsHref, countsPath, newCountHref, standingOfConclusion, standingOfCount, useCountCrumbs, useCountWords } from './_components/count-ui';

/** How far those are that were not set aside. */
function toConclude(counts: readonly CountSummary[]) {
    const its = counts.filter(({ setAside }) => setAside === null).map(({ conclusion }) => standingOfConclusion(conclusion).key);
    const of = (key: (typeof its)[number]) => its.filter((one) => one === key).length;
    return { all: its.length, withoutConclusion: of('none'), conclusionOutOfDate: of('outOfDate'), notReviewed: of('notReviewed') };
}

export function CountsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useCountWords();
    const { t, tInventory, tData, number, day } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => countsHref(tenantSlug, id));
    const { data, error: failed } = useTenantSWR<CountsView>(auditId ? countsPath(auditId) : null, { keepPreviousData: false });
    const error = auditsFailed ?? (data ? undefined : failed);
    const noAudits = audits !== undefined && audits.length === 0;
    const crumbs = useCountCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const counts = data?.counts;
    const mayStart = data?.can.start === true;

    const columns = useMemo(
        () =>
            createColumns<CountSummary>([
                { id: 'name', header: t('list.name'), accessorFn: (c) => c.number, cell: ({ row: { original: c } }) => <TableTitleCell href={countHref(tenantSlug, c.id)}>{words.name(c)}</TableTitleCell> },
                {
                    id: 'state',
                    header: t('list.state'),
                    accessorFn: (c) => standingOfCount(c).key,
                    cell: ({ row: { original: c } }) => {
                        const { key, variant } = standingOfCount(c);
                        return (
                            <StatusBadge size="sm" variant={variant}>
                                {t(`state.${key}`)}
                            </StatusBadge>
                        );
                    },
                },
                {
                    id: 'progress',
                    header: t('list.progress'),
                    accessorFn: (c) => c.progress.all - c.progress.toCount,
                    cell: ({ row: { original: { progress } } }) => <span className="tabular-nums text-content-default">{t('list.done', { done: number(progress.all - progress.toCount), all: number(progress.all) })}</span>,
                },
                {
                    id: 'conclusion',
                    header: t('conclusion.title'),
                    accessorFn: (c) => standingOfConclusion(c.conclusion).key,
                    cell: ({ row: { original: c } }) => {
                        if (c.setAside) return <span className="text-content-muted">—</span>;
                        const { key, variant } = standingOfConclusion(c.conclusion);
                        return (
                            <StatusBadge size="sm" variant={variant}>
                                {t(`conclusion.state.${key}`)}
                            </StatusBadge>
                        );
                    },
                },
                { id: 'method', header: t('list.method'), meta: { cardHidden: true }, accessorFn: (c) => c.method, cell: ({ row: { original: c } }) => <span className="text-content-muted">{t(`method.${c.method}`)}</span> },
                { id: 'list', header: tInventory('list'), meta: { cardHidden: true }, accessorFn: (c) => c.list?.label ?? '', cell: ({ row: { original: c } }) => <span className="wrap-anywhere text-content-muted">{c.list ? `${c.list.label}, ${day(c.list.day)}` : t('withoutList')}</span> },
                { id: 'countedOn', header: t('list.countedOn'), accessorFn: (c) => c.countedOn, cell: ({ row: { original: c } }) => <span className="tabular-nums text-content-default">{day(c.countedOn)}</span> },
            ]),
        [t, tInventory, words, number, day, tenantSlug],
    );
    const getRowId = useCallback((c: CountSummary) => c.id, []);

    return (
        <EntityListPage<CountSummary>
            header={{
                back: { smart: true },
                breadcrumbs: [...crumbs.slice(0, -1), { label: t('title') }],
                title: t('title'),
                description: t('description'),
                actions:
                    mayStart && counts!.length > 0 ? (
                        <Link href={newCountHref(tenantSlug, auditId)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="count-new">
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
                            <p className="text-sm text-content-muted" id="counts-closed">
                                {t(data.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {counts && <ToConclude counts={toConclude(counts)} />}
                    </div>
                )
            }
            table={{
                'data-testid': 'counts-table',
                data: counts ?? [],
                columns,
                getRowId,
                onRowClick: (row) => push(countHref(tenantSlug, row.original.id)),
                selectionEnabled: false,
                loading: !noAudits && !error && !counts,
                error: error ? extractMutationError(error, tData('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={tInventory('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState
                        icon={ClipboardList}
                        title={t('empty.title')}
                        description={mayStart ? t('empty.text') : data?.closed ? t('empty.closed') : t('empty.read')}
                        primaryAction={mayStart ? { label: t('newAction'), href: newCountHref(tenantSlug, auditId) } : undefined}
                    />
                ),
            }}
        />
    );
}
