'use client';

/**
 * Ask to open the latest closed month again (Inflect Business P18). Asking
 * changes nothing: it waits for a decision, and what was prepared from the
 * month is dealt with when they approve.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ERP_REOPENING_CODES } from '@/lib/erp/close/codes';
import { closeBase, isCloseRef, type ClosePeriod } from '@/lib/erp/close/close-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { CloseFormModal } from './CloseFormModal';
import { ChoiceField, EvidenceField } from './fields';
import { useCloseSend } from './use-close-send';

export function ReopenModal({
    bookId,
    period,
    onClose,
    onStale,
    onDone,
}: {
    bookId: string;
    period: Pick<ClosePeriod, 'periodCode' | 'version'>;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const [commandId] = useState(() => newErpCommandId('close-reopen'));
    const [requestCode, setRequestCode] = useState('');
    const [evidence, setEvidence] = useState('');
    const { saving, error, send } = useCloseSend(onStale);

    async function submit() {
        const done = await send(`${closeBase(bookId)}/reopenings`, {
            periodCode: period.periodCode,
            periodVersion: period.version,
            requestCode,
            evidenceReference: evidence.trim(),
            commandId,
        });
        if (done) onDone();
    }

    return (
        <CloseFormModal
            id="erp-close-reopen"
            title={t('erp.close.reopen.title', { month: period.periodCode })}
            description={t('erp.close.reopen.description')}
            confirmLabel={t('erp.close.reopen.confirm')}
            disabled={!requestCode || !isCloseRef(evidence)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-close-reopen-reason"
                label={t('erp.close.reopen.reason')}
                options={ERP_REOPENING_CODES.map((code) => ({ value: code, label: t(`erp.close.reopeningCode.${code}`) }))}
                value={requestCode}
                onChange={setRequestCode}
            />
            <EvidenceField id="erp-close-reopen-evidence" value={evidence} onChange={setEvidence} />
        </CloseFormModal>
    );
}
