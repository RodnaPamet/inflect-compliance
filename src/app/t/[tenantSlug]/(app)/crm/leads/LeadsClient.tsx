'use client';

/**
 * The CRM lead inbox (Inflect Business P03.2b). Every lead the caller may
 * work, newest first: a seller sees their own, a sales manager every lead and
 * the review queue (open leads nobody owns). The filters are read by the CRM
 * API, so the rows are its answer for them; more rows load a page at a time.
 *
 * Opening a row goes to the lead's page, where it is qualified, assigned,
 * disqualified or converted.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { MarketingTarget } from '@inflect/ui/components/ui/icons/glyphs';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { LEAD_STATUS_VARIANT, leadTitle, type CrmLeadRow, type CrmPage } from '../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { buildCrmLeadFilters, CRM_LEAD_FILTER_KEYS, leadListPath, leadListQuery } from './filter-defs';
import { NewLeadModal } from './NewLeadModal';

interface Props {
    initial: CrmPage<CrmLeadRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    managesTeam: boolean;
    mayCreate: boolean;
    /** Open the new-lead form at once (`?new=1`, the CRM home's first-lead offer). */
    openNew?: boolean;
}

function useFilterDefs(managesTeam: boolean) {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildCrmLeadFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), managesTeam),
        [t, tGroup, managesTeam],
    );
}

export function LeadsClient(props: Props) {
    const filters = useFilterDefs(props.managesTeam);
    const keys = props.managesTeam ? [...CRM_LEAD_FILTER_KEYS] : ['status'];
    const filterCtx = useFilterContext(filters, keys, { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <LeadsInner {...props} />
        </FilterProvider>
    );
}

function LeadsInner({ initial, initialPath, managesTeam, mayCreate, openNew = false }: Props) {
    const t = useCrmT();
    const href = useCrmHref();
    const push = useGuardedPush();
    const filterDefs = useFilterDefs(managesTeam);
    const { state, hasActive } = useFilters();
    const ownerName = useMemberName(t('crm.common.unknownMember'));
    const [creating, setCreating] = useState(openNew);

    /** Close the form, and drop `?new=1` so a reload does not open it again. */
    const closeNew = useCallback(() => {
        setCreating(false);
        const url = new URL(window.location.href);
        if (url.searchParams.has('new')) {
            url.searchParams.delete('new');
            window.history.replaceState(window.history.state, '', url);
        }
    }, []);

    const query = useMemo(
        () => leadListQuery({ status: state.status?.[0], queue: state.queue?.[0] }, managesTeam),
        [state.status, state.queue, managesTeam],
    );
    const path = leadListPath(query);
    const pageAfter = useCallback((cursor: string) => leadListPath(query, cursor), [query]);
    const list = useCrmList<CrmLeadRow>(path, pageAfter, { path: initialPath, page: initial });
    const rows = list.rows;

    const untitled = t('crm.leads.untitled');
    const columns = useMemo(
        () =>
            createColumns<CrmLeadRow>([
                {
                    id: 'lead',
                    header: t('crm.leads.colLead'),
                    accessorFn: (r) => leadTitle(r, untitled),
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <span className="font-medium text-content-default">{leadTitle(row.original, untitled)}</span>
                            {row.original.personName && row.original.companyName && (
                                <span className="block truncate text-xs text-content-muted">{row.original.companyName}</span>
                            )}
                        </div>
                    ),
                },
                {
                    id: 'status',
                    header: t('crm.leads.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={LEAD_STATUS_VARIANT[row.original.status]}>
                            {t(`crm.leads.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'source',
                    header: t('crm.leads.colSource'),
                    accessorFn: (r) => r.source,
                    cell: ({ row }) => <span className="text-content-muted">{t(`crm.common.source.${row.original.source}`)}</span>,
                },
                {
                    id: 'owner',
                    header: t('crm.leads.colOwner'),
                    accessorFn: (r) => r.ownerUserId ?? '',
                    cell: ({ row }) =>
                        row.original.ownerUserId ? (
                            <span className="text-content-default">{ownerName(row.original.ownerUserId)}</span>
                        ) : (
                            <span className="text-content-muted">{t('crm.leads.unassigned')}</span>
                        ),
                },
                {
                    id: 'received',
                    header: t('crm.leads.colReceived'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, untitled, ownerName],
    );

    return (
        <EntityListPage<CrmLeadRow>
            header={{
                title: t('crm.leads.title'),
                description: t('crm.leads.description'),
                actions: mayCreate ? (
                    <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-lead-new">
                        {t('crm.leads.newLead')}
                    </Button>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="crm-leads-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(href(`crm/leads/${row.original.id}`)),
                selectionEnabled: false,
                'data-testid': 'crm-leads-table',
                resourceName: (plural) => (plural ? t('crm.leads.resourcePlural') : t('crm.leads.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={MarketingTarget}
                        title={hasActive ? t('crm.leads.emptyMatchingTitle') : t('crm.leads.emptyTitle')}
                        description={hasActive ? t('crm.leads.emptyMatchingDesc') : t('crm.leads.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-leads-more" />}
        >
            <NewLeadModal
                open={creating}
                onClose={closeNew}
                onCreated={(id) => {
                    closeNew();
                    push(href(`crm/leads/${id}`));
                }}
            />
        </EntityListPage>
    );
}
