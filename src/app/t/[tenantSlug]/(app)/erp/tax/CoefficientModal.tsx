'use client';

/**
 * Record a year's share of partial credit (Inflect Business P17) as a whole
 * percent, with what it was worked out from. Each record is a new revision.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isTaxRef } from '@/lib/erp/tax-ui';
import type { TaxScope } from './TaxClient';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

export function CoefficientModal({ scope, onClose, onDone }: { scope: TaxScope; onClose: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onClose);
    const [year, setYear] = useState(scope.periodCode.slice(0, 4));
    const [percent, setPercent] = useState('');
    const [calculationRef, setCalculationRef] = useState('');

    async function submit() {
        const taxYear = Number(year);
        if (!/^\d{4}$/.test(year.trim()) || taxYear < 2025 || taxYear > 2100) {
            setError(t('erp.tax.need.year'));
            return;
        }
        if (!/^\d{1,3}$/.test(percent.trim()) || Number(percent) > 100) {
            setError(t('erp.tax.need.percent'));
            return;
        }
        if (!isTaxRef(calculationRef)) {
            setError(t('erp.tax.need.calculationRef'));
            return;
        }
        const done = await send('/erp/tax/coefficients', {
            bookId: scope.bookId,
            taxYear,
            coefficientBp: Number(percent) * 100,
            calculationRef: calculationRef.trim(),
        });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-coefficient"
            title={t('erp.tax.coefficient.title')}
            description={t('erp.tax.coefficient.description')}
            confirmLabel={t('erp.tax.coefficient.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                <FormField label={t('erp.tax.coefficient.year')} required>
                    <Input id="erp-tax-coefficient-year" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} maxLength={4} autoComplete="off" />
                </FormField>
                <FormField label={t('erp.tax.coefficient.percent')} description={t('erp.tax.coefficient.percentHint')} required>
                    <Input id="erp-tax-coefficient-percent" inputMode="numeric" value={percent} onChange={(e) => setPercent(e.target.value)} maxLength={3} autoComplete="off" />
                </FormField>
            </div>
            <FormField label={t('erp.tax.coefficient.calculationRef')} description={t('erp.tax.coefficient.calculationRefHint')} required>
                <Input id="erp-tax-coefficient-ref" value={calculationRef} onChange={(e) => setCalculationRef(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
        </TaxFormModal>
    );
}
