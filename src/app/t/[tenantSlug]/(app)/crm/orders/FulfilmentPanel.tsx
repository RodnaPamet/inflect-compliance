'use client';

/**
 * An order's deliveries and returns (Inflect Business P10.2b), as the stock
 * system reported them: per line what was ordered, delivered, returned and
 * the net, and every movement CRM read for the order, counted or refused
 * with its reason. CRM writes nothing to the stock system: delivering,
 * returning and reserving happen there.
 *
 * Two reads are offered as the order's read says (`can`). "Check stock" asks
 * the stock system now what is available for each line, with the time of its
 * figure: only a fresh figure says whether there is enough, a stale one is
 * shown with its time and promises nothing, and no answer is never shown as
 * zero. "Read deliveries now" reads the stock system's new deliveries and
 * returns for the whole workspace, then the order is read again.
 */
import { useState } from 'react';
import { PackageSearch, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { CrmOrderAvailability } from '@/app-layer/usecases/crm/stock-availability';
import type { CrmStockRefreshResult } from '@/app-layer/usecases/crm/stock-mirror';
import { crmSend } from '@/lib/crm/send';
import {
    STOCK_LINE_STATE_VARIANT,
    STOCK_MOVEMENT_STATE_VARIANT,
    STOCK_REFRESH_PATH,
    orderAvailabilityPath,
    type Wire,
} from '@/lib/crm/stock/screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { availabilityDetail, availabilityStateKey, movementKindKey, refreshOutcomeKey, type OrderDetailWire } from './order-ui';

type AvailabilityWire = Wire<CrmOrderAvailability>;
type RefreshWire = Wire<CrmStockRefreshResult>;
type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

/**
 * What the panel reads of an order: the seller's read (P10.2b) and
 * fulfilment's priceless read (P10.3b) both carry it. Fulfilment is offered
 * neither read, so its `can` says no to both.
 */
export interface FulfilmentPanelOrder {
    order: Pick<OrderDetailWire['order'], 'id'>;
    lines: ReadonlyArray<{ position: number; lineLabel: string }>;
    fulfilment: OrderDetailWire['fulfilment'];
    can: Pick<OrderDetailWire['can'], 'checkStock' | 'refreshStock'>;
}

export function FulfilmentPanel({ detail, onRead }: { detail: FulfilmentPanelOrder; onRead: () => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const orderId = detail.order.id;
    const [checking, setChecking] = useState(false);
    const availability = useTenantSWR<AvailabilityWire>(checking ? orderAvailabilityPath(orderId) : null, {
        revalidateOnFocus: false,
    });
    const [refreshing, setRefreshing] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const { fulfilment } = detail;
    const labelOf = (position: number) => detail.lines.find((l) => l.position === position)?.lineLabel ?? `#${position}`;

    async function refresh() {
        setRefreshing(true);
        setNotice(null);
        const result = await crmSend<RefreshWire>(apiUrl(STOCK_REFRESH_PATH), 'POST', {}, t('crm.orders.fulfilment.refresh.failed'));
        setRefreshing(false);
        if (!result.ok) {
            setNotice({ variant: 'error', text: result.message });
            return;
        }
        const r = result.body;
        const outcome = t(refreshOutcomeKey(r.outcome));
        const counts = t('crm.orders.fulfilment.refresh.counts', { applied: r.applied, rejected: r.rejected, replayed: r.replayed });
        setNotice({
            variant: r.outcome === 'CAUGHT_UP' || r.outcome === 'MORE_TO_READ' ? 'success' : 'warning',
            text: `${outcome} ${counts}`,
        });
        onRead();
    }

    const anyMovement = fulfilment.movements.length > 0;
    return (
        <section aria-labelledby="crm-order-fulfilment-title" className="space-y-default" id="crm-order-fulfilment">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="space-y-tight">
                    <Heading level={3} id="crm-order-fulfilment-title">
                        {t('crm.orders.fulfilment.title')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('crm.orders.fulfilment.intro')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-compact">
                    {detail.can.checkStock && (
                        <Button
                            variant="secondary"
                            size="sm"
                            icon={<PackageSearch />}
                            loading={availability.isLoading}
                            disabled={availability.isLoading}
                            onClick={() => {
                                if (checking) void availability.mutate();
                                else setChecking(true);
                            }}
                            id="crm-order-check-stock"
                        >
                            {t('crm.orders.fulfilment.check.action')}
                        </Button>
                    )}
                    {detail.can.refreshStock && (
                        <Button
                            variant="secondary"
                            size="sm"
                            icon={<RefreshCw />}
                            loading={refreshing}
                            disabled={refreshing}
                            onClick={() => void refresh()}
                            id="crm-order-refresh-stock"
                        >
                            {t('crm.orders.fulfilment.refresh.action')}
                        </Button>
                    )}
                </div>
            </div>

            {notice && (
                <InlineNotice variant={notice.variant} id="crm-order-fulfilment-notice">
                    {notice.text}
                </InlineNotice>
            )}

            {checking && availability.error && !availability.data && (
                <InlineNotice variant="error" id="crm-order-availability-error">
                    {t('crm.orders.fulfilment.check.failed')}
                </InlineNotice>
            )}
            {checking && availability.data && (
                <div className="space-y-compact" id="crm-order-availability">
                    <p className="text-xs text-content-muted">
                        {availability.data.connection
                            ? t('crm.orders.fulfilment.check.readFrom', {
                                  name: availability.data.connection.connectionLabel,
                                  when: formatDateTime(availability.data.readAt),
                              })
                            : t('crm.orders.fulfilment.check.connectionMissingHint')}
                    </p>
                    <ul className="space-y-tight">
                        {availability.data.lines.map((line) => {
                            const detailText = availabilityDetail(line);
                            return (
                                <ShadedRow as="li" key={line.position} className="flex flex-wrap items-center gap-compact text-sm" id={`crm-order-availability-${line.position}`}>
                                    <span className="min-w-0 flex-1 font-medium text-content-default">{line.lineLabel}</span>
                                    <StatusBadge variant={STOCK_LINE_STATE_VARIANT[line.state]} size="sm">
                                        {t(availabilityStateKey(line))}
                                    </StatusBadge>
                                    {detailText && (
                                        <span className="basis-full text-xs text-content-muted">
                                            {t(detailText.key, {
                                                ...detailText.values,
                                                when: line.sourceTime ? formatDateTime(line.sourceTime) : '',
                                            })}
                                        </span>
                                    )}
                                </ShadedRow>
                            );
                        })}
                    </ul>
                </div>
            )}

            <ol className="space-y-compact" id="crm-order-fulfilment-lines">
                {fulfilment.lines.map((line) => (
                    <ShadedRow as="li" key={line.position} className="space-y-tight text-sm" id={`crm-order-fulfilment-line-${line.position}`}>
                        <p className="font-medium text-content-default">{labelOf(line.position)}</p>
                        <p className="text-xs tabular-nums text-content-muted">
                            {t('crm.orders.fulfilment.lineFigures', {
                                ordered: line.ordered,
                                delivered: line.delivered,
                                returned: line.returned,
                                net: line.net,
                                unit: line.unitLabel,
                            })}
                        </p>
                    </ShadedRow>
                ))}
            </ol>

            <div className="space-y-compact">
                <Heading level={3} id="crm-order-movements-title">
                    {t('crm.orders.fulfilment.movements.title')}
                </Heading>
                {!anyMovement ? (
                    <p className="text-sm text-content-muted" id="crm-order-movements-none">
                        {t('crm.orders.fulfilment.movements.noneHint')}
                    </p>
                ) : (
                    <ol className="space-y-compact" id="crm-order-movements">
                        {fulfilment.movements.map((m) => (
                            <ShadedRow as="li" key={m.id} className="space-y-tight text-sm" id={`crm-order-movement-${m.id}`}>
                                <div className="flex flex-wrap items-center gap-compact">
                                    <span className="min-w-0 flex-1 font-medium text-content-default">
                                        {t(movementKindKey(m.kind))}
                                        {m.deliveryReference ? ` · ${m.deliveryReference}` : ''}
                                    </span>
                                    <StatusBadge variant={STOCK_MOVEMENT_STATE_VARIANT[m.state]} size="sm">
                                        {t(`crm.orders.fulfilment.movements.state.${m.state}`)}
                                    </StatusBadge>
                                </div>
                                <p className="text-xs text-content-muted">
                                    {t('crm.orders.fulfilment.movements.when', {
                                        happened: formatDateTime(m.occurredAt),
                                        read: formatDateTime(m.readAt),
                                        source: m.sourceId,
                                    })}
                                </p>
                                {m.state === 'REJECTED' && m.reasonCode && (
                                    <p className="text-xs text-content-error">{t(`crm.orders.fulfilment.refusal.${m.reasonCode}`)}</p>
                                )}
                                {m.lines.length > 0 && (
                                    <ul className="space-y-tight text-xs tabular-nums text-content-default">
                                        {m.lines.map((ml) => (
                                            <li key={ml.position}>
                                                {t(ml.lotCode ? 'crm.orders.fulfilment.movements.lineWithLot' : 'crm.orders.fulfilment.movements.line', {
                                                    quantity: ml.quantity,
                                                    unit: ml.unitCode,
                                                    item: ml.externalItemId,
                                                    warehouse: ml.warehouseCode,
                                                    lot: ml.lotCode ?? '',
                                                })}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </ShadedRow>
                        ))}
                    </ol>
                )}
                {fulfilment.truncated && <p className="text-xs text-content-muted">{t('crm.orders.fulfilment.movements.truncated')}</p>}
            </div>
        </section>
    );
}
