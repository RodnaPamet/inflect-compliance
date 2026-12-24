'use client';

/** Give a submission to another person who may file (Inflect Business P19). */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { filingAttemptPath } from '@/lib/erp/filing/filing-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { useFilingSend } from '../../use-filing-send';
import type { AttemptModalProps } from './AttemptStepModal';
import { OwnerField } from './OwnerField';

export function AttemptOwnerModal({ detail, onClose, onStale, onDone }: AttemptModalProps) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onStale);
    const [commandId, setCommandId] = useState(() => newErpCommandId('owner'));
    const { attempt } = detail;
    const [ownerUserId, setOwnerUserId] = useState<string | null>(attempt.ownerUserId);

    async function submit() {
        if (!ownerUserId || ownerUserId === attempt.ownerUserId) return setError(t('erp.filings.need.otherOwner'));
        if (await send(`${filingAttemptPath(attempt.id)}/owner`, { expectedVersion: attempt.version, commandId, ownerUserId })) onDone();
    }

    return (
        <CloseFormModal
            id="erp-attempt-owner-form"
            title={t('erp.filings.attempt.confirm.owner.title')}
            description={t('erp.filings.attempt.confirm.owner.description')}
            confirmLabel={t('erp.filings.attempt.confirm.owner.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <OwnerField
                id="erp-attempt-new-owner"
                value={ownerUserId}
                onChange={(next) => {
                    setOwnerUserId(next);
                    setCommandId(newErpCommandId('owner'));
                }}
            />
        </CloseFormModal>
    );
}
