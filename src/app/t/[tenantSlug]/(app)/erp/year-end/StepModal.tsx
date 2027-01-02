'use client';

/** One step of a year-end record (Inflect Business P35): what it does, a reason from a closed list where it takes one, and the version on screen. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChoiceField } from '../financial-statements/fields';
import { StatementFormModal } from '../financial-statements/StatementFormModal';
import { useYearEndSend } from './use-year-end-send';
import type { DialogProps } from './YearEndDialogs';

export interface YearEndStepForm {
    path: string;
    body: Readonly<Record<string, unknown>>;
    /** Where the step's words are: `title`, `description`, `confirm` and `done`. */
    words: 'inventory.approve' | 'inventory.decline' | 'activity.submit' | 'activity.approve' | 'activity.return' | 'activity.withdraw' | 'activity.withdrawNumber' | 'activity.keep';
    reasons?: ReadonlyArray<{ value: string; label: string }>;
    destructive?: boolean;
}

export function StepModal({ form, onClose, onDone, onStale, onReread }: DialogProps & { form: YearEndStepForm }) {
    const t = useTranslations('modules.erp.yearEnd');
    const [code, setCode] = useState('');
    const { saving, error, send } = useYearEndSend({ onStale, onReread });
    const save = async () => {
        const answer = await send(form.path, { ...form.body, ...(form.reasons ? { code } : {}) });
        if (answer) onDone(t(`${form.words}.done`));
    };
    return (
        <StatementFormModal
            id="erp-year-end-step-form"
            title={t(`${form.words}.title`)}
            description={t(`${form.words}.description`)}
            confirmLabel={t(`${form.words}.confirm`)}
            destructive={form.destructive}
            disabled={Boolean(form.reasons) && code === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            {form.reasons && <ChoiceField id="erp-year-end-step-reason" label={t('reason')} options={form.reasons} value={code} onChange={setCode} />}
        </StatementFormModal>
    );
}
