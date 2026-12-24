'use client';

/**
 * The returns made for the month (Inflect Business P17), every revision,
 * newest first. A row opens its own page. "Return" makes the files from the
 * month's decisions; nothing is sent to НАП.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    TAX_PACKAGE_UNDER_WAY,
    TAX_SERVICES,
    taxMoney,
    taxPackagesPath,
    taxPackageVariant,
    type TaxPackageRow,
    type TaxPackagesWire,
} from '@/lib/erp/tax-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { GenerateModal } from './GenerateModal';
import type { TaxViewProps } from './TaxClient';
import { useTaxPages } from './use-tax-pages';

export function ReturnsView({ scope, filterDefs, strip, notice, sources }: TaxViewProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const push = useGuardedPush();
    const { state, search } = useFilters();
    const [generating, setGenerating] = useState(false);
    const service = state.service?.[0];
    const list = useTaxPages<TaxPackageRow, TaxPackagesWire>(scope ? taxPackagesPath(scope.bookId, scope.periodCode) : null);
    // One return per service is made at a time: a service with one under way takes no second.
    const free = TAX_SERVICES.filter((s) => !list.rows.some((r) => r.taxService === s && TAX_PACKAGE_UNDER_WAY.has(r.packageStatus)));
    const open = (id: string) => push(`/t/${tenantSlug}/erp/tax/packages/${id}`);
    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => list.rows.filter((r) => (!service || r.taxService === service) && (!term || (r.incomingNumber ?? '').toLowerCase().includes(term))),
        [list.rows, service, term],
    );

    const columns = useMemo(
        () =>
            createColumns<TaxPackageRow>([
                {
                    id: 'service',
                    header: t('erp.tax.returns.colService'),
                    accessorFn: (r) => r.taxService,
                    cell: ({ row }) => <span className="text-content-emphasis">{t(`erp.tax.service.${row.original.taxService}`)}</span>,
                },
                {
                    id: 'revision',
                    header: t('erp.tax.returns.colRevision'),
                    accessorFn: (r) => r.revision,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.revision}</span>,
                },
                {
                    id: 'result',
                    header: t('erp.tax.returns.colResult'),
                    cell: ({ row }) => {
                        const { payableMinor, refundableMinor, currency, taxService } = row.original;
                        if (taxService !== 'VAT_RETURN') return <span className="text-content-muted">—</span>;
                        return refundableMinor > 0
                            ? t('erp.tax.returns.refundable', { amount: taxMoney(refundableMinor, currency, locale) })
                            : t('erp.tax.returns.payable', { amount: taxMoney(payableMinor, currency, locale) });
                    },
                },
                {
                    id: 'status',
                    header: t('erp.tax.returns.colStatus'),
                    accessorFn: (r) => r.packageStatus,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={taxPackageVariant(row.original.packageStatus)}>{t(`erp.taxPackage.status.${row.original.packageStatus}`)}</StatusBadge>
                            {row.original.blockerCount > 0 && (
                                <span className="text-xs text-content-error">{t('erp.tax.returns.blockers', { count: row.original.blockerCount })}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'incoming',
                    header: t('erp.tax.returns.colIncoming'),
                    accessorFn: (r) => r.incomingNumber ?? '',
                    cell: ({ row }) => <span className="font-mono text-content-muted">{row.original.incomingNumber ?? '—'}</span>,
                },
                {
                    id: 'prepared',
                    header: t('erp.tax.returns.colPrepared'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, locale],
    );

    const narrowed = Boolean(service) || term !== '';
    const empty = !scope
        ? { title: t('erp.tax.noPeriods'), description: t('erp.tax.noPeriodsDesc') }
        : narrowed
          ? { title: t('erp.tax.returns.emptyMatchingTitle'), description: t('erp.tax.emptyMatchingDesc') }
          : { title: t('erp.tax.returns.noReturns'), description: t('erp.tax.returns.noReturnsDesc') };

    return (
        <EntityListPage<TaxPackageRow>
            header={{
                title: t('erp.tax.title'),
                description: t('erp.tax.description'),
                actions:
                    scope && list.first?.can.prepare && free.length > 0 ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setGenerating(true)} id="erp-tax-return-new">
                            {t('erp.tax.returns.newReturn')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={
                notice ?? (
                    <InlineNotice variant={list.failed ? 'error' : 'info'} id="erp-tax-returns-notice">
                        {list.failed ? t('erp.tax.returns.loadFailed') : t('erp.tax.returns.notSent')}
                    </InlineNotice>
                )
            }
            filters={{ defs: filterDefs, searchId: 'erp-tax-returns-search', searchPlaceholder: t('erp.tax.returns.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-tax-returns-table',
                resourceName: (plural) => (plural ? t('erp.tax.returns.resourcePlural') : t('erp.tax.returns.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-tax-returns-more">
                            {t('erp.tax.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {generating && scope && (
                <GenerateModal scope={scope} services={free} counts={sources?.counts ?? null} onClose={() => setGenerating(false)} onDone={(id) => open(id)} />
            )}
        </EntityListPage>
    );
}
