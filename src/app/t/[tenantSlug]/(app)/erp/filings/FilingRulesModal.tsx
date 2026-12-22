'use client';

/** Record an accountant's opinion on the exact rules on screen (Inflect Business P19). */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { FilingRulesWire } from '@/lib/erp/filing/filing-ui';
import { isTaxRef } from '@/lib/erp/tax-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { ChoiceField } from '../tax/fields';
import { useFilingSend } from './use-filing-send';

const OUTCOMES = ['APPROVED', 'REFUSED'] as const;
const CHANGED = ['ERP_TAX_RULES_CHANGED'];

export function FilingRulesModal({
    rules,
    onClose,
    onDone,
    onChanged,
}: {
    rules: FilingRulesWire;
    onClose: () => void;
    onDone: () => void;
    /** The rules on screen are no longer the ones in force. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onChanged, CHANGED);
    const [outcome, setOutcome] = useState('');
    const [opinionRef, setOpinionRef] = useState('');

    async function submit() {
        if (!outcome) return setError(t('erp.tax.need.outcome'));
        if (!isTaxRef(opinionRef)) return setError(t('erp.tax.need.opinionRef'));
        const { bookId, service, periodLabel, hash } = rules;
        if (await send('/erp/filings/rules/reviews', { bookId, service, periodLabel, rulesetHash: hash, reviewOutcome: outcome, opinionRef: opinionRef.trim() })) onDone();
    }

    return (
        <CloseFormModal
            id="erp-filings-review"
            title={t('erp.filings.rules.reviewTitle', { version: rules.version })}
            description={t('erp.filings.rules.reviewDescription')}
            confirmLabel={t('erp.filings.rules.reviewConfirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-filings-review-outcome"
                label={t('erp.tax.review.outcome')}
                options={OUTCOMES.map((o) => ({ value: o, label: t(`erp.tax.reviewOutcome.${o}`) }))}
                value={outcome}
                onChange={setOutcome}
            />
            <FormField label={t('erp.tax.review.opinionRef')} description={t('erp.tax.review.opinionRefHint')} required>
                <Input id="erp-filings-review-opinion" value={opinionRef} onChange={(e) => setOpinionRef(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
        </CloseFormModal>
    );
}
