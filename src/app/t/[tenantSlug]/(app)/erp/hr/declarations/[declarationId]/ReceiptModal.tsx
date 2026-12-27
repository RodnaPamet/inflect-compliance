'use client';

/** The incoming number as the agency gave it: it has the file. That says nothing about accepting it (Inflect Business P24). */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { attemptStepsPath, DECLARATION_ANSWER_SOURCES } from '@/lib/erp/declarations/declarations-ui';
import { isSha256 } from '@/lib/erp/filing/filing-ui';
import { taxInstant } from '@/lib/erp/tax-ui';
import { HashField } from '../../../filings/HashField';
import { ChoiceField, DayTimeField } from '../../../tax/fields';
import { HrDialog } from '../../HrDialog';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';
import type { AttemptDialogProps } from './AttemptCard';

export function ReceiptModal({ attempt, ...dialog }: AttemptDialogProps) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const [incomingNumber, setIncomingNumber] = useState('');
    const [day, setDay] = useState('');
    const [time, setTime] = useState('');
    const [source, setSource] = useState('');
    const [notice, setNotice] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="erp-filing-receipt"
            title={t('erp.filings.attempt.confirm.receipt.title')}
            description={t('erp.filings.attempt.confirm.receipt.description')}
            submitLabel={t('erp.filings.attempt.confirm.receipt.confirm')}
            version={attempt.version}
            send={(expectedVersion) => {
                const receivedAt = taxInstant(day, time);
                if (!incomingNumber.trim()) return t('erp.filings.need.incomingNumber');
                if (!receivedAt) return t('erp.filings.need.moment');
                if (!source) return t('erp.declarations.filing.sourceMissing');
                if (notice.trim() && !isSha256(notice)) return t('erp.filings.hash.wrong');
                const draft = {
                    step: 'RECEIPT', expectedVersion, incomingNumber: incomingNumber.trim(), receivedAt, acquisition: source, ...(notice.trim() ? { noticeSha256: notice.trim().toLowerCase() } : {}),
                };
                return send(attemptStepsPath(attempt.id), { ...draft, commandId: commandIdFor(draft) });
            }}
        >
            <FormField label={t('erp.filings.attempt.incomingNumber')} description={t('erp.filings.attempt.incomingNumberHint')} required>
                <Input id="erp-filing-receipt-number" value={incomingNumber} maxLength={100} autoComplete="off" onChange={(e) => setIncomingNumber(e.target.value)} />
            </FormField>
            <DayTimeField id="erp-filing-receipt-at" dayLabel={t('erp.filings.attempt.receivedAt')} day={day} time={time} onDay={setDay} onTime={setTime} />
            <ChoiceField
                id="erp-filing-receipt-source"
                label={t('erp.taxPackage.answers.how')}
                options={DECLARATION_ANSWER_SOURCES.map((s) => ({ value: s, label: t(`erp.taxPackage.acquisition.${s}`) }))}
                value={source}
                onChange={setSource}
            />
            <HashField id="erp-filing-receipt-notice" label={t('erp.filings.attempt.hash.noticeSha256')} value={notice} onChange={setNotice} />
        </HrDialog>
    );
}
