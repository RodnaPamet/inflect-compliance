'use client';

/** The two ways a trial month ends (Inflect Business P27.2): signed off, which makes its certificate, or given up. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { PARALLEL_ABANDON_CODES } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../../close/CloseFormModal';
import { ChoiceField } from '../../close/fields';
import { useParallelSend } from '../use-parallel-send';

interface StepProps {
    path: string;
    version: number;
    month: string;
    onClose: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}

export function SignOffModal({ path, version, month, alone, onClose, onStale, onDone }: StepProps & { alone: boolean }) {
    const t = useTranslations('modules');
    const { saving, error, send } = useParallelSend(onStale);
    async function submit() {
        if (await send(`${path}/sign-off`, { expectedVersion: version })) onDone(t('erp.parallel.signOff.done'));
    }
    return (
        <CloseFormModal
            id="erp-parallel-signoff"
            title={t('erp.parallel.signOff.title', { month })}
            description={t('erp.parallel.signOff.description')}
            confirmLabel={t('erp.parallel.run.act.signOff')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <p className="text-sm text-content-default">{t('erp.parallel.signOff.readAgain')}</p>
            {alone && (
                <InlineNotice variant="warning" id="erp-parallel-signoff-alone">
                    {t('erp.parallel.signOff.alone')}
                </InlineNotice>
            )}
        </CloseFormModal>
    );
}

export function AbandonModal({ path, version, month, onClose, onStale, onDone }: StepProps) {
    const t = useTranslations('modules');
    const [code, setCode] = useState('');
    const { saving, error, send } = useParallelSend(onStale);
    async function submit() {
        if (await send(`${path}/abandon`, { expectedVersion: version, abandonCode: code })) onDone(t('erp.parallel.abandon.done'));
    }
    return (
        <CloseFormModal
            id="erp-parallel-abandon"
            title={t('erp.parallel.abandon.title', { month })}
            description={t('erp.parallel.abandon.description')}
            confirmLabel={t('erp.parallel.abandon.confirm')}
            destructive
            disabled={!code}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-parallel-abandon-why"
                label={t('erp.parallel.abandon.why')}
                options={PARALLEL_ABANDON_CODES.map((c) => ({ value: c, label: t(`erp.parallel.abandonCode.${c}`) }))}
                value={code}
                onChange={setCode}
            />
        </CloseFormModal>
    );
}
