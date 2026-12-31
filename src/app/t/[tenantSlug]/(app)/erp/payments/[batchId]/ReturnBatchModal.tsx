'use client';

/** Send a submitted payment batch back to whoever prepared it, with a reason from the list (Inflect Business P21.4). */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { paymentBatchPath, type PaymentBatchAnswer, type PaymentBatchWire } from '@/lib/erp/payment-ui';
import { ERP_BATCH_RETURN_CODES } from '@/lib/erp/payments';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

export function ReturnBatchModal({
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
    const [shown] = useState(batch);
    const [code, setCode] = useState('');
    const codes = ERP_BATCH_RETURN_CODES.map((c) => ({ value: c as string, label: t(`erp.payments.returnCode.${c}`) }));
    return (
        <StepDialog
            title={t('erp.payments.step.return')}
            description={t('erp.payments.step.returnDesc')}
            confirm={t('erp.payments.step.return')}
            confirmId="erp-payment-return-confirm"
            step={step}
            onClose={onClose}
            onConfirm={() => {
                if (!code) step.setError(t('erp.payments.needReason'));
                else
                    void step.send<PaymentBatchAnswer>(
                        `${paymentBatchPath(shown.id)}/decision`,
                        { expectedVersion: shown.version, decision: 'RETURN', contentHash: shown.contentHash, returnCode: code },
                        (answer) => onDone(answer.batch),
                    );
            }}
        >
            <FormField label={t('erp.payments.reason')} required>
                <Combobox
                    hideSearch
                    id="erp-payment-return-code"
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
