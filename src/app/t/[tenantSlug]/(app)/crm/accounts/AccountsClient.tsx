'use client';

/**
 * The CRM customer list (Inflect Business P03.2b): every account the caller
 * may see (the team's, and their own private ones), filtered by status and
 * searched by name on the server. Opening a row goes to the account's
 * profile. The filters and the search live in the URL, so the module
 * switcher's remembered location brings the same list back.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs/office-building';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { ACCOUNT_STATUS_VARIANT, type CrmAccountRow, type CrmPage } from '../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { accountListPath, accountListQuery, buildCrmAccountFilters, CRM_ACCOUNT_FILTER_KEYS } from './filter-defs';
import { AccountFormModal } from './AccountFormModal';

interface Props {
    initial: CrmPage<CrmAccountRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    mayCreate: boolean;
    /** Holds `crm.import`: the list links to the imports. */
    mayImport: boolean;
}

/** One filter definition for the provider and the toolbar, so the two cannot drift. */
function useFilterDefs() {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildCrmAccountFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])), [t, tGroup]);
}

export function AccountsClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_ACCOUNT_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <AccountsInner {...props} />
        </FilterProvider>
    );
}

function AccountsInner({ initial, initialPath, mayCreate, mayImport }: Props) {
    const t = useCrmT();
    const href = useCrmHref();
    const push = useGuardedPush();
    const filterDefs = useFilterDefs();
    const { state, hasActive, search } = useFilters();
    const ownerName = useMemberName(t('crm.common.unknownMember'));
    const [creating, setCreating] = useState(false);

    const query = useMemo(() => accountListQuery({ status: state.status?.[0], q: search }), [state.status, search]);
    const path = accountListPath(query);
    const pageAfter = useCallback((cursor: string) => accountListPath(query, cursor), [query]);
    const list = useCrmList<CrmAccountRow>(path, pageAfter, { path: initialPath, page: initial });
    const filtered = hasActive || Boolean(query.q);

    const columns = useMemo(
        () =>
            createColumns<CrmAccountRow>([
                {
                    id: 'name',
                    header: t('crm.accounts.colName'),
                    accessorFn: (r) => r.name,
                    cell: ({ row }) => (
                        <span className="font-medium text-content-default">
                            {row.original.name}
                            {row.original.visibility === 'PRIVATE' && (
                                <span className="ml-2 text-xs text-content-muted">{t('crm.common.private')}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('crm.accounts.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={ACCOUNT_STATUS_VARIANT[row.original.status]}>
                            {t(`crm.accounts.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'owner',
                    header: t('crm.accounts.colOwner'),
                    accessorFn: (r) => r.ownerUserId ?? '',
                    cell: ({ row }) => (
                        <span className="text-content-muted">{ownerName(row.original.ownerUserId) ?? t('crm.common.noOwner')}</span>
                    ),
                },
                {
                    id: 'source',
                    header: t('crm.accounts.colSource'),
                    accessorFn: (r) => r.source,
                    cell: ({ row }) => <span className="text-content-muted">{t(`crm.common.source.${row.original.source}`)}</span>,
                },
                {
                    id: 'updated',
                    header: t('crm.accounts.colUpdated'),
                    accessorFn: (r) => r.updatedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.updatedAt)}</span>,
                },
            ]),
        [t, ownerName],
    );

    return (
        <EntityListPage<CrmAccountRow>
            header={{
                title: t('crm.accounts.title'),
                description: t('crm.accounts.description'),
                actions:
                    mayCreate || mayImport ? (
                        <div className="flex flex-wrap gap-compact">
                            {mayImport && (
                                <Link href={href('crm/imports')} className={buttonVariants({ variant: 'secondary' })} id="crm-account-imports">
                                    {t('crm.imports.title')}
                                </Link>
                            )}
                            {mayCreate && (
                                <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-account-new">
                                    {t('crm.accounts.newAccount')}
                                </Button>
                            )}
                        </div>
                    ) : undefined,
            }}
            filters={{
                defs: filterDefs,
                searchId: 'crm-accounts-search',
                searchPlaceholder: t('crm.accounts.searchPlaceholder'),
            }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="crm-accounts-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(href(`crm/accounts/${row.original.id}`)),
                selectionEnabled: false,
                'data-testid': 'crm-accounts-table',
                resourceName: (plural) => (plural ? t('crm.accounts.resourcePlural') : t('crm.accounts.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={OfficeBuilding}
                        title={filtered ? t('crm.accounts.emptyMatchingTitle') : t('crm.accounts.emptyTitle')}
                        description={filtered ? t('crm.accounts.emptyMatchingDesc') : t('crm.accounts.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-accounts-more" />}
        >
            <AccountFormModal
                open={creating}
                onClose={() => setCreating(false)}
                onDone={(id) => {
                    setCreating(false);
                    push(href(`crm/accounts/${id}`));
                }}
            />
        </EntityListPage>
    );
}
