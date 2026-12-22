'use client';

/**
 * One outlet's form (Inflect Business P25.3d2). Its reference is fixed once
 * it is added, and an e-shop's number once it has one: a month already
 * prepared under that number stays about that shop. The days of the
 * alternative regime may move. An edit sends only what changed, with the
 * version on screen.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ActDialog } from '../ActDialog';
import { outletChange, outletFormOf, outletMissing, type OutletForm, type OutletRow } from '../sales-orders-ui';
import { useOrderAct, type OrderActProps } from '../use-order-act';

export function OutletModal({ outlet, ...act }: OrderActProps & { /** Null adds one. */ outlet: OutletRow | null }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useOrderAct(act, 'erp-outlet');
    const [form, setForm] = useState<OutletForm>(() => outletFormOf(outlet));
    const change = (patch: Partial<OutletForm>) => setForm((now) => ({ ...now, ...patch }));

    function submit() {
        const missing = outletMissing(form);
        if (missing) {
            setError(t(`erp.salesOrders.outlets.need.${missing}`));
            return;
        }
        const body = outletChange(outlet, form);
        if (!body) act.onClose();
        else if (outlet) void send(`/erp/outlets/${outlet.id}`, body, 'PATCH');
        else void send('/erp/outlets', body);
    }

    return (
        <ActDialog
            id="erp-outlet-form"
            title={outlet ? t('erp.salesOrders.outlets.editTitle', { outlet: outlet.outletRef }) : t('erp.salesOrders.outlets.newTitle')}
            description={t('erp.salesOrders.outlets.formDescription')}
            confirmLabel={outlet ? t('erp.salesOrders.form.saveEdit') : t('erp.salesOrders.outlets.saveNew')}
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <FormField label={t('erp.salesOrders.outlets.label')} required>
                <Input id="erp-outlet-label" autoComplete="off" maxLength={120} value={form.outletLabel} onChange={(e) => change({ outletLabel: e.target.value })} />
            </FormField>
            <FormField label={t('erp.salesOrders.outlets.ref')} description={t(outlet ? 'erp.salesOrders.outlets.refFixed' : 'erp.salesOrders.outlets.refDesc')} required>
                <Input id="erp-outlet-ref" autoComplete="off" maxLength={60} disabled={outlet !== null} value={form.outletRef} onChange={(e) => change({ outletRef: e.target.value })} />
            </FormField>
            <FormField label={t('erp.salesOrders.outlets.shopId')} description={t(outlet?.shopId ? 'erp.salesOrders.outlets.shopIdFixed' : 'erp.salesOrders.outlets.shopIdDesc')}>
                <Input id="erp-outlet-shop" autoComplete="off" maxLength={40} disabled={Boolean(outlet?.shopId)} value={form.shopId} onChange={(e) => change({ shopId: e.target.value })} />
            </FormField>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <FormField label={t('erp.salesOrders.outlets.regimeFrom')} description={t('erp.salesOrders.outlets.regimeFromDesc')}>
                    <DatePicker id="erp-outlet-regime-from" className="w-full" align="start" clearable value={parseYMD(form.from)} onChange={(next) => change({ from: toYMD(next) ?? '' })} />
                </FormField>
                <FormField label={t('erp.salesOrders.outlets.regimeTo')} description={t('erp.salesOrders.outlets.regimeToDesc')}>
                    <DatePicker id="erp-outlet-regime-to" className="w-full" align="start" clearable value={parseYMD(form.to)} onChange={(next) => change({ to: toYMD(next) ?? '' })} />
                </FormField>
            </div>
            {outlet && (
                <FormField label={t('erp.salesOrders.outlets.use')}>
                    <RadioGroup value={form.status} onValueChange={(status) => change({ status: status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE' })} aria-label={t('erp.salesOrders.outlets.use')}>
                        {(['ACTIVE', 'ARCHIVED'] as const).map((s) => (
                            <label key={s} className="flex items-start gap-compact text-sm" htmlFor={`erp-outlet-status-${s}`}>
                                <RadioGroupItem value={s} id={`erp-outlet-status-${s}`} size="sm" />
                                <span className="text-content-default">{t(`erp.salesOrders.outlets.useOption.${s}`)}</span>
                            </label>
                        ))}
                    </RadioGroup>
                </FormField>
            )}
        </ActDialog>
    );
}
