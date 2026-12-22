'use client';

/**
 * One payment (Inflect Business P21.4): what became of it, what it waits for,
 * who watches it while its result is not known, and everything the bank or
 * the provider said about it. A payment with an unknown result is never sent
 * again; a failed one is made again only in a new batch with its own
 * approval. "Paid" is said only once the bank statement shows the money left.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import {
    accountTailText,
    knownStateCode,
    lineNextStep,
    mayLinkSettlement,
    mayPayAgain,
    mayRecordNotice,
    PAYMENT_LINE_STATE_VARIANT,
    paymentNoticesPath,
    type PaymentBatchLineWire,
    type PaymentBatchWire,
    type PaymentLineNotices,
} from '@/lib/erp/payment-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { useBankMemberName } from '../../bank/use-bank-work';
import { Facts } from './Facts';

export type LineStep = 'notice' | 'settle' | 'again';

export function LineSheet({
    batch,
    line,
    prepare,
    said,
    onStep,
    onClose,
}: {
    batch: PaymentBatchWire;
    line: PaymentBatchLineWire;
    prepare: boolean;
    /** What the last step on this payment answered. */
    said: string | null;
    onStep: (step: LineStep) => void;
    onClose: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const nameOf = useBankMemberName(t('erp.payments.aMember'));
    const viewerId = useCurrentUserId();
    const money = (text: string) => bankAmountText(text, batch.currency, locale);
    const left = batch.status === 'RELEASED';
    const read = useTenantSWR<PaymentLineNotices>(left ? paymentNoticesPath(line.id) : null);
    const byFile = batch.dispatch?.channel !== 'PROVIDER';
    const next = lineNextStep(line, byFile);
    const known = knownStateCode(line.stateCode);
    const notice = mayRecordNotice(batch, line);
    const settle = mayLinkSettlement(batch, line, prepare);
    const again = mayPayAgain(line, prepare);
    const waiting = line.state === 'UNKNOWN' || (byFile && ['DISPATCHED', 'ACCEPTED'].includes(line.state));
    // Whoever released a batch does not also say what the bank answered.
    const releasedByMe = left && prepare && waiting && !notice && viewerId !== null && batch.releasedByUserId === viewerId;

    return (
        <Sheet open onOpenChange={(open) => !open && onClose()} size="lg" title={t('erp.payments.line.title')}>
            <Sheet.Header title={line.payee.name ?? t('erp.payments.line.title')} description={money(line.amount)} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-payment-line">
                    {said && (
                        <InlineNotice variant="info" id="erp-payment-line-said">
                            {said}
                        </InlineNotice>
                    )}
                    <div className="space-y-default">
                        <StatusBadge variant={PAYMENT_LINE_STATE_VARIANT[line.state]}>{t(`erp.payments.lineState.${line.state}`)}</StatusBadge>
                        {line.stateCode && (
                            <p className="break-words text-sm text-content-default" id="erp-payment-line-code">
                                {known ? t(`erp.payments.stateCode.${known}`) : t('erp.payments.line.bankCode', { code: line.stateCode })}
                            </p>
                        )}
                        {next && (
                            <p className="text-sm text-content-default" id="erp-payment-line-next">
                                {t(`erp.payments.lineNext.${next}`)}
                            </p>
                        )}
                        {line.state === 'SETTLED' && line.settledAt && <p className="text-sm text-content-default">{t('erp.payments.line.settled', { day: formatDate(line.settledAt) })}</p>}
                        {line.holdOwnerUserId && (
                            <p className="text-sm text-content-muted" id="erp-payment-line-owner">
                                {t('erp.payments.line.owner', { name: nameOf(line.holdOwnerUserId) })}
                            </p>
                        )}
                        {line.itemDisputed && <p className="text-sm text-content-warning">{t('erp.payments.lineDisputed')}</p>}
                        {releasedByMe && (
                            <p className="text-sm text-content-muted" id="erp-payment-line-other-records">
                                {t('erp.payments.line.otherRecords')}
                            </p>
                        )}
                        {(notice || settle || again) && (
                            <div className="flex flex-wrap gap-compact" id="erp-payment-line-actions">
                                {notice && (
                                    <Button variant="secondary" onClick={() => onStep('notice')} id="erp-payment-line-notice">
                                        {t('erp.payments.line.record')}
                                    </Button>
                                )}
                                {settle && (
                                    <Button variant="secondary" onClick={() => onStep('settle')} id="erp-payment-line-settle">
                                        {t('erp.payments.line.settle')}
                                    </Button>
                                )}
                                {again && (
                                    <Button variant="secondary" onClick={() => onStep('again')} id="erp-payment-line-again">
                                        {t('erp.payments.line.again')}
                                    </Button>
                                )}
                            </div>
                        )}
                        {line.retryOfInstructionId && <PaymentLink id={line.retryOfInstructionId} batchId={batch.id} label="erp.payments.line.retryOf" same="erp.payments.line.retryOfHere" />}
                        {line.retriedByInstructionId && <PaymentLink id={line.retriedByInstructionId} batchId={batch.id} label="erp.payments.line.retriedBy" same="erp.payments.line.retriedByHere" />}
                    </div>

                    <section className="space-y-default">
                        <Heading level={2}>{t('erp.payments.line.details')}</Heading>
                        <Facts
                            items={[
                                { label: t('erp.payments.batch.colPayeeAccount'), value: accountTailText(line.payee.accountTail) ?? '—' },
                                { label: t('erp.payments.batch.colDocument'), value: line.itemLabel ?? t('erp.payments.noDocument') },
                                { label: t('erp.payments.form.remittance'), value: line.remittance },
                                { label: t('erp.payments.line.reference'), value: line.endToEndRef },
                            ]}
                        />
                    </section>

                    {left && (
                        <section className="space-y-default">
                            <Heading level={2}>{t('erp.payments.line.history')}</Heading>
                            {read.error && !read.data && (
                                <InlineNotice variant="error" id="erp-payment-line-history-error">
                                    {t('erp.payments.line.historyFailed')}
                                </InlineNotice>
                            )}
                            {!read.data && !read.error && <p className="text-sm text-content-muted">{t('erp.payments.reading')}</p>}
                            {read.data?.notices.length === 0 && <p className="text-sm text-content-muted">{t('erp.payments.line.historyNone')}</p>}
                            <ul className="space-y-compact">
                                {(read.data?.notices ?? []).map((n) => {
                                    const code = knownStateCode(n.code);
                                    return (
                                        <ShadedRow as="li" key={n.id} padding="none" className="space-y-tight p-default text-sm" data-testid="erp-payment-notice">
                                            <p className="text-content-emphasis">
                                                {[t(`erp.payments.noticeState.${n.state}`), code ? t(`erp.payments.stateCode.${code}`) : n.code].filter(Boolean).join(' · ')}
                                            </p>
                                            <p className="break-words text-content-muted">
                                                {[formatDateTime(n.at), n.recordedByUserId ? t('erp.payments.line.recordedBy', { name: nameOf(n.recordedByUserId) }) : t('erp.payments.line.fromProvider'), n.evidenceRef]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </p>
                                            {n.outcome !== 'APPLIED' && <p className="text-content-muted">{t(`erp.payments.noticeOutcome.${n.outcome}`)}</p>}
                                        </ShadedRow>
                                    );
                                })}
                            </ul>
                        </section>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

/** The other payment of a pair, a failed one and the one made instead, by the batch it is in. */
function PaymentLink({ id, batchId, label, same }: { id: string; batchId: string; label: string; same: string }) {
    const t = useTranslations('modules');
    const href = useTenantHref();
    const other = useTenantSWR<PaymentLineNotices>(paymentNoticesPath(id)).data?.payment;
    if (!other) return null;
    if (other.batchId === batchId) return <p className="text-sm text-content-muted">{t(same as 'erp.payments.line.retryOfHere')}</p>;
    return (
        <p className="text-sm">
            <Link href={href(`/erp/payments/${other.batchId}`)} className="text-content-link hover:underline" data-testid="erp-payment-line-link">
                {t(label as 'erp.payments.line.retryOf', { number: String(other.batchNumber) })}
            </Link>
        </p>
    );
}
