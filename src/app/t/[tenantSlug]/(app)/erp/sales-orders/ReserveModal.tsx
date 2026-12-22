'use client';

/**
 * Hold free stock for an order (Inflect Business P25.3d2): per line, how much
 * and, for tracked goods, which lot or which serial numbers. Left open, the
 * server takes the soonest expiry first. It holds what is free and answers
 * with the order, so the lines say what is still not held; nothing leaves the
 * warehouse here.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { ActDialog } from './ActDialog';
import { amountWithin, decimalText, isPositive, salesOrderPath, typedCodes, type SalesOrderDetail } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

interface Ask {
    quantity: string;
    lotCode: string;
    serials: string;
}

export function ReserveModal({ detail, ...act }: OrderActProps & { detail: SalesOrderDetail }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { commandId, saving, error, setError, send } = useOrderAct(act, 'erp-sales-order-reserve');
    const [asks, setAsks] = useState<Record<string, Partial<Ask>>>({});
    const items = new Map(detail.desk.items.map((i) => [i.id, i]));
    const lines = detail.order.lines.filter((l) => isPositive(l.unreservedQuantity));
    const askOf = (line: (typeof lines)[number]): Ask => ({
        quantity: asks[line.id]?.quantity ?? decimalText(line.unreservedQuantity, locale), lotCode: asks[line.id]?.lotCode ?? '', serials: asks[line.id]?.serials ?? '',
    });
    const change = (lineId: string, patch: Partial<Ask>) => setAsks((now) => ({ ...now, [lineId]: { ...now[lineId], ...patch } }));

    function submit() {
        const wanted: Array<Record<string, unknown>> = [];
        for (const line of lines) {
            const ask = askOf(line);
            const serialCodes = typedCodes(ask.serials);
            if (serialCodes.length > 0) {
                wanted.push({ lineId: line.id, serialCodes });
                continue;
            }
            if (ask.quantity.trim() === '') continue;
            const amount = amountWithin(ask.quantity, line.unreservedQuantity);
            if (!amount.ok) {
                setError(t(`erp.salesOrders.need.${amount.why}`, { line: line.lineNo }));
                return;
            }
            const lotCode = ask.lotCode.trim();
            wanted.push({ lineId: line.id, quantity: amount.quantity, ...(lotCode ? { lotCode } : {}) });
        }
        if (wanted.length === 0) {
            setError(t('erp.salesOrders.need.NOTHING'));
            return;
        }
        void send(`${salesOrderPath(detail.order.id)}/reservations`, { lines: wanted, commandId });
    }

    return (
        <ActDialog
            id="erp-sales-order-reserve-dialog"
            title={t('erp.salesOrders.reserve.title', { order: detail.order.orderLabel })}
            description={t('erp.salesOrders.reserve.description')}
            confirmLabel={t('erp.salesOrders.reserve.submit')}
            size="lg"
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <ol className="space-y-compact">
                {lines.map((line) => {
                    const item = items.get(line.itemId);
                    const unit = item?.baseUnitCode ?? '';
                    const ask = askOf(line);
                    return (
                        <ShadedRow as="li" key={line.id} className="space-y-compact text-sm">
                            <p className="break-words font-medium text-content-default">
                                {t('erp.salesOrders.lineText', { line: line.lineNo, item: `${line.itemSku} ${item?.itemLabel ?? ''}` })}
                            </p>
                            <FormField
                                label={t('erp.salesOrders.place.quantity', { unit })}
                                description={t('erp.salesOrders.reserve.unreserved', { quantity: decimalText(line.unreservedQuantity, locale), unit })}
                            >
                                <Input
                                    id={`erp-sales-order-reserve-quantity-${line.lineNo}`}
                                    inputMode="decimal"
                                    autoComplete="off"
                                    maxLength={24}
                                    value={ask.quantity}
                                    onChange={(e) => change(line.id, { quantity: e.target.value })}
                                />
                            </FormField>
                            {item?.tracking === 'LOT' && (
                                <FormField label={t('erp.salesOrders.reserve.lot')} description={t('erp.salesOrders.reserve.lotDesc')}>
                                    <Input
                                        id={`erp-sales-order-reserve-lot-${line.lineNo}`}
                                        autoComplete="off"
                                        maxLength={64}
                                        value={ask.lotCode}
                                        onChange={(e) => change(line.id, { lotCode: e.target.value })}
                                    />
                                </FormField>
                            )}
                            {item?.tracking === 'SERIAL' && (
                                <FormField label={t('erp.salesOrders.reserve.serials')} description={t('erp.salesOrders.reserve.serialsDesc')}>
                                    <Textarea
                                        id={`erp-sales-order-reserve-serials-${line.lineNo}`}
                                        rows={3}
                                        value={ask.serials}
                                        onChange={(e) => change(line.id, { serials: e.target.value })}
                                    />
                                </FormField>
                            )}
                        </ShadedRow>
                    );
                })}
            </ol>
        </ActDialog>
    );
}
