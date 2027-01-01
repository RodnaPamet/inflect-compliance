'use client';

/**
 * One tax or salary to pay (Inflect Business P21): what is still to pay, who
 * is paid, and what it came from. A reader without access to payroll sees that
 * a salary is owed and where it stands, and is told that its amount and day
 * are withheld. The steps offered are those the server says this person may
 * take.
 */
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { parseAmountMinor } from '@/lib/erp/ledger';
import { accountTail, OBLIGATION_STATUS_VARIANT, stillOwed, type ObligationWire } from '@/lib/erp/payment-master-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { SheetField } from '../payees/SheetField';
import { StepModal } from '../payees/StepModal';
import { NapPaymentPanel } from './NapPaymentPanel';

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
    const tenantHref = useTenantHref();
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

    const withheld = <span className="text-content-muted">{t('erp.paymentMaster.amounts.withheld')}</span>;
    /** A figure of this amount; a salary's is withheld from a reader without payroll access, never shown as zero. */
    const figure = (text: string | null): ReactNode =>
        !amount || text === null ? withheld : <span className="tabular-nums">{bankAmountText(text, amount.currency, locale)}</span>;
    const partPaid = parseAmountMinor(amount?.paid) !== null;
    const outside = amount?.paidOutside ?? null;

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

                            {outside && (
                                <InlineNotice variant="warning" id="erp-amount-paid-outside">
                                    {outside.code === 'CASH_VOUCHER'
                                        ? t('erp.paymentMaster.amounts.paidOutside.CASH_VOUCHER', { number: outside.voucherNumber ?? 0, day: formatDate(outside.day) })
                                        : outside.day
                                          ? t('erp.paymentMaster.amounts.paidOutside.BANK_MATCH', { day: formatDate(outside.day) })
                                          : t('erp.paymentMaster.amounts.paidOutside.BANK_MATCH_WITHHELD')}
                                    {outside.matchId && (
                                        <>
                                            {' '}
                                            <Link href={tenantHref(`/erp/bank/matches?match=${outside.matchId}`)} prefetch={false} className="underline" id="erp-amount-paid-outside-match">
                                                {t('erp.paymentMaster.amounts.paidOutside.openMatch')}
                                            </Link>
                                        </>
                                    )}
                                </InlineNotice>
                            )}

                            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                <SheetField label={t('erp.paymentMaster.amounts.colAmount')} id="erp-amount-total">
                                    {figure(amount.amount)}
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.colRemaining')} id="erp-amount-remaining">
                                    {stillOwed(amount) ? figure(amount.remaining) : t('erp.paymentMaster.amounts.nothingOwed')}
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.inPayments')} id="erp-amount-in-payments">
                                    {figure(amount.inPayments)}
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.paid')} id="erp-amount-paid">
                                    {figure(amount.paid)}
                                </SheetField>
                                <SheetField label={t('erp.paymentMaster.amounts.colDue')}>{amount.dueDay ? formatDate(amount.dueDay) : withheld}</SheetField>
                            </dl>

                            <NapPaymentPanel amount={amount} />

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
                            {amount.withdrawnAt && (
                                <p className="text-sm text-content-default" id="erp-amount-withdrawn-by">
                                    {t('erp.paymentMaster.withdrawnBy', { name: nameOf(amount.withdrawnByUserId), day: formatDate(amount.withdrawnAt) })}
                                </p>
                            )}
                        </>
                    )}
                </div>
                {amount && step && (
                    <StepModal<{ obligation: ObligationWire }>
                        key={step}
                        id="erp-amount-step"
                        title={t(`erp.paymentMaster.amounts.step.${step}`)}
                        description={t(`erp.paymentMaster.amounts.stepDesc.${step === 'withdraw' && partPaid ? 'withdrawRest' : step}`)}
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
