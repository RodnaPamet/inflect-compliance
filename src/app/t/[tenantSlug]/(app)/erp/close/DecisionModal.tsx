'use client';

/**
 * Approve, reject or withdraw what somebody asked for (Inflect Business P18):
 * an outside balance, a closing entry or a reopening. Each names the version
 * on screen, and a rejection says why from the record's own list. Approving
 * one's own work says first that it will be marked.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { CLOSE_REJECTIONS } from '@/lib/erp/close/close-ui';
import { CloseFormModal } from './CloseFormModal';
import { ChoiceField } from './fields';
import { useCloseSend } from './use-close-send';

export type CloseDecisionStep = 'approve' | 'reject' | 'withdraw';
export type CloseDecisionSubject = keyof typeof CLOSE_REJECTIONS;

export function DecisionModal({
    subject,
    step,
    path,
    version,
    own,
    onClose,
    onStale,
    onDone,
}: {
    subject: CloseDecisionSubject;
    step: CloseDecisionStep;
    /** The record's own path; the step is added to it. */
    path: string;
    version: number;
    /** The reader prepared it too. */
    own: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const [rejection, setRejection] = useState('');
    const { saving, error, send } = useCloseSend(onStale);
    const text = `erp.close.decide.${subject}.${step}`;

    async function submit() {
        const done =
            step === 'withdraw'
                ? await send(`${path}/withdrawal`, { expectedVersion: version })
                : await send(`${path}/decision`, {
                      decision: step === 'approve' ? 'APPROVE' : 'REJECT',
                      ...(step === 'reject' ? { rejectionCode: rejection } : {}),
                      expectedVersion: version,
                  });
        if (done) onDone();
    }

    return (
        <CloseFormModal
            id="erp-close-decide"
            title={t(`${text}.title`)}
            description={t(`${text}.description`)}
            confirmLabel={t(`${text}.confirm`)}
            destructive={step !== 'approve'}
            disabled={step === 'reject' && !rejection}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {step === 'approve' && own && (
                <InlineNotice variant="warning" id="erp-close-decide-alone">
                    {t('erp.close.approveAlone')}
                </InlineNotice>
            )}
            {step === 'reject' && (
                <ChoiceField
                    id="erp-close-decide-reason"
                    label={t('erp.close.decide.reason')}
                    options={CLOSE_REJECTIONS[subject].map((code) => ({ value: code, label: t(`erp.close.closed.${code}`) }))}
                    value={rejection}
                    onChange={setRejection}
                />
            )}
        </CloseFormModal>
    );
}
