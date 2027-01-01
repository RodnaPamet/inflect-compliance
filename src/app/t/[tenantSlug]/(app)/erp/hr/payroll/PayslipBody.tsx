'use client';

/**
 * One payslip as a person reads it (Inflect Business P23.2/P23.3): the totals,
 * every step in the order it was worked out with the figures it used, who pays
 * each fund, and for a correction what changed against what was approved
 * before. The specialist's sheet and the employee's own payslip are this one
 * body, so both read the same figures the same way.
 */
import { Heading } from '@/components/ui/typography';
import type { FundAmount, PayslipDelta, PayslipLine, PayslipTotals } from '@/lib/erp/payroll/types';
import type { LineChange } from '@/app-layer/usecases/erp/hr/payroll/comparison';
import { AmountRows } from './AmountRows';
import { monthInText } from './payroll-ui';
import { payslipLineLabel, payslipStep, stepGroups } from './payslip-steps';
import { usePayrollWords } from './use-payroll';

/** The totals of a payslip or a run, in the order they are reached. */
export const TOTAL_ROWS = [
    'cashGrossMinor',
    'benefitsInKindMinor',
    'insurableBaseMinor',
    'employeeContributionsMinor',
    'taxBaseMinor',
    'incomeTaxMinor',
    'voucherTaxMinor',
    'netDeductionsMinor',
    'netPayMinor',
    'employerContributionsMinor',
    'employerCostMinor',
] as const satisfies readonly (keyof PayslipTotals)[];

/** One total. A month whose rules have no tax on food vouchers holds none, which reads as nothing. */
export const totalOf = (totals: PayslipTotals, key: (typeof TOTAL_ROWS)[number]): number => totals[key] ?? 0;

const STRONG: ReadonlySet<string> = new Set(['cashGrossMinor', 'netPayMinor', 'employerCostMinor']);

export function TotalsRows({ totals, signed = false, id }: { totals: PayslipTotals; signed?: boolean; id?: string }) {
    const { t, amount, difference } = usePayrollWords();
    // Lines that do not apply to anybody here are left out; the three that always matter stay.
    const rows = TOTAL_ROWS.filter((key) => STRONG.has(key) || totalOf(totals, key) !== 0);
    return (
        <AmountRows
            id={id}
            rows={rows.map((key) => ({ id: key, label: t(`erp.payroll.total.${key}`), value: (signed ? difference : amount)(totalOf(totals, key)), strong: STRONG.has(key) }))}
        />
    );
}

export function FundsRows({ funds, signed = false, id }: { funds: readonly FundAmount[]; signed?: boolean; id?: string }) {
    const { t, amount, difference } = usePayrollWords();
    const text = signed ? difference : amount;
    return (
        <AmountRows
            id={id}
            rows={funds.map((f) => ({
                id: f.fund,
                label: t(`erp.payroll.fund.${f.fund}`),
                hint: t('erp.payroll.funds.split', { base: text(f.baseMinor), employer: text(f.employerMinor), employee: text(f.employeeMinor) }),
                value: text(f.employerMinor + f.employeeMinor),
            }))}
        />
    );
}

export function PayslipSteps({ lines }: { lines: readonly PayslipLine[] }) {
    const words = usePayrollWords();
    const { t, amount } = words;
    return (
        <div className="space-y-default" id="erp-payslip-steps">
            {stepGroups(lines).map((group, at) => (
                <section key={`${group.section}-${at}`} className="space-y-tight" aria-labelledby={`erp-payslip-section-${at}`}>
                    <Heading level={3} id={`erp-payslip-section-${at}`}>
                        {t(`erp.payroll.section.${group.section}`)}
                    </Heading>
                    <ol className="divide-y divide-border-subtle">
                        {group.lines.map((line) => {
                            const { label, how } = payslipStep(line, words);
                            return (
                                <li key={line.key} className="flex items-baseline justify-between gap-default py-2 text-sm" data-step={line.key}>
                                    <span className="min-w-0">
                                        <span className="break-words text-content-default">{label}</span>
                                        {how && <span className="block break-words text-xs text-content-muted">{how}</span>}
                                    </span>
                                    <span className="shrink-0 text-right tabular-nums text-content-default">{amount(line.amountMinor)}</span>
                                </li>
                            );
                        })}
                    </ol>
                </section>
            ))}
        </div>
    );
}

/** The steps that differ from another month: then, now, and by how much. */
export function LineChanges({ lines, id }: { lines: readonly LineChange[]; id?: string }) {
    const { t, amount, difference } = usePayrollWords();
    if (lines.length === 0) return <p className="text-sm text-content-muted">{t('erp.payroll.change.same')}</p>;
    const side = (line: LineChange) =>
        line.section === 'EMPLOYER_CONTRIBUTION' || line.section === 'EMPLOYEE_CONTRIBUTION' ? `${t(`erp.payroll.section.${line.section}`)}. ` : '';
    return (
        <AmountRows
            id={id}
            rows={lines.map((line) => ({
                id: line.key,
                label: payslipLineLabel(line, t),
                hint: `${side(line)}${t('erp.payroll.change.fromTo', {
                    before: line.previousMinor === null ? t('erp.payroll.change.nothing') : amount(line.previousMinor),
                    now: line.nowMinor === null ? t('erp.payroll.change.nothing') : amount(line.nowMinor),
                })}`,
                value: difference((line.nowMinor ?? 0) - (line.previousMinor ?? 0)),
            }))}
        />
    );
}

/** What a correction does to the net pay, and what the month then comes to when that is nothing or less. `mine` speaks to the person paid. */
function CorrectionRows({ correction, netNow, mine }: { correction: PayslipDelta; netNow: number | null; mine: boolean }) {
    const { t, amount } = usePayrollWords();
    const net = correction.difference.netPayMinor;
    const about = mine ? 'erp.payroll.own' : 'erp.payroll.payslip';
    return (
        <section className="space-y-tight" aria-labelledby="erp-payslip-correction-heading" id="erp-payslip-correction">
            <Heading level={3} id="erp-payslip-correction-heading">
                {t('erp.payroll.payslip.correction')}
            </Heading>
            <p className="text-sm text-content-muted">
                {net === 0
                    ? t('erp.payroll.payslip.correctionSame')
                    : t(`${about}.${net < 0 ? 'correctionTakesBack' : 'correctionPays'}`, { amount: amount(Math.abs(net)) })}
            </p>
            {netNow !== null && netNow <= 0 && (
                <p className="text-sm text-content-muted" id="erp-payslip-nothing-due">
                    {netNow === 0 ? t('erp.payroll.payslip.correctionZero') : t(`${about}.correctionOwes`, { amount: amount(-netNow) })}
                </p>
            )}
            <TotalsRows totals={correction.difference} signed id="erp-payslip-correction-totals" />
        </section>
    );
}

/** The payslip against an earlier month, or why there is nothing to hold it against. */
export function MonthChanges({ month, lines, none }: { month: string | null; lines: readonly LineChange[] | null; none: string }) {
    const { t } = usePayrollWords();
    return (
        <section className="space-y-tight" aria-labelledby="erp-payslip-changes-heading">
            <Heading level={3} id="erp-payslip-changes-heading">
                {month === null ? t('erp.payroll.payslip.changes') : t('erp.payroll.payslip.sinceMonth', { month: monthInText(month) })}
            </Heading>
            {lines ? <LineChanges lines={lines} id="erp-payslip-changes" /> : <p className="text-sm text-content-muted">{none}</p>}
        </section>
    );
}

interface SlipFigures {
    readonly lines: readonly PayslipLine[];
    readonly totals: PayslipTotals | null;
    readonly funds: readonly FundAmount[];
    readonly correction: PayslipDelta | null;
}

export function PayslipBody({ slip, mine = false }: { slip: SlipFigures; mine?: boolean }) {
    const { t } = usePayrollWords();
    return (
        <div className="space-y-section">
            {slip.correction && <CorrectionRows correction={slip.correction} netNow={slip.totals?.netPayMinor ?? null} mine={mine} />}
            {slip.totals && (
                <section className="space-y-tight" aria-labelledby="erp-payslip-totals-heading">
                    <Heading level={3} id="erp-payslip-totals-heading">
                        {t(slip.correction ? 'erp.payroll.payslip.totalsNow' : 'erp.payroll.payslip.totals')}
                    </Heading>
                    <TotalsRows totals={slip.totals} id="erp-payslip-totals" />
                </section>
            )}
            {slip.lines.length > 0 && <PayslipSteps lines={slip.lines} />}
            {slip.funds.length > 0 && (
                <section className="space-y-tight" aria-labelledby="erp-payslip-funds-heading">
                    <Heading level={3} id="erp-payslip-funds-heading">
                        {t('erp.payroll.funds.title')}
                    </Heading>
                    <FundsRows funds={slip.funds} id="erp-payslip-funds" />
                </section>
            )}
        </div>
    );
}
