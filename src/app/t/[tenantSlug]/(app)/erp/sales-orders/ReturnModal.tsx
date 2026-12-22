'use client';

/**
 * Take goods back into the warehouse (Inflect Business P25.3d2). Two acts,
 * never one with a switch in it: a customer return brings back what was
 * delivered, and an undelivered return brings back a parcel that never
 * reached anybody. Each says which it is, offers only what may come back that
 * way, and puts the goods in the bin chosen; a quarantine bin keeps them from
 * being sold on until somebody has looked.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { stockDayOf } from '@/lib/erp/stock';
import { ActDialog } from './ActDialog';
import { PlaceFields, type PlaceChoice } from './PlaceFields';
import { amountWithin, occurredAtOf, returnPlaces, salesOrderPath, type ReturnPlace, type SalesOrderDetail } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

const ROUTES = { CUSTOMER: 'returns', UNDELIVERED: 'undelivered-returns' } as const;

export function ReturnModal({ detail, kind, ...act }: OrderActProps & { detail: SalesOrderDetail; kind: keyof typeof ROUTES }) {
    const t = useTranslations('modules');
    const { commandId, saving, error, setError, send } = useOrderAct(act, `erp-sales-order-${ROUTES[kind]}`);
    const [choices, setChoices] = useState<Record<string, PlaceChoice>>({});
    const [binId, setBinId] = useState<string | null>(null);
    const [documentRef, setDocumentRef] = useState('');
    const [today] = useState(() => stockDayOf(new Date()));
    const [day, setDay] = useState(today);

    const warehouse = useTenantSWR<{ bins: Array<{ id: string; binCode: string; binUse: string; active: boolean }> }>(`/erp/inventory/warehouses/${detail.order.warehouseId}`);
    const bins: ComboboxOption[] = (warehouse.data?.bins ?? []).filter((b) => b.active).map((b) => ({
        value: b.id, label: b.binUse === 'QUARANTINE' ? t('erp.salesOrders.return.quarantineBin', { code: b.binCode }) : b.binCode,
    }));
    const lines = new Map(detail.order.lines.map((l) => [l.id, l]));
    const items = new Map(detail.desk.items.map((i) => [i.id, i]));
    const places = returnPlaces(detail, kind);
    // Nothing is ticked for the person: what came back is what they hold in their hands.
    const choiceOf = (place: ReturnPlace): PlaceChoice => choices[place.key] ?? { chosen: false, quantity: '' };

    function submit() {
        if (!binId) {
            setError(t('erp.salesOrders.return.needBin'));
            return;
        }
        const back: Array<Record<string, unknown>> = [];
        for (const place of places) {
            const choice = choiceOf(place);
            if (!choice.chosen) continue;
            if (place.serialCode !== null) {
                back.push({ lineId: place.lineId, binId, serialCodes: [place.serialCode] });
                continue;
            }
            const amount = amountWithin(choice.quantity, place.most);
            if (!amount.ok) {
                setError(t(`erp.salesOrders.need.${amount.why}`, { line: lines.get(place.lineId)?.lineNo ?? 0 }));
                return;
            }
            back.push({ lineId: place.lineId, binId, quantity: amount.quantity, ...(place.lotCode ? { lotCode: place.lotCode } : {}) });
        }
        if (back.length === 0) {
            setError(t('erp.salesOrders.need.NOTHING'));
            return;
        }
        const occurredAt = occurredAtOf(day, new Date());
        void send(`${salesOrderPath(detail.order.id)}/${ROUTES[kind]}`, {
            lines: back, commandId, documentRef: documentRef.trim() || null, ...(occurredAt ? { occurredAt } : {}),
        });
    }

    return (
        <ActDialog
            id={`erp-sales-order-${ROUTES[kind]}-dialog`}
            title={t(`erp.salesOrders.return.${kind}.title`, { order: detail.order.orderLabel })}
            description={t(`erp.salesOrders.return.${kind}.description`)}
            confirmLabel={t(`erp.salesOrders.return.${kind}.submit`)}
            size="lg"
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <InlineNotice variant="info">{t(`erp.salesOrders.return.${kind}.notThis`)}</InlineNotice>
            <ol className="space-y-compact">
                {places.map((place) => {
                    const line = lines.get(place.lineId);
                    const item = line ? items.get(line.itemId) : undefined;
                    return (
                        <PlaceFields
                            key={place.key}
                            id={`erp-sales-order-back-${place.key}`}
                            itemText={t('erp.salesOrders.lineText', { line: line?.lineNo ?? 0, item: `${line?.itemSku ?? ''} ${item?.itemLabel ?? ''}` })}
                            lotCode={place.lotCode}
                            serialCode={place.serialCode}
                            most={place.most}
                            unitCode={item?.baseUnitCode ?? ''}
                            choice={choiceOf(place)}
                            onChange={(next) => setChoices((now) => ({ ...now, [place.key]: next }))}
                        />
                    );
                })}
            </ol>
            <FormField
                label={t('erp.salesOrders.return.bin')}
                description={t('erp.salesOrders.return.binDesc')}
                error={warehouse.error && !warehouse.data ? t('erp.salesOrders.loadFailed') : undefined}
                required
            >
                <Combobox
                    id="erp-sales-order-return-bin"
                    options={warehouse.data ? bins : undefined}
                    selected={bins.find((o) => o.value === binId) ?? null}
                    setSelected={(o) => setBinId(o?.value ?? null)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <FormField label={t('erp.salesOrders.return.documentRef')}>
                    <Input id="erp-sales-order-return-document" autoComplete="off" maxLength={100} value={documentRef} onChange={(e) => setDocumentRef(e.target.value)} />
                </FormField>
                <FormField label={t('erp.salesOrders.return.day')}>
                    <DatePicker id="erp-sales-order-return-day" className="w-full" align="start" value={parseYMD(day)} onChange={(next) => setDay(toYMD(next) ?? today)} />
                </FormField>
            </div>
        </ActDialog>
    );
}
