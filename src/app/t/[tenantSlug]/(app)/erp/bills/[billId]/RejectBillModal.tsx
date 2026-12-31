'use client';

/** Reject a bill that is not to be paid or was uploaded by mistake: the file and the reason stay on record. */
import { useState } from 'react';
import { BILL_REJECT_CODES, billPath, type BillWire } from '@/lib/erp/bills-ui';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useDocAct } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { REJECT_REFUSALS } from '../refusals';

export function RejectBillModal({ bill, onClose, onDone, onStale }: { bill: BillWire; onClose: () => void; onDone: () => void; onStale: () => void }) {
    const t = useErpT();
    const act = useDocAct('bill-reject', REJECT_REFUSALS, { onStale });
    const [code, setCode] = useState('');
    return (
        <ActModal
            id="erp-bill-reject-form"
            title={t('erp.bills.reject.title')}
            description={t('erp.bills.reject.description')}
            confirm={t('erp.bills.reject.confirm')}
            danger
            act={act}
            disabled={!code}
            onConfirm={() => {
                void act.send(`${billPath(bill.id)}/reject`, { expectedVersion: bill.version, rejectCode: code }).then((ok) => ok && onDone());
            }}
            onClose={onClose}
        >
            <SelectField
                id="erp-bill-reject-code"
                label={t('erp.bills.reject.reason')}
                options={BILL_REJECT_CODES.map((c) => ({ value: c, label: t(`erp.bills.reject.code.${c}`) }))}
                value={code}
                onChange={setCode}
                placeholder={t('erp.bills.reject.choose')}
                required
            />
        </ActModal>
    );
}
