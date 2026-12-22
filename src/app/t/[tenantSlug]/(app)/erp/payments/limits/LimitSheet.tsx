'use client';

/**
 * One revision of a bank account's payment limit (Inflect Business P21). A
 * proposed one is read beside the one in force, so whoever decides sees what
 * would change. The account's other revisions are listed below. A person does
 * not decide a limit they proposed, and may take it back until somebody does.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { LIMIT_STATUS_VARIANT, limitsPath, type LimitsPage, type LimitWire } from '@/lib/erp/payment-master-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId } from '@/lib/tenant-context-provider';
import { SheetField } from '../payees/SheetField';
import { StepModal } from '../payees/StepModal';

type Step = 'inForce' | 'reject' | 'withdraw';

function LimitFigures({ limit, id }: { limit: LimitWire; id: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { currency } = limit.bankAccount;
    const money = (text: string) => <span className="tabular-nums">{currency ? bankAmountText(text, currency, locale) : text}</span>;
    return (
        <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2" id={id}>
            <SheetField label={t('erp.paymentMaster.limits.colPayment')}>{money(limit.instructionMax)}</SheetField>
            <SheetField label={t('erp.paymentMaster.limits.batch')}>{money(limit.batchMax)}</SheetField>
            <SheetField label={t('erp.paymentMaster.limits.colDay')}>{money(limit.dayMax)}</SheetField>
            <SheetField label={t('erp.paymentMaster.limits.colSecond')}>{limit.secondApproverFrom ? money(limit.secondApproverFrom) : t('erp.paymentMaster.limits.secondNever')}</SheetField>
            <SheetField label={t('erp.paymentMaster.limits.approvalDays')}>{t('erp.paymentMaster.limits.days', { count: limit.approvalDays })}</SheetField>
            <SheetField label={t('erp.paymentMaster.limits.debtorBic')}>{limit.debtorBic}</SheetField>
        </dl>
    );
}

export function LimitSheet({
    limitId,
    nameOf,
    onClose,
    onChanged,
    onOpenLimit,
}: {
    limitId: string;
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    /** The limit changed: the list reads itself again. */
    onChanged: () => void;
    onOpenLimit: (limitId: string) => void;
}) {
    const t = useTranslations('modules');
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<LimitWire>(`/erp/payment-limits/${limitId}`);
    const limit = read.data ?? null;
    const others = useTenantSWR<LimitsPage>(limit ? limitsPath(limit.bookId, { bankAccountId: limit.bankAccount.id }) : null);
    const revisions = (others.data?.items ?? []).filter((l) => l.id !== limitId);
    const inForce = limit?.status === 'PROPOSED' ? (revisions.find((l) => l.status === 'IN_FORCE') ?? null) : null;
    const [step, setStep] = useState<Step | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);

    function done(taken: Step, next: LimitWire) {
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.paymentMaster.limits.done.${taken}`) });
        void read.mutate(next, { revalidate: false });
        void others.mutate();
        onChanged();
    }
    function stale() {
        setStep(null);
        setNotice({ variant: 'warning', text: t('erp.paymentMaster.limits.stale') });
        void read.mutate();
        void others.mutate();
        onChanged();
    }

    const title = limit ? (limit.bankAccount.label ?? t('erp.paymentMaster.limits.unknownAccount')) : t('erp.paymentMaster.limits.sheetTitle');
    const description = limit ? t('erp.paymentMaster.limits.revision', { number: limit.revision }) : undefined;

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-limit">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-limit-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !limit && (
                        <InlineNotice variant="error" id="erp-limit-error">
                            {t('erp.paymentMaster.limits.readFailed')}
                        </InlineNotice>
                    )}
                    {!limit && !read.error && <p className="text-sm text-content-muted">{t('erp.paymentMaster.loading')}</p>}
                    {limit && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={LIMIT_STATUS_VARIANT[limit.status]}>{t(`erp.paymentMaster.limits.status.${limit.status}`)}</StatusBadge>
                                    <span className="text-sm text-content-muted">
                                        {t('erp.paymentMaster.limits.proposedBy', { name: nameOf(limit.proposedByUserId), day: formatDate(limit.createdAt) })}
                                    </span>
                                </div>
                                {limit.can.decide && (
                                    <div className="flex flex-wrap gap-compact" id="erp-limit-actions">
                                        <Button variant="secondary" onClick={() => setStep('inForce')} id="erp-limit-in-force">
                                            {t('erp.paymentMaster.limits.step.inForce')}
                                        </Button>
                                        <Button variant="secondary" onClick={() => setStep('reject')} id="erp-limit-reject">
                                            {t('erp.paymentMaster.limits.step.reject')}
                                        </Button>
                                    </div>
                                )}
                                {limit.can.withdraw && (
                                    <Button variant="secondary" onClick={() => setStep('withdraw')} id="erp-limit-withdraw">
                                        {t('erp.paymentMaster.limits.step.withdraw')}
                                    </Button>
                                )}
                                {limit.status === 'PROPOSED' && !limit.can.decide && (
                                    <p className="text-sm text-content-muted" id="erp-limit-waiting">
                                        {t(limit.proposedByUserId === viewerId ? 'erp.paymentMaster.ownEntry' : 'erp.paymentMaster.otherDecides')}
                                    </p>
                                )}
                            </div>

                            <section className="space-y-default">
                                <Heading level={2}>{t(`erp.paymentMaster.limits.heading.${limit.status}`)}</Heading>
                                <LimitFigures limit={limit} id="erp-limit-figures" />
                                {limit.decidedAt && (
                                    <p className="text-sm text-content-default">
                                        {t('erp.paymentMaster.limits.decidedBy', { name: nameOf(limit.decidedByUserId), day: formatDate(limit.decidedAt) })}
                                    </p>
                                )}
                                {limit.withdrawnAt && (
                                    <p className="text-sm text-content-default" id="erp-limit-withdrawn-by">
                                        {t('erp.paymentMaster.withdrawnBy', { name: nameOf(limit.withdrawnByUserId), day: formatDate(limit.withdrawnAt) })}
                                    </p>
                                )}
                            </section>

                            {limit.status === 'PROPOSED' && others.data && (
                                <section className="space-y-default" id="erp-limit-now">
                                    <Heading level={2}>{t('erp.paymentMaster.limits.heading.IN_FORCE')}</Heading>
                                    {inForce ? (
                                        <LimitFigures limit={inForce} id="erp-limit-now-figures" />
                                    ) : (
                                        <p className="text-sm text-content-muted">{t('erp.paymentMaster.limits.nothingInForce')}</p>
                                    )}
                                </section>
                            )}

                            {others.error && !others.data && (
                                <InlineNotice variant="error" id="erp-limit-history-error">
                                    {t('erp.paymentMaster.limits.historyFailed')}
                                </InlineNotice>
                            )}
                            {revisions.length > 0 && (
                                <section className="space-y-default" id="erp-limit-history">
                                    <Heading level={2}>{t('erp.paymentMaster.limits.history')}</Heading>
                                    <ul className="space-y-tight">
                                        {revisions.map((l) => (
                                            <ShadedRow as="li" key={l.id} className="flex flex-wrap items-center gap-compact text-sm">
                                                <span className="min-w-0 flex-1 text-content-emphasis">{t('erp.paymentMaster.limits.revision', { number: l.revision })}</span>
                                                <span className="text-content-muted">{formatDate(l.createdAt)}</span>
                                                <StatusBadge variant={LIMIT_STATUS_VARIANT[l.status]} size="sm">
                                                    {t(`erp.paymentMaster.limits.status.${l.status}`)}
                                                </StatusBadge>
                                                <Button variant="ghost" size="sm" onClick={() => onOpenLimit(l.id)} id={`erp-limit-open-${l.id}`}>
                                                    {t('erp.paymentMaster.open')}
                                                </Button>
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                </section>
                            )}
                        </>
                    )}
                </div>
                {limit && step && (
                    <StepModal<{ limit: LimitWire }>
                        key={step}
                        id="erp-limit-step"
                        title={t(`erp.paymentMaster.limits.step.${step}`)}
                        description={t(`erp.paymentMaster.limits.stepDesc.${step}`)}
                        path={`/erp/payment-limits/${limit.id}/${step === 'withdraw' ? 'withdraw' : 'decision'}`}
                        version={limit.version}
                        body={(): Record<string, string> => (step === 'withdraw' ? {} : { decision: step === 'inForce' ? 'IN_FORCE' : 'REJECTED' })}
                        onClose={() => setStep(null)}
                        onDone={(answer) => done(step, answer.limit)}
                        onStale={stale}
                    />
                )}
            </Sheet.Body>
        </Sheet>
    );
}
