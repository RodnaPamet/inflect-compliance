'use client';

/** Submit a payment batch for approval (Inflect Business P21.4), naming an approver if the person wants one asked. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { UserCombobox } from '@/components/ui/user-combobox';
import { paymentBatchPath, type PaymentBatchAnswer, type PaymentBatchWire } from '@/lib/erp/payment-ui';
import { useCurrentUserId, useTenantContext } from '@/lib/tenant-context-provider';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

export function SubmitBatchModal({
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
    const { tenantSlug } = useTenantContext();
    const viewerId = useCurrentUserId();
    const step = useBatchStep(onStale);
    const [approver, setApprover] = useState<string | null>(null);
    // Whoever prepared any of it never approves it.
    const prepared = new Set([...batch.preparedByUserIds, viewerId]);
    return (
        <StepDialog
            title={t('erp.payments.step.submit')}
            description={t('erp.payments.step.submitDesc')}
            confirm={t('erp.payments.step.submit')}
            confirmId="erp-payment-submit-confirm"
            step={step}
            onClose={onClose}
            onConfirm={() =>
                void step.send<PaymentBatchAnswer>(
                    `${paymentBatchPath(batch.id)}/submit`,
                    { expectedVersion: batch.version, ...(approver ? { approverUserId: approver } : {}) },
                    (answer) => onDone(answer.batch),
                )
            }
        >
            <FormField label={t('erp.payments.step.approver')} description={t('erp.payments.step.approverDesc')}>
                <UserCombobox
                    id="erp-payment-approver"
                    tenantSlug={tenantSlug}
                    seatsOf="ERP"
                    selectedId={approver}
                    onChange={(id) => {
                        setApprover(id);
                        step.setError(null);
                    }}
                    filter={(m) => !prepared.has(m.id)}
                    placeholder={t('erp.payments.step.approverPlaceholder')}
                    forceDropdown
                    matchTriggerWidth
                />
            </FormField>
        </StepDialog>
    );
}
