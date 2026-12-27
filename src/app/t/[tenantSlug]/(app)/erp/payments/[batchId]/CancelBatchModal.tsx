'use client';

/** Cancel a payment batch that has not left (Inflect Business P21.4). What it was to pay is free for another batch. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { paymentBatchPath, type PaymentBatchAnswer, type PaymentBatchWire } from '@/lib/erp/payment-ui';
import { ERP_BATCH_CANCEL_CODES } from '@/lib/erp/payments';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

export function CancelBatchModal({
    batch,
    onClose,
    onDone,
    onStale,
}: {
    batch: PaymentBatchWire;
    onClose: () => void;
    onDone: (batch: PaymentBatchWire) => void;
    onStale: (why: StaleReason) => void;
}) {
    const t = useTranslations('modules');
    const step = useBatchStep(onStale);
    const [code, setCode] = useState('');
    const codes = ERP_BATCH_CANCEL_CODES.map((c) => ({ value: c as string, label: t(`erp.payments.cancelCode.${c}`) }));
    return (
        <StepDialog
            title={t('erp.payments.step.cancel')}
            description={t('erp.payments.step.cancelDesc')}
            confirm={t('erp.payments.step.cancel')}
            confirmId="erp-payment-cancel-confirm"
            destructive
            dismiss={t('erp.payments.step.keep')}
            step={step}
            onClose={onClose}
            onConfirm={() => {
                if (!code) step.setError(t('erp.payments.needReason'));
                else
                    void step.send<PaymentBatchAnswer>(`${paymentBatchPath(batch.id)}/cancel`, { expectedVersion: batch.version, cancelCode: code }, (answer) => onDone(answer.batch));
            }}
        >
            <FormField label={t('erp.payments.reason')} required>
                <Combobox
                    hideSearch
                    id="erp-payment-cancel-code"
                    options={codes}
                    selected={codes.find((o) => o.value === code) ?? null}
                    setSelected={(o) => {
                        setCode(o?.value ?? '');
                        step.setError(null);
                    }}
                    placeholder={t('erp.payments.reasonPlaceholder')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
        </StepDialog>
    );
}
