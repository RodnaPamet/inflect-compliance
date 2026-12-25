'use client';

/**
 * One payee in full (Inflect Business P21): the whole account number, whether
 * it is the one on the supplier's last approved bill, how many other payees
 * use it, and how it was checked. The steps offered are those the server says
 * this person may take, so nobody verifies a payee they entered.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { accountTail, billAccountOf, groupedIban, PAYEE_STATUS_VARIANT, type PayeeWire } from '@/lib/erp/payment-master-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId } from '@/lib/tenant-context-provider';
import { PayeeStepModal, type PayeeStep } from './PayeeStepModal';
import { SheetField } from './SheetField';

export function PayeeSheet({
    payeeId,
    nameOf,
    onClose,
    onChanged,
}: {
    payeeId: string;
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    /** The payee changed: the list reads itself again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<PayeeWire>(`/erp/payees/${payeeId}`);
    const payee = read.data ?? null;
    const [step, setStep] = useState<PayeeStep | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);

    function done(taken: PayeeStep, next: PayeeWire) {
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.paymentMaster.payees.done.${taken}`) });
        // A decision may answer without the whole account number: keep the one that was read.
        void read.mutate({ ...next, iban: next.iban ?? payee?.iban }, { revalidate: false });
        onChanged();
    }
    function stale() {
        setStep(null);
        setNotice({ variant: 'warning', text: t('erp.paymentMaster.payees.stale') });
        void read.mutate();
        onChanged();
    }

    const title = payee?.legalName ?? t('erp.paymentMaster.payees.sheetTitle');
    const description = payee ? t(`erp.paymentMaster.payees.kind.${payee.payeeKind}`) : undefined;
    const bill = payee ? billAccountOf(payee) : null;
    const live = payee?.status === 'PENDING' || payee?.status === 'VERIFIED';

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-payee">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-payee-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !payee && (
                        <InlineNotice variant="error" id="erp-payee-error">
                            {t('erp.paymentMaster.payees.readFailed')}
                        </InlineNotice>
                    )}
                    {!payee && !read.error && <p className="text-sm text-content-muted">{t('erp.paymentMaster.loading')}</p>}
                    {payee && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={PAYEE_STATUS_VARIANT[payee.status]}>{t(`erp.paymentMaster.payees.status.${payee.status}`)}</StatusBadge>
                                    <span className="text-sm text-content-muted">
                                        {t('erp.paymentMaster.enteredBy', { name: nameOf(payee.createdByUserId), day: formatDate(payee.createdAt) })}
                                    </span>
                                </div>
                                {live && bill === 'DIFFERENT' && (
                                    <InlineNotice variant="warning" id="erp-payee-bill-different">
                                        {t('erp.paymentMaster.payees.billDifferent')}
                                    </InlineNotice>
                                )}
                                {live && payee.sharedWithPayees > 0 && (
                                    <InlineNotice variant="warning" id="erp-payee-shared">
                                        {t('erp.paymentMaster.payees.sharedNotice', { count: payee.sharedWithPayees })}
                                    </InlineNotice>
                                )}
                                {(payee.can.decide || payee.can.retire) && (
                                    <div className="flex flex-wrap gap-compact" id="erp-payee-actions">
                                        {payee.can.decide && (
                                            <>
                                                <Button variant="secondary" onClick={() => setStep('verify')} id="erp-payee-verify">
                                                    {t('erp.paymentMaster.payees.step.verify')}
                                                </Button>
                                                <Button variant="secondary" onClick={() => setStep('reject')} id="erp-payee-reject">
                                                    {t('erp.paymentMaster.payees.step.reject')}
                                                </Button>
                                            </>
                                        )}
                                        {payee.can.retire && (
                                            <Button variant="secondary" onClick={() => setStep('retire')} id="erp-payee-retire">
                                                {t('erp.paymentMaster.payees.step.retire')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                                {payee.status === 'PENDING' && !payee.can.decide && (
                                    <p className="text-sm text-content-muted" id="erp-payee-waiting">
                                        {t(payee.createdByUserId === viewerId ? 'erp.paymentMaster.payees.ownEntry' : 'erp.paymentMaster.otherDecides')}
                                    </p>
                                )}
                            </div>

                            <section className="space-y-default">
                                <Heading level={2}>{t('erp.paymentMaster.payees.account')}</Heading>
                                <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                    <SheetField label={t('erp.paymentMaster.payees.iban')} id="erp-payee-iban">
                                        <span className="tabular-nums">{payee.iban ? groupedIban(payee.iban) : accountTail(payee.ibanTail)}</span>
                                    </SheetField>
                                    <SheetField label={t('erp.paymentMaster.payees.bic')}>{payee.bic}</SheetField>
                                    {bill && <SheetField label={t('erp.paymentMaster.payees.colBill')}>{t(`erp.paymentMaster.payees.bill.${bill}`)}</SheetField>}
                                    <SheetField label={t('erp.paymentMaster.payees.colShared')}>{payee.sharedWithPayees}</SheetField>
                                </dl>
                                {live && <p className="text-sm text-content-muted">{t('erp.paymentMaster.payees.changedAccount')}</p>}
                            </section>

                            {(payee.decidedAt || payee.retiredAt) && (
                                <section className="space-y-default" id="erp-payee-history">
                                    <Heading level={2}>{t('erp.paymentMaster.payees.check')}</Heading>
                                    <ul className="space-y-tight text-sm text-content-default">
                                        {payee.decidedAt && payee.rejectCode && (
                                            <li>
                                                {t('erp.paymentMaster.payees.rejectedBy', {
                                                    name: nameOf(payee.decidedByUserId),
                                                    day: formatDate(payee.decidedAt),
                                                    reason: t(`erp.paymentMaster.payees.rejectCode.${payee.rejectCode}`),
                                                })}
                                            </li>
                                        )}
                                        {payee.decidedAt && payee.verifyMethod && (
                                            <>
                                                <li>
                                                    {t('erp.paymentMaster.payees.verifiedBy', {
                                                        name: nameOf(payee.decidedByUserId),
                                                        day: formatDate(payee.decidedAt),
                                                        method: t(`erp.paymentMaster.payees.method.${payee.verifyMethod}`),
                                                    })}
                                                </li>
                                                <li className="break-words">{t('erp.paymentMaster.payees.evidenceKept', { reference: payee.verifyEvidenceRef ?? '' })}</li>
                                            </>
                                        )}
                                        {payee.retiredAt && payee.retireCode && (
                                            <li>
                                                {t('erp.paymentMaster.payees.retiredBy', {
                                                    name: nameOf(payee.retiredByUserId),
                                                    day: formatDate(payee.retiredAt),
                                                    reason: t(`erp.paymentMaster.payees.retireCode.${payee.retireCode}`),
                                                })}
                                            </li>
                                        )}
                                    </ul>
                                </section>
                            )}
                        </>
                    )}
                </div>
                {payee && step && <PayeeStepModal key={step} step={step} payee={payee} onClose={() => setStep(null)} onDone={(next) => done(step, next)} onStale={stale} />}
            </Sheet.Body>
        </Sheet>
    );
}
