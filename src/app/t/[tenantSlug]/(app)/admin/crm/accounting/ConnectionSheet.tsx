'use client';

/**
 * One accounting connection beside the list (Inflect Business P07.2b): its
 * last capability check, result by result, what stays open before issuing
 * could be allowed, and the changes finance may make. Every change names the
 * version on screen and is offered as the server decides it (`can`); a stale
 * refusal reads the connection again and asks the person to act again. A
 * check reads the book and writes nothing to it.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Pause, Pencil, Play, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { SettingsNameModal } from '../SettingsNameModal';
import {
    CHECK_OUTCOME_VARIANT,
    CONNECTION_LABEL_MAX,
    connectionChangeBody,
    connectionInUse,
    connectionPath,
    resultsInCheckOrder,
    type ConnectionDetailWire,
} from './accounting-settings-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function ConnectionSheet({
    connectionId,
    onClose,
    onChanged,
}: {
    connectionId: string;
    onClose: () => void;
    /** A change or a check was recorded: the list reads again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<ConnectionDetailWire>(connectionPath(connectionId));
    const [busy, setBusy] = useState<'check' | 'writes' | 'state' | null>(null);
    const [renaming, setRenaming] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const connection = data ?? null;
    const title = connection?.connectionLabel ?? t('crm.settings.accounting.loading');

    /** Read the connection again after a refusal that says it moved. */
    async function reloadStale() {
        await mutate();
        setNotice({ variant: 'warning', text: t('crm.settings.accounting.stale') });
    }

    async function send(
        kind: 'check' | 'writes' | 'state',
        method: 'POST' | 'PATCH',
        path: string,
        body: unknown,
        done: (next: ConnectionDetailWire) => string,
    ) {
        setBusy(kind);
        setNotice(null);
        const result = await crmSend<ConnectionDetailWire>(apiUrl(path), method, body, t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) {
            await mutate(result.body, { revalidate: false });
            setNotice({ variant: 'success', text: done(result.body) });
            onChanged();
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await reloadStale();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header
                title={title}
                description={
                    connection ? t(`crm.settings.accounting.providerName.${connection.provider}` as Parameters<typeof t>[0]) : undefined
                }
            />
            <Sheet.Body>
                {error && !connection ? (
                    <InlineNotice variant="error" id="crm-accounting-sheet-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : !connection ? (
                    <p className="text-sm text-content-muted">{t('crm.settings.accounting.loading')}</p>
                ) : (
                    <div className="space-y-section" id="crm-accounting-sheet">
                        {notice && (
                            <InlineNotice variant={notice.variant} id="crm-accounting-sheet-notice">
                                {notice.text}
                            </InlineNotice>
                        )}
                        <div className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={connectionInUse(connection) ? 'info' : 'neutral'} size="sm">
                                {connectionInUse(connection) ? t('crm.settings.accounting.inUse') : t('crm.settings.accounting.stopped')}
                            </StatusBadge>
                            <span className="text-sm text-content-muted">
                                {t('crm.settings.accounting.linkCounts', {
                                    customers: connection.linkCounts.customers,
                                    items: connection.linkCounts.items,
                                })}
                            </span>
                        </div>

                        <section className="space-y-default" aria-labelledby="crm-accounting-check-heading">
                            <div className="flex flex-wrap items-start justify-between gap-default">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-accounting-check-heading">
                                        {t('crm.settings.accounting.checkHeading')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.settings.accounting.checkBody')}</p>
                                </div>
                                {connection.can.check && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={<RefreshCw />}
                                        loading={busy === 'check'}
                                        disabled={busy !== null}
                                        onClick={() =>
                                            void send('check', 'POST', connectionPath(connection.id, true), { expectedVersion: connection.version }, (next) =>
                                                t('crm.settings.accounting.checked', {
                                                    outcome: t(`crm.settings.accounting.outcome.${next.capability?.outcome ?? 'BLOCKED'}` as Parameters<typeof t>[0]),
                                                }),
                                            )
                                        }
                                        id="crm-accounting-run-check"
                                    >
                                        {t('crm.settings.accounting.runCheck')}
                                    </Button>
                                )}
                            </div>
                            {connection.capability ? (
                                <>
                                    <p className="text-sm text-content-default" id="crm-accounting-check-summary">
                                        {t('crm.settings.accounting.checkedOutcome', {
                                            outcome: t(`crm.settings.accounting.outcome.${connection.capability.outcome}` as Parameters<typeof t>[0]),
                                            when: formatDateTime(connection.capability.checkedAt),
                                        })}
                                    </p>
                                    <ul className="space-y-tight" id="crm-accounting-check-results">
                                        {resultsInCheckOrder(connection.capability.results).map((result) => (
                                            <ShadedRow as="li" key={result.checkId} className="flex flex-wrap items-center gap-compact text-sm">
                                                <span className="min-w-0 flex-1 font-medium text-content-default">
                                                    {t(`crm.settings.accounting.checkName.${result.checkId}` as Parameters<typeof t>[0])}
                                                </span>
                                                <StatusBadge variant={CHECK_OUTCOME_VARIANT[result.outcome]} size="sm">
                                                    {t(`crm.settings.accounting.outcome.${result.outcome}` as Parameters<typeof t>[0])}
                                                </StatusBadge>
                                                {result.code && (
                                                    <span className="basis-full text-content-muted">
                                                        {t(`crm.settings.accounting.checkCode.${result.code}` as Parameters<typeof t>[0])}
                                                    </span>
                                                )}
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                </>
                            ) : (
                                <p className="text-sm text-content-muted">{t('crm.settings.accounting.neverChecked')}</p>
                            )}
                        </section>

                        {connection.openQuestions.length > 0 && (
                            <section className="space-y-default" aria-labelledby="crm-accounting-questions-heading">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-accounting-questions-heading">
                                        {t('crm.settings.accounting.questionsHeading')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.settings.accounting.questionsBody')}</p>
                                </div>
                                <ul className="list-disc space-y-tight pl-5 text-sm text-content-default" id="crm-accounting-questions">
                                    {connection.openQuestions.map((question) => (
                                        <li key={question}>{t(`crm.settings.accounting.question.${question}` as Parameters<typeof t>[0])}</li>
                                    ))}
                                </ul>
                            </section>
                        )}

                        <section className="space-y-default" aria-labelledby="crm-accounting-writes-heading">
                            <Heading level={3} id="crm-accounting-writes-heading">
                                {t('crm.settings.accounting.writesHeading')}
                            </Heading>
                            <div className="flex items-start gap-compact">
                                <Switch
                                    id="crm-accounting-writes"
                                    checked={connection.writesEnabled}
                                    disabled={busy !== null || !connection.can.edit || (!connection.writesEnabled && !connection.can.enableWrites.allowed)}
                                    onCheckedChange={(on) =>
                                        void send(
                                            'writes',
                                            'PATCH',
                                            connectionPath(connection.id),
                                            connectionChangeBody(connection, { writesEnabled: on }),
                                            (next) => (next.writesEnabled ? t('crm.settings.accounting.writesTurnedOn') : t('crm.settings.accounting.writesTurnedOff')),
                                        )
                                    }
                                    aria-describedby="crm-accounting-writes-help"
                                />
                                <div className="space-y-tight">
                                    <Label htmlFor="crm-accounting-writes">{t('crm.settings.accounting.writesSwitch')}</Label>
                                    <p className="text-sm text-content-muted" id="crm-accounting-writes-help">
                                        {!connection.writesEnabled && connection.can.enableWrites.reason
                                            ? t(`crm.settings.accounting.writesRefusal.${connection.can.enableWrites.reason}` as Parameters<typeof t>[0])
                                            : t('crm.settings.accounting.writesHelp')}
                                    </p>
                                </div>
                            </div>
                        </section>

                        {connection.can.edit && (
                            <div className="flex flex-wrap items-center gap-compact border-t border-border-subtle pt-3">
                                {connectionInUse(connection) && (
                                    <Button variant="secondary" size="sm" icon={<Pencil />} disabled={busy !== null} onClick={() => setRenaming(true)} id="crm-accounting-rename">
                                        {t('crm.settings.accounting.rename')}
                                    </Button>
                                )}
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={connectionInUse(connection) ? <Pause /> : <Play />}
                                    loading={busy === 'state'}
                                    disabled={busy !== null}
                                    onClick={() =>
                                        void send(
                                            'state',
                                            'PATCH',
                                            connectionPath(connection.id),
                                            connectionChangeBody(connection, { disabled: connectionInUse(connection) }),
                                            (next) => (connectionInUse(next) ? t('crm.settings.accounting.usedAgain') : t('crm.settings.accounting.stoppedNotice')),
                                        )
                                    }
                                    id="crm-accounting-toggle-use"
                                >
                                    {connectionInUse(connection) ? t('crm.settings.accounting.stopUsing') : t('crm.settings.accounting.useAgain')}
                                </Button>
                            </div>
                        )}
                    </div>
                )}
            </Sheet.Body>
            {connection && renaming && (
                <SettingsNameModal
                    open
                    title={t('crm.settings.accounting.renameTitle')}
                    description={t('crm.settings.accounting.renameBody')}
                    label={t('crm.settings.accounting.labelField')}
                    initialName={connection.connectionLabel}
                    maxLength={CONNECTION_LABEL_MAX}
                    onClose={() => setRenaming(false)}
                    onSubmit={async (name) => {
                        const result = await crmSend<ConnectionDetailWire>(
                            apiUrl(connectionPath(connection.id)),
                            'PATCH',
                            connectionChangeBody(connection, { connectionLabel: name }),
                            t('crm.settings.saveFailed'),
                        );
                        if (result.ok) {
                            setRenaming(false);
                            await mutate(result.body, { revalidate: false });
                            setNotice({ variant: 'success', text: t('crm.settings.accounting.renamed', { name: result.body.connectionLabel }) });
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
        </Sheet>
    );
}
