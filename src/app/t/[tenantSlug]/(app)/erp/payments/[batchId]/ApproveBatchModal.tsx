'use client';

/**
 * Approve a payment batch (Inflect Business P21.4). It shows exactly what is
 * approved: who is paid, on which account, how much, in which currency and
 * on which day. The approval names the content hash of what was shown here,
 * so a batch that changed meanwhile is refused and shown again, never
 * approved unseen.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { accountTailText, paymentBatchPath, type PaymentBatchAnswer, type PaymentBatchWire } from '@/lib/erp/payment-ui';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

export function ApproveBatchModal({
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
    // Held as it was when the dialog opened: what is sent is what was read.
    const [shown] = useState(batch);
    const money = (text: string) => bankAmountText(text, shown.currency, locale);
    const lines = (shown.lines ?? []).filter((l) => l.state !== 'WITHDRAWN');
    return (
        <StepDialog
            title={t('erp.payments.step.approve')}
            description={t('erp.payments.step.approveDesc')}
            confirm={t('erp.payments.step.approve')}
            confirmId="erp-payment-approve-confirm"
            size="lg"
            step={step}
            onClose={onClose}
            onConfirm={() =>
                void step.send<PaymentBatchAnswer>(
                    `${paymentBatchPath(shown.id)}/decision`,
                    { expectedVersion: shown.version, decision: 'APPROVE', contentHash: shown.contentHash },
                    (answer) => onDone(answer.batch),
                )
            }
        >
            <p className="text-sm tabular-nums text-content-emphasis" id="erp-payment-approve-summary">
                {t('erp.payments.step.approveSummary', {
                    count: shown.lineCount,
                    total: shown.total === null ? t('erp.paymentMaster.amounts.withheld') : money(shown.total),
                    day: formatDate(shown.executionDay),
                    account: [shown.bankAccount.label, accountTailText(shown.bankAccount.tail)].filter(Boolean).join(' · '),
                })}
            </p>
            <ul className="space-y-compact">
                {lines.map((line) => (
                    <ShadedRow as="li" key={line.id} padding="none" className="p-default text-sm" data-testid="erp-payment-approve-line">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                            <span className="min-w-0 break-words text-content-emphasis">{line.payee.name ?? '—'}</span>
                            <span className="whitespace-nowrap tabular-nums text-content-emphasis">{money(line.amount)}</span>
                        </div>
                        <p className="break-words tabular-nums text-content-muted">
                            {[accountTailText(line.payee.accountTail), line.itemLabel ?? t('erp.payments.noDocument'), line.remittance !== line.itemLabel ? line.remittance : null].filter(Boolean).join(' · ')}
                        </p>
                        {line.itemDisputed && <p className="text-content-warning">{t('erp.payments.lineDisputed')}</p>}
                    </ShadedRow>
                ))}
            </ul>
        </StepDialog>
    );
}
