'use client';

/**
 * One step of a statement set, a profile, prior-year figures or a
 * publication package (Inflect Business P18.3): what it does, a reason from
 * a closed list where the step takes one, and the version on screen.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ChoiceField } from './fields';
import { StatementFormModal } from './StatementFormModal';
import { useStatementSend } from './use-statement-send';

export interface StatementStep {
    id: string;
    path: string;
    title: string;
    description: string;
    confirmLabel: string;
    /** The version on screen and the decision, when the step is one. */
    body: { expectedVersion: number; decision?: 'APPROVE' | 'RETURN' | 'REJECT' };
    /** The reasons the step takes, each with its words. */
    reasons?: ReadonlyArray<{ value: string; label: string }>;
    destructive?: boolean;
    /** The reader approves what they prepared themselves, and is told it will be marked. */
    alone?: boolean;
    /** What the page says once it is done. */
    done: string;
}

export function StepModal({
    step,
    onClose,
    onDone,
    onStale,
    onReread,
}: {
    step: StatementStep;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
    onReread?: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const [code, setCode] = useState('');
    const { saving, error, send } = useStatementSend({ onStale, onReread });
    const confirm = async () => {
        const answer = await send(step.path, { ...step.body, ...(step.reasons ? { code } : {}) });
        if (answer) onDone(step.done);
    };
    return (
        <StatementFormModal
            id={step.id}
            title={step.title}
            description={step.description}
            confirmLabel={step.confirmLabel}
            destructive={step.destructive}
            disabled={Boolean(step.reasons) && code === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            {step.alone && (
                <InlineNotice variant="warning" id={`${step.id}-alone`}>
                    {t('approveAlone')}
                </InlineNotice>
            )}
            {step.reasons && <ChoiceField id={`${step.id}-reason`} label={t('reason')} options={step.reasons} value={code} onChange={setCode} />}
        </StatementFormModal>
    );
}
