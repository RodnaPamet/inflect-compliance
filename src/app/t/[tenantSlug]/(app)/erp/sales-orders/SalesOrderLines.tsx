'use client';

/**
 * An order's lines (Inflect Business P25.3d2): what was agreed, and where the
 * goods are now. Every quantity under a line is in the item's own unit, so
 * they add up to one another even when the order was written in boxes.
 */
import { useLocale, useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { cn } from '@inflect/ui/lib/cn';
import { basisPointsToPercent, decimalText, isPositive, salesMoneyText, type SalesOrderDetail, type SalesOrderScreenLine } from './sales-orders-ui';

const FIGURES = [
    ['ordered', 'baseQuantity'],
    ['reserved', 'reservedQuantity'],
    ['dispatched', 'dispatchedQuantity'],
    ['delivered', 'deliveredQuantity'],
    ['returned', 'returnedQuantity'],
    ['undelivered', 'undeliveredQuantity'],
    ['toSend', 'outstandingQuantity'],
    ['notSent', 'notSentQuantity'],
] as const satisfies ReadonlyArray<readonly [string, keyof SalesOrderScreenLine]>;

export function SalesOrderLines({ detail }: { detail: SalesOrderDetail }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { order, desk } = detail;
    const items = new Map(desk.items.map((i) => [i.id, i]));
    const moving = order.status !== 'DRAFT' && order.status !== 'CANCELLED';
    // A closed order sends nothing more: what was left of it is shown in place of what is still to send.
    const figures = FIGURES.filter(([key]) => key !== (order.status === 'CLOSED' ? 'toSend' : 'notSent'));
    return (
        <ol className="space-y-compact" id="erp-sales-order-lines-read">
            {order.lines.map((l) => {
                const item = items.get(l.itemId);
                const agreed = { quantity: decimalText(l.quantityText, locale), unit: l.unitCode, rate: decimalText(basisPointsToPercent(l.vatRateBp), locale) };
                return (
                    <ShadedRow as="li" key={l.id} className="space-y-compact text-sm" data-testid={`erp-sales-order-line-${l.lineNo}`}>
                        <div className="flex flex-wrap items-baseline justify-between gap-compact">
                            <span className="min-w-0 break-words text-content-default">
                                <span className="font-medium">{t('erp.salesOrders.lineText', { line: l.lineNo, item: l.itemSku })}</span>
                                {item && <span className="block">{item.itemLabel}</span>}
                                <span className="block text-xs text-content-muted">
                                    {l.unitPrice === null
                                        ? t('erp.salesOrders.lines.agreedNoPrice', agreed)
                                        : t('erp.salesOrders.lines.agreed', { ...agreed, price: decimalText(l.unitPrice, locale), currency: order.currency })}
                                </span>
                            </span>
                            {l.netMinor !== null && (
                                <span className="whitespace-nowrap tabular-nums text-content-default">{salesMoneyText(l.netMinor, order.currency, locale)}</span>
                            )}
                        </div>
                        {moving && (
                            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 md:grid-cols-4">
                                {figures.map(([key, field]) => (
                                    <div key={key} className="flex items-baseline justify-between gap-compact">
                                        <dt className="text-xs text-content-muted">{t(`erp.salesOrders.lines.${key}`)}</dt>
                                        <dd
                                            className={cn('tabular-nums', isPositive(l[field]) ? 'text-content-default' : 'text-content-subtle')}
                                            data-testid={`erp-sales-order-line-${l.lineNo}-${key}`}
                                        >
                                            {decimalText(l[field], locale)}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                        {moving && (
                            <div className="flex flex-wrap items-center gap-compact">
                                <span className="text-xs text-content-muted">{t('erp.salesOrders.lines.inUnit', { unit: item?.baseUnitCode ?? l.unitCode })}</span>
                                {isPositive(l.unreservedQuantity) && (
                                    <StatusBadge variant="warning" size="sm" data-testid={`erp-sales-order-line-${l.lineNo}-short`}>
                                        {t('erp.salesOrders.lines.notReserved', { quantity: decimalText(l.unreservedQuantity, locale) })}
                                    </StatusBadge>
                                )}
                            </div>
                        )}
                    </ShadedRow>
                );
            })}
        </ol>
    );
}
