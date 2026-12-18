'use client';

/**
 * A marketer's lists (Inflect Business P09.1b): each list is people kept for
 * one purpose on e-mail. Opening one goes to its page, where its audience,
 * members and segments are. "List" makes a new one.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import type { CrmPage } from '../_shared/crm-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useCrmList } from '../_shared/use-crm-list';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { RECORD_STATUS_VARIANT, marketingListPath, type MarketingListWire, type MarketingScope } from './marketing-ui';
import { NewListModal } from './NewListModal';

export function ListsView({
    scope,
    initial,
    switches,
    hold,
}: {
    scope: MarketingScope;
    initial: { path: string; page: CrmPage<MarketingListWire> };
    switches: ReactNode;
    /** The workspace's campaign hold, when there is one. */
    hold: ReactNode;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const push = useGuardedPush();
    const [creating, setCreating] = useState(false);

    const path = marketingListPath('lists', scope);
    const pageAfter = useCallback((cursor: string) => marketingListPath('lists', scope, cursor), [scope]);
    const list = useCrmList<MarketingListWire>(path, pageAfter, initial);

    const columns = useMemo(
        () =>
            createColumns<MarketingListWire>([
                {
                    id: 'label',
                    header: t('crm.marketing.lists.colLabel'),
                    accessorFn: (r) => r.label,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.label}</span>,
                },
                {
                    id: 'purpose',
                    header: t('crm.marketing.lists.colPurpose'),
                    accessorFn: (r) => r.purposeKey,
                    cell: ({ row }) => <code className="text-xs text-content-muted">{row.original.purposeKey}</code>,
                },
                {
                    id: 'language',
                    header: t('crm.marketing.lists.colLanguage'),
                    accessorFn: (r) => r.defaultLanguage,
                    cell: ({ row }) => <span className="text-content-muted">{t(`crm.marketing.language.${row.original.defaultLanguage}`)}</span>,
                },
                {
                    id: 'people',
                    header: t('crm.marketing.lists.colPeople'),
                    accessorFn: (r) => r.activeSubscriptions,
                    cell: ({ row }) => <span className="tabular-nums text-content-muted">{row.original.activeSubscriptions}</span>,
                },
                {
                    id: 'status',
                    header: t('crm.marketing.lists.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={RECORD_STATUS_VARIANT[row.original.status as keyof typeof RECORD_STATUS_VARIANT] ?? 'neutral'}>
                            {t(`crm.marketing.recordStatus.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'updated',
                    header: t('crm.marketing.lists.colUpdated'),
                    accessorFn: (r) => r.updatedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.updatedAt)}</span>,
                },
            ]),
        [t],
    );

    return (
        <EntityListPage<MarketingListWire>
            header={{
                back: { smart: true },
                title: t('crm.marketing.title'),
                description: t('crm.marketing.description'),
                actions: (
                    <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-marketing-list-new">
                        {t('crm.marketing.lists.newList')}
                    </Button>
                ),
            }}
            kpis={switches}
            banner={
                <>
                    {hold}
                    {list.failed && (
                        <InlineNotice variant="error" id="crm-marketing-lists-error">
                            {t('crm.common.loadFailed')}
                        </InlineNotice>
                    )}
                </>
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(href(`crm/marketing/lists/${row.original.id}`)),
                selectionEnabled: false,
                'data-testid': 'crm-marketing-lists-table',
                resourceName: (plural) => (plural ? t('crm.marketing.lists.resourcePlural') : t('crm.marketing.lists.resourceSingular')),
                emptyState: (
                    <EmptyState
                        title={t(scope === 'past' ? 'crm.marketing.lists.emptyPastTitle' : 'crm.marketing.lists.emptyTitle')}
                        description={t(scope === 'past' ? 'crm.marketing.lists.emptyPastDesc' : 'crm.marketing.lists.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-marketing-lists-more" />}
        >
            {creating && (
                <NewListModal
                    onClose={() => setCreating(false)}
                    onCreated={(created) => {
                        setCreating(false);
                        push(href(`crm/marketing/lists/${created.id}`));
                    }}
                />
            )}
        </EntityListPage>
    );
}
