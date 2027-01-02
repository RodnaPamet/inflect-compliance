/** @jest-environment jsdom */
/**
 * A payslip step by step (Inflect Business P23.2): every step the calculation
 * can make reads as a sentence with its own figures, in both languages and in
 * the order it was worked out, and the specialist's sheet shows what it was
 * worked out from, what changed since the month before, and what a correction
 * changes.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { api, resetApi } from '../helpers/erp-hr-time-doubles';
import { eur, language, slipOf } from '../helpers/erp-payroll-screens';
import { component, days, figuresOf, january, july, segment } from '../unit/erp/payroll/fixtures';
import { PAYROLL_NOTICES, PAYSLIP_LINE_CODES } from '@/lib/erp/payroll/engine';
import { withoutSicknessDetail, withoutSicknessInput } from '@/app-layer/usecases/erp/hr/payroll/medical-redaction';
import { payslipDelta } from '@/lib/erp/payroll/delta';
import { PAYROLL_ISOLATIONS, type PayrollInput } from '@/lib/erp/payroll/types';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { PayslipBody } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/PayslipBody';
import { PayslipSheet } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/PayslipSheet';

const PATH = '/erp/hr/payroll/runs/run-1/payslips/e-1';
const byId = (id: string) => document.getElementById(id);

/** A month with everything in it, one whose pay changed and that ended with leave owed, and leave paid on an average. */
const FULL = july({
    segments: [segment({ salaryMinor: 230_000, absentDays: 6 })],
    time: { REGULAR: days(17), OVERTIME: { minutes: 120, days: 0 }, HOLIDAY: { minutes: 60, days: 0 }, NIGHT: { minutes: 90, days: 0 }, PAID_LEAVE: days(1), UNPAID_LEAVE: days(2), SICKNESS: days(3) },
    sickness: [{ absenceIds: ['a1'], onsetOn: '2026-07-29', employerDays: 2, fundDays: 1, onsetMonthDailyGrossMinor: null }],
    components: (['PERMANENT_ALLOWANCE', 'BONUS', 'TAXABLE_BENEFIT', 'TAX_ONLY_BENEFIT', 'EXEMPT_ALLOWANCE', 'NET_DEDUCTION', 'TAX_RELIEF', 'INSURABLE_ELSEWHERE'] as const).map((k) => component(k, 5_000)),
});
const AMENDED = july({
    segments: [segment({ to: '2026-07-12', salaryMinor: 115_000, scheduledDays: 8, absentDays: 3 }), segment({ contractVersionId: 'v2', from: '2026-07-13', salaryMinor: 138_000, scheduledDays: 15 })],
    time: { REGULAR: days(20), PAID_LEAVE: days(3) },
    leaveDailyMinor: 5_000,
    leaveBaseMonthDays: 22,
    unusedLeaveDays: 1,
});
/** January 2027: vouchers over the untaxed amount, two children and a reduced working capacity. */
const JANUARY = january({
    segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, salaryMinor: 300_000 })],
    components: [component('FOOD_VOUCHER', 20_000)],
    reliefs: { statementId: 's1', children: 2, disabledChildren: 1, reducedCapacity: true },
});
/** January 2027: overtime on each kind of day, and leave with no earlier month to work it out from. */
const OVERTIME = january({
    segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 2, salaryMinor: 300_000 })],
    time: { REGULAR: days(18), PAID_LEAVE: days(2), OVERTIME: { minutes: 60, days: 0 }, OVERTIME_REST_DAY: { minutes: 120, days: 0 }, OVERTIME_HOLIDAY: { minutes: 90, days: 0 } },
});
/** Leave whose own day is under the day of the minimum wage. */
const LOW_LEAVE = january({
    segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 2, salaryMinor: 300_000 })],
    time: { REGULAR: days(18), PAID_LEAVE: days(2) },
    leaveDailyMinor: 1_000,
    leaveBaseMonthDays: 20,
});
const INPUTS: ReadonlyArray<[string, PayrollInput]> = [
    ['a month with everything in it', FULL],
    ['a month whose pay changed', AMENDED],
    ['January 2027 with reliefs and vouchers', JANUARY],
    ['January 2027 with overtime on each kind of day', OVERTIME],
    ['leave raised to the minimum wage', LOW_LEAVE],
    ['an average that was not adjusted', july({ segments: [segment({ absentDays: 5 })], time: { REGULAR: days(18), PAID_LEAVE: days(5) }, leaveDailyMinor: 5_227 })],
];

beforeEach(() => {
    language.now = 'en';
    resetApi('/t/acme/erp/hr/payroll/run-1');
});

describe('the steps', () => {
    it('are all met by these months', () => {
        const met = new Set(INPUTS.flatMap(([, input]) => slipOf(input).lines.map((l) => l.code)));
        expect(PAYSLIP_LINE_CODES.filter((code) => !met.has(code))).toEqual([]);
    });

    describe.each(['en', 'bg'] as const)('in %s', (lang) => {
        it.each(INPUTS)('read as sentences in the order they were worked out: %s', (_, input) => {
            language.now = lang;
            const slip = slipOf(input);
            // The message double throws on a missing sentence and on a sentence missing a figure.
            render(<PayslipBody slip={slip} />);
            const steps = [...document.querySelectorAll('#erp-payslip-steps [data-step]')];
            expect(steps.map((li) => li.getAttribute('data-step'))).toEqual(slip.lines.map((l) => l.key));
            const text = byId('erp-payslip-steps')!.textContent!;
            expect(text).not.toMatch(/[{}]|NaN|undefined|null|Minor|[A-Z]{3,}_[A-Z]/);
            if (lang === 'bg') {
                for (const li of steps) expect(li.textContent).toMatch(/[А-Яа-я]/);
            }
        });
    });

    it('show the figures behind an amount', () => {
        render(<PayslipBody slip={slipOf(AMENDED)} />);
        // 1,150.00 over 23 days for the 5 worked before the change, then 1,380.00 for 15.
        expect(document.querySelector('[data-step="salary:1"]')).toHaveTextContent(`${eur(115_000)} a month × 5 days worked ÷ 23 working days in the month.${eur(25_000)}`);
        expect(document.querySelector('[data-step="unused-leave"]')).toHaveTextContent('1 day × ');
        const pension = document.querySelector('[data-step="employee:PENSIONS"]');
        expect(pension).toHaveTextContent('Pensions');
        expect(pension).toHaveTextContent('6.58%');
    });

    it('say what overtime on a day of rest and on a holiday adds, and where a day of leave comes from', () => {
        render(<PayslipBody slip={slipOf(OVERTIME)} />);
        expect(document.querySelector('[data-step="overtime-rest-day"]')).toHaveTextContent('an hour plus 75%.');
        expect(document.querySelector('[data-step="overtime-holiday"]')).toHaveTextContent('plus 100%. The public holiday supplement is not added again.');
        expect(document.querySelector('[data-step="paid-leave"]')).toHaveTextContent('over the average month of a year with');
        cleanup();
        render(<PayslipBody slip={slipOf(LOW_LEAVE)} />);
        expect(document.querySelector('[data-step="paid-leave"]')).toHaveTextContent('The day is raised to the minimum wage of');
    });

    it('say why a fund is a cent off its own product', () => {
        render(<PayslipBody slip={slipOf(july({ segments: [segment({ salaryMinor: 150_005 })] }))} />);
        const pension = document.querySelector('[data-step="employer:PENSIONS"]');
        expect(pension).toHaveTextContent(`${eur(150_005)} × 8.22%, as a part of the 10.92% for state insurance: ${eur(16_381)}, rounded once for the funds together.${eur(12_331)}`);
        expect(document.querySelector('[data-step="employer:UNEMPLOYMENT"]')).not.toHaveTextContent('together');
    });

    it('have words for every reason somebody is left out and everything worth knowing', () => {
        for (const lang of ['en', 'bg'] as const) {
            language.now = lang;
            api.stored.set(PATH, slipOf(july(), { isolation: 'TIME_MISSING', notices: [...PAYROLL_NOTICES] }));
            const { unmount } = render(<PayslipSheet runId="run-1" employmentId="e-1" onClose={() => {}} />);
            expect(byId('erp-payslip-notices')!.querySelectorAll('li')).toHaveLength(PAYROLL_NOTICES.length);
            unmount();
            for (const isolation of PAYROLL_ISOLATIONS) {
                api.stored.set(PATH, slipOf(july(), { isolation, lines: [], totals: null, funds: [] }));
                const sheet = render(<PayslipSheet runId="run-1" employmentId="e-1" onClose={() => {}} />);
                expect(byId('erp-payslip-left-out')).not.toHaveTextContent(isolation);
                expect(byId('erp-payslip-steps')).toBeNull();
                sheet.unmount();
            }
        }
    });
});

describe('the totals and the funds', () => {
    it('say who pays what', () => {
        const slip = slipOf(july());
        render(<PayslipBody slip={slip} />);
        expect(byId('erp-payslip-totals')).toHaveTextContent(eur(slip.totals!.netPayMinor));
        const fund = slip.funds.find((f) => f.fund === 'PENSIONS')!;
        expect(byId('erp-payslip-funds')).toHaveTextContent(eur(fund.employerMinor));
        expect(byId('erp-payslip-funds')).toHaveTextContent(eur(fund.employeeMinor));
        expect(byId('erp-payslip-funds')).toHaveTextContent(eur(fund.employerMinor + fund.employeeMinor));
    });

    it('name the Bulgarian payroll terms', () => {
        language.now = 'bg';
        render(<PayslipBody slip={slipOf(FULL)} />);
        const text = document.body.textContent!;
        for (const word of ['осигурителен доход', 'за сметка на работодателя', 'нето', 'удръжк', 'данък']) expect(text.toLowerCase()).toContain(word);
    });
});

describe('the specialist’s sheet', () => {
    const show = (slip: unknown) => {
        api.stored.set(PATH, slip);
        render(<PayslipSheet runId="run-1" employmentId="e-1" onClose={() => {}} />);
    };

    it('shows what the pay was worked out from', () => {
        show(slipOf(FULL));
        const source = byId('erp-payslip-source');
        for (const piece of [eur(230_000), '8 h a day', '23 working days, 6 of them away', 'Overtime', '2 h', 'Days paid by the employer: 2', 'A bonus', eur(5_000)]) {
            expect(source).toHaveTextContent(piece);
        }
    });

    it('shows a salary nobody recorded as missing, never as zero', () => {
        show(slipOf(july(), { isolation: 'SALARY_MISSING', lines: [], totals: null, funds: [], input: july({ segments: [segment({ salaryMinor: 0 })] }) }));
        expect(byId('erp-payslip-source')).toHaveTextContent('Pay not recorded');
        expect(byId('erp-payslip-source')).not.toHaveTextContent(eur(0));
    });

    it.each([
        ['en', 'When the sickness began is shown only to people who may read medical details.', '2 days. Each is'],
        ['bg', 'Кога е започнала болестта, виждат само хората с достъп до медицинските данни.', '2 дни. За всеки ден'],
    ] as const)('keeps the sick pay with its days and amount, and says that its day is withheld, in %s', (lang, says, step) => {
        language.now = lang;
        const full = slipOf(FULL);
        show({ ...full, medicalWithheld: true, lines: withoutSicknessDetail(full.lines), input: withoutSicknessInput(FULL) });
        expect(byId('erp-payslip-medical-withheld')).toHaveTextContent(says);
        const sick = document.querySelector('[data-step="sick-pay:1"]');
        expect(sick).toHaveTextContent(step);
        expect(sick!.textContent).toMatch(/\d[.,]\d\d/);
        expect(document.body.textContent).not.toMatch(/\b29(?: |\.)(?:Jul|юли|07)|2026-07-29|undefined|\{/);
        // The day is there for somebody who may see it, so its absence above means something.
        cleanup();
        show(full);
        expect(document.querySelector('[data-step^="sick"]')!.textContent).toMatch(/\b29(?: |\.)(?:Jul|юли|07)/);
    });

    it('says nothing is withheld where nobody was ill, or where the reader may see it', () => {
        show({ ...slipOf(july()), medicalWithheld: true });
        expect(byId('erp-payslip-medical-withheld')).toBeNull();
        show(slipOf(FULL));
        expect(byId('erp-payslip-medical-withheld')).toBeNull();
    });

    it('shows each step that changed since the month before', () => {
        const now = figuresOf(july()).totals;
        show(
            slipOf(july(), {
                lastMonth: {
                    periodCode: '2026-06',
                    now,
                    previous: now,
                    lines: [
                        { key: 'salary', section: 'EARNINGS', code: 'SALARY', previousMinor: 90_000, nowMinor: 100_000 },
                        { key: 'component:bonus', section: 'EARNINGS', code: 'BONUS', previousMinor: 5_000, nowMinor: null },
                    ],
                },
            }),
        );
        expect(screen.getByText('Changes since June 2026')).toBeInTheDocument();
        const changes = byId('erp-payslip-changes');
        expect(changes).toHaveTextContent(`Before: ${eur(90_000)}. Now: ${eur(100_000)}.`);
        expect(changes).toHaveTextContent(`+${eur(10_000)}`);
        expect(changes).toHaveTextContent(`Before: ${eur(5_000)}. Now: nothing.`);
    });

    it('says when there is no month before to compare with', () => {
        show(slipOf(july()));
        expect(screen.getByText('There is no approved pay for that month to compare with.')).toBeInTheDocument();
    });

    it.each([
        ['more', 110_000, 'net is owed'],
        ['less', 90_000, 'net less than was approved before'],
    ])('says what a correction changes when it comes to %s', (_, salaryMinor, words) => {
        const restated = july({ segments: [segment({ salaryMinor })] });
        const correction = payslipDelta(figuresOf(restated), [figuresOf(july())]);
        show(slipOf(restated, { runKind: 'DELTA', correction }));
        const shown = byId('erp-payslip-correction');
        expect(shown).toHaveTextContent(words);
        expect(shown).toHaveTextContent(eur(Math.abs(correction.difference.netPayMinor)));
        expect(byId('erp-payslip-correction-totals')).toHaveTextContent(salaryMinor > 100_000 ? `+${eur(10_000)}` : /-\u2060€100\.00/);
        expect(screen.getByText('Corrected totals for the month')).toBeInTheDocument();
    });
});
