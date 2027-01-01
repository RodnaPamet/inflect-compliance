'use client';

/** How a dispute ended (Inflect Business P31). It changes no amount: a credit note is issued with the invoices. */
import { useState } from 'react';
import { resolveDisputePath, type ReceivableDetailWire } from '@/lib/erp/collection-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { ChoiceField } from '../tax/fields';
import { useReceivableWords } from './use-receivable-words';

const CODES = ['UPHELD', 'WITHDRAWN', 'CREDITED'] as const;
const REFUSALS = { ERP_STALE_VERSION: 'erp.receivables.refusal.stale', ERP_DISPUTE_RESOLVED: 'erp.receivables.refusal.disputeResolved' } as const;

interface Props {
    dispute: NonNullable<ReceivableDetailWire['dispute']>;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}

export function ResolveDisputeModal({ dispute, onClose, onStale, onDone }: Props) {
    const { t } = useReceivableWords();
    const act = useDocAct('erp-dispute-end', REFUSALS, { onStale });
    const [code, setCode] = useState('');
    const save = async () => {
        if (await act.send(resolveDisputePath(dispute.id), { expectedVersion: dispute.version, resolutionCode: code })) onDone();
    };
    return (
        <ActModal
            id="erp-resolve-dispute"
            title={t('erp.receivables.dispute.resolve')}
            description={t('erp.receivables.dispute.resolveHint')}
            confirm={t('erp.receivables.dispute.resolve')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
            disabled={code === ''}
        >
            <ChoiceField
                id="erp-resolve-dispute-code"
                label={t('erp.receivables.dispute.outcome')}
                options={CODES.map((c) => ({ value: c, label: t(`erp.receivables.dispute.resolution.${c}`) }))}
                value={code}
                onChange={setCode}
            />
        </ActModal>
    );
}
