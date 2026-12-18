'use client';

/**
 * A list's segments (Inflect Business P09.1b): each one's rules said as
 * words, the ones in use or the archived ones. A segment only narrows who
 * on the list a campaign may reach; consent and suppressions are asked of
 * everybody it leaves, so a segment never adds anybody. While the list is
 * in use a segment can be added, edited or archived; an archived segment is
 * kept for the campaigns that named it.
 */
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { segmentRulePhrases, segmentsPath, type SegmentWire } from '../../marketing-ui';
import { ArchiveSegmentDialog } from './ArchiveSegmentDialog';
import { SegmentModal } from './SegmentModal';

type Editing = { kind: 'new' } | { kind: 'edit'; segment: SegmentWire } | null;

export function SegmentsTab({ listId, editable }: { listId: string; editable: boolean }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [archived, setArchived] = useState(false);
    const [editing, setEditing] = useState<Editing>(null);
    const [archiving, setArchiving] = useState<SegmentWire | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
    const read = useTenantSWR<{ items: SegmentWire[] }>(segmentsPath(listId, archived));
    const segments = read.data?.items ?? [];

    async function archive(segment: SegmentWire) {
        setNotice(null);
        const result = await crmSend<SegmentWire>(
            apiUrl(`/crm/marketing/segments/${segment.id}`),
            'PATCH',
            { expectedVersion: segment.version, archive: true },
            t('crm.marketing.segments.archiveFailed'),
        );
        if (!result.ok) {
            await read.mutate();
            setNotice(
                result.reason === 'CRM_STALE_VERSION'
                    ? { tone: 'warning', text: t('crm.marketing.common.stale') }
                    : { tone: 'error', text: result.message },
            );
            return;
        }
        await read.mutate();
        setNotice({ tone: 'success', text: t('crm.marketing.segments.archived') });
    }

    return (
        <div className="space-y-default">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.marketing.segments.showLabel')}
                    selected={archived ? 'archived' : 'active'}
                    selectAction={(value) => {
                        setNotice(null);
                        setArchived(value === 'archived');
                    }}
                    options={[
                        { value: 'active', id: 'crm-marketing-segments-active', label: t('crm.marketing.segments.showActive') },
                        { value: 'archived', id: 'crm-marketing-segments-archived', label: t('crm.marketing.segments.showArchived') },
                    ]}
                />
                {editable && !archived && (
                    <Button
                        variant="secondary"
                        icon={<Plus />}
                        onClick={() => {
                            setNotice(null);
                            setEditing({ kind: 'new' });
                        }}
                        id="crm-marketing-segment-new"
                    >
                        {t('crm.marketing.segments.newSegment')}
                    </Button>
                )}
            </div>
            <p className="text-xs text-content-muted">{t('crm.marketing.segments.narrowNote')}</p>
            {notice && (
                <InlineNotice variant={notice.tone} id="crm-marketing-segments-notice">
                    {notice.text}
                </InlineNotice>
            )}
            {read.error ? (
                <InlineNotice variant="error" id="crm-marketing-segments-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : read.isLoading && !read.data ? (
                <p className="text-sm text-content-muted">{t('crm.marketing.segments.reading')}</p>
            ) : segments.length === 0 ? (
                <p className="text-sm text-content-muted" id="crm-marketing-segments-empty">
                    {t(archived ? 'crm.marketing.segments.archivedNone' : 'crm.marketing.segments.activeNone')}
                </p>
            ) : (
                <ul className="space-y-tight" id="crm-marketing-segments">
                    {segments.map((segment) => (
                        <ShadedRow as="li" key={segment.id} className="flex flex-wrap items-center justify-between gap-compact text-sm" data-segment={segment.id}>
                            <div className="min-w-0 space-y-tight">
                                <p className="font-medium text-content-default">{segment.label}</p>
                                <ul className="list-inside list-disc text-xs text-content-muted">
                                    {segmentRulePhrases(segment.rules, t).map((phrase) => (
                                        <li key={phrase}>{phrase}</li>
                                    ))}
                                </ul>
                                <p className="text-xs text-content-muted">{t('crm.marketing.segments.changedOn', { date: formatDate(segment.updatedAt) })}</p>
                            </div>
                            {editable && segment.status === 'ACTIVE' && (
                                <div className="flex flex-wrap gap-tight">
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => {
                                            setNotice(null);
                                            setArchiving(segment);
                                        }}
                                        id={`crm-marketing-segment-archive-${segment.id}`}
                                    >
                                        {t('crm.marketing.segments.archive')}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={segment.rules === null}
                                        onClick={() => {
                                            setNotice(null);
                                            setEditing({ kind: 'edit', segment });
                                        }}
                                        id={`crm-marketing-segment-edit-${segment.id}`}
                                    >
                                        {t('crm.marketing.segments.edit')}
                                    </Button>
                                </div>
                            )}
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {editing && (
                <SegmentModal
                    listId={listId}
                    segment={editing.kind === 'edit' ? editing.segment : null}
                    onClose={() => setEditing(null)}
                    onSaved={async (outcome) => {
                        setEditing(null);
                        await read.mutate();
                        setNotice(
                            outcome === 'stale'
                                ? { tone: 'warning', text: t('crm.marketing.common.stale') }
                                : { tone: 'success', text: t(outcome === 'created' ? 'crm.marketing.segments.created' : 'crm.marketing.segments.saved') },
                        );
                    }}
                />
            )}
            <ArchiveSegmentDialog
                open={archiving !== null}
                setOpen={(next) => {
                    const value = typeof next === 'function' ? next(archiving !== null) : next;
                    if (!value) setArchiving(null);
                }}
                name={archiving?.label ?? ''}
                onConfirm={async () => {
                    if (archiving) await archive(archiving);
                    setArchiving(null);
                }}
            />
        </div>
    );
}
