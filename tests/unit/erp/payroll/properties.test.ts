/**
 * What must hold for EVERY payslip and run (Inflect Business P23.H): three
 * thousand made-up months, seeded, so a failure comes back the same way. The
 * rounding is worked out here a second time, in whole numbers.
 */
import { amountsOfDelta, isZeroDelta, payslipDelta, sumPayAmounts } from '@/lib/erp/payroll/delta';
import { planPayrollJournal, runLiabilities } from '@/lib/erp/payroll/posting';
import { declarationSource, reconcilePayRun, type PaySlipAmounts } from '@/lib/erp/payroll/reconcile';
import { PAY_COMPONENT_KINDS, type ApprovedTime, type PayrollEmployerProfile, type PayrollInput, type PayslipFigures } from '@/lib/erp/payroll/types';
import { JULY, august, component, july, outcomeOf, random, rules, segment } from './fixtures';

type Random = ReturnType<typeof random>;

/** `bp` hundredths of a percent of a base, rounded half up, without the engine. */
const share = (base: number, bp: number) => Math.floor((2 * base * bp + 10_000) / 20_000);

function someProfile(r: Random): PayrollEmployerProfile {
    return {
        economicActivityCode: '62.01', workAccidentBp: r.int(40, 110), occupationFloorsMinor: { '1': r.int(62_020, 211_164), '4': r.int(62_020, 90_000) },
        overtimeBp: r.int(5_000, 10_000), holidayBp: r.int(10_000, 15_000), nightPerHourMilli: r.int(93_030, 300_000),
    };
}

function someMonth(r: Random): PayrollInput {
    const isJuly = r.chance(0.5);
    const base = isJuly ? july() : august();
    const all = base.monthScheduledDays;
    const minutes = r.pick([180, 240, 360, 480]);
    const from = r.chance(0.2) ? r.int(1, all - 1) : 0; // days before the hire
    const scheduled = all - from;
    const paid = r.chance(0.3) ? r.int(0, scheduled) : 0;
    const unpaid = r.chance(0.2) ? r.int(0, scheduled - paid) : 0;
    const sick = r.chance(0.3) ? r.int(0, scheduled - paid - unpaid) : 0;
    const worked = scheduled - paid - unpaid - sick;
    // A third are low enough to meet a floor, the rest reach well over the ceiling.
    const salary = () => (r.chance(0.35) ? r.int(20_000, 90_000) : r.int(90_000, 600_000));
    const time: Record<string, ApprovedTime[string]> = {};
    const put = (code: string, n: number) => {
        if (n > 0) time[code] = { days: n, minutes: n * minutes };
    };
    put('REGULAR', worked);
    put('PAID_LEAVE', paid);
    put('UNPAID_LEAVE', unpaid);
    put('SICKNESS', sick);
    for (const code of ['OVERTIME', 'NIGHT', 'HOLIDAY']) if (worked > 0 && r.chance(0.3)) time[code] = { days: 0, minutes: r.int(1, 900) };
    const earlier = r.chance(0.4);
    const employerDays = Math.min(sick, earlier ? r.int(0, 2) : 2);
    const day = isJuly ? '2026-07' : '2026-08';
    const terms = { from: `${day}-01`, to: `${day}-31`, dailyMinutes: minutes };
    // An amendment, sometimes, with every absence on its second side when it fits there.
    const secondSide = scheduled > 2 ? r.int(1, scheduled - 1) : 0;
    const split = secondSide > 0 && scheduled - worked <= secondSide && r.chance(0.4);
    return {
        ...base,
        employmentId: `e${r.int(1, 1_000_000_000)}`,
        worker: { ...base.worker, cohort: r.pick(['BORN_FROM_1960', 'BORN_BEFORE_1960']), occupationGroup: r.pick(['1', '4']) },
        segments: split
            ? [
                  segment({ ...terms, to: `${day}-14`, salaryMinor: salary(), scheduledDays: scheduled - secondSide }),
                  segment({ ...terms, from: `${day}-15`, contractVersionId: 'v2', salaryMinor: salary(), scheduledDays: secondSide, absentDays: scheduled - worked }),
              ]
            : [segment({ ...terms, salaryMinor: salary(), scheduledDays: scheduled, absentDays: scheduled - worked })],
        time,
        sickness: sick > 0
            ? [{ absenceIds: ['a1'], onsetOn: earlier ? '2026-06-30' : `${day}-02`, employerDays, fundDays: sick - employerDays, onsetMonthDailyGrossMinor: r.int(1_000, 30_000),
                 onsetMonthAgreed: { monthlyMinor: r.int(20_000, 600_000), scheduledDays: r.int(18, 23) } }]
            : [],
        // 2026 has no rules for food vouchers; `rules-2027.test.ts` holds them.
        components: PAY_COMPONENT_KINDS.filter((kind) => r.chance(0.2) && kind !== 'FOOD_VOUCHER').map((kind) => component(kind, r.int(0, 60_000))),
        leaveDailyMinor: r.chance(0.5) ? r.int(1_000, 30_000) : null,
        leaveBaseMonthDays: r.chance(0.5) ? r.int(18, 23) : null,
        unusedLeaveDays: r.chance(0.1) ? r.int(1, 20) : 0,
    };
}

const r = random(20260723);
const months = Array.from({ length: 3_000 }, () => {
    const input = someMonth(r);
    const profile = someProfile(r);
    return { input, profile, outcome: outcomeOf(input, profile) };
});
const calculated = months.flatMap((m) => (m.outcome.kind === 'CALCULATED' ? [{ ...m, figures: m.outcome.figures }] : []));

const lines = (f: PayslipFigures, section: string) => f.lines.filter((l) => l.section === section).reduce((n, l) => n + l.amountMinor, 0);

describe('every payslip', () => {
    it('is calculated, unless the deductions are more than the pay', () => {
        expect([...new Set(months.flatMap((m) => (m.outcome.kind === 'ISOLATED' ? [m.outcome.isolation] : [])))]).toEqual(['NET_NEGATIVE']);
        expect(calculated.length).toBeGreaterThan(2_500);
        // The population holds the hard cases.
        const countOf = (of: (m: (typeof calculated)[number]) => boolean) => calculated.filter(of).length;
        expect(countOf((m) => m.input.segments.length > 1)).toBeGreaterThan(200);
        expect(countOf((m) => m.input.sickness.length > 0)).toBeGreaterThan(200);
        expect(countOf((m) => m.figures.notices.includes('BASE_RAISED_TO_FLOOR'))).toBeGreaterThan(200);
        expect(countOf((m) => m.figures.totals.insurableBaseMinor === rules(m.input.periodCode).maximumBaseMinor)).toBeGreaterThan(200);
    });

    it('is net = gross - contributions - tax - deductions, and cost = net + everything owed', () => {
        for (const { figures: f } of calculated) {
            const t = f.totals;
            expect(t.netPayMinor).toBe(t.cashGrossMinor - t.employeeContributionsMinor - t.incomeTaxMinor - t.netDeductionsMinor);
            const owed = f.funds.reduce((n, x) => n + x.employerMinor + x.employeeMinor, 0) + t.incomeTaxMinor + t.netDeductionsMinor;
            expect(t.employerCostMinor).toBe(t.netPayMinor + owed);
            expect(t.cashGrossMinor + t.employerContributionsMinor).toBe(t.employerCostMinor);
        }
    });

    it('has lines that add up to its totals, all whole cents and none negative', () => {
        for (const { figures: f } of calculated) {
            expect(lines(f, 'EARNINGS')).toBe(f.totals.cashGrossMinor + f.totals.benefitsInKindMinor);
            expect(lines(f, 'EMPLOYEE_CONTRIBUTION')).toBe(f.totals.employeeContributionsMinor);
            expect(lines(f, 'EMPLOYER_CONTRIBUTION')).toBe(f.totals.employerContributionsMinor);
            expect(lines(f, 'DEDUCTION')).toBe(f.totals.netDeductionsMinor);
            expect(f.lines.every((l) => Number.isSafeInteger(l.amountMinor) && l.amountMinor >= 0)).toBe(true);
            expect(new Set(f.lines.map((l) => l.key)).size).toBe(f.lines.length);
        }
    });

    it('rounds each contribution and the tax once, half up, from the base it names', () => {
        let moved = 0;
        for (const { figures: f, input } of calculated) {
            const state = ['PENSIONS', 'SICKNESS_MATERNITY', 'UNEMPLOYMENT'];
            const older = input.worker.cohort === 'BORN_BEFORE_1960';
            for (const [side, bp] of [['EMPLOYEE', older ? 1_058 : 838], ['EMPLOYER', older ? 1_372 : 1_092]] as const) {
                const paid = f.lines.filter((x) => x.section === `${side}_CONTRIBUTION`);
                const own = (l: (typeof paid)[number]) => share(Number(l.operands.baseMinor), Number(l.operands.rateBp));
                const together = paid.filter((l) => state.includes(String(l.operands.fund)));
                for (const l of paid.filter((x) => !together.includes(x))) expect(l.amountMinor).toBe(own(l));
                // What a declaration recomputes: one contribution at the combined rate.
                expect(together.reduce((n, l) => n + l.amountMinor, 0)).toBe(share(f.totals.insurableBaseMinor, bp));
                for (const l of together) {
                    expect(Math.abs(l.amountMinor - own(l))).toBeLessThanOrEqual(1);
                    expect('togetherMinor' in l.operands).toBe(l.amountMinor !== own(l));
                    if (l.amountMinor !== own(l)) moved++;
                }
            }
            expect(f.totals.incomeTaxMinor).toBe(share(f.totals.taxBaseMinor, 1_000));
            expect(f.totals.insurableBaseMinor).toBeLessThanOrEqual(rules(input.periodCode).maximumBaseMinor);
        }
        expect(moved).toBeGreaterThan(200);
    });

    it('is the same twice, and after its input went through storage', () => {
        for (const { input, profile, outcome } of months) {
            expect(outcomeOf(input, profile)).toEqual(outcome);
            const stored = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(input).reverse()))) as PayrollInput;
            expect(JSON.stringify(outcomeOf(stored, profile))).toBe(JSON.stringify(outcome));
        }
    });
});

describe('every run', () => {
    const people = calculated.filter((m) => m.input.periodCode === JULY).map((m, i) => ({ employmentId: `p${i}`, figures: m.figures }));
    const dates = { periodCode: JULY, withholdingOn: '2026-08-05' };
    const failures = (slips: readonly PaySlipAmounts[]) => {
        const run = sumPayAmounts(slips);
        const journal = planPayrollJournal(run, JULY);
        const input = { slips, run, liabilities: runLiabilities(run), journal, declarations: declarationSource(slips, run, dates), ...dates };
        return { journal, failed: reconcilePayRun(input).checks.filter((c) => !c.ok).map((c) => c.code) };
    };

    it('adds up to its journal, whoever is in it', () => {
        for (let i = 0; i + 12 <= people.length; i += 12) {
            const { journal, failed } = failures(people.slice(i, i + 12).map((p) => ({ employmentId: p.employmentId, totals: p.figures.totals, funds: p.figures.funds })));
            expect(failed).toEqual([]);
            expect(journal.every((l) => l.debitMinor >= 0 && l.creditMinor >= 0 && (l.debitMinor === 0) !== (l.creditMinor === 0))).toBe(true);
        }
    });

    it('is corrected exactly once: the original and its corrections are the month as it is now', () => {
        for (let i = 0; i + 2 < people.length; i += 3) {
            const [a, b, c] = [people[i].figures, people[i + 1].figures, people[i + 2].figures];
            const one = payslipDelta(b, [a]);
            const two = payslipDelta(c, [a, amountsOfDelta(one)]);
            expect(sumPayAmounts([a, amountsOfDelta(one), amountsOfDelta(two)]).totals).toEqual(c.totals);
            expect(isZeroDelta(payslipDelta(c, [a, amountsOfDelta(one), amountsOfDelta(two)]))).toBe(true);
            expect(failures([{ employmentId: 'x', ...amountsOfDelta(two) }]).failed).toEqual([]);
        }
    });
});
