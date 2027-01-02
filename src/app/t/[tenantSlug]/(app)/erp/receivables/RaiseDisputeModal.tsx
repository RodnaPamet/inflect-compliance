'use client';

/** The customer disputes a document (Inflect Business P31): how much of it and why. While the dispute is open no reminder is due for it. */
import { useState } from 'react';
import { raiseDisputePath, type ReceivableDetailWire } from '@/lib/erp/collection-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { TextField } from '../filings/saft/fields';
import { ChoiceField } from '../tax/fields';
import { useReceivableWords } from './use-receivable-words';

const CODES = ['PRICE', 'QUANTITY', 'NOT_DELIVERED', 'QUALITY', 'DUPLICATE', 'OTHER'] as const;
const REFUSALS = { ERP_DISPUTE_OPEN: 'erp.receivables.refusal.disputeOpen' } as const;

export function RaiseDisputeModal({ item, onClose, onDone }: { item: ReceivableDetailWire; onClose: () => void; onDone: () => void }) {
    const { t } = useReceivableWords();
    const act = useDocAct('erp-dispute', REFUSALS);
    const [amount, setAmount] = useState(item.owed);
    const [code, setCode] = useState('');
    const save = async () => {
        const done = await act.send(raiseDisputePath(item.id), { amount: amount.trim().replace(',', '.'), disputeCode: code, commandId: act.commandId });
        if (done) onDone();
    };
    return (
        <ActModal
            id="erp-raise-dispute"
            title={t('erp.receivables.dispute.raise')}
            description={t('erp.receivables.dispute.raiseHint')}
            confirm={t('erp.receivables.dispute.raise')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
            disabled={code === '' || amount.trim() === ''}
        >
            <TextField id="erp-raise-dispute-amount" label={t('erp.receivables.dispute.amount', { currency: item.currency })} value={amount} onChange={setAmount} max={20} />
            <ChoiceField
                id="erp-raise-dispute-code"
                label={t('erp.receivables.dispute.reason')}
                options={CODES.map((c) => ({ value: c, label: t(`erp.receivables.dispute.code.${c}`) }))}
                value={code}
                onChange={setCode}
            />
        </ActModal>
    );
}
