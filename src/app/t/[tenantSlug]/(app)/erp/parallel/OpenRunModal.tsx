'use client';

/** Start comparing a month (Inflect Business P27.2): which one, and what the former system is called. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { isCloseRef } from '@/lib/erp/close/close-ui';
import { parallelRunsPath } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { ChoiceField } from '../close/fields';
import { ReferenceField } from './ReferenceField';
import { useCommandId } from './use-command-id';
import { useParallelSend } from './use-parallel-send';

export function OpenRunModal({ bookId, months, onClose, onDone }: {
    bookId: string;
    /** The months that may start, newest first. */
    months: readonly string[];
    onClose: () => void;
    onDone: (runId: string) => void;
}) {
    const t = useTranslations('modules');
    const [periodCode, setPeriodCode] = useState('');
    const [former, setFormer] = useState('');
    const { saving, error, send } = useParallelSend(onClose);
    const input = { periodCode, formerSystemLabel: former.trim() };
    const commandId = useCommandId(input, 'trial-month');

    async function submit() {
        const run = await send<{ id: string }>(parallelRunsPath(bookId), { ...input, commandId: commandId() });
        if (run) onDone(run.id);
    }

    return (
        <CloseFormModal
            id="erp-parallel-open"
            title={t('erp.parallel.open.title')}
            description={t('erp.parallel.open.description')}
            confirmLabel={t('erp.parallel.open.confirm')}
            disabled={!periodCode || !isCloseRef(former)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-parallel-open-month"
                label={t('erp.parallel.months.colMonth')}
                options={months.map((m) => ({ value: m, label: m }))}
                value={periodCode}
                onChange={setPeriodCode}
                search={months.length > 12}
            />
            <ReferenceField id="erp-parallel-open-former" label={t('erp.parallel.months.colFormer')} hint={t('erp.parallel.open.formerHint')} value={former} onChange={setFormer} />
        </CloseFormModal>
    );
}
