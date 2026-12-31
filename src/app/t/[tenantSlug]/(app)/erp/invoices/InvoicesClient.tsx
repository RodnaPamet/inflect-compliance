'use client';

/**
 * The invoices, credit notes and debit notes of one book, newest first. A row
 * opens the document's own page, where it is printed, posted and corrected.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { InvoiceDollar } from '@inflect/ui/components/ui/icons/glyphs/invoice-dollar';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    INVOICE_STATUS_VARIANT, holdCodeOf, invoiceListPath, invoiceMoney, type InvoicePage, type InvoiceRow,
} from '@/lib/erp/invoices-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useErpList } from '../_shared/use-erp-list';
import { useErpT } from '../_shared/use-erp-ui';
import { ERP_INVOICE_FILTER_KEYS, type InvoiceBook } from './filter-defs';
import { InvoiceFormModal } from './InvoiceFormModal';
import { useFilterDefs } from './use-filter-defs';

const NO_BOOKS: readonly InvoiceBook[] = [];
const NO_ROWS: InvoiceRow[] = [];

interface Props {
    books: readonly InvoiceBook[];
    initialBookId: string | null;
    initial: InvoicePage | null;
    /** The API path the server read `initial` with. */
    initialPath: string | null;
    serverFilters: Record<string, string>;
    /** The books this person may write an invoice in. */
    writableBookIds: readonly string[];
    canAddCustomers: boolean;
    /** Today in Sofia. */
    today: string;
}

export function InvoicesClient(props: Props) {
    const filters = useFilterDefs(props.books);
    const filterCtx = useFilterContext(filters, [...ERP_INVOICE_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            {props.initialBookId === null ? <NoBook /> : <InvoicesInner {...props} firstBookId={props.initialBookId} />}
        </FilterProvider>
    );
}

/** Without a book there is nothing to list yet, and the way on is the set-up. */
function NoBook() {
    const t = useErpT();
    const href = useTenantHref();
    const filterDefs = useFilterDefs(NO_BOOKS);
    return (
        <EntityListPage<InvoiceRow>
            header={{ back: { smart: true }, title: t('erp.invoices.title'), description: t('erp.invoices.description') }}
            filters={{ defs: filterDefs }}
            table={{
                data: NO_ROWS,
                columns: [],
                getRowId: (r) => r.id,
                selectionEnabled: false,
                'data-testid': 'erp-invoices-table',
                emptyState: (
                    <EmptyState
                        icon={InvoiceDollar}
                        title={t('erp.invoices.noBookTitle')}
                        description={t('erp.invoices.noBookDesc')}
                        primaryAction={{ label: t('erp.invoices.openSetup'), href: href('/erp/books') }}
                    />
                ),
            }}
        />
    );
}

function InvoicesInner({ books, firstBookId, initial, initialPath, writableBookIds, canAddCustomers, today }: Props & { firstBookId: string }) {
    const t = useErpT();
    const locale = useLocale();
    const href = useTenantHref();
    const push = useGuardedPush();
    const toast = useToast();
    const filterDefs = useFilterDefs(books);
    const { state, hasActive } = useFilters();
    const [creating, setCreating] = useState(false);

    const bookId = state.book?.[0] ?? firstBookId;
    const status = state.status?.[0];
    const kind = state.kind?.[0];
    const pageAfter = useCallback((cursor: string) => invoiceListPath(bookId, { status, kind }, cursor), [bookId, status, kind]);
    const list = useErpList<InvoiceRow>(invoiceListPath(bookId, { status, kind }), pageAfter, {
        path: initialPath ?? '', page: initial ?? { items: [], nextCursor: null },
    });
    const canCreate = writableBookIds.includes(bookId);
    const documentHref = useCallback((id: string) => href(`/erp/invoices/${id}`), [href]);

    const columns = useMemo(
        () =>
            createColumns<InvoiceRow>([
                {
                    id: 'number',
                    header: t('erp.invoices.col.number'),
                    accessorFn: (r) => r.documentNumber ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap font-medium text-content-default">{row.original.documentNumber ?? t('erp.invoices.noNumber')}</span>
                    ),
                },
                {
                    id: 'kind',
                    header: t('erp.invoices.col.kind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {t(`erp.invoices.kind.${row.original.kind}`)}
                            {row.original.advance && <span className="block text-xs">{t('erp.invoices.advanceTag')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'customer',
                    header: t('erp.invoices.field.customer'),
                    accessorFn: (r) => r.buyer.legalName,
                    cell: ({ row }) => <span className="text-content-default">{row.original.buyer.legalName}</span>,
                },
                {
                    id: 'issued',
                    header: t('erp.invoices.field.issueDay'),
                    accessorFn: (r) => r.issueDay,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.issueDay)}</span>,
                },
                {
                    id: 'due',
                    header: t('erp.invoices.field.dueDay'),
                    accessorFn: (r) => r.dueDay ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{row.original.dueDay ? formatDate(row.original.dueDay) : '—'}</span>,
                },
                {
                    id: 'total',
                    header: t('erp.invoices.col.total'),
                    accessorFn: (r) => r.grossMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">{invoiceMoney(row.original.grossMinor, row.original.currency, locale)}</span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.invoices.col.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => {
                        const hold = row.original.status === 'HELD' ? holdCodeOf(row.original.holdCode) : null;
                        return (
                            <span className="block space-y-tight">
                                <StatusBadge variant={INVOICE_STATUS_VARIANT[row.original.status]} size="sm">
                                    {t(`erp.invoices.status.${row.original.status}`)}
                                </StatusBadge>
                                {hold && <span className="block text-xs text-content-muted">{t(`erp.invoices.holdShort.${hold}`)}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'ledger',
                    header: t('erp.invoices.col.ledger'),
                    accessorFn: (r) => (r.journalId ? 1 : 0),
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {row.original.journalId ? t('erp.invoices.ledger.POSTED') : row.original.status === 'ISSUED' ? t('erp.invoices.ledger.WAITING') : '—'}
                        </span>
                    ),
                },
            ]),
        [t, locale],
    );

    return (
        <EntityListPage<InvoiceRow>
            header={{
                back: { smart: true },
                title: t('erp.invoices.title'),
                description: t('erp.invoices.description'),
                actions: canCreate ? (
                    <PrimaryAction>
                        <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)} id="erp-invoice-new">
                            {t('erp.invoices.newAction')}
                        </Button>
                    </PrimaryAction>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-invoices-error">
                        {t('erp.invoices.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(documentHref(row.original.id)),
                selectionEnabled: false,
                'data-testid': 'erp-invoices-table',
                resourceName: (plural) => (plural ? t('erp.invoices.resourcePlural') : t('erp.invoices.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={InvoiceDollar}
                        title={hasActive ? t('erp.invoices.emptyMatchingTitle') : t('erp.invoices.emptyTitle')}
                        description={hasActive ? t('erp.invoices.emptyMatchingDesc') : canCreate ? t('erp.invoices.emptyDesc') : t('erp.invoices.emptyReadDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-invoices-more" />}
        >
            {creating && (
                <InvoiceFormModal
                    bookId={bookId}
                    today={today}
                    canAddCustomers={canAddCustomers}
                    onClose={() => setCreating(false)}
                    onDone={(invoice) => {
                        setCreating(false);
                        toast.success(t('erp.invoices.issued', { number: invoice.documentNumber ?? '' }));
                        push(documentHref(invoice.id));
                    }}
                />
            )}
        </EntityListPage>
    );
}
