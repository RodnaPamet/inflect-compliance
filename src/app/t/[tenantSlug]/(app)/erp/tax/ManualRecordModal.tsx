'use client';

/**
 * A record no document of the book stands for (Inflect Business P17): a
 * customs declaration, or the yearly adjustment of partial credit. Its
 * figures are typed, so it names what supports them. It is reported in the
 * month on screen. One command id per opening.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { isTaxAmount, isTaxRef, TAX_MANUAL_KINDS, taxAmountInput, type TaxManualKind } from '@/lib/erp/tax-ui';
import { ChoiceField, DayField } from './fields';
import type { TaxScope } from './TaxClient';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

const KINDS = Object.keys(TAX_MANUAL_KINDS) as TaxManualKind[];
const DEDUCTIONS = ['FULL', 'PARTIAL', 'NONE'] as const;

export function ManualRecordModal({ scope, onClose, onDone }: { scope: TaxScope; onClose: () => void; onDone: (entryStatus: string) => void }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onClose);
    const [commandId] = useState(() => newErpCommandId('erp-tax-entry'));
    const [kind, setKind] = useState<TaxManualKind>('CUSTOMS');
    const [form, setForm] = useState({
        documentNumber: '',
        documentDay: '',
        taxPointDay: '',
        legalName: '',
        countryCode: '',
        vatNumber: '',
        base: '',
        vat: '',
        deduction: '',
        supportRef: '',
    });
    const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
    const customs = kind === 'CUSTOMS';

    function missing(): string | null {
        if (!/^[A-Za-z0-9А-Яа-я./-]{1,20}$/.test(form.documentNumber.trim())) return t('erp.tax.need.documentNumber');
        if (!form.documentDay || (customs && !form.taxPointDay)) return t('erp.tax.need.days');
        if (!form.legalName.trim() || !/^[A-Za-z]{2}$/.test(form.countryCode.trim())) return t('erp.tax.need.counterparty');
        if ((customs && !isTaxAmount(form.base)) || !isTaxAmount(form.vat)) return t('erp.tax.need.amounts');
        if (customs && !form.deduction) return t('erp.tax.need.deductions');
        return isTaxRef(form.supportRef) ? null : t('erp.tax.need.supportRef');
    }

    async function submit() {
        const need = missing();
        if (need) {
            setError(need);
            return;
        }
        const { taxCode, documentCode, evidence } = TAX_MANUAL_KINDS[kind];
        const done = await send<{ entryStatus: string }>('/erp/tax/entries', {
            bookId: scope.bookId,
            commandId,
            sourceKind: 'MANUAL',
            decision: 'INCLUDE',
            periodCode: scope.periodCode,
            evidenceCodes: [evidence],
            supportRef: form.supportRef.trim(),
            manual: {
                register: 'PURCHASES',
                documentCode,
                documentNumber: form.documentNumber.trim(),
                documentDay: form.documentDay,
                taxPointDay: customs ? form.taxPointDay : form.documentDay,
                counterparty: {
                    legalName: form.legalName.trim(),
                    countryCode: form.countryCode.trim().toUpperCase(),
                    ...(form.vatNumber.trim() ? { vatNumber: form.vatNumber.trim() } : {}),
                },
                lines: [
                    {
                        taxCode,
                        base: customs ? taxAmountInput(form.base) : '0',
                        vat: taxAmountInput(form.vat),
                        ...(customs ? { deduction: form.deduction } : {}),
                    },
                ],
            },
        });
        if (done) onDone(done.entryStatus);
    }

    return (
        <TaxFormModal
            id="erp-tax-manual"
            title={t('erp.tax.manual.title')}
            description={t('erp.tax.manual.description', { period: scope.periodCode })}
            confirmLabel={t('erp.tax.manual.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-tax-manual-kind"
                label={t('erp.tax.manual.kind')}
                description={t(`erp.tax.manual.kindHint.${kind}`)}
                options={KINDS.map((k) => ({ value: k, label: t(`erp.tax.manual.kinds.${k}`) }))}
                value={kind}
                onChange={(v) => setKind(v === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'CUSTOMS')}
            />
            <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                <FormField label={t('erp.tax.manual.documentNumber')} required>
                    <Input id="erp-tax-manual-number" value={form.documentNumber} onChange={(e) => set({ documentNumber: e.target.value })} maxLength={20} autoComplete="off" />
                </FormField>
                <DayField id="erp-tax-manual-day" label={t('erp.tax.manual.documentDay')} value={form.documentDay} onChange={(documentDay) => set({ documentDay })} />
                {customs && (
                    <DayField id="erp-tax-manual-tax-point" label={t('erp.tax.classify.taxPointDay')} value={form.taxPointDay} onChange={(taxPointDay) => set({ taxPointDay })} />
                )}
            </div>
            <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                <FormField label={t('erp.tax.manual.legalName')} required>
                    <Input id="erp-tax-manual-name" value={form.legalName} onChange={(e) => set({ legalName: e.target.value })} maxLength={200} autoComplete="off" />
                </FormField>
                <FormField label={t('erp.tax.manual.countryCode')} description={t('erp.tax.manual.countryHint')} required>
                    <Input id="erp-tax-manual-country" value={form.countryCode} onChange={(e) => set({ countryCode: e.target.value.toUpperCase() })} maxLength={2} autoComplete="off" />
                </FormField>
                <FormField label={t('erp.tax.manual.vatNumber')}>
                    <Input id="erp-tax-manual-vat-number" value={form.vatNumber} onChange={(e) => set({ vatNumber: e.target.value })} maxLength={15} autoComplete="off" />
                </FormField>
            </div>
            <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                {customs && (
                    <FormField label={t('erp.tax.manual.base')} required>
                        <Input id="erp-tax-manual-base" inputMode="decimal" value={form.base} onChange={(e) => set({ base: e.target.value })} maxLength={20} autoComplete="off" />
                    </FormField>
                )}
                <FormField label={customs ? t('erp.tax.manual.vat') : t('erp.tax.manual.adjustment')} description={customs ? undefined : t('erp.tax.manual.adjustmentHint')} required>
                    <Input id="erp-tax-manual-vat" value={form.vat} onChange={(e) => set({ vat: e.target.value })} maxLength={20} autoComplete="off" />
                </FormField>
                {customs && (
                    <ChoiceField
                        id="erp-tax-manual-deduction"
                        label={t('erp.tax.classify.deduction')}
                        options={DEDUCTIONS.map((d) => ({ value: d, label: t(`erp.tax.deduction.${d}`) }))}
                        value={form.deduction}
                        onChange={(deduction) => set({ deduction })}
                    />
                )}
            </div>
            <FormField label={t('erp.tax.supportRef')} description={t('erp.tax.supportRefHint')} required>
                <Input id="erp-tax-manual-support" value={form.supportRef} onChange={(e) => set({ supportRef: e.target.value })} maxLength={120} autoComplete="off" />
            </FormField>
        </TaxFormModal>
    );
}
