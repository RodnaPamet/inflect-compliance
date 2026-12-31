'use client';

/**
 * A book's bank matches (Inflect Business P20.3), those waiting for approval
 * first. A row opens the whole match beside the list, with the steps the
 * server offers this person on it.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    BANK_MATCH_STATUS_VARIANT,
    bankAmountText,
    bankMatchesPath,
    writeOpenBankRecord,
    type BankMatchesPage,
    type BankMatchRow,
    type BankMatchStatusValue,
} from '@/lib/erp/bank-match-ui';
import { BankNav } from '../BankNav';
import { useAssistantBook } from '../use-assistant-book';
import { useBankList, useBankMemberName } from '../use-bank-work';
import { BANK_MATCH_FILTER_KEYS, buildBankMatchFilters } from './filter-defs';
import { MatchSheet } from './MatchSheet';

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; status: string }>;
    initialBookId: string | null;
    initial: BankMatchesPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialMatchId: string | null;
}

export function BankMatchesClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () => buildBankMatchFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books }),
        [tModules, tGroup, books],
    );
    const filterCtx = useFilterContext(filterDefs, [...BANK_MATCH_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <MatchesInner {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function MatchesInner({ initialBookId, initial, initialPath, initialMatchId, filterDefs }: Props & { filterDefs: ReturnType<typeof buildBankMatchFilters> }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const filter = { status: state.status?.[0] };
    useAssistantBook(bookId);
    const path = bookId ? bankMatchesPath(bookId, filter) : null;
    const list = useBankList<BankMatchRow>(path, (cursor) => bankMatchesPath(bookId as string, filter, cursor), { path: initialPath, page: initial });
    const nameOf = useBankMemberName(t('erp.bankWork.matches.member'));

    const [openId, setOpenId] = useState<string | null>(initialMatchId);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenBankRecord('match', id);
    }, []);

    const term = search.trim().toLowerCase();
    const rows = useMemo(() => (term ? list.items.filter((m) => [...m.documents, m.cash].some((v) => v.toLowerCase().includes(term))) : list.items), [list.items, term]);

    const columns = useMemo(
        () =>
            createColumns<BankMatchRow>([
                {
                    id: 'day',
                    header: t('erp.bankWork.matches.colDay'),
                    accessorFn: (r) => r.entryDay,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.entryDay)}</span>,
                },
                {
                    id: 'paid',
                    header: t('erp.bankWork.matches.colPaid'),
                    accessorFn: (r) => r.documents.join(', '),
                    cell: ({ row }) => {
                        const { documents, kinds } = row.original;
                        const text = documents.length > 0 ? documents.join(', ') : [...new Set(kinds)].map((k) => t(`erp.bankWork.matches.targetKind.${k}`)).join(', ');
                        return <span className="line-clamp-2 max-w-xs whitespace-normal break-words text-content-default">{text || t('erp.bankWork.matches.ownTransfer')}</span>;
                    },
                },
                {
                    id: 'amount',
                    header: t('erp.bankWork.matches.colAmount'),
                    accessorFn: (r) => r.cash,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.cash, row.original.currency, locale)}</span>,
                },
                {
                    id: 'proposedBy',
                    header: t('erp.bankWork.matches.colProposedBy'),
                    accessorFn: (r) => nameOf(r.proposedByUserId),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.proposedByUserId)}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.bankWork.matches.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={BANK_MATCH_STATUS_VARIANT[row.original.status as BankMatchStatusValue]} size="sm">
                            {t(`erp.bankWork.matches.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, locale, nameOf],
    );

    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.bankWork.matches.emptyMatchingTitle'), description: t('erp.bankWork.matches.emptyMatchingDesc') }
          : { title: t('erp.bankWork.matches.emptyTitle'), description: t('erp.bankWork.matches.emptyDesc') };

    return (
        <EntityListPage<BankMatchRow>
            header={{ title: t('erp.bankWork.matches.title'), description: t('erp.bankWork.matches.description'), back: { smart: true } }}
            kpis={<BankNav current="matches" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-bank-matches-error">
                        {t('erp.bankWork.matches.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-bank-matches-search', searchPlaceholder: t('erp.bankWork.matches.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-bank-matches-table',
                resourceName: (plural) => (plural ? t('erp.bankWork.matches.resourcePlural') : t('erp.bankWork.matches.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-bank-matches-more">
                            {t('erp.bankWork.matches.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <MatchSheet key={openId} matchId={openId} nameOf={nameOf} onClose={() => open(null)} onOpenMatch={open} onChanged={list.reload} />}
        </EntityListPage>
    );
}
