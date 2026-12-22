'use client';

/**
 * One tax or salary to pay (Inflect Business P21): what is still to pay, who
 * is paid, and what it came from. A salary shows its amount, day and status
 * and nothing else to a reader without access to payroll. The steps offered
 * are those the server says this person may take.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { accountTail, OBLIGATION_STATUS_VARIANT, stillOwed, type ObligationWire } from '@/lib/erp/payment-master-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId } from '@/lib/tenant-context-provider';
import { SheetField } from '../payees/SheetField';
import { StepModal } from '../payees/StepModal';

type Step = 'approve' | 'reject' | 'withdraw';

export function AmountSheet({
    amountId,
    nameOf,
    onClose,
    onChanged,
}: {
    amountId: string;
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    /** The amount changed: the list reads itself again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<ObligationWire>(`/erp/payment-obligations/${amountId}`);
    const amount = read.data ?? null;
    const [step, setStep] = useState<Step | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);

    function done(taken: Step, next: ObligationWire) {
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.paymentMaster.amounts.done.${taken}`) });
        void read.mutate(next, { revalidate: false });
        onChanged();
    }
    function stale() {
        setStep(null);
        setNotice({ variant: 'warning', text: t('erp.paymentMaster.amounts.stale') });
        void read.mutate();
        onChanged();
    }

    const title = !amount ? t('erp.paymentMaster.amounts.sheetTitle') : amount.redacted ? t('erp.paymentMaster.amounts.salary') : (amount.label ?? t('erp.paymentMaster.amounts.sheetTitle'));
    const description = amount && !amount.redacted ? t(`erp.paymentMaster.amounts.kind.${amount.obligationKind}`) : undefined;

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-amount">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-amount-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !amount && (
                        <InlineNotice variant="error" id="erp-amount-error">
                            {t('erp.paymentMaster.amounts.readFailed')}
                        </InlineNotice>
                    )}
                    {!amount && !read.error && <p className="text-sm text-content-muted">{t('erp.paymentMaster.loading')}</p>}
                    {amount && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={OBLIGATION_STATUS_VARIANT[amount.status]}>{t(`erp.paymentMaster.amounts.status.${amount.status}`)}</StatusBadge>
                                    {!amount.redacted && (
                                        <span className="text-sm text-content-muted">
                                            {t('erp.paymentMaster.enteredBy', { name: nameOf(amount.createdByUserId), day: formatDate(amount.createdAt) })}
                                        </span>
                                    )}
                                </div>
                                {(amount.can.decide || amount.can.withdraw) && (
                                    <div className="flex flex-wrap gap-compact" id="erp-amount-actions">
                                        {amount.can.decide && (
                                            <>
                                                <Button variant="secondary" onClick={() => setStep('approve')} id="erp-amount-approve">
                                                    {t('erp.paymentMaster.amounts.step.approve')}
                                                </Button>
                                                <Button variant="secondary" onClick={() => setStep('reject')} id="erp-amount-reject">
                                                    {t('erp.paymentMaster.amounts.step.reject')}
                                                </Button>
                                            </>
                                        )}
                                        {amount.can.withdraw && (
                                            <Button variant="secondary" onClick={() => setStep('withdraw')} id="erp-amount-withdraw">
                                                {t('erp.paymentMaster.amounts.step.withdraw')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                                {amount.redacted ? (
                                    <p className="text-sm text-content-muted" id="erp-amount-redacted">
                                        {t('erp.paymentMaster.amounts.redacted')}
                                    </p>
                                ) : (
                                    amount.status === 'PROPOSED' &&
                                    !amount.can.decide && (
                                        <p className="text-sm text-content-muted" id="erp-amount-waiting">
                                            {t(amount.createdByUserId === viewerId ? 'erp.paymentMaster.ownEntry' : 'erp.paymentMaster.otherDecides')}
                                        </p>
                                    )
                                )}
                            </div>

                            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                <SheetField label={t('erp.paymentMaster.amounts.colAmount')} id="erp-amount-total">
                                    <span className="tabular-nums">{bankAmountText(amount.amount, amount.currency, locale)}</span>
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.colRemaining')} id="erp-amount-remaining">
                                    {stillOwed(amount) ? <span className="tabular-nums">{bankAmountText(amount.remaining, amount.currency, locale)}</span> : t('erp.paymentMaster.amounts.nothingOwed')}
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.inPayments')}>
                                    <span className="tabular-nums">{bankAmountText(amount.inPayments, amount.currency, locale)}</span>
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.colDue')}>{formatDate(amount.dueDay)}</SheetField>
                            </dl>

                            {!amount.redacted && (
                                <section className="space-y-default" id="erp-amount-source">
                                    <Heading level={2}>{t('erp.paymentMaster.amounts.source')}</Heading>
                                    <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                        {amount.payee && (
                                            <SheetField label={t('erp.paymentMaster.amounts.payee')} id="erp-amount-payee">
                                                {amount.payee.legalName} <span className="tabular-nums text-content-muted">{accountTail(amount.payee.ibanTail)}</span>
                                            </SheetField>
                                        )}
                                        <SheetField label={t('erp.paymentMaster.amounts.ledgerAccount')}>{[amount.ledgerAccount.code, amount.ledgerAccount.label].filter(Boolean).join(' ')}</SheetField>
                                        {amount.sourceKey && (
                                            <SheetField label={t('erp.paymentMaster.amounts.sourceKey')}>
                                                {t('erp.paymentMaster.amounts.sourceVersion', { reference: amount.sourceKey, version: amount.sourceRevision })}
                                            </SheetField>
                                        )}
                                    </dl>
                                    {amount.payee && stillOwed(amount) && amount.payee.status !== 'VERIFIED' && (
                                        <InlineNotice variant="warning" id="erp-amount-payee-unverified">
                                            {t('erp.paymentMaster.amounts.payeeNotVerified')}
                                        </InlineNotice>
                                    )}
                                    {amount.obligationKind === 'TAX' && (
                                        <p className="text-sm text-content-muted" id="erp-amount-filing-note">
                                            {t(amount.filingId ? 'erp.paymentMaster.amounts.filingLinked' : 'erp.paymentMaster.amounts.filingNever')}
                                        </p>
                                    )}
                                    {amount.decidedAt && (
                                        <p className="text-sm text-content-default">
                                            {t(`erp.paymentMaster.amounts.decided.${amount.status}`, { name: nameOf(amount.decidedByUserId), day: formatDate(amount.decidedAt) })}
                                        </p>
                                    )}
                                </section>
                            )}
                        </>
                    )}
                </div>
                {amount && step && (
                    <StepModal<{ obligation: ObligationWire }>
                        key={step}
                        id="erp-amount-step"
                        title={t(`erp.paymentMaster.amounts.step.${step}`)}
                        description={t(`erp.paymentMaster.amounts.stepDesc.${step}`)}
                        path={`/erp/payment-obligations/${amount.id}/${step === 'withdraw' ? 'withdraw' : 'decision'}`}
                        version={amount.version}
                        body={(): Record<string, string> => (step === 'withdraw' ? {} : { decision: step === 'approve' ? 'APPROVE' : 'REJECT' })}
                        onClose={() => setStep(null)}
                        onDone={(answer) => done(step, answer.obligation)}
                        onStale={stale}
                    />
                )}
            </Sheet.Body>
        </Sheet>
    );
}
