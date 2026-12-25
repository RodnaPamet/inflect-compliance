'use client';

/**
 * Leave out a record that was typed by hand (Inflect Business P17): it says
 * why and what supports it, and a second person confirms it. A document of
 * the book is left out from its own decision instead.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { isTaxRef, TAX_EXCLUSION_REASONS, type TaxEntryRow } from '@/lib/erp/tax-ui';
import { ChoiceField } from './fields';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

export function LeaveOutModal({ entry, onClose, onDone }: { entry: TaxEntryRow; onClose: () => void; onDone: (entryStatus: string) => void }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onClose);
    const [commandId] = useState(() => newErpCommandId('erp-tax-entry'));
    const [reason, setReason] = useState('');
    const [supportRef, setSupportRef] = useState('');

    async function submit() {
        if (!reason || !isTaxRef(supportRef)) {
            setError(reason ? t('erp.tax.need.supportRef') : t('erp.tax.need.reason'));
            return;
        }
        const done = await send<{ entryStatus: string }>('/erp/tax/entries', {
            bookId: entry.bookId,
            commandId,
            sourceKind: 'MANUAL',
            sourceId: entry.sourceId,
            decision: 'EXCLUDE',
            exclusionCode: reason,
            supportRef: supportRef.trim(),
        });
        if (done) onDone(done.entryStatus);
    }

    return (
        <TaxFormModal
            id="erp-tax-leave-out"
            title={t('erp.tax.leaveOut.title', { number: entry.documentNumber })}
            description={t('erp.tax.classify.choiceHint.EXCLUDE')}
            confirmLabel={t('erp.tax.leaveOut.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-tax-leave-out-reason"
                label={t('erp.tax.classify.reason')}
                options={TAX_EXCLUSION_REASONS.map((r) => ({ value: r, label: t(`erp.tax.exclusion.${r}`) }))}
                value={reason}
                onChange={setReason}
            />
            <FormField label={t('erp.tax.supportRef')} description={t('erp.tax.supportRefHint')} required>
                <Input id="erp-tax-leave-out-support" value={supportRef} onChange={(e) => setSupportRef(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
        </TaxFormModal>
    );
}
