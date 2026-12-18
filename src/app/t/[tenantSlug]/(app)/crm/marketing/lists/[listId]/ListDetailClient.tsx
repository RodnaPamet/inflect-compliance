'use client';

/**
 * One marketing list (Inflect Business P09.1b). Three tabs: the audience a
 * campaign on it would reach now (with how many each rule keeps out), the
 * people on it, and its segments. Its name and default language can be
 * changed while it is in use; archiving is final and refused while a campaign
 * still uses it. The purpose never changes: it decides whose consent counts.
 */
import { useState } from 'react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmHref, useCrmT } from '../../../_shared/use-crm-ui';
import { RECORD_STATUS_VARIANT, type MarketingListWire } from '../../marketing-ui';
import { ArchiveListDialog } from './ArchiveListDialog';
import { AudienceTab } from './AudienceTab';
import { EditListModal } from './EditListModal';
import { MembersTab } from './MembersTab';
import { SegmentsTab } from './SegmentsTab';

type TabKey = 'audience' | 'members' | 'segments';

export function ListDetailClient({ initial }: { initial: MarketingListWire }) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<MarketingListWire>(`/crm/marketing/lists/${initial.id}`, { fallbackData: initial });
    const list = read.data ?? initial;
    const [tab, setTab] = useState<TabKey>('audience');
    const [editing, setEditing] = useState(false);
    const [archiving, setArchiving] = useState(false);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
    const active = list.status === 'ACTIVE';

    async function archive() {
        setNotice(null);
        const result = await crmSend<MarketingListWire>(
            apiUrl(`/crm/marketing/lists/${list.id}`),
            'PATCH',
            { expectedVersion: list.version, archive: true },
            t('crm.marketing.lists.detail.archiveFailed'),
        );
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await read.mutate();
                setNotice({ tone: 'warning', text: t('crm.marketing.common.stale') });
                return;
            }
            setNotice({ tone: 'error', text: result.message });
            return;
        }
        await read.mutate(result.body, { revalidate: false });
        setNotice({ tone: 'success', text: t('crm.marketing.lists.detail.archived') });
    }

    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('crm.marketing.lists.detail.metaStatus'),
            value: t(`crm.marketing.recordStatus.${list.status}`),
            variant: RECORD_STATUS_VARIANT[list.status as keyof typeof RECORD_STATUS_VARIANT] ?? 'neutral',
            id: 'crm-marketing-list-status',
        },
        { label: t('crm.marketing.lists.detail.metaPurpose'), value: list.purposeKey, id: 'crm-marketing-list-purpose-value' },
        { label: t('crm.marketing.lists.detail.metaChannel'), value: t(`crm.marketing.channel.${list.channel}`) },
        { label: t('crm.marketing.lists.detail.metaLanguage'), value: t(`crm.marketing.language.${list.defaultLanguage}`) },
        { label: t('crm.marketing.lists.detail.metaPeople'), value: String(list.activeSubscriptions), id: 'crm-marketing-list-people' },
        { label: t('crm.marketing.lists.detail.metaCreated'), value: formatDate(list.createdAt) },
    ];

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('crm.marketing.title'), href: href('crm/marketing') }, { label: list.label }]}
            title={list.label}
            meta={<MetaStrip items={meta} />}
            actions={
                active ? (
                    <div className="flex flex-wrap gap-compact">
                        <Button variant="secondary" onClick={() => setArchiving(true)} id="crm-marketing-list-archive">
                            {t('crm.marketing.lists.detail.archive')}
                        </Button>
                        <Button
                            variant="secondary"
                            onClick={() => {
                                setNotice(null);
                                setEditing(true);
                            }}
                            id="crm-marketing-list-edit"
                        >
                            {t('crm.marketing.lists.detail.edit')}
                        </Button>
                    </div>
                ) : undefined
            }
            tabs={[
                { key: 'audience', label: t('crm.marketing.lists.detail.tabAudience') },
                { key: 'members', label: t('crm.marketing.lists.detail.tabMembers'), count: list.activeSubscriptions },
                { key: 'segments', label: t('crm.marketing.lists.detail.tabSegments') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {!active && (
                    <InlineNotice variant="info" id="crm-marketing-list-archived">
                        {t('crm.marketing.lists.detail.archivedNotice')}
                    </InlineNotice>
                )}
                {notice && (
                    <InlineNotice variant={notice.tone} id="crm-marketing-list-notice">
                        {notice.text}
                    </InlineNotice>
                )}
                {tab === 'audience' && <AudienceTab listId={list.id} />}
                {tab === 'members' && (
                    <MembersTab
                        list={list}
                        onChanged={() => void read.mutate()}
                    />
                )}
                {tab === 'segments' && <SegmentsTab listId={list.id} editable={active} />}
            </div>
            {editing && (
                <EditListModal
                    list={list}
                    onClose={() => setEditing(false)}
                    onSaved={async (outcome) => {
                        setEditing(false);
                        if (outcome.kind === 'saved') {
                            await read.mutate(outcome.list, { revalidate: false });
                            setNotice({ tone: 'success', text: t('crm.marketing.lists.detail.saved') });
                        } else {
                            await read.mutate();
                            setNotice({ tone: 'warning', text: t('crm.marketing.common.stale') });
                        }
                    }}
                />
            )}
            <ArchiveListDialog open={archiving} setOpen={setArchiving} name={list.label} onConfirm={archive} />
        </EntityDetailLayout>
    );
}
