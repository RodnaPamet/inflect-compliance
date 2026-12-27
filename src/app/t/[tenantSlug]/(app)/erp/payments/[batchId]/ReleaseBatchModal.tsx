'use client';

/**
 * Release an approved payment batch (Inflect Business P21.4): as a bank file
 * somebody uploads by hand, or to the sandbox provider. Nothing reaches a
 * bank from here, and the dialog says so before the person decides. A batch
 * leaves once; when no answer comes the batch is read again rather than
 * released a second time.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { paymentBatchPath, type PaymentBatchAnswer, type PaymentBatchWire } from '@/lib/erp/payment-ui';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

export function ReleaseBatchModal({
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
    const locale = useLocale();
    const step = useBatchStep(onStale);
    const channels = batch.can.channels;
    const [channel, setChannel] = useState<string>(channels.length === 1 ? channels[0] : '');
    return (
        <StepDialog
            title={t('erp.payments.step.release')}
            description={t('erp.payments.step.releaseDesc', { total: batch.total === null ? t('erp.paymentMaster.amounts.withheld') : bankAmountText(batch.total, batch.currency, locale), day: formatDate(batch.executionDay) })}
            confirm={t('erp.payments.step.release')}
            confirmId="erp-payment-release-confirm"
            step={step}
            onClose={onClose}
            onConfirm={() => {
                if (!channel) step.setError(t('erp.payments.step.needChannel'));
                else
                    void step.send<PaymentBatchAnswer>(
                        `${paymentBatchPath(batch.id)}/release`,
                        { expectedVersion: batch.version, channel, ...(channel === 'PROVIDER' ? { provider: 'SYNTHETIC' } : {}) },
                        (answer) => onDone(answer.batch),
                    );
            }}
        >
            <InlineNotice variant="info" id="erp-payment-release-nothing-leaves">
                {t('erp.payments.step.releaseNothingLeaves')}
            </InlineNotice>
            <RadioGroup
                value={channel}
                onValueChange={(next) => {
                    setChannel(next);
                    step.setError(null);
                }}
                aria-label={t('erp.payments.step.channel')}
            >
                {channels.map((c) => (
                    <ShadedRow as="label" key={c} interactive selected={channel === c} className="flex items-start gap-compact text-sm">
                        <RadioGroupItem value={c} id={`erp-payment-release-${c}`} className="mt-0.5" />
                        <span className="min-w-0 space-y-tight">
                            <span className="block text-content-emphasis">{t(`erp.payments.channel.${c}`)}</span>
                            <span className="block text-content-muted">{t(`erp.payments.channelDesc.${c}`)}</span>
                        </span>
                    </ShadedRow>
                ))}
            </RadioGroup>
            {batch.kind === 'TAX' && <p className="text-sm text-content-muted">{t('erp.payments.step.taxNoFile')}</p>}
        </StepDialog>
    );
}
