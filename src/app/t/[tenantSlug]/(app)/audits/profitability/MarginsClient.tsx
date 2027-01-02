'use client';

/** THE MARGINS OF AN AUDIT (Infleqt Audit 8a): each with the sales it read and what they add up to. They are never added together. */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { Database, Plus, TrendingUp } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { MarginRunSummary, MarginRunsView } from '@/app-layer/usecases/audit-inventory-margin';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../datasets/_components/AuditPicker';
import { marginHref, marginsHref, marginsPath, newMarginHref, useMarginCrumbs, useMarginWords } from './_components/margin-ui';

export function MarginsClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useMarginWords();
    const { t, tInventory, tData, day, moment, cents, items } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => marginsHref(tenantSlug, id));
    const { data, error: failed } = useTenantSWR<MarginRunsView>(auditId ? marginsPath(auditId) : null, { keepPreviousData: false });
    const error = auditsFailed ?? (data ? undefined : failed);
    const noAudits = audits !== undefined && audits.length === 0;
    const crumbs = useMarginCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const runs = data?.runs;
    const mayMake = data?.can.make === true;

    const columns = useMemo(
        () =>
            createColumns<MarginRunSummary>([
                { id: 'name', header: t('list.name'), accessorFn: (r) => r.number, cell: ({ row: { original: r } }) => <TableTitleCell href={marginHref(tenantSlug, r.id)}>{words.name(r)}</TableTitleCell> },
                {
                    id: 'sales',
                    header: t('list.sales'),
                    accessorFn: (r) => r.list.label,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 text-content-default wrap-anywhere md:max-w-xs md:whitespace-normal">
                            {r.list.label}, {day(r.list.day)}
                            <span className="block text-xs text-content-muted">{t(`period.${r.parameters.period}`)}</span>
                            {r.parameters.purchases !== null && <span className="block text-xs text-content-muted">{t('list.withPurchases')}</span>}
                            {r.parameters.groups !== null && <span className="block text-xs text-content-muted">{t('list.someGroups')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'figures',
                    header: t('list.figures'),
                    accessorFn: (r) => Number(r.figures.all.revenue),
                    cell: ({ row: { original: { figures, list } } }) => (
                        <span className="block min-w-0 tabular-nums md:whitespace-normal">
                            <span className="block text-content-emphasis">{cents(figures.all.revenue, list.currency)}</span>
                            <span className="block text-xs text-content-muted">
                                {figures.all.margin === null ? words.percent(figures.all) : `${cents(figures.all.margin, list.currency)} · ${words.percent(figures.all)}`}
                            </span>
                            <span className="block text-xs text-content-muted">{items(figures.all.items)}</span>
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('list.setAside'),
                    meta: { cardHidden: true },
                    accessorFn: (r) => (r.setAside ? 1 : 0),
                    cell: ({ row: { original: r } }) =>
                        r.setAside ? (
                            <StatusBadge size="sm" variant="neutral">
                                {t('list.setAside')}
                            </StatusBadge>
                        ) : r.reconciled.state === 'DIFFERS' ? (
                            <StatusBadge size="sm" variant="error">
                                {t('reconcile.listDiffers')}
                            </StatusBadge>
                        ) : null,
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
        [t, tData, words, day, moment, cents, items, tenantSlug],
    );
    const getRowId = useCallback((r: MarginRunSummary) => r.id, []);

    return (
        <EntityListPage<MarginRunSummary>
            header={{
                back: { smart: true },
                breadcrumbs: [...crumbs.slice(0, -1), { label: t('title') }],
                title: t('title'),
                description: t('description'),
                actions:
                    mayMake && runs!.length > 0 ? (
                        <Link href={newMarginHref(tenantSlug, auditId)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="margin-new">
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
                            <p className="text-sm text-content-muted" id="margins-closed">
                                {t(data.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {data && !data.closed && data.why !== null && (
                            <InlineNotice variant="info" id="margins-why">
                                {t.has(`why.${data.why}`) ? t(`why.${data.why}`) : t('refused.OTHER')}
                            </InlineNotice>
                        )}
                        <p className="text-sm text-content-muted" id="margins-yours">
                            {t('yours')}
                        </p>
                    </div>
                )
            }
            table={{
                'data-testid': 'margins-table',
                data: runs ?? [],
                columns,
                getRowId,
                onRowClick: (row) => push(marginHref(tenantSlug, row.original.id)),
                selectionEnabled: false,
                loading: !noAudits && !error && !runs,
                error: error ? extractMutationError(error, tData('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={tInventory('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState
                        icon={TrendingUp}
                        title={t('empty.title')}
                        description={mayMake ? t('empty.text') : data?.closed ? t('empty.closed') : t('empty.read')}
                        primaryAction={mayMake ? { label: t('newAction'), href: newMarginHref(tenantSlug, auditId) } : undefined}
                    />
                ),
            }}
        />
    );
}
