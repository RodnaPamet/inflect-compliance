'use client';

/**
 * One person's payslip as the payroll specialist reads it (Inflect Business
 * P23): the source values it was worked out from, every step, and what changed
 * since the month before. Somebody left out has no payslip but a reason, and
 * the values that were read.
 */
import { useId } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { Heading } from '@/components/ui/typography';
import type { SpecialistPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import type { PayrollInput } from '@/lib/erp/payroll/types';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { payCodeKey } from '../../_time/time-ui';
import { Facts } from '../../Facts';
import { payAmountText, payRunPath } from '../payroll-ui';
import { LineChanges, PayslipBody } from '../PayslipBody';
import { usePayrollWords } from '../use-payroll';

export function PayslipSheet({ runId, employmentId, onClose }: { runId: string; employmentId: string; onClose: () => void }) {
    const { t } = usePayrollWords();
    const { data: slip, error } = useTenantSWR<SpecialistPayslip>(`${payRunPath(runId)}/payslips/${employmentId}`);
    const title = slip ? (slip.name ?? slip.employmentNumber) : t('erp.payroll.payslip.title');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={slip ? t('erp.payroll.payslip.subtitle', { number: slip.employmentNumber, month: formatMonthYear(`${slip.periodCode}-01`) }) : undefined} />
            <Sheet.Body>
                {!slip && (
                    <p className="text-sm text-content-muted" role="status">
                        {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
                    </p>
                )}
                {slip && (
                    <div className="space-y-section" id="erp-payslip">
                        {slip.isolation && (
                            <InlineNotice variant="warning" id="erp-payslip-left-out" title={t('erp.payroll.payslip.leftOut')}>
                                {t(`erp.payroll.isolation.${slip.isolation}`)}
                            </InlineNotice>
                        )}
                        {slip.notices.length > 0 && (
                            <InlineNotice variant="info" id="erp-payslip-notices" title={t('erp.payroll.payslip.notices')}>
                                <ul className="space-y-tight">
                                    {slip.notices.map((notice) => (
                                        <li key={notice}>{t(`erp.payroll.notice.${notice}`)}</li>
                                    ))}
                                </ul>
                            </InlineNotice>
                        )}
                        {slip.input && <SourceValues input={slip.input} />}
                        <PayslipBody slip={slip} />
                        {slip.totals && (
                            <section className="space-y-tight" aria-labelledby="erp-payslip-changes-heading">
                                <Heading level={3} id="erp-payslip-changes-heading">
                                    {t('erp.payroll.payslip.sinceMonth', { month: formatMonthYear(`${slip.lastMonth.periodCode}-01`) })}
                                </Heading>
                                {slip.lastMonth.previous ? (
                                    <LineChanges lines={slip.lastMonth.lines} id="erp-payslip-changes" />
                                ) : (
                                    <p className="text-sm text-content-muted">{t('erp.payroll.payslip.notPaidBefore')}</p>
                                )}
                            </section>
                        )}
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}

/** What the calculation read: the contract, the approved time, sickness, and the person's own components. */
function SourceValues({ input }: { input: PayrollInput }) {
    const { t, locale, amount, duration } = usePayrollWords();
    const time = Object.entries(input.time).filter(([, spent]) => spent && (spent.minutes > 0 || spent.days > 0));
    return (
        <section className="space-y-default" aria-labelledby="erp-payslip-source-heading" id="erp-payslip-source">
            <Heading level={3} id="erp-payslip-source-heading">
                {t('erp.payroll.source.title')}
            </Heading>
            <Facts
                items={[
                    { label: t('erp.payroll.source.workerKind'), value: t(`erp.payroll.workerKind.${input.worker.kind}`) },
                    { label: t('erp.payroll.source.category'), value: t(`erp.payroll.category.${input.worker.category}`) },
                    { label: t('erp.payroll.source.cohort'), value: t(`erp.payroll.cohort.${input.worker.cohort}`) },
                    { label: t('erp.payroll.source.occupation'), value: input.worker.occupationGroup },
                    { label: t('erp.payroll.source.monthDays'), value: String(input.monthScheduledDays) },
                    ...(input.leaveDailyMinor !== null ? [{ label: t('erp.payroll.source.leaveDaily'), value: amount(input.leaveDailyMinor) }] : []),
                    ...(input.unusedLeaveDays > 0 ? [{ label: t('erp.payroll.source.unusedLeave'), value: String(input.unusedLeaveDays) }] : []),
                ]}
            />
            <SourceList title={t('erp.payroll.source.contracts')}>
                {input.segments.map((s) => (
                    <SourceRow
                        key={`${s.contractVersionId}-${s.from}`}
                        label={t('erp.payroll.source.period', { from: formatDate(s.from), to: formatDate(s.to) })}
                        hint={t('erp.payroll.source.contractHint', { day: duration(s.dailyMinutes), days: s.scheduledDays, absent: s.absentDays })}
                        value={s.salaryMinor === 0 ? t('erp.payroll.source.salaryMissing') : payAmountText(s.salaryMinor, locale, s.currency)}
                    />
                ))}
            </SourceList>
            {time.length > 0 && (
                <SourceList title={t('erp.payroll.source.time')}>
                    {time.map(([code, spent]) => (
                        <SourceRow key={code} label={t(payCodeKey(code as Parameters<typeof payCodeKey>[0]))} hint={t('erp.payroll.source.days', { count: spent.days })} value={duration(spent.minutes)} />
                    ))}
                </SourceList>
            )}
            {input.sickness.length > 0 && (
                <SourceList title={t('erp.payroll.source.sickness')}>
                    {input.sickness.map((s) => (
                        <SourceRow
                            key={s.onsetOn}
                            label={t('erp.payroll.source.sickFrom', { day: formatDate(s.onsetOn) })}
                            hint={t('erp.payroll.source.sickHint', {
                                employer: s.employerDays,
                                fund: s.fundDays,
                                average: s.onsetMonthDailyGrossMinor === null ? t('erp.hr.common.notSet') : amount(s.onsetMonthDailyGrossMinor),
                            })}
                            value={t('erp.payroll.source.days', { count: s.employerDays + s.fundDays })}
                        />
                    ))}
                </SourceList>
            )}
            {input.components.length > 0 && (
                <SourceList title={t('erp.payroll.source.components')}>
                    {input.components.map((c) => (
                        <SourceRow key={c.id} label={c.label} hint={t(`erp.payroll.componentKind.${c.kind}`)} value={amount(c.amountMinor)} />
                    ))}
                </SourceList>
            )}
        </section>
    );
}

function SourceList({ title, children }: { title: string; children: React.ReactNode }) {
    const id = useId();
    return (
        <div className="space-y-tight">
            <p id={id} className="text-xs font-medium text-content-muted">
                {title}
            </p>
            <ul className="divide-y divide-border-subtle" aria-labelledby={id}>
                {children}
            </ul>
        </div>
    );
}

function SourceRow({ label, hint, value }: { label: string; hint: string; value: string }) {
    return (
        <li className="flex items-baseline justify-between gap-default py-2 text-sm">
            <span className="min-w-0">
                <span className="break-words text-content-default">{label}</span>
                <span className="block break-words text-xs text-content-muted">{hint}</span>
            </span>
            <span className="shrink-0 text-right tabular-nums text-content-default">{value}</span>
        </li>
    );
}
