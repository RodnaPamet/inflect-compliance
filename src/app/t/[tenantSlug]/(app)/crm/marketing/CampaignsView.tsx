'use client';

/**
 * A marketer's campaigns (Inflect Business P09.1b): drafts, each naming one
 * list and, optionally, one of its segments. Opening one shows its audience
 * in a sheet. Nothing here writes or sends a message: a campaign's content,
 * test send and approval come later.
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
import type { CrmPage } from '../_shared/crm-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useCrmList } from '../_shared/use-crm-list';
import { useCrmT } from '../_shared/use-crm-ui';
import { CampaignSheet } from './CampaignSheet';
import { CAMPAIGN_STATUS_VARIANT, marketingListPath, type CampaignWire, type MarketingScope } from './marketing-ui';
import { NewCampaignModal } from './NewCampaignModal';

export function CampaignsView({
    scope,
    initial,
    switches,
    openCampaign,
    onOpenCampaign,
}: {
    scope: MarketingScope;
    initial: { path: string; page: CrmPage<CampaignWire> };
    switches: ReactNode;
    openCampaign: string | null;
    onOpenCampaign: (campaignId: string | null) => void;
}) {
    const t = useCrmT();
    const [creating, setCreating] = useState(false);

    const path = marketingListPath('campaigns', scope);
    const pageAfter = useCallback((cursor: string) => marketingListPath('campaigns', scope, cursor), [scope]);
    const list = useCrmList<CampaignWire>(path, pageAfter, initial);

    const columns = useMemo(
        () =>
            createColumns<CampaignWire>([
                {
                    id: 'label',
                    header: t('crm.marketing.campaigns.colLabel'),
                    accessorFn: (r) => r.label,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.label}</span>,
                },
                {
                    id: 'list',
                    header: t('crm.marketing.campaigns.colList'),
                    accessorFn: (r) => r.listLabel,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.listLabel}</span>,
                },
                {
                    id: 'segment',
                    header: t('crm.marketing.campaigns.colSegment'),
                    accessorFn: (r) => r.segmentLabel ?? '',
                    cell: ({ row }) => (
                        <span className="text-content-muted">{row.original.segmentLabel ?? t('crm.marketing.campaigns.wholeList')}</span>
                    ),
                },
                {
                    id: 'purpose',
                    header: t('crm.marketing.campaigns.colPurpose'),
                    accessorFn: (r) => r.purposeKey,
                    cell: ({ row }) => <code className="text-xs text-content-muted">{row.original.purposeKey}</code>,
                },
                {
                    id: 'status',
                    header: t('crm.marketing.campaigns.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={CAMPAIGN_STATUS_VARIANT[row.original.status as keyof typeof CAMPAIGN_STATUS_VARIANT] ?? 'neutral'}>
                            {t(`crm.marketing.campaignStatus.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'updated',
                    header: t('crm.marketing.campaigns.colUpdated'),
                    accessorFn: (r) => r.updatedAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.updatedAt)}</span>,
                },
            ]),
        [t],
    );

    return (
        <EntityListPage<CampaignWire>
            header={{
                back: { smart: true },
                title: t('crm.marketing.title'),
                description: t('crm.marketing.description'),
                actions: (
                    <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-marketing-campaign-new">
                        {t('crm.marketing.campaigns.newCampaign')}
                    </Button>
                ),
            }}
            kpis={switches}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="crm-marketing-campaigns-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => onOpenCampaign(row.original.id),
                selectionEnabled: false,
                'data-testid': 'crm-marketing-campaigns-table',
                resourceName: (plural) => (plural ? t('crm.marketing.campaigns.resourcePlural') : t('crm.marketing.campaigns.resourceSingular')),
                emptyState: (
                    <EmptyState
                        title={t(scope === 'past' ? 'crm.marketing.campaigns.emptyPastTitle' : 'crm.marketing.campaigns.emptyTitle')}
                        description={t(scope === 'past' ? 'crm.marketing.campaigns.emptyPastDesc' : 'crm.marketing.campaigns.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-marketing-campaigns-more" />}
        >
            {creating && (
                <NewCampaignModal
                    onClose={() => setCreating(false)}
                    onCreated={(created) => {
                        setCreating(false);
                        list.reload();
                        onOpenCampaign(created.id);
                    }}
                />
            )}
            {openCampaign && <CampaignSheet campaignId={openCampaign} onChanged={list.reload} onClose={() => onOpenCampaign(null)} />}
        </EntityListPage>
    );
}
