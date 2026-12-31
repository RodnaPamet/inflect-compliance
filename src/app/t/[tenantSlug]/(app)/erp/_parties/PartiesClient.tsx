'use client';

/**
 * ERP's customers, or its suppliers: who they are, the numbers they carry and
 * whether their address is there, because an invoice cannot be issued to a
 * customer without one. A record opens beside the list and stays in the URL.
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
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs/office-building';
import { PARTY_PARAM, PARTY_STATUS_VARIANT, partyListPath, partyStatusOf, type PartyRole, type PartyRow } from '@/lib/erp/parties-ui';
import { countryLabel } from '@/lib/erp/saft/saft-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { ErpPage } from '../_shared/stock-types';
import { useErpList } from '../_shared/use-erp-list';
import { useErpT } from '../_shared/use-erp-ui';
import { ERP_PARTY_FILTER_KEYS, type PartyBook } from './filter-defs';
import { PartyFormModal } from './PartyFormModal';
import { PartySheet } from './PartySheet';
import { useFilterDefs } from './use-filter-defs';

interface Props {
    role: PartyRole;
    books: PartyBook[];
    initialBookId: string | null;
    initialPeriods: Array<{ periodCode: string }>;
    initial: ErpPage<PartyRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    serverFilters: Record<string, string>;
    /** The record the URL opened, if any. */
    initialOpenId: string | null;
    /** Today in Bulgaria. */
    today: string;
    canManage: boolean;
    canAddress: boolean;
}

export function PartiesClient(props: Props) {
    const defs = useFilterDefs(props.books);
    const filterCtx = useFilterContext(defs, [...ERP_PARTY_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <PartiesInner {...props} />
        </FilterProvider>
    );
}

/** Keep the open record in the URL without a navigation, so a reload or a shared link opens it again. */
function writeOpen(role: PartyRole, id: string | null): void {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set(PARTY_PARAM[role], id);
    else url.searchParams.delete(PARTY_PARAM[role]);
    window.history.replaceState(window.history.state, '', url.toString());
}

function PartiesInner({ role, books, initialBookId, initialPeriods, initial, initialPath, initialOpenId, today, canManage, canAddress }: Props) {
    const t = useErpT();
    const locale = useLocale();
    const href = useTenantHref();
    const toast = useToast();
    const defs = useFilterDefs(books);
    const { state, hasActive, search } = useFilters();
    const [openId, setOpenId] = useState<string | null>(initialOpenId);
    const [creating, setCreating] = useState(false);

    const chosen = state.book?.[0];
    const bookId = books.some((b) => b.id === chosen) ? (chosen as string) : initialBookId;
    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: bookId === initialBookId ? { periods: initialPeriods } : undefined,
    });
    const firstPeriod = bookRead.data?.periods[0]?.periodCode;
    const bookFirstDay = firstPeriod ? `${firstPeriod}-01` : null;

    const status = partyStatusOf(state.status?.[0]);
    const filter = useMemo(() => ({ bookId, q: search, status }), [bookId, search, status]);
    const pageAfter = useCallback((cursor: string) => partyListPath(role, filter, cursor), [role, filter]);
    const list = useErpList<PartyRow>(partyListPath(role, filter), pageAfter, { path: initialPath, page: initial });

    const id = `erp-${PARTY_PARAM[role]}s`;
    const mayCreate = canManage && bookId !== null && bookFirstDay !== null;
    const open = useCallback(
        (next: string | null) => {
            setOpenId(next);
            writeOpen(role, next);
        },
        [role],
    );

    const columns = useMemo(
        () =>
            createColumns<PartyRow>([
                {
                    id: 'name',
                    header: t('erp.parties.field.name'),
                    accessorFn: (r) => r.legalName,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.legalName}</span>,
                },
                {
                    id: 'country',
                    header: t('erp.parties.field.country'),
                    accessorFn: (r) => r.countryCode,
                    cell: ({ row }) => <span className="text-content-muted">{countryLabel(row.original.countryCode, locale)}</span>,
                },
                {
                    id: 'vat',
                    header: t('erp.parties.field.vatNumber'),
                    accessorFn: (r) => r.facts?.vatNumber ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-default">{row.original.facts?.vatNumber ?? '—'}</span>,
                },
                {
                    id: 'company',
                    header: t('erp.parties.field.companyNumber'),
                    accessorFn: (r) => r.facts?.companyNumber ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-default">{row.original.facts?.companyNumber ?? '—'}</span>,
                },
                {
                    id: 'currency',
                    header: t('erp.parties.field.currency'),
                    accessorFn: (r) => r.currency,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.currency}</span>,
                },
                {
                    id: 'address',
                    header: t('erp.parties.field.address'),
                    accessorFn: (r) => (r.facts?.hasAddress ? 1 : 0),
                    cell: ({ row }) =>
                        row.original.facts?.hasAddress ? (
                            <span className="text-content-muted">{t('erp.parties.addressThere')}</span>
                        ) : (
                            // Only an invoice cannot do without one.
                            <StatusBadge variant={role === 'CUSTOMER' ? 'warning' : 'neutral'} size="sm">
                                {t('erp.parties.addressMissing')}
                            </StatusBadge>
                        ),
                },
                {
                    id: 'status',
                    header: t('erp.parties.field.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={PARTY_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.parties.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]).filter((c) => bookId !== null || c.id !== 'address'),
        [t, locale, bookId, role],
    );

    const filtered = hasActive || search.trim() !== '';
    return (
        <EntityListPage<PartyRow>
            header={{
                back: { smart: true },
                title: t(`erp.parties.${role}.title`),
                description: t(`erp.parties.${role}.description`),
                actions: mayCreate ? (
                    <PrimaryAction>
                        <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)} id={`${id}-new`}>
                            {t(`erp.parties.${role}.newAction`)}
                        </Button>
                    </PrimaryAction>
                ) : undefined,
            }}
            filters={{ defs, searchId: `${id}-search`, searchPlaceholder: t(`erp.parties.${role}.searchPlaceholder`) }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id={`${id}-error`}>
                        {t('erp.parties.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': `${id}-table`,
                resourceName: (plural) => t(plural ? `erp.parties.${role}.resourcePlural` : `erp.parties.${role}.resourceSingular`),
                emptyState: bookId === null ? (
                    <EmptyState
                        icon={OfficeBuilding}
                        title={t('erp.parties.noBookTitle')}
                        description={t(`erp.parties.${role}.noBookDesc`)}
                        primaryAction={{ label: t('erp.parties.noBookAction'), href: href('/erp/setup') }}
                    />
                ) : (
                    <EmptyState
                        icon={OfficeBuilding}
                        title={t(filtered ? `erp.parties.${role}.emptyMatchingTitle` : `erp.parties.${role}.emptyTitle`)}
                        description={t(filtered ? 'erp.parties.emptyMatchingDesc' : `erp.parties.${role}.emptyDesc`)}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id={`${id}-more`} />}
        >
            {openId && (
                <PartySheet
                    key={openId}
                    role={role}
                    partyId={openId}
                    bookId={bookId}
                    bookFirstDay={bookFirstDay}
                    today={today}
                    canManage={canManage}
                    canAddress={canAddress}
                    onClose={() => open(null)}
                    onChanged={list.reload}
                />
            )}
            {creating && bookId && bookFirstDay && (
                <PartyFormModal
                    partyKind={role}
                    bookId={bookId}
                    bookFirstDay={bookFirstDay}
                    onClose={() => setCreating(false)}
                    onDone={(party) => {
                        setCreating(false);
                        toast.success(t(`erp.parties.${role}.created`));
                        list.reload();
                        open(party.id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
