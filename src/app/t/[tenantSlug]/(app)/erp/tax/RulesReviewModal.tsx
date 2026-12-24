'use client';

/**
 * Record an accountant's opinion on the exact VAT rules on screen (Inflect
 * Business P17). Until the newest opinion approves them, no return leaves
 * draft.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isTaxRef, type TaxRulesWire } from '@/lib/erp/tax-ui';
import { ChoiceField } from './fields';
import type { TaxScope } from './TaxClient';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

const OUTCOMES = ['APPROVED', 'REFUSED'] as const;

export function RulesReviewModal({
    scope,
    rules,
    onClose,
    onDone,
    onChanged,
}: {
    scope: TaxScope;
    rules: TaxRulesWire;
    onClose: () => void;
    onDone: () => void;
    /** The rules on screen are no longer the ones in force. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onChanged, 'ERP_TAX_RULES_CHANGED');
    const [outcome, setOutcome] = useState('');
    const [opinionRef, setOpinionRef] = useState('');

    async function submit() {
        if (!outcome || !isTaxRef(opinionRef)) {
            setError(outcome ? t('erp.tax.need.opinionRef') : t('erp.tax.need.outcome'));
            return;
        }
        const done = await send('/erp/tax/rules/reviews', {
            bookId: scope.bookId,
            periodCode: scope.periodCode,
            rulesetHash: rules.hash,
            reviewOutcome: outcome,
            opinionRef: opinionRef.trim(),
        });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-review"
            title={t('erp.tax.review.title', { version: rules.version })}
            description={t('erp.tax.review.description')}
            confirmLabel={t('erp.tax.review.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-tax-review-outcome"
                label={t('erp.tax.review.outcome')}
                options={OUTCOMES.map((o) => ({ value: o, label: t(`erp.tax.reviewOutcome.${o}`) }))}
                value={outcome}
                onChange={setOutcome}
            />
            <FormField label={t('erp.tax.review.opinionRef')} description={t('erp.tax.review.opinionRefHint')} required>
                <Input id="erp-tax-review-opinion" value={opinionRef} onChange={(e) => setOpinionRef(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
        </TaxFormModal>
    );
}
