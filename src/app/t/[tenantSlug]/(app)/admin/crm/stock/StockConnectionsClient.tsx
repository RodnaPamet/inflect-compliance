'use client';

/**
 * CRM's stock system, the list (Inflect Business P10.2b): every stock
 * connection the workspace keeps, in use or stopped, with how many products
 * are linked on it, how many deliveries and returns were counted or refused,
 * and when they were last read. One connection is in use at a time. A
 * connection opens beside the list, where it is changed and its items are
 * linked; the list reads again after each change.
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
import { STOCK_CONNECTIONS_PATH } from '@/lib/crm/stock/screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { AddStockConnectionModal } from './AddStockConnectionModal';
import { StockConnectionSheet } from './StockConnectionSheet';
import { stockConnectionInUse, type StockConnectionListWire, type StockConnectionWire, type StockProviderValue } from './stock-settings-ui';

export function StockConnectionsClient({ initial, offered }: { initial: StockConnectionWire[]; offered: StockProviderValue[] }) {
    const t = useTranslations('modules');
    const { data, error, mutate } = useTenantSWR<StockConnectionListWire>(STOCK_CONNECTIONS_PATH, {
        fallbackData: { connections: initial, offeredProviders: offered },
    });
    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const connections = data?.connections ?? [];

    return (
        <div className="space-y-section">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.stock.readOnlyNote')}</p>
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        setNotice(null);
                        setAdding(true);
                    }}
                    id="crm-stock-add"
                >
                    {t('crm.settings.stock.add')}
                </Button>
            </div>
            {error && !data ? (
                <InlineNotice variant="error" id="crm-stock-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant="success" id="crm-stock-notice">
                    {notice}
                </InlineNotice>
            ) : null}
            {connections.length === 0 ? (
                <EmptyState title={t('crm.settings.stock.emptyTitle')} description={t('crm.settings.stock.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-stock-connections">
                    {connections.map((connection) => (
                        <ShadedRow as="li" key={connection.id} padding="none">
                            <button
                                type="button"
                                className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                onClick={() => {
                                    setNotice(null);
                                    setOpenId(connection.id);
                                }}
                                id={`crm-stock-open-${connection.id}`}
                            >
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <span className="block font-semibold text-content-default">{connection.connectionLabel}</span>
                                    <span className="block text-content-muted">
                                        {t(`crm.settings.stock.providerName.${connection.provider}` as Parameters<typeof t>[0])}
                                        {' · '}
                                        {t('crm.settings.stock.counts', {
                                            links: connection.linkCount,
                                            applied: connection.movementCounts.applied,
                                            rejected: connection.movementCounts.rejected,
                                        })}
                                    </span>
                                    <span className="block text-content-muted">
                                        {connection.movementsReadAt
                                            ? t('crm.settings.stock.lastRead', {
                                                  when: formatDateTime(connection.movementsReadAt),
                                                  outcome: t(
                                                      `crm.orders.fulfilment.refresh.outcome.${connection.movementsReadOutcome ?? 'PROVIDER_FAILED'}` as Parameters<typeof t>[0],
                                                  ),
                                              })
                                            : t('crm.settings.stock.neverRead')}
                                    </span>
                                </span>
                                <StatusBadge variant={stockConnectionInUse(connection) ? 'info' : 'neutral'} size="sm">
                                    {stockConnectionInUse(connection) ? t('crm.settings.stock.inUse') : t('crm.settings.stock.stopped')}
                                </StatusBadge>
                                <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                            </button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {adding && (
                <AddStockConnectionModal
                    offered={data?.offeredProviders ?? offered}
                    onClose={() => setAdding(false)}
                    onAdded={(added) => {
                        setAdding(false);
                        setNotice(t('crm.settings.stock.added', { name: added.connectionLabel }));
                        void mutate();
                        setOpenId(added.id);
                    }}
                />
            )}
            {openId && <StockConnectionSheet connectionId={openId} onClose={() => setOpenId(null)} onChanged={() => void mutate()} />}
        </div>
    );
}
