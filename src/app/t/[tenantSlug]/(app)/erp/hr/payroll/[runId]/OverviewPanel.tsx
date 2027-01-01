'use client';

/** What a pay run comes to, what is owed to whom and by when, who is left out, and who did what (Inflect Business P23). */
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { Heading } from '@/components/ui/typography';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { AmountRows } from '../AmountRows';
import { FundsRows, TotalsRows } from '../PayslipBody';
import { monthInText, type PayrollTranslate } from '../payroll-ui';
import { usePayrollWords } from '../use-payroll';
import { LeftOutList } from './LeftOutList';
import { personName } from './person-name';

export function OverviewPanel({ run, onOpenPerson }: { run: PayRunView; onOpenPerson: (employmentId: string) => void }) {
    const { t, amount, difference } = usePayrollWords();
    const signed = run.runKind === 'DELTA';
    const text = signed ? difference : amount;
    const calculated = run.peopleCount - run.isolatedCount;
    const unknown = t('erp.payroll.common.unknownPerson');
    const by = (name: string | null, at: string | null) => (at ? t('erp.payroll.run.byAt', { name: name ?? unknown, at: formatDateTime(at) }) : t('erp.hr.common.notYet'));
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default lg:grid-cols-4">
                <div className={cardVariants({ density: 'compact' })}>
                    <KPIStat size="sm" label={t('erp.payroll.run.people')} value={calculated} description={signed ? t('erp.payroll.run.deltaPeople') : t('erp.payroll.run.ofPeople', { count: run.peopleCount })} id="erp-payroll-kpi-people" />
                </div>
                {(['cashGrossMinor', 'netPayMinor', 'employerCostMinor'] as const).map((key) => (
                    <div key={key} className={cardVariants({ density: 'compact' })}>
                        <KPIStat size="sm" label={t(`erp.payroll.total.${key}`)} value={<span className="tabular-nums">{text(run.totals[key])}</span>} id={`erp-payroll-kpi-${key}`} />
                    </div>
                ))}
            </div>
            {signed && (
                <InlineNotice variant="info" id="erp-payroll-delta">
                    {t('erp.payroll.run.deltaNotice')}
                </InlineNotice>
            )}
            {run.approverIsPaid && (
                <InlineNotice variant="info" id="erp-payroll-approver-paid">
                    {t(run.status === 'APPROVED' ? 'erp.payroll.approve.approverWasPaid' : 'erp.payroll.approve.youArePaidTitle')}
                </InlineNotice>
            )}
            {run.approverEnteredPay && (
                <InlineNotice variant="info" id="erp-payroll-approver-entered">
                    {t(run.status === 'APPROVED' ? 'erp.payroll.approve.approverEntered' : 'erp.payroll.approve.youEnteredTitle')}
                </InlineNotice>
            )}
            {run.laterMonthsToReview.length > 0 && (
                <InlineNotice variant="warning" id="erp-payroll-later-months" title={t('erp.payroll.laterMonths.title')}>
                    {t('erp.payroll.laterMonths.body', { months: run.laterMonthsToReview.map((m) => monthInText(m)).join(', ') })}
                </InlineNotice>
            )}
            <LeftOutList run={run} onOpen={onOpenPerson} />
            <PaymentGaps run={run} />
            <div className="grid grid-cols-1 gap-default lg:grid-cols-2">
                <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-totals-heading">
                    <Heading level={2} id="erp-payroll-totals-heading">
                        {t('erp.payroll.run.totals')}
                    </Heading>
                    <TotalsRows totals={run.totals} signed={signed} id="erp-payroll-totals" />
                </section>
                <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-owed-heading">
                    <Heading level={2} id="erp-payroll-owed-heading">
                        {t('erp.payroll.run.owed')}
                    </Heading>
                    <AmountRows
                        id="erp-payroll-liabilities"
                        rows={run.liabilities.map((l) => ({
                            id: l.liability,
                            label: t(`erp.payroll.liability.${l.liability}`),
                            hint: dueText(run, l, t),
                            value: text(l.amountMinor),
                        }))}
                    />
                </section>
            </div>
            <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-funds-heading">
                <Heading level={2} id="erp-payroll-funds-heading">
                    {t('erp.payroll.funds.title')}
                </Heading>
                <FundsRows funds={run.funds} signed={signed} id="erp-payroll-funds" />
            </section>
            <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-payroll-record-heading">
                <Heading level={2} id="erp-payroll-record-heading">
                    {t('erp.payroll.run.record')}
                </Heading>
                <Facts
                    items={[
                        { label: t('erp.payroll.run.prepared'), value: by(run.preparedByName, run.preparedAt) },
                        { label: t('erp.payroll.run.submitted'), value: by(run.submittedByName, run.submittedAt) },
                        { label: t(run.status === 'DISCARDED' ? 'erp.payroll.run.discarded' : 'erp.payroll.run.approved'), value: by(run.decidedByName, run.decidedAt) },
                        ...(run.isolatedAcknowledged || run.smallGroupAcknowledged
                            ? [{ label: t('erp.payroll.run.confirmed'), value: [run.isolatedAcknowledged && t('erp.payroll.run.confirmedLeftOut'), run.smallGroupAcknowledged && t('erp.payroll.run.confirmedSmallGroup')].filter(Boolean).join(' ') }]
                            : []),
                        { label: t('erp.payroll.run.accrualOn'), value: formatDate(run.accrualOn) },
                        { label: t('erp.payroll.run.withholdingOn'), value: formatDate(run.withholdingOn) },
                        { label: t('erp.payroll.run.rules'), value: run.rulesetCode },
                        { label: t('erp.payroll.run.timeRevision'), value: String(run.timeRevision) },
                        ...(run.note ? [{ label: t('erp.payroll.run.note'), value: run.note }] : []),
                    ]}
                />
            </section>
        </div>
    );
}

/** When a liability is due. A day off nobody confirmed a rule for says until when it probably still counts. */
function dueText(run: PayRunView, l: PayRunView['liabilities'][number], t: PayrollTranslate): string | undefined {
    if (run.status === 'DISCARDED' || l.amountMinor <= 0) return undefined;
    if (!l.dueOn) return t('erp.payroll.run.dueNotSet');
    return l.possiblyUntil
        ? t('erp.payroll.run.dueOnDayOff', { day: formatDate(l.dueOn), later: formatDate(l.possiblyUntil) })
        : t('erp.payroll.run.dueOn', { day: formatDate(l.dueOn) });
}

/** People the payment list will not carry: no account, or money to take back. */
function PaymentGaps({ run }: { run: PayRunView }) {
    const { t } = usePayrollWords();
    const names = (ids: readonly string[]) => ids.map((id) => personName(run, id)).join(', ');
    return (
        <>
            {run.missingBankDetails.length > 0 && (
                <InlineNotice variant="warning" id="erp-payroll-missing-bank" title={t('erp.payroll.payment.missingBankTitle')}>
                    {t('erp.payroll.payment.missingBank', { names: names(run.missingBankDetails) })}
                </InlineNotice>
            )}
            {run.recoveries.length > 0 && (
                <InlineNotice variant="warning" id="erp-payroll-recoveries" title={t('erp.payroll.payment.recoveriesTitle')}>
                    {t('erp.payroll.payment.recoveries', { names: names(run.recoveries) })}
                </InlineNotice>
            )}
        </>
    );
}
