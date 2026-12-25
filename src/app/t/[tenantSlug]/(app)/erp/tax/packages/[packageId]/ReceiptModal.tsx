'use client';

/**
 * Record the incoming number НАП gave a return (Inflect Business P17). It
 * proves the files arrived and nothing more: the filing stays open until НАП
 * has processed them. One command id per opening.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { isTaxRef } from '@/lib/erp/tax-ui';
import { TaxFormModal } from '../../TaxFormModal';
import { useTaxSend } from '../../use-tax-send';
import { AnswerFields, useAnswerDraft } from './AnswerFields';
import type { PackageTarget } from './PackageStepModal';

export function ReceiptModal({ target, onClose, onStale, onDone }: { target: PackageTarget; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onStale);
    const [commandId] = useState(() => newErpCommandId('erp-tax-receipt'));
    const [incomingNumber, setIncomingNumber] = useState('');
    const answer = useAnswerDraft();

    async function submit() {
        if (!isTaxRef(incomingNumber)) {
            setError(t('erp.tax.need.incomingNumber'));
            return;
        }
        if (answer.missing) {
            setError(answer.missing);
            return;
        }
        const done = await send(`/erp/tax/packages/${target.id}/receipts`, {
            expectedVersion: target.version,
            incomingNumber: incomingNumber.trim(),
            receivedAt: answer.at,
            ...answer.body,
            commandId,
        });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-receipt"
            title={t('erp.taxPackage.receipt.title')}
            description={t('erp.taxPackage.receipt.description')}
            confirmLabel={t('erp.taxPackage.receipt.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <InlineNotice variant="warning">{t('erp.taxPackage.receipt.notClosed')}</InlineNotice>
            <FormField label={t('erp.tax.returns.colIncoming')} required>
                <Input id="erp-tax-receipt-number" value={incomingNumber} onChange={(e) => setIncomingNumber(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
            <AnswerFields id="erp-tax-receipt-at" dayLabel={t('erp.taxPackage.receipt.day')} draft={answer.draft} onChange={answer.setDraft} />
        </TaxFormModal>
    );
}
