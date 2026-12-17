'use client';

/**
 * CRM's mailboxes and calendars, the list (Inflect Business P08.1b): every
 * connection the workspace keeps, live, paused or revoked, with its kind,
 * address, the access it uses and its last synchronisation. A connection
 * opens beside the list, where it is checked and changed; the list reads
 * again after each change.
 *
 * The list is the connections route (`GET /admin/crm/channels`), revoked
 * ones included; the first answer is the server's. A list the server cut
 * short says so.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { AddChannelModal } from './AddChannelModal';
import { ChannelSheet } from './ChannelSheet';
import {
    CHANNEL_OUTCOME_VARIANT,
    CHANNEL_STATE_VARIANT,
    CHANNELS_LIST_PATH,
    channelState,
    scopesInOrder,
    type ChannelWire,
} from './channel-settings-ui';

type Notice = { variant: 'success' | 'warning'; text: string };
type ListWire = { connections: ChannelWire[]; truncated: boolean };

export function ChannelConnectionsClient({ initial }: { initial: ListWire }) {
    const t = useTranslations('modules');
    const { data, error, mutate } = useTenantSWR<ListWire>(CHANNELS_LIST_PATH, { fallbackData: initial });
    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const connections = data?.connections ?? [];

    return (
        <div className="space-y-section">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.channels.providerNote')}</p>
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        setNotice(null);
                        setAdding(true);
                    }}
                    id="crm-channels-add"
                >
                    {t('crm.settings.channels.add')}
                </Button>
            </div>
            {error && !data ? (
                <InlineNotice variant="error" id="crm-channels-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant={notice.variant} id="crm-channels-notice">
                    {notice.text}
                </InlineNotice>
            ) : null}
            {data?.truncated && (
                <InlineNotice variant="warning" id="crm-channels-truncated">
                    {t('crm.settings.channels.truncated', { count: connections.length })}
                </InlineNotice>
            )}
            {connections.length === 0 ? (
                <EmptyState title={t('crm.settings.channels.emptyTitle')} description={t('crm.settings.channels.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-channels-connections">
                    {connections.map((connection) => {
                        const state = channelState(connection);
                        const scopes = scopesInOrder(connection.scopes);
                        return (
                            <ShadedRow as="li" key={connection.id} padding="none">
                                <button
                                    type="button"
                                    className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                    onClick={() => {
                                        setNotice(null);
                                        setOpenId(connection.id);
                                    }}
                                    id={`crm-channels-open-${connection.id}`}
                                >
                                    <span className="min-w-0 flex-1 space-y-tight">
                                        <span className="block font-semibold text-content-default">{connection.connectionLabel}</span>
                                        <span className="block break-all text-content-muted">
                                            {t(`crm.settings.channels.kindName.${connection.kind}` as Parameters<typeof t>[0])}
                                            {' · '}
                                            {connection.channelAddress}
                                        </span>
                                        <span className="block text-content-muted">
                                            {scopes.length > 0
                                                ? scopes.map((scope) => t(`crm.settings.channels.scope.${scope}` as Parameters<typeof t>[0])).join(' · ')
                                                : t('crm.settings.channels.accessNone')}
                                        </span>
                                    </span>
                                    <span className="flex flex-wrap items-center gap-tight">
                                        <StatusBadge variant={CHANNEL_STATE_VARIANT[state]} size="sm">
                                            {t(`crm.settings.channels.state.${state}` as Parameters<typeof t>[0])}
                                        </StatusBadge>
                                        {state !== 'REVOKED' &&
                                            (connection.lastSync ? (
                                                <StatusBadge variant={CHANNEL_OUTCOME_VARIANT[connection.lastSync.outcome]} size="sm">
                                                    {t('crm.settings.channels.syncedOutcome', {
                                                        outcome: t(`crm.settings.channels.outcome.${connection.lastSync.outcome}` as Parameters<typeof t>[0]),
                                                        when: formatDateTime(connection.lastSync.at),
                                                    })}
                                                </StatusBadge>
                                            ) : (
                                                <StatusBadge variant="neutral" size="sm">
                                                    {t('crm.settings.channels.syncNever')}
                                                </StatusBadge>
                                            ))}
                                    </span>
                                    <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                                </button>
                            </ShadedRow>
                        );
                    })}
                </ul>
            )}
            {adding && (
                <AddChannelModal
                    onClose={() => setAdding(false)}
                    onAdded={(added) => {
                        setAdding(false);
                        setNotice({ variant: 'success', text: t('crm.settings.channels.added', { name: added.connectionLabel }) });
                        void mutate();
                        setOpenId(added.id);
                    }}
                />
            )}
            {openId && <ChannelSheet connectionId={openId} onClose={() => setOpenId(null)} onChanged={() => void mutate()} />}
        </div>
    );
}
