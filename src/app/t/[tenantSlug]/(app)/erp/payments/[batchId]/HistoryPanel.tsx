'use client';

/** Who prepared, approved and released a payment batch, and when (Inflect Business P21.4). */
import { useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { PaymentBatchWire } from '@/lib/erp/payment-ui';
import { ERP_BATCH_CANCEL_CODES, ERP_BATCH_RETURN_CODES } from '@/lib/erp/payments';
import { useBankMemberName } from '../../bank/use-bank-work';

export function HistoryPanel({ batch }: { batch: PaymentBatchWire }) {
    const t = useTranslations('modules');
    const nameOf = useBankMemberName(t('erp.payments.aMember'));
    const given = batch.approvals.filter((a) => a.current && a.decision === 'APPROVE').length;
    type Event = { id: string; at: string; userId: string | null; text: string; note?: string | null };
    const events: Event[] = [{ id: 'created', at: batch.createdAt, userId: batch.createdByUserId, text: t('erp.payments.history.created') }];
    if (batch.submittedAt) events.push({ id: 'submitted', at: batch.submittedAt, userId: batch.submittedByUserId, text: t('erp.payments.history.submitted') });
    for (const a of batch.approvals) {
        const code = ERP_BATCH_RETURN_CODES.find((c) => c === a.returnCode);
        events.push({
            id: a.id,
            at: a.decidedAt,
            userId: a.approverUserId,
            text: t(`erp.payments.history.${a.decision}`),
            // An approval of an earlier version of the batch counts for nothing now.
            note: [code ? t(`erp.payments.returnCode.${code}`) : a.returnCode, a.current || a.decision === 'RETURN' ? null : t('erp.payments.history.earlier')].filter(Boolean).join(' · ') || null,
        });
    }
    if (batch.releasedAt) events.push({ id: 'released', at: batch.releasedAt, userId: batch.releasedByUserId, text: t('erp.payments.history.released') });
    if (batch.cancelledAt) {
        const code = ERP_BATCH_CANCEL_CODES.find((c) => c === batch.cancelCode);
        events.push({ id: 'cancelled', at: batch.cancelledAt, userId: batch.cancelledByUserId, text: t('erp.payments.history.cancelled'), note: code ? t(`erp.payments.cancelCode.${code}`) : null });
    }
    events.sort((a, b) => b.at.localeCompare(a.at));
    return (
        <div className="space-y-default" id="erp-payment-history">
            {batch.status !== 'PREPARED' && batch.status !== 'CANCELLED' && (
                <p className="text-sm text-content-default" id="erp-payment-approvals-given">
                    {t('erp.payments.history.given', { given: String(given), required: String(batch.requiredApprovals) })}
                    {batch.status === 'APPROVED' && batch.approvalExpiresAt && ` ${t('erp.payments.history.expires', { at: formatDateTime(batch.approvalExpiresAt) })}`}
                </p>
            )}
            <ul className="space-y-compact">
                {events.map((e) => (
                    <ShadedRow as="li" key={e.id} padding="none" className="space-y-tight p-default text-sm" data-testid="erp-payment-history-row">
                        <p className="text-content-emphasis">{e.text}</p>
                        {e.note && <p className="break-words text-content-default">{e.note}</p>}
                        <p className="break-words text-content-muted">{`${nameOf(e.userId)} · ${formatDateTime(e.at)}`}</p>
                    </ShadedRow>
                ))}
            </ul>
        </div>
    );
}
