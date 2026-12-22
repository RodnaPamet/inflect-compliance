'use client';

/**
 * What became of a parcel (Inflect Business P25.3d2): handed over, or come
 * back undelivered, and on which day. That day decides the month the delivery
 * belongs to. It is written once and never changed, and it moves no stock:
 * goods that came back are taken in with "Undelivered return".
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ERP_DELIVERY_OUTCOMES } from '@/lib/erp/sales-orders';
import { stockDayOf } from '@/lib/erp/stock';
import { ActDialog } from './ActDialog';
import { salesOrderPath, type SalesOrderDetail, type SalesOrderMovementRow } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

export function OutcomeModal({ order, movement, ...act }: OrderActProps & { order: Pick<SalesOrderDetail['order'], 'id' | 'orderLabel'>; movement: SalesOrderMovementRow }) {
    const t = useTranslations('modules');
    const { commandId, saving, error, setError, send } = useOrderAct(act, 'erp-sales-order-outcome');
    const [outcome, setOutcome] = useState<string>('');
    const [today] = useState(() => stockDayOf(new Date()));
    const [outcomeDay, setOutcomeDay] = useState(today);

    function submit() {
        if (!outcome) {
            setError(t('erp.salesOrders.outcome.needOutcome'));
            return;
        }
        void send(`${salesOrderPath(order.id)}/outcomes`, { movementId: movement.id, outcome, outcomeDay, commandId });
    }

    return (
        <ActDialog
            id="erp-sales-order-outcome-dialog"
            title={t('erp.salesOrders.outcome.title', { number: movement.movementNumber })}
            description={t('erp.salesOrders.outcome.description')}
            confirmLabel={t('erp.salesOrders.outcome.submit')}
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <RadioGroup value={outcome} onValueChange={setOutcome} aria-label={t('erp.salesOrders.outcome.what')}>
                {ERP_DELIVERY_OUTCOMES.map((o) => (
                    <label key={o} className="flex items-start gap-compact text-sm" htmlFor={`erp-sales-order-outcome-${o}`}>
                        <RadioGroupItem value={o} id={`erp-sales-order-outcome-${o}`} size="sm" />
                        <span>
                            <span className="block font-medium text-content-default">{t(`erp.salesOrders.outcomeKind.${o}`)}</span>
                            <span className="block text-xs text-content-muted">{t(`erp.salesOrders.outcome.desc.${o}`)}</span>
                        </span>
                    </label>
                ))}
            </RadioGroup>
            <FormField label={t('erp.salesOrders.outcome.day')} description={t('erp.salesOrders.outcome.dayDesc')} required>
                <DatePicker id="erp-sales-order-outcome-day" className="w-full" align="start" value={parseYMD(outcomeDay)} onChange={(next) => setOutcomeDay(toYMD(next) ?? today)} />
            </FormField>
            <InlineNotice variant="warning">{t('erp.salesOrders.outcome.once')}</InlineNotice>
        </ActDialog>
    );
}
