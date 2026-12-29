'use client';

/**
 * What was done with an order's goods, newest first (Inflect Business
 * P25.3d2), with what became of each parcel that was sent. A dispatch nobody
 * has answered for says so and offers the answer.
 */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { stockDayOf } from '@/lib/erp/stock';
import { awaitsOutcome, type SalesOrderDetail, type SalesOrderMovementRow } from './sales-orders-ui';

export function SalesOrderMovements({ detail, onRecordOutcome }: { detail: SalesOrderDetail; onRecordOutcome: (movement: SalesOrderMovementRow) => void }) {
    const t = useTranslations('modules');
    const { items, complete } = detail.movements;
    if (items.length === 0) return <p className="text-sm text-content-muted">{t('erp.salesOrders.movements.nothing')}</p>;
    return (
        <div className="space-y-compact">
            {!complete && <InlineNotice variant="warning">{t('erp.salesOrders.movements.incomplete')}</InlineNotice>}
            <ol className="space-y-compact" id="erp-sales-order-movements">
                {items.map((m) => {
                    const waiting = awaitsOutcome(m);
                    return (
                        <ShadedRow as="li" key={m.id} className="flex flex-wrap items-start justify-between gap-compact text-sm" data-testid={`erp-sales-order-movement-${m.movementNumber}`}>
                            <div className="min-w-0 space-y-tight">
                                <p className="font-medium text-content-default">{t(`erp.salesOrders.movements.kind.${m.kind}`)}</p>
                                <p className="break-words text-xs text-content-muted">
                                    {t('erp.salesOrders.movements.when', { number: m.movementNumber, day: formatDate(stockDayOf(new Date(m.occurredAt))) })}
                                    {m.documentRef && ` · ${m.documentRef}`}
                                </p>
                                {m.reversedByMovementId && <p className="text-xs text-content-muted">{t('erp.salesOrders.movements.reversed')}</p>}
                                {m.outcome && (
                                    <p className="text-content-default">
                                        {t(`erp.salesOrders.movements.outcome.${m.outcome.outcome}`, { day: formatDate(m.outcome.outcomeDay) })}
                                    </p>
                                )}
                                {waiting && <p className="text-xs text-content-warning">{t('erp.salesOrders.movements.waiting')}</p>}
                            </div>
                            {waiting && detail.can.recordOutcome && (
                                <Button variant="secondary" size="sm" onClick={() => onRecordOutcome(m)} id={`erp-sales-order-outcome-${m.movementNumber}`}>
                                    {t('erp.salesOrders.outcome.action')}
                                </Button>
                            )}
                        </ShadedRow>
                    );
                })}
            </ol>
        </div>
    );
}
