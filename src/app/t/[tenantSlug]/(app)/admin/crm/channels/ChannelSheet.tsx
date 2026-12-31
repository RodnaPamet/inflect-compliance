'use client';

/**
 * One mailbox or calendar connection beside the list (Inflect Business
 * P08.1b): its state, synchronisation and last grant check, the access it
 * uses (each kind its own switch), the people it is shared with, and the
 * changes a sales manager may make. Every change names the version on screen
 * and is offered as the server decides it (`can`, `optIns`); a stale refusal
 * reads the connection again and asks the person to act again. A check asks
 * the provider what the grant still allows and reads nothing from the
 * mailbox or calendar.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Pause, Pencil, Play, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { UserCombobox } from '@/components/ui/user-combobox';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { SettingsNameModal } from '../SettingsNameModal';
import { RevokeChannelDialog } from './RevokeChannelDialog';
import {
    CHANNEL_ASSIGNEES_MAX,
    CHANNEL_LABEL_MAX,
    CHANNEL_OPT_INS,
    CHANNEL_OUTCOME_VARIANT,
    CHANNEL_STATE_VARIANT,
    assigneesChanged,
    channelChangeBody,
    channelPath,
    channelState,
    optInChangeable,
    optInOn,
    scopesInOrder,
    type ChannelChangeWire,
    type ChannelDetailWire,
    type ChannelOptIn,
    type ChannelRevocationWire,
} from './channel-settings-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };
type Busy = 'check' | 'pause' | 'people' | ChannelOptIn | null;

export function ChannelSheet({
    connectionId,
    onClose,
    onChanged,
}: {
    connectionId: string;
    onClose: () => void;
    /** A change, a check or a revocation was recorded: the list reads again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const { data, error, mutate } = useTenantSWR<ChannelDetailWire>(channelPath(connectionId));
    const [busy, setBusy] = useState<Busy>(null);
    const [renaming, setRenaming] = useState(false);
    const [revoking, setRevoking] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    /** The people picked but not saved yet, for the connection version they were picked on. */
    const [picked, setPicked] = useState<{ version: number; ids: string[] } | null>(null);
    const connection = data ?? null;
    const title = connection?.connectionLabel ?? t('crm.settings.channels.loading');
    const pickedIds = connection && picked && picked.version === connection.version ? picked.ids : (connection?.assigneeUserIds ?? []);

    /** Read the connection again after a refusal that says it moved. */
    async function reloadStale() {
        setPicked(null);
        await mutate();
        setNotice({ variant: 'warning', text: t('crm.settings.channels.stale') });
    }

    /** Send a change; the server's answer replaces what is on screen. */
    async function change(kind: Exclude<Busy, null>, body: unknown, done: (next: ChannelChangeWire) => Notice) {
        if (!connection) return;
        setBusy(kind);
        setNotice(null);
        const result = await crmSend<ChannelChangeWire>(apiUrl(channelPath(connection.id)), 'PATCH', body, t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) {
            setPicked(null);
            await mutate(result.body.connection, { revalidate: false });
            setNotice(done(result.body));
            onChanged();
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await reloadStale();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    async function check() {
        if (!connection) return;
        setBusy('check');
        setNotice(null);
        const result = await crmSend<ChannelDetailWire>(apiUrl(channelPath(connection.id, 'check')), 'POST', undefined, t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) {
            await mutate(result.body, { revalidate: false });
            const outcome = result.body.lastCheck?.outcome ?? 'FAILED';
            setNotice({
                variant: outcome === 'OK' ? 'success' : 'warning',
                text: t('crm.settings.channels.checked', {
                    outcome: t(`crm.settings.channels.outcome.${outcome}` as Parameters<typeof t>[0]),
                }),
            });
            onChanged();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    async function revoke() {
        if (!connection) return;
        setNotice(null);
        const result = await crmSend<ChannelRevocationWire>(
            apiUrl(channelPath(connection.id, 'revoke')),
            'POST',
            { expectedVersion: connection.version },
            t('crm.settings.saveFailed'),
        );
        setRevoking(false);
        if (result.ok) {
            setPicked(null);
            await mutate(result.body.connection, { revalidate: false });
            setNotice(
                result.body.providerRevoked === false
                    ? { variant: 'warning', text: t('crm.settings.channels.revokedNotReleased', { name: result.body.connection.connectionLabel }) }
                    : { variant: 'success', text: t('crm.settings.channels.revoked', { name: result.body.connection.connectionLabel }) },
            );
            onChanged();
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await reloadStale();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    const state = connection ? channelState(connection) : null;
    const live = state !== null && state !== 'REVOKED';

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header
                title={title}
                description={connection ? t(`crm.settings.channels.kindName.${connection.kind}` as Parameters<typeof t>[0]) : undefined}
            />
            <Sheet.Body>
                {error && !connection ? (
                    <InlineNotice variant="error" id="crm-channels-sheet-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : !connection || !state ? (
                    <p className="text-sm text-content-muted">{t('crm.settings.channels.loading')}</p>
                ) : (
                    <div className="space-y-section" id="crm-channels-sheet">
                        {notice && (
                            <InlineNotice variant={notice.variant} id="crm-channels-sheet-notice">
                                {notice.text}
                            </InlineNotice>
                        )}

                        <section className="space-y-default" aria-labelledby="crm-channels-status-heading">
                            <Heading level={3} id="crm-channels-status-heading">
                                {t('crm.settings.channels.statusHeading')}
                            </Heading>
                            <div className="flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={CHANNEL_STATE_VARIANT[state]} size="sm">
                                    {t(`crm.settings.channels.state.${state}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                                <StatusBadge variant="neutral" size="sm">
                                    {t(`crm.settings.channels.providerName.${connection.provider}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                            </div>
                            <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]">
                                <dt className="text-content-muted">{t('crm.settings.channels.addressField')}</dt>
                                <dd className="break-all text-content-default" id="crm-channels-sheet-address">
                                    {connection.channelAddress}
                                </dd>
                                <dt className="text-content-muted">{t('crm.settings.channels.connectedLabel')}</dt>
                                <dd className="text-content-default">{formatDateTime(connection.grantedAt)}</dd>
                                {connection.revoked && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.settings.channels.revokedLabel')}</dt>
                                        <dd className="text-content-default" id="crm-channels-sheet-revoked">
                                            {formatDateTime(connection.revoked.at)}
                                        </dd>
                                    </>
                                )}
                            </dl>
                            {connection.revoked && (
                                <p className="text-sm text-content-muted">{t('crm.settings.channels.revokedNote')}</p>
                            )}
                        </section>

                        {live && (
                            <section className="space-y-default" aria-labelledby="crm-channels-sync-heading">
                                <div className="flex flex-wrap items-start justify-between gap-default">
                                    <div className="space-y-tight">
                                        <Heading level={3} id="crm-channels-sync-heading">
                                            {t('crm.settings.channels.syncHeading')}
                                        </Heading>
                                        <p className="text-sm text-content-muted">{t('crm.settings.channels.syncBody')}</p>
                                    </div>
                                    {connection.can.edit && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={connection.syncPaused ? <Play /> : <Pause />}
                                            loading={busy === 'pause'}
                                            disabled={busy !== null}
                                            onClick={() =>
                                                void change('pause', channelChangeBody(connection, { syncPaused: !connection.syncPaused }), (next) => ({
                                                    variant: 'success',
                                                    text: next.connection.syncPaused ? t('crm.settings.channels.paused') : t('crm.settings.channels.resumed'),
                                                }))
                                            }
                                            id="crm-channels-pause"
                                        >
                                            {connection.syncPaused ? t('crm.settings.channels.resume') : t('crm.settings.channels.pause')}
                                        </Button>
                                    )}
                                </div>
                                <p className="text-sm text-content-default" id="crm-channels-sync-summary">
                                    {connection.lastSync
                                        ? t('crm.settings.channels.syncedOutcome', {
                                              outcome: t(`crm.settings.channels.outcome.${connection.lastSync.outcome}` as Parameters<typeof t>[0]),
                                              when: formatDateTime(connection.lastSync.at),
                                          })
                                        : t('crm.settings.channels.syncNever')}
                                </p>
                                {connection.syncFailureCount > 0 && (
                                    <p className="text-sm text-content-muted" id="crm-channels-sync-failures">
                                        {t('crm.settings.channels.failures', { count: connection.syncFailureCount })}
                                    </p>
                                )}
                            </section>
                        )}

                        {live && (
                            <section className="space-y-default" aria-labelledby="crm-channels-check-heading">
                                <div className="flex flex-wrap items-start justify-between gap-default">
                                    <div className="space-y-tight">
                                        <Heading level={3} id="crm-channels-check-heading">
                                            {t('crm.settings.channels.checkHeading')}
                                        </Heading>
                                        <p className="text-sm text-content-muted">{t('crm.settings.channels.checkBody')}</p>
                                    </div>
                                    {connection.can.check && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={<RefreshCw />}
                                            loading={busy === 'check'}
                                            disabled={busy !== null}
                                            onClick={() => void check()}
                                            id="crm-channels-run-check"
                                        >
                                            {t('crm.settings.channels.runCheck')}
                                        </Button>
                                    )}
                                </div>
                                {connection.lastCheck ? (
                                    <div className="flex flex-wrap items-center gap-compact text-sm" id="crm-channels-check-summary">
                                        <StatusBadge variant={CHANNEL_OUTCOME_VARIANT[connection.lastCheck.outcome]} size="sm">
                                            {t(`crm.settings.channels.outcome.${connection.lastCheck.outcome}` as Parameters<typeof t>[0])}
                                        </StatusBadge>
                                        <span className="text-content-muted">
                                            {t('crm.settings.channels.checkedAt', { when: formatDateTime(connection.lastCheck.at) })}
                                        </span>
                                        {connection.lastCheck.code && (
                                            <span className="basis-full text-content-muted">
                                                {t(`crm.settings.channels.checkCode.${connection.lastCheck.code}` as Parameters<typeof t>[0])}
                                            </span>
                                        )}
                                    </div>
                                ) : (
                                    <p className="text-sm text-content-muted">{t('crm.settings.channels.checkNever')}</p>
                                )}
                            </section>
                        )}

                        <section className="space-y-default" aria-labelledby="crm-channels-access-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="crm-channels-access-heading">
                                    {t('crm.settings.channels.accessHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">{t('crm.settings.channels.accessBody')}</p>
                            </div>
                            <p className="text-sm text-content-default" id="crm-channels-scopes">
                                {scopesInOrder(connection.scopes).length > 0
                                    ? scopesInOrder(connection.scopes)
                                          .map((scope) => t(`crm.settings.channels.scope.${scope}` as Parameters<typeof t>[0]))
                                          .join(' · ')
                                    : t('crm.settings.channels.accessNone')}
                            </p>
                            {live &&
                                CHANNEL_OPT_INS.filter((optIn) => connection.optIns[optIn]).map((optIn) => {
                                    const on = optInOn(connection, optIn);
                                    const stamp = connection[optIn];
                                    return (
                                        <div key={optIn} className="flex items-start gap-compact">
                                            <Switch
                                                id={`crm-channels-optin-${optIn}`}
                                                checked={on}
                                                disabled={busy !== null || !optInChangeable(connection, optIn)}
                                                onCheckedChange={(next) =>
                                                    void change(optIn, channelChangeBody(connection, { [optIn]: next }), (answer) => {
                                                        const access = t(`crm.settings.channels.optIn.${optIn}` as Parameters<typeof t>[0]);
                                                        if (!next && answer.providerNarrowed === false) {
                                                            return { variant: 'warning', text: t('crm.settings.channels.notNarrowed', { access }) };
                                                        }
                                                        return {
                                                            variant: 'success',
                                                            text: next
                                                                ? t('crm.settings.channels.turnedOn', { access })
                                                                : t('crm.settings.channels.turnedOff', { access }),
                                                        };
                                                    })
                                                }
                                                aria-describedby={`crm-channels-optin-${optIn}-help`}
                                            />
                                            <div className="space-y-tight">
                                                <Label htmlFor={`crm-channels-optin-${optIn}`}>
                                                    {t(`crm.settings.channels.optIn.${optIn}` as Parameters<typeof t>[0])}
                                                </Label>
                                                <p className="text-sm text-content-muted" id={`crm-channels-optin-${optIn}-help`}>
                                                    {stamp
                                                        ? t('crm.settings.channels.optInSince', { when: formatDateTime(stamp.at) })
                                                        : t(`crm.settings.channels.optInHelp.${optIn}` as Parameters<typeof t>[0])}
                                                </p>
                                            </div>
                                        </div>
                                    );
                                })}
                        </section>

                        {live && (
                            <section className="space-y-default" aria-labelledby="crm-channels-people-heading">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-channels-people-heading">
                                        {t('crm.settings.channels.peopleHeading')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.settings.channels.peopleBody')}</p>
                                </div>
                                <UserCombobox
                                    multiple
                                    tenantSlug={tenantSlug}
                                    seatsOf="CRM"
                                    id="crm-channels-people"
                                    selectedIds={pickedIds}
                                    maxSelected={CHANNEL_ASSIGNEES_MAX}
                                    disabled={busy !== null || !connection.can.edit}
                                    placeholder={t('crm.settings.channels.peoplePlaceholder')}
                                    forceDropdown
                                    matchTriggerWidth
                                    onChange={(ids) => setPicked({ version: connection.version, ids })}
                                />
                                {connection.can.edit && assigneesChanged(connection.assigneeUserIds, pickedIds) && (
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            loading={busy === 'people'}
                                            disabled={busy !== null}
                                            onClick={() =>
                                                void change('people', channelChangeBody(connection, { assigneeUserIds: pickedIds }), () => ({
                                                    variant: 'success',
                                                    text: t('crm.settings.channels.peopleSaved'),
                                                }))
                                            }
                                            id="crm-channels-people-save"
                                        >
                                            {t('crm.settings.channels.peopleSave')}
                                        </Button>
                                        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setPicked(null)} id="crm-channels-people-undo">
                                            {t('crm.common.cancel')}
                                        </Button>
                                    </div>
                                )}
                            </section>
                        )}

                        {connection.can.edit && live && (
                            <div className="flex flex-wrap items-center gap-compact border-t border-border-subtle pt-3">
                                <Button variant="secondary" size="sm" icon={<Pencil />} disabled={busy !== null} onClick={() => setRenaming(true)} id="crm-channels-rename">
                                    {t('crm.settings.channels.rename')}
                                </Button>
                                {connection.can.revoke && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={<XCircle />}
                                        disabled={busy !== null}
                                        onClick={() => setRevoking(true)}
                                        id="crm-channels-revoke"
                                    >
                                        {t('crm.settings.channels.revoke')}
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </Sheet.Body>
            {connection && renaming && (
                <SettingsNameModal
                    open
                    title={t('crm.settings.channels.renameTitle')}
                    description={t('crm.settings.channels.renameBody')}
                    label={t('crm.settings.channels.labelField')}
                    initialName={connection.connectionLabel}
                    maxLength={CHANNEL_LABEL_MAX}
                    onClose={() => setRenaming(false)}
                    onSubmit={async (name) => {
                        const result = await crmSend<ChannelChangeWire>(
                            apiUrl(channelPath(connection.id)),
                            'PATCH',
                            channelChangeBody(connection, { connectionLabel: name }),
                            t('crm.settings.saveFailed'),
                        );
                        if (result.ok) {
                            setRenaming(false);
                            await mutate(result.body.connection, { revalidate: false });
                            setNotice({ variant: 'success', text: t('crm.settings.channels.renamed', { name: result.body.connection.connectionLabel }) });
                            onChanged();
                            return null;
                        }
                        if (result.reason === 'CRM_STALE_VERSION') {
                            setRenaming(false);
                            await reloadStale();
                            return null;
                        }
                        return result.message;
                    }}
                />
            )}
            {connection && (
                <RevokeChannelDialog open={revoking} setOpen={setRevoking} name={connection.connectionLabel} onConfirm={revoke} />
            )}
        </Sheet>
    );
}
