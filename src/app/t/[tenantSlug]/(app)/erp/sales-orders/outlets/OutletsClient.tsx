'use client';

/**
 * The outlets sales orders name (Inflect Business P25.3d2): shops, stands and
 * e-shops, archived ones too, with an e-shop's number and the days of its
 * alternative regime. A row opens the outlet's one form.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { useToast } from '@/components/ui/hooks';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import { formatDate } from '@inflect/ui/lib/format-date';
import { LoadMoreFooter } from '../../_shared/LoadMoreFooter';
import { useErpList } from '../../_shared/use-erp-list';
import { outletListPath, type OutletPage, type OutletRow } from '../sales-orders-ui';
import { OutletModal } from './OutletModal';

export function OutletsClient({ initial, initialPath }: { initial: OutletPage; initialPath: string }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const list = useErpList<OutletRow>(outletListPath(), outletListPath, { path: initialPath, page: initial });
    const [open, setOpen] = useState<OutletRow | 'new' | null>(null);
    const [changedMeanwhile, setChangedMeanwhile] = useState(false);
    const show = (next: OutletRow | 'new') => {
        setChangedMeanwhile(false);
        setOpen(next);
    };

    const columns = useMemo(
        () =>
            createColumns<OutletRow>([
                {
                    id: 'outlet',
                    header: t('erp.salesOrders.field.outlet'),
                    accessorFn: (r) => r.outletRef,
                    cell: ({ row }) => (
                        <span className="block min-w-0">
                            <span className="block font-medium text-content-default">{row.original.outletLabel}</span>
                            <span className="block text-xs text-content-muted">{row.original.outletRef}</span>
                        </span>
                    ),
                },
                {
                    id: 'shop',
                    header: t('erp.salesOrders.outlets.shopId'),
                    accessorFn: (r) => r.shopId ?? '',
                    cell: ({ row }) => <span className="text-content-default">{row.original.shopId ?? '—'}</span>,
                },
                {
                    id: 'regime',
                    header: t('erp.salesOrders.outlets.regime'),
                    accessorFn: (r) => r.alternativeRegimeFrom ?? '',
                    cell: ({ row }) => {
                        const { alternativeRegimeFrom: from, alternativeRegimeTo: to } = row.original;
                        if (!from) return <span className="text-content-muted">—</span>;
                        return (
                            <span className="text-content-default">
                                {to
                                    ? t('erp.salesOrders.outlets.fromTo', { from: formatDate(from), to: formatDate(to) })
                                    : t('erp.salesOrders.outlets.since', { from: formatDate(from) })}
                            </span>
                        );
                    },
                },
                {
                    id: 'status',
                    header: t('erp.salesOrders.col.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.status === 'ACTIVE' ? 'success' : 'neutral'} size="sm">
                            {t(`erp.salesOrders.outlets.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t],
    );

    return (
        <EntityListPage<OutletRow>
            header={{
                back: { smart: true },
                title: t('erp.salesOrders.outlets.title'),
                description: t('erp.salesOrders.outlets.description'),
                actions: (
                    <Button variant="primary" icon={<Plus />} onClick={() => show('new')} id="erp-outlet-new">
                        {t('erp.salesOrders.outlets.newAction')}
                    </Button>
                ),
            }}
            banner={
                list.failed || changedMeanwhile ? (
                    <InlineNotice variant={list.failed ? 'error' : 'warning'} id="erp-outlets-notice">
                        {t(list.failed ? 'erp.salesOrders.loadFailed' : 'erp.salesOrders.outlets.changedMeanwhile')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => show(row.original),
                selectionEnabled: false,
                'data-testid': 'erp-outlets-table',
                resourceName: (plural) => (plural ? t('erp.salesOrders.outlets.resourcePlural') : t('erp.salesOrders.outlets.resourceSingular')),
                emptyState: <EmptyState icon={BoxArchive} title={t('erp.salesOrders.outlets.emptyTitle')} description={t('erp.salesOrders.outlets.emptyDesc')} />,
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-outlets-more" />}
        >
            {open && (
                <OutletModal
                    outlet={open === 'new' ? null : open}
                    onClose={() => setOpen(null)}
                    onDone={() => {
                        setOpen(null);
                        toast.success(t('erp.salesOrders.outlets.saved'));
                        list.reload();
                    }}
                    onChangedMeanwhile={(stale) => {
                        list.reload();
                        if (!stale) return;
                        setOpen(null);
                        setChangedMeanwhile(true);
                    }}
                />
            )}
        </EntityListPage>
    );
}
