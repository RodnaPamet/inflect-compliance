'use client';

/**
 * The PM module's settings → Chat (Islestone modules A38d and A38e; Islestone's
 * `ChatSettings.tsx`, sub-phases 5.4a and 5.4b, same licensor; its ADR 0022 and
 * owner decisions 700, 701, 703, 705 and 711): "Connect Slack", and each connected Slack
 * workspace with its state, its last activity and who linked an account, with
 * "Remove" on a member's link and "Disconnect", and the channels automation rules
 * post to, all through the undo toast.
 * Whether the person may, and whether the deployment opened Slack, are asked on
 * the server; without either the page says so and reads nothing. `outcome` is
 * how an install ended, for whoever just came back from Slack.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { WhoMayChange } from '@/components/pm/settings/WhoMayChange';
import { Button } from '@/components/ui/button';
import type { ChatChannelData, ChatConnectionData } from '@/lib/pm/chat/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useChatChannels, useChatSettings, useChatWrites, useLinkedMembers } from './use-chat';

const OUTCOMES = ['connected', 'declined', 'failed', 'refused', 'in_use', 'org_install', 'limit', 'disconnecting', 'wrong_app'] as const;

type Writes = ReturnType<typeof useChatWrites>;

function LinkedMembers({ connection, mayManage, writes }: { connection: ChatConnectionData; mayManage: boolean; writes: Writes }) {
    const t = useTranslations('modules.pm.chat.settings');
    const [open, setOpen] = useState(false);
    const { linked, hasMore, loadMore, isLoading, error, setPages } = useLinkedMembers(open ? connection.id : null);
    const listId = useId();

    return (
        <div className="space-y-tight">
            <Button
                variant="secondary"
                size="sm"
                aria-expanded={open}
                aria-controls={listId}
                text={open ? t('hideLinked') : t('showLinked', { count: connection.linkedAccounts })}
                aria-label={open ? t('hideLinkedOf', { name: connection.name }) : t('showLinkedOf', { name: connection.name, count: connection.linkedAccounts })}
                onClick={() => setOpen((v) => !v)}
            />
            <div id={listId} hidden={!open} className="space-y-tight">
                {error && (
                    <p role="alert" className="text-sm text-content-error">
                        {t('linkedLoadFailed')}
                    </p>
                )}
                {isLoading && <p className="text-sm text-content-muted">{t('loading')}</p>}
                {!isLoading && !error && linked.length === 0 && <p className="text-sm text-content-muted">{t('linkedEmpty')}</p>}
                <ul className="space-y-tight" aria-label={t('linkedOf', { name: connection.name })}>
                    {linked.map((member) => {
                        const name = member.name ?? t('formerMember');
                        return (
                            <li key={member.id} className="flex flex-wrap items-center justify-between gap-default text-sm">
                                <span>
                                    {name} <span className="text-content-muted">{member.lastActedAt ? t('lastActed', { when: formatDateTime(member.lastActedAt) }) : t('neverActed')}</span>
                                </span>
                                {mayManage && <Button variant="ghost" size="sm" text={t('removeLink')} aria-label={t('removeLinkOf', { name })} onClick={() => writes.removeLink(member, setPages)} />}
                            </li>
                        );
                    })}
                </ul>
                {hasMore && <Button variant="secondary" size="sm" text={t('loadMore')} onClick={loadMore} />}
            </div>
        </div>
    );
}

function ConnectionCard({ connection, mayManage, writes }: { connection: ChatConnectionData; mayManage: boolean; writes: Writes }) {
    const t = useTranslations('modules.pm.chat.settings');
    const headingId = `pm-chat-connection-${connection.id}`;
    const stopped = connection.state === 'REMOVED_AT_PROVIDER';

    return (
        <Card as="section" aria-labelledby={headingId} className="space-y-default" data-testid="pm-chat-connection">
            <Heading level={2} id={headingId}>
                {connection.name}
            </Heading>
            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-3">
                <div>
                    <dt className="text-content-muted">{t('stateLabel')}</dt>
                    <dd>{t(`state.${stopped && connection.stopReason ? connection.stopReason : connection.state}`)}</dd>
                </div>
                <div>
                    <dt className="text-content-muted">{t('connectedLabel')}</dt>
                    <dd>{formatDateTime(connection.connectedAt)}</dd>
                </div>
                <div>
                    <dt className="text-content-muted">{t('lastActivityLabel')}</dt>
                    <dd>{connection.lastReceivedAt ? formatDateTime(connection.lastReceivedAt) : t('neverActive')}</dd>
                </div>
            </dl>
            {stopped && <p className="text-sm text-content-warning">{t('stoppedHelp')}</p>}
            <LinkedMembers connection={connection} mayManage={mayManage} writes={writes} />
            {mayManage && connection.state !== 'DISCONNECTING' && (
                <div className="space-y-tight">
                    <p className="text-sm text-content-muted">{t('disconnectBody')}</p>
                    <Button variant="ghost" size="sm" text={t('disconnect')} aria-label={t('disconnectOf', { name: connection.name })} onClick={() => writes.disconnect(connection)} />
                </div>
            )}
        </Card>
    );
}

const channelState = (channel: ChatChannelData): string => {
    if (channel.removalReason) return channel.removalReason;
    if (channel.sharedOutside) return 'SHARED_OUTSIDE';
    return channel.postable ? 'POSTING' : 'CONNECTION_STOPPED';
};

/** The channels automation rules post to (A38e): each is added from Slack, never here. */
function Channels({ writes }: { writes: Writes }) {
    const t = useTranslations('modules.pm.chat.settings');
    const { data, error, isLoading } = useChatChannels(true);
    return (
        <Card as="section" aria-labelledby="pm-chat-channels" className="space-y-default" data-testid="pm-chat-channels">
            <Heading level={2} id="pm-chat-channels">
                {t('channels.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('channels.body')}</p>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('channels.loadFailed')}
                </p>
            )}
            {isLoading && <p className="text-sm text-content-muted">{t('loading')}</p>}
            {data?.channels.length === 0 && <p className="text-sm text-content-muted">{t('channels.empty')}</p>}
            <ul className="space-y-default" aria-labelledby="pm-chat-channels">
                {data?.channels.map((channel) => {
                    const name = t('channels.name', { name: channel.name });
                    const { count, ofWorkspace, projects } = channel.rules;
                    const where = [...(ofWorkspace > 0 ? [t('channels.workspaceRules')] : []), ...projects].join(', ') || t('channels.elsewhere');
                    return (
                        <li key={channel.id} className="flex flex-wrap items-start justify-between gap-default text-sm">
                            <div className="space-y-tight">
                                <p className="font-medium text-content-emphasis">{name}</p>
                                <p className={channel.postable ? 'text-content-muted' : 'text-content-warning'}>{t(`channels.state.${channelState(channel)}`)}</p>
                                <p className="text-content-muted">{t('channels.addedBy', { name: channel.addedBy ?? t('channels.formerMember'), when: formatDateTime(channel.addedAt) })}</p>
                                <p className="text-content-muted">{count === 0 ? t('channels.rulesUnset') : t('channels.rules', { count, where })}</p>
                            </div>
                            {data.mayManage && <Button variant="ghost" size="sm" text={t('channels.remove')} aria-label={t('channels.removeOf', { name })} onClick={() => writes.removeChannel(channel)} />}
                        </li>
                    );
                })}
            </ul>
        </Card>
    );
}

export interface ChatSettingsProps {
    /** `pm_integrations.manage`, and a signed-in person. */
    canManage: boolean;
    /** The deployment's switch and its Slack app. */
    open: boolean;
    outcome: string | null;
    back?: PageHeaderBack;
}

export function ChatSettings({ canManage, open, outcome, back }: ChatSettingsProps) {
    const t = useTranslations('modules.pm.chat.settings');
    const { data, error, isLoading } = useChatSettings(canManage && open);
    const writes = useChatWrites();
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    const shown = OUTCOMES.find((o) => o === outcome);
    // One Slack stopped does not count, as the server counts: connecting it again is how it is put right.
    const full = data !== undefined && data.connections.filter((c) => c.state !== 'REMOVED_AT_PROVIDER').length >= data.connectionLimit;

    const connect = async () => {
        setBusy(true);
        setRefused(await writes.connectSlack());
        setBusy(false);
    };

    return (
        <DashboardLayout
            header={{
                title: t('title'),
                description: t('description'),
                back,
                actions: data?.mayManage && !full ? <Button id="pm-connect-slack-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} loading={busy} text={t('connect')} onClick={() => void connect()} /> : undefined,
            }}
            data-testid="pm-chat-settings"
        >
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {open && (canManage ? <p className="text-sm text-content-muted">{t('standing')}</p> : <WhoMayChange unseen>{t('managersOnly')}</WhoMayChange>)}
            {open && shown && (
                <p role="status" className="text-sm text-content-emphasis">
                    {t(`outcome.${shown}`)}
                </p>
            )}
            {(error || refused) && (
                <p role="alert" className="text-sm text-content-error">
                    {refused ?? t('loadFailed')}
                </p>
            )}
            {isLoading && <p className="text-sm text-content-muted">{t('loading')}</p>}
            {full && <p className="text-sm text-content-muted">{t('atLimit', { limit: data.connectionLimit })}</p>}
            {data && data.connections.length === 0 && <p className="text-sm text-content-muted">{t('empty')}</p>}
            {data?.connections.map((c) => <ConnectionCard key={c.id} connection={c} mayManage={data.mayManage} writes={writes} />)}
            {data && data.connections.length > 0 && <Channels writes={writes} />}
        </DashboardLayout>
    );
}
