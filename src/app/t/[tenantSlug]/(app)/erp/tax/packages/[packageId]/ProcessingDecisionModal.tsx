'use client';

/**
 * Record what НАП decided about a return (Inflect Business P17): accepted,
 * which closes the filing, or rejected with its error codes. Files refused
 * before a number was given can only be recorded as rejected.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { isTaxRef } from '@/lib/erp/tax-ui';
import { ChoiceField, DayField } from '../../fields';
import { TaxFormModal } from '../../TaxFormModal';
import { useTaxSend } from '../../use-tax-send';
import { AnswerFields, useAnswerDraft } from './AnswerFields';
import type { PackageTarget } from './PackageStepModal';

export function ProcessingDecisionModal({
    target,
    received,
    onClose,
    onStale,
    onDone,
}: {
    target: PackageTarget;
    /** The incoming number is on record, so an acceptance may be too. */
    received: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onStale);
    const [commandId] = useState(() => newErpCommandId('erp-tax-processing'));
    const [outcome, setOutcome] = useState(received ? '' : 'REJECTED');
    const [codes, setCodes] = useState('');
    const [correctBy, setCorrectBy] = useState('');
    const answer = useAnswerDraft();
    const rejected = outcome === 'REJECTED';

    async function submit() {
        const rejectionCodes = codes.split(/[\s,;]+/).filter(Boolean);
        if (!outcome) {
            setError(t('erp.tax.need.outcome'));
            return;
        }
        if (rejected && (rejectionCodes.length === 0 || rejectionCodes.length > 50 || !rejectionCodes.every(isTaxRef))) {
            setError(t('erp.tax.need.rejectionCodes'));
            return;
        }
        if (answer.missing) {
            setError(answer.missing);
            return;
        }
        const done = await send(`/erp/tax/packages/${target.id}/processing-decisions`, {
            expectedVersion: target.version,
            outcome,
            decidedAt: answer.at,
            ...answer.body,
            ...(rejected ? { rejectionCodes, ...(correctBy ? { correctionDueDay: correctBy } : {}) } : {}),
            commandId,
        });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-processing"
            title={t('erp.taxPackage.processing.title')}
            description={t('erp.taxPackage.processing.description')}
            confirmLabel={t('erp.taxPackage.processing.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-tax-processing-outcome"
                label={t('erp.taxPackage.processing.outcome')}
                description={received ? undefined : t('erp.taxPackage.processing.numberMissing')}
                options={(received ? ['ACCEPTED', 'REJECTED'] : ['REJECTED']).map((o) => ({ value: o, label: t(`erp.taxPackage.answers.kind.${o}`) }))}
                value={outcome}
                onChange={setOutcome}
            />
            <AnswerFields id="erp-tax-processing-at" dayLabel={t('erp.taxPackage.processing.day')} draft={answer.draft} onChange={answer.setDraft} />
            {rejected && (
                <>
                    <FormField label={t('erp.taxPackage.processing.codes')} description={t('erp.taxPackage.processing.codesHint')} required>
                        <Input id="erp-tax-processing-codes" value={codes} onChange={(e) => setCodes(e.target.value)} autoComplete="off" />
                    </FormField>
                    <DayField
                        id="erp-tax-processing-correct-by"
                        label={t('erp.taxPackage.processing.correctBy')}
                        description={t('erp.taxPackage.processing.correctByHint')}
                        value={correctBy}
                        onChange={setCorrectBy}
                        required={false}
                    />
                </>
            )}
        </TaxFormModal>
    );
}
