'use client';

/**
 * The journals of an ERP book (Inflect Business P15.3b): drafts, postings,
 * discards and reversals, newest first, a page at a time. A row opens the
 * journal. "Journal" opens the journal entry, offered only for a book the
 * server says this person may draft in.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import type { ErpJournalView } from '@/app-layer/usecases/erp/journals';
import {
    ERP_JOURNAL_STATUS_VARIANT,
    journalListPath,
    ledgerAmountText,
    type ErpJournalStatusValue,
    type Wire,
} from '@/lib/erp/ledger-ui';
import { buildErpJournalFilters, ERP_JOURNAL_FILTER_KEYS, type JournalFilterOptions } from './filter-defs';
import { JournalEntryModal } from './JournalEntryModal';

type JournalRow = Wire<ErpJournalView>;
interface JournalPage {
    items: JournalRow[];
    nextCursor: string | null;
}

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; status: string }>;
    initialBookId: string | null;
    initialPeriods: string[];
    initial: JournalPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    /** The books this person may draft a journal in. */
    draftBookIds: string[];
}

function useFilterDefs(options: JournalFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpJournalFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function JournalsClient(props: Props) {
    const { books, initialPeriods, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ books, periods: initialPeriods }), [books, initialPeriods]));
    const filterCtx = useFilterContext(seedDefs, [...ERP_JOURNAL_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <JournalsInner {...props} />
        </FilterProvider>
    );
}

function JournalsInner({ books, initialBookId, initialPeriods, initial, initialPath, draftBookIds }: Props) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const push = useGuardedPush();
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;

    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: bookId === initialBookId ? { periods: initialPeriods.map((periodCode) => ({ periodCode })) } : undefined,
    });
    const periods = useMemo(() => (bookRead.data?.periods ?? []).map((p) => p.periodCode), [bookRead.data]);
    const filterDefs = useFilterDefs(useMemo(() => ({ books, periods }), [books, periods]));

    const filter = { status: state.status?.[0], kind: state.kind?.[0], periodCode: state.period?.[0] };
    const path = bookId ? journalListPath(bookId, filter) : null;
    const read = useTenantSWR<JournalPage>(path, { fallbackData: path !== null && path === initialPath && initial ? initial : undefined });

    // Later pages, kept for the path they were read for.
    const [more, setMore] = useState<{ path: string; items: JournalRow[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.path === path ? more : null;
    const items = useMemo(() => [...(read.data?.items ?? []), ...(extra?.items ?? [])], [read.data, extra]);
    const nextCursor = extra ? extra.next : (read.data?.nextCursor ?? null);

    const showMore = useCallback(async () => {
        if (!bookId || !path || !nextCursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<JournalPage>(apiUrl(journalListPath(bookId, filter, nextCursor)));
            setMore({ path, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- filter is derived from path
    }, [bookId, path, nextCursor, extra, apiUrl]);

    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        if (!term) return items;
        return items.filter((j) => String(j.number ?? '').includes(term) || (j.memo ?? '').toLowerCase().includes(term));
    }, [items, term]);

    const columns = useMemo(
        () =>
            createColumns<JournalRow>([
                {
                    id: 'number',
                    header: t('erp.journals.colNumber'),
                    accessorFn: (r) => r.number ?? 0,
                    cell: ({ row }) =>
                        row.original.number === null ? (
                            <span className="text-content-muted">{t('erp.journals.draftNumber')}</span>
                        ) : (
                            <span className="font-mono tabular-nums">{row.original.number}</span>
                        ),
                },
                {
                    id: 'entryDate',
                    header: t('erp.journals.colDate'),
                    accessorFn: (r) => r.entryDate,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.entryDate)}</span>,
                },
                {
                    id: 'kind',
                    header: t('erp.journals.colKind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => <span className="text-content-muted">{t(`erp.journals.kind.${row.original.kind}`)}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.journals.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={ERP_JOURNAL_STATUS_VARIANT[row.original.status as ErpJournalStatusValue] ?? 'neutral'}>
                            {t(`erp.journals.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'memo',
                    header: t('erp.journals.colMemo'),
                    accessorFn: (r) => r.memo ?? '',
                    cell: ({ row }) => <span className="line-clamp-1 text-content-default">{row.original.memo ?? '—'}</span>,
                },
                {
                    id: 'total',
                    header: t('erp.journals.colTotal'),
                    accessorFn: (r) => r.totalMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{ledgerAmountText(row.original.total, row.original.currency, locale)}</span>
                    ),
                },
            ]),
        [t, locale],
    );

    const [entering, setEntering] = useState(false);
    const mayDraft = bookId !== null && draftBookIds.includes(bookId);
    const filtered = hasActive || Boolean(term);
    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : filtered && items.length > 0
          ? { title: t('erp.journals.emptyMatchingTitle'), description: t('erp.journals.emptyMatchingDesc') }
          : { title: t('erp.journals.noJournals'), description: t('erp.journals.noJournalsDesc') };

    return (
        <EntityListPage<JournalRow>
            header={{
                title: t('erp.journals.title'),
                description: t('erp.journals.description'),
                actions: mayDraft ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setEntering(true)} id="erp-journals-new">
                        {t('erp.journals.newJournal')}
                    </Button>
                ) : undefined,
            }}
            banner={
                read.error || moreFailed ? (
                    <InlineNotice variant="error" id="erp-journals-error">
                        {t('erp.journals.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-journals-search', searchPlaceholder: t('erp.journals.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: read.isLoading && !read.data,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => push(`/t/${tenantSlug}/erp/journals/${row.original.id}`),
                'data-testid': 'erp-journals-table',
                resourceName: (plural) => (plural ? t('erp.journals.resourcePlural') : t('erp.journals.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                nextCursor ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void showMore()} loading={loadingMore} disabled={loadingMore} id="erp-journals-more">
                            {t('erp.journals.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {bookId && mayDraft && (
                <JournalEntryModal
                    bookId={bookId}
                    open={entering}
                    onClose={() => setEntering(false)}
                    onDone={(journalId) => {
                        setEntering(false);
                        push(`/t/${tenantSlug}/erp/journals/${journalId}`);
                    }}
                />
            )}
        </EntityListPage>
    );
}
