'use client';

/**
 * CRM's accounting books, the list (Inflect Business P07.2b): every
 * connection the workspace keeps, in use or stopped, with its provider,
 * whether issuing is allowed, its last capability check and how many
 * customers and items are linked on it. A connection opens beside the list,
 * where it is checked and changed; the list reads again after each change.
 *
 * The list is the connections route (`GET /admin/crm/accounting-connections`),
 * disabled ones included; the first answer is the server's.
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
import { AddConnectionModal } from './AddConnectionModal';
import { ConnectionSheet } from './ConnectionSheet';
import { CHECK_OUTCOME_VARIANT, CONNECTIONS_LIST_PATH, connectionInUse, type ConnectionWire } from './accounting-settings-ui';

type Notice = { variant: 'success' | 'warning'; text: string };

export function AccountingConnectionsClient({ initial }: { initial: ConnectionWire[] }) {
    const t = useTranslations('modules');
    const { data, error, mutate } = useTenantSWR<{ connections: ConnectionWire[] }>(CONNECTIONS_LIST_PATH, {
        fallbackData: { connections: initial },
    });
    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const connections = data?.connections ?? [];

    return (
        <div className="space-y-section">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.accounting.credentialNote')}</p>
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        setNotice(null);
                        setAdding(true);
                    }}
                    id="crm-accounting-add"
                >
                    {t('crm.settings.accounting.add')}
                </Button>
            </div>
            {error && !data ? (
                <InlineNotice variant="error" id="crm-accounting-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant={notice.variant} id="crm-accounting-notice">
                    {notice.text}
                </InlineNotice>
            ) : null}
            {connections.length === 0 ? (
                <EmptyState title={t('crm.settings.accounting.emptyTitle')} description={t('crm.settings.accounting.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-accounting-connections">
                    {connections.map((connection) => (
                        <ShadedRow as="li" key={connection.id} padding="none">
                            <button
                                type="button"
                                className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                onClick={() => {
                                    setNotice(null);
                                    setOpenId(connection.id);
                                }}
                                id={`crm-accounting-open-${connection.id}`}
                            >
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <span className="block font-semibold text-content-default">{connection.connectionLabel}</span>
                                    <span className="block text-content-muted">
                                        {t(`crm.settings.accounting.providerName.${connection.provider}` as Parameters<typeof t>[0])}
                                        {' · '}
                                        {t('crm.settings.accounting.linkCounts', {
                                            customers: connection.linkCounts.customers,
                                            items: connection.linkCounts.items,
                                        })}
                                    </span>
                                </span>
                                <span className="flex flex-wrap items-center gap-tight">
                                    <StatusBadge variant={connectionInUse(connection) ? 'info' : 'neutral'} size="sm">
                                        {connectionInUse(connection) ? t('crm.settings.accounting.inUse') : t('crm.settings.accounting.stopped')}
                                    </StatusBadge>
                                    <StatusBadge variant={connection.writesEnabled ? 'success' : 'neutral'} size="sm">
                                        {connection.writesEnabled ? t('crm.settings.accounting.writesOn') : t('crm.settings.accounting.writesOff')}
                                    </StatusBadge>
                                    {connection.capability ? (
                                        <StatusBadge variant={CHECK_OUTCOME_VARIANT[connection.capability.outcome]} size="sm">
                                            {t('crm.settings.accounting.checkedOutcome', {
                                                outcome: t(`crm.settings.accounting.outcome.${connection.capability.outcome}` as Parameters<typeof t>[0]),
                                                when: formatDateTime(connection.capability.checkedAt),
                                            })}
                                        </StatusBadge>
                                    ) : (
                                        <StatusBadge variant="neutral" size="sm">
                                            {t('crm.settings.accounting.notChecked')}
                                        </StatusBadge>
                                    )}
                                </span>
                                <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                            </button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {adding && (
                <AddConnectionModal
                    onClose={() => setAdding(false)}
                    onAdded={(added) => {
                        setAdding(false);
                        setNotice({ variant: 'success', text: t('crm.settings.accounting.added', { name: added.connectionLabel }) });
                        void mutate();
                        setOpenId(added.id);
                    }}
                />
            )}
            {openId && (
                <ConnectionSheet
                    connectionId={openId}
                    onClose={() => setOpenId(null)}
                    onChanged={() => void mutate()}
                />
            )}
        </div>
    );
}
