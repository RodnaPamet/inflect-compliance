'use client';

/**
 * Act on stock already held for an order (Inflect Business P25.3d2): send it
 * out, whole or in part, or let it go. Every held place is one row, the
 * soonest expiry first, so lots and serial numbers are chosen by ticking
 * them. Sending moves goods out of the warehouse; letting go moves nothing
 * and makes them free for another order.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { stockDayOf } from '@/lib/erp/stock';
import { ActDialog } from './ActDialog';
import { PlaceFields, type PlaceChoice } from './PlaceFields';
import { amountWithin, decimalText, occurredAtOf, salesOrderPath, type SalesOrderDetail } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

export function HeldStockModal({ detail, mode, ...act }: OrderActProps & { detail: SalesOrderDetail; mode: 'dispatch' | 'release' }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { commandId, saving, error, setError, send } = useOrderAct(act, `erp-sales-order-${mode}`);
    const [choices, setChoices] = useState<Record<string, PlaceChoice>>({});
    const [documentRef, setDocumentRef] = useState('');
    const [today] = useState(() => stockDayOf(new Date()));
    const [day, setDay] = useState(today);
    const lines = new Map(detail.order.lines.map((l) => [l.id, l]));
    const items = new Map(detail.desk.items.map((i) => [i.id, i]));
    const held = detail.desk.held;
    const choiceOf = (place: (typeof held)[number]): PlaceChoice => choices[place.reservationId] ?? { chosen: true, quantity: decimalText(place.openQuantity, locale) };

    function submit() {
        const reservations: Array<{ reservationId: string; quantity?: string }> = [];
        for (const place of held) {
            const choice = choiceOf(place);
            if (!choice.chosen) continue;
            if (place.serialCode !== null) {
                reservations.push({ reservationId: place.reservationId });
                continue;
            }
            const amount = amountWithin(choice.quantity, place.openQuantity);
            if (!amount.ok) {
                setError(t(`erp.salesOrders.need.${amount.why}`, { line: lines.get(place.lineId ?? '')?.lineNo ?? 0 }));
                return;
            }
            reservations.push({ reservationId: place.reservationId, quantity: amount.quantity });
        }
        if (reservations.length === 0) {
            setError(t('erp.salesOrders.need.NOTHING'));
            return;
        }
        const occurredAt = occurredAtOf(day, new Date());
        const path = salesOrderPath(detail.order.id);
        if (mode === 'release') void send(`${path}/releases`, { reservations, commandId });
        else void send(`${path}/dispatches`, { reservations, commandId, documentRef: documentRef.trim() || null, ...(occurredAt ? { occurredAt } : {}) });
    }

    return (
        <ActDialog
            id={`erp-sales-order-${mode}-dialog`}
            title={t(`erp.salesOrders.${mode}.title`, { order: detail.order.orderLabel })}
            description={t(`erp.salesOrders.${mode}.description`)}
            confirmLabel={t(`erp.salesOrders.${mode}.submit`)}
            size="lg"
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <ol className="space-y-compact">
                {held.map((place) => {
                    const line = lines.get(place.lineId ?? '');
                    const item = line ? items.get(line.itemId) : undefined;
                    return (
                        <PlaceFields
                            key={place.reservationId}
                            id={`erp-sales-order-held-${place.reservationId}`}
                            itemText={t('erp.salesOrders.lineText', { line: line?.lineNo ?? 0, item: `${line?.itemSku ?? ''} ${item?.itemLabel ?? ''}` })}
                            binCode={place.binCode}
                            lotCode={place.lotCode}
                            serialCode={place.serialCode}
                            expiryDay={place.expiryDay}
                            most={place.openQuantity}
                            unitCode={item?.baseUnitCode ?? ''}
                            choice={choiceOf(place)}
                            onChange={(next) => setChoices((now) => ({ ...now, [place.reservationId]: next }))}
                        />
                    );
                })}
            </ol>
            {mode === 'dispatch' && (
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <FormField label={t('erp.salesOrders.dispatch.documentRef')} description={t('erp.salesOrders.dispatch.documentRefDesc')}>
                        <Input id="erp-sales-order-dispatch-document" autoComplete="off" maxLength={100} value={documentRef} onChange={(e) => setDocumentRef(e.target.value)} />
                    </FormField>
                    <FormField label={t('erp.salesOrders.dispatch.day')}>
                        <DatePicker id="erp-sales-order-dispatch-day" className="w-full" align="start" value={parseYMD(day)} onChange={(next) => setDay(toYMD(next) ?? today)} />
                    </FormField>
                </div>
            )}
        </ActDialog>
    );
}
