'use client';

/**
 * The sets of records of one book (Inflect Business P27.1): what was taken
 * out of the former system, for which opening day, and where it stands. The
 * book and the filter live in the URL. A row opens its set.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { MIGRATION_PACK_VARIANT, migrationPackHref, migrationPacksPath, type MigrationPackList, type MigrationPackRow } from '@/lib/erp/cutover/migration-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useErpT } from '../_shared/use-erp-ui';
import { CreatePackModal } from './CreatePackModal';
import { buildErpMigrationFilters, ERP_MIGRATION_FILTER_KEYS } from './filter-defs';

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; archived: boolean }>;
    initialBookId: string | null;
    serverFilters: Record<string, string>;
    packs: MigrationPackList | null;
    mayStart: boolean;
}

export function MigrationClient(props: Props) {
    const { books, serverFilters } = props;
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    const defs = useMemo(() => buildErpMigrationFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), books), [t, tGroup, books]);
    const filterCtx = useFilterContext(defs, [...ERP_MIGRATION_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <Sets {...props} defs={defs} />
        </FilterProvider>
    );
}

function Sets({ books, initialBookId, packs, mayStart, defs }: Props & { defs: ReturnType<typeof buildErpMigrationFilters> }) {
    const t = useErpT();
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const { state, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    const [creatingFor, setCreatingFor] = useState<string | null>(null);
    // What the server read is for the book it read; another book is read here.
    const read = useTenantSWR<MigrationPackList>(bookId ? migrationPacksPath(bookId) : null, { fallbackData: bookId === initialBookId && packs ? packs : undefined });

    const wanted = state.status?.[0];
    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => (read.data?.items ?? []).filter((p) => (!wanted || p.packStatus === wanted) && (!term || p.sourceLabel.toLowerCase().includes(term) || String(p.packNo) === term)),
        [read.data, wanted, term],
    );
    const columns = useMemo(
        () =>
            createColumns<MigrationPackRow>([
                {
                    id: 'set',
                    header: t('erp.migration.col.set'),
                    accessorFn: (p) => p.packNo,
                    cell: ({ row }) => <span className="break-words font-medium text-content-emphasis">{t('erp.migration.pack.title', { no: row.original.packNo, name: row.original.sourceLabel })}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.migration.col.state'),
                    accessorFn: (p) => p.packStatus,
                    cell: ({ row }) => <StatusBadge variant={MIGRATION_PACK_VARIANT[row.original.packStatus]}>{t(`erp.migration.packStatus.${row.original.packStatus}`)}</StatusBadge>,
                },
                { id: 'day', header: t('erp.migration.col.day'), accessorFn: (p) => p.cutoverDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.cutoverDay)}</span> },
                { id: 'currency', header: t('erp.migration.col.currency'), accessorFn: (p) => p.sourceCurrency, cell: ({ row }) => t(`erp.migration.create.currencyName.${row.original.sourceCurrency}`) },
                {
                    id: 'step',
                    header: t('erp.migration.col.step'),
                    cell: ({ row }) => {
                        const { acceptedAt, signedAt, createdAt } = row.original;
                        const [key, at] = acceptedAt ? ['acceptedOn', acceptedAt] : signedAt ? ['signedOn', signedAt] : ['createdOn', createdAt];
                        return <span className="whitespace-nowrap text-content-muted">{t(`erp.migration.step.${key}`, { day: formatDate(at) })}</span>;
                    },
                },
            ]),
        [t],
    );

    const mayCreate = mayStart && book !== null && !book.archived;
    const empty = !bookId ? 'noBooks' : wanted || term ? 'noMatching' : 'noSets';
    const cutoverHref = `/t/${tenantSlug}/erp/cutover${bookId ? `?book=${encodeURIComponent(bookId)}` : ''}`;
    return (
        <EntityListPage<MigrationPackRow>
            header={{
                back: { smart: true },
                breadcrumbs: [{ label: t('erp.migration.cutoverPage'), href: cutoverHref }, { label: t('erp.migration.title') }],
                title: t('erp.migration.title'),
                description: t('erp.migration.description'),
                actions: mayCreate ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setCreatingFor(bookId)} id="erp-migration-new">
                        {t('erp.migration.newSet')}
                    </Button>
                ) : undefined,
            }}
            banner={
                read.error ? (
                    <InlineNotice variant="error" id="erp-migration-notice">{t('erp.migration.loadFailed')}</InlineNotice>
                ) : book?.archived ? (
                    <InlineNotice variant="info" id="erp-migration-notice">{t('erp.migration.archivedBook')}</InlineNotice>
                ) : read.data?.truncated ? (
                    <InlineNotice variant="warning" id="erp-migration-notice">{t('erp.migration.truncated')}</InlineNotice>
                ) : undefined
            }
            filters={{ defs, searchId: 'erp-migration-search', searchPlaceholder: t('erp.migration.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: read.isLoading && !read.data,
                getRowId: (p) => p.id,
                selectionEnabled: false,
                onRowClick: (row) => push(migrationPackHref(tenantSlug, row.original.id)),
                'data-testid': 'erp-migration-table',
                resourceName: (plural) => t(plural ? 'erp.migration.resource.sets' : 'erp.migration.resource.set'),
                emptyState: <EmptyState icon={BulletList} title={t(`erp.migration.empty.${empty}`)} description={t(`erp.migration.empty.${empty}Desc`)} />,
            }}
        >
            {/* A dialog belongs to the book it was opened for. */}
            {creatingFor && creatingFor === bookId && (
                <CreatePackModal bookId={creatingFor} onClose={() => setCreatingFor(null)} onDone={(packId) => push(migrationPackHref(tenantSlug, packId))} />
            )}
        </EntityListPage>
    );
}
