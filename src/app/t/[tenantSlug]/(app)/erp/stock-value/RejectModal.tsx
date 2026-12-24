'use client';

/** Turning down a prepared change or policy, with the reason from a closed list (Inflect Business P26). */
import { useState } from 'react';
import { closedCodesFor } from '@/lib/erp/costing/value-ui';
import { ChoiceField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import type { DecisionModalProps } from './ApproveModal';
import { useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export function RejectModal({ id, title, what, path, record, onClose, onStale, onDone }: DecisionModalProps & { what: 'adjustment' | 'policy' }) {
    const t = useErpT();
    const [code, setCode] = useState('');
    const { saving, error, send } = useValueSend(onStale);
    async function reject() {
        const done = await send(`${path}/reject`, { expectedVersion: record.version, closedCode: code });
        if (done) onDone();
    }
    return (
        <ValueFormModal
            id={id}
            title={title}
            description={t('erp.stockValue.rejecting.description')}
            confirmLabel={t('erp.stockValue.reject')}
            destructive
            disabled={code === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void reject()}
        >
            <ChoiceField
                id={`${id}-why`}
                label={t('erp.stockValue.rejecting.why')}
                value={code}
                onChange={setCode}
                options={closedCodesFor(what).map((c) => ({ value: c, label: t(`erp.stockValue.closed.${c}`) }))}
            />
        </ValueFormModal>
    );
}
