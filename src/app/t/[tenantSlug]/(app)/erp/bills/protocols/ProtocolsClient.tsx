'use client';

/** Every protocol under чл. 117 of a book, newest first; a row opens it beside the list. */
import { useCallback, useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import { formatDate } from '@inflect/ui/lib/format-date';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { PROTOCOL_STATUS_VARIANT, protocolListPath, type ProtocolStatus, type ProtocolWire } from '@/lib/erp/bills-ui';
import { LoadMoreFooter } from '../../_shared/LoadMoreFooter';
import type { ErpPage } from '../../_shared/stock-types';
import { useErpList } from '../../_shared/use-erp-list';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { ERP_PROTOCOL_FILTER_KEYS, type FilterOption } from '../filter-defs';
import { useProtocolFilterDefs } from '../use-filter-defs';
import { ProtocolSheet } from './ProtocolSheet';

interface Props {
    books: FilterOption[];
    defaultBookId: string;
    initial: ErpPage<ProtocolWire>;
    initialPath: string;
    initialFilters: Record<string, string>;
}

export function ProtocolsClient(props: Props) {
    const defs = useProtocolFilterDefs(props.books);
    const filters = useFilterContext(defs, [...ERP_PROTOCOL_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filters}>
            <ProtocolsInner {...props} defs={defs} />
        </FilterProvider>
    );
}

function ProtocolsInner({ books, defaultBookId, initial, initialPath, defs }: Props & { defs: ReturnType<typeof useProtocolFilterDefs> }) {
    const t = useErpT();
    const locale = useLocale();
    const { state, hasActive } = useFilters();
    const [openId, setOpenId] = useState<string | null>(null);

    const bookId = books.find((b) => b.id === state.book?.[0])?.id ?? defaultBookId;
    const status = state.status?.[0];
    const pageAfter = useCallback((cursor: string) => protocolListPath({ bookId, status }, cursor), [bookId, status]);
    const list = useErpList<ProtocolWire>(protocolListPath({ bookId, status }), pageAfter, { path: initialPath, page: initial });
    const open = list.rows.find((r) => r.id === openId) ?? null;

    const columns = useMemo(() => {
        const muted = (value: string) => <span className="whitespace-nowrap text-content-muted">{value}</span>;
        const money = (minor: number, currency: string) => <span className="whitespace-nowrap tabular-nums text-content-default">{salesMoneyText(minor, currency, locale)}</span>;
        return createColumns<ProtocolWire>([
            {
                id: 'number',
                header: t('erp.bills.protocol.number'),
                accessorFn: (r) => r.documentNumber,
                cell: ({ row }) => <span className="whitespace-nowrap font-medium tabular-nums text-content-default">{row.original.documentNumber}</span>,
            },
            { id: 'day', header: t('erp.bills.protocol.day'), accessorFn: (r) => r.protocolDay, cell: ({ row }) => muted(formatDate(row.original.protocolDay)) },
            {
                id: 'supplier',
                header: t('erp.bills.col.supplier'),
                accessorFn: (r) => r.supplier.legalName,
                cell: ({ row }) => <span className="text-content-default">{row.original.supplier.legalName}</span>,
            },
            { id: 'bill', header: t('erp.bills.protocols.bill'), accessorFn: (r) => r.bill.number, cell: ({ row }) => muted(row.original.bill.number) },
            { id: 'base', header: t('erp.bills.protocol.base'), accessorFn: (r) => r.baseMinor, cell: ({ row }) => money(row.original.baseMinor, row.original.currency) },
            { id: 'tax', header: t('erp.bills.protocol.tax'), accessorFn: (r) => r.vatMinor, cell: ({ row }) => money(row.original.vatMinor, row.original.currency) },
            {
                id: 'status',
                header: t('erp.bills.col.status'),
                accessorFn: (r) => r.protocolStatus,
                cell: ({ row }) => (
                    <StatusBadge variant={PROTOCOL_STATUS_VARIANT[row.original.protocolStatus as ProtocolStatus]} size="sm">
                        {t(`erp.bills.protocolStatus.${row.original.protocolStatus}`)}
                    </StatusBadge>
                ),
            },
        ]);
    }, [t, locale]);

    return (
        <EntityListPage<ProtocolWire>
            header={{ back: { smart: true }, title: t('erp.bills.protocols.title'), description: t('erp.bills.protocols.description') }}
            filters={{ defs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-protocols-error">
                        {t('erp.bills.protocols.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => setOpenId(row.original.id),
                selectionEnabled: false,
                'data-testid': 'erp-protocols-table',
                resourceName: (plural) => t(plural ? 'erp.bills.protocols.many' : 'erp.bills.protocols.one'),
                emptyState: (
                    <EmptyState
                        size="sm"
                        icon={BoxArchive}
                        variant={hasActive ? 'no-results' : 'no-records'}
                        title={t(hasActive ? 'erp.bills.protocols.nothingFound' : 'erp.bills.protocols.emptyTitle')}
                        description={t(hasActive ? 'erp.bills.nothingFoundDescription' : 'erp.bills.protocols.emptyDescription')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-protocols-more" />}
        >
            {open && <ProtocolSheet key={open.id} protocol={open} onClose={() => setOpenId(null)} onChanged={list.reload} />}
        </EntityListPage>
    );
}
