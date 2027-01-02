/**
 * НАП's declarations 1 and 6 worked out (Inflect Business P24.1), against an
 * example calculated by hand: October 2026, 22 working days, an accident rate
 * of 0.4%, and two made-up people. A earns 1,500.00 for a full month. B earns
 * 1,200.00 and is sick for five working days, two paid by the employer.
 */
import { composeDeclaration, type ComposeInput } from '@/lib/erp/declarations/compose';
import { ZERO_D6, type D1Record, type D6Amounts, type D6Column } from '@/lib/erp/declarations/contract';
import { columnFreeUntil, declarationDueOn, lateAccrualDueOn, recordFreeUntil, refileDueOn } from '@/lib/erp/declarations/deadlines';
import { acceptedColumns, acceptedRecords, planColumns, planRecords, sumD6 } from '@/lib/erp/declarations/plan';
import { activityCodeOf, buildRecord, contributionsOf, divideName, type RecordPerson } from '@/lib/erp/declarations/record';
import { columnSheet, recordFields } from '@/lib/erp/declarations/sheet';
import { runLiabilities } from '@/lib/erp/payroll/posting';
import type { PayrollInput } from '@/lib/erp/payroll/types';
import { component, days, figuresOf, january, JANUARY, july, PROFILE, PROFILE_2027, segment } from '../payroll/fixtures';

const OCTOBER = '2026-10';
const profile = { ...PROFILE, workAccidentBp: 40 };
const person = (n: string): RecordPerson => ({ statutoryName: `Синтетичен Пробен ${n}`, identifierKind: 'EGN', personalIdentifier: `SYN00000${n.codePointAt(0)}`, nameParts: null });
const october = (id: string, over: Partial<PayrollInput>): PayrollInput =>
    july({ employmentId: id, periodCode: OCTOBER, monthScheduledDays: 22, segments: [segment({ from: '2026-10-01', to: '2026-10-31', scheduledDays: 22, salaryMinor: 150_000 })], time: { REGULAR: days(22) }, ...over });
const a = october('a', {});
const b = october('b', {
    segments: [segment({ from: '2026-10-01', to: '2026-10-31', scheduledDays: 22, absentDays: 5, salaryMinor: 120_000 })], time: { REGULAR: days(17), SICKNESS: days(5) },
    sickness: [{ absenceIds: ['s'], onsetOn: '2026-10-12', employerDays: 2, fundDays: 3, onsetMonthDailyGrossMinor: null }],
});
const outcome = (input: PayrollInput, who: RecordPerson | null = person(input.employmentId === 'a' ? 'Алфов' : 'Бетов')) =>
    buildRecord({ periodLabel: input.periodCode, employerId: '123456786', activityRow: '64', profile, input, figures: figuresOf(input, profile), person: who });
const recordOf = (input: PayrollInput): D1Record => {
    const made = outcome(input);
    if (!made.record) throw new RangeError(made.problems.join());
    return made.record;
};
const payrollOf = (...inputs: PayrollInput[]): D6Amounts => sumD6(inputs.map((i) => {
    const owed = new Map(runLiabilities(figuresOf(i, profile)).map((l) => [l.liability, l.amountMinor]));
    return {
        stateInsuranceMinor: owed.get('STATE_INSURANCE') ?? 0, universalPensionMinor: owed.get('SUPPLEMENTARY_PENSION') ?? 0, professionalPensionMinor: owed.get('PROFESSIONAL_PENSION') ?? 0,
        healthInsuranceMinor: owed.get('HEALTH_INSURANCE') ?? 0, incomeTaxMinor: owed.get('INCOME_TAX') ?? 0,
    };
}));

const month = (over: Partial<ComposeInput> = {}): ComposeInput => ({
    kind: 'CONTRIBUTIONS', periodLabel: OCTOBER, today: '2026-11-05', runs: [{ runKind: 'REGULAR', accrualOn: '2026-10-30' }],
    people: [a, b].map((i) => ({ employmentId: i.employmentId, outcome: outcome(i) })), leftOut: [], payroll: payrollOf(a, b), voucherTax: false, runWaiting: false, filedRecords: [], filedColumns: [],
    increaseBasis: null, permitted: false, ...over,
});
const codes = (c: ReturnType<typeof composeDeclaration>) => c.findings.map((f) => f.code);

describe('declaration 1', () => {
    it('states a full month', () => {
        expect(recordOf(a)).toMatchObject({
            personIdKind: '0', insuredType: '01', familyName: 'АЛФОВ', initials: 'СП', activityCode: '6201', activityRow: '64', startDay: null, endDay: null,
            insuredDays: 22, agreedDailyHours: 8, paidDays: 22, fundSickDays: 0, employerSickDays: 0, hours: 176, overtimeHours: 0, sickHealthIncomeMinor: 0, sickHealthRateBp: 0,
            insurableIncomeMinor: 150_000, stateEmployerBp: 1_092, stateEmployeeBp: 838, healthEmployerBp: 480, healthEmployeeBp: 320, accidentBp: 40, pensionFundEmployerBp: 280,
            pensionFundEmployeeBp: 220, taxableIncomeMinor: 150_000, incomeTaxMinor: 12_933, netPayMinor: 116_397,
        });
    });

    it('keeps the income the fund pays for apart from the insured income', () => {
        expect(recordOf(b)).toMatchObject({
            insuredDays: 22, paidDays: 17, fundSickDays: 3, employerSickDays: 2, hours: 136, sickHealthIncomeMinor: 8_457, sickHealthRateBp: 480,
            insurableIncomeMinor: 100_363, taxableIncomeMinor: 100_363, incomeTaxMinor: 8_653, netPayMinor: 77_880,
        });
    });

    it('gives the law\'s contributions, each side rounded once', () => {
        expect(contributionsOf(recordOf(a))).toEqual({ ...ZERO_D6, stateInsuranceMinor: 29_550, universalPensionMinor: 7_500, healthInsuranceMinor: 12_000 });
        expect(contributionsOf(recordOf(b))).toEqual({ ...ZERO_D6, stateInsuranceMinor: 19_771, universalPensionMinor: 5_018, healthInsuranceMinor: 8_435 });
    });

    it('says what is missing by name, and writes nothing in its place', () => {
        expect(outcome(a, null).problems).toEqual(['IDENTITY_MISSING']);
        expect(outcome(a, { ...person('x'), statutoryName: 'Синтетичен Алфов' }).problems).toEqual(['NAME_NOT_DIVIDED']);
        expect(outcome(a, { ...person('x'), statutoryName: 'Синтетичен Алфов', nameParts: { familyName: 'АЛФОВ', initials: 'С' } }).record?.initials).toBe('С');
        const latin = { ...person('x'), statutoryName: 'John Peter Smith' };
        expect(outcome(a, latin).problems).toEqual(['NAME_NOT_DIVIDED']);
        expect(outcome(a, { ...latin, nameParts: { familyName: 'SMITH', initials: 'JP' } }).problems).toEqual(['NAME_NOT_DIVIDED']);
        expect(outcome(a, { ...latin, nameParts: { familyName: 'СМИТ', initials: 'ДП' } }).record?.familyName).toBe('СМИТ');
        const mining = { ...a, worker: { ...a.worker, category: 'I' as const } };
        expect(buildRecord({ periodLabel: OCTOBER, employerId: '1', activityRow: null, profile, input: mining, figures: figuresOf(a, profile), person: person('Алфов') }).problems).toEqual(['WORKER_NOT_SUPPORTED', 'ACTIVITY_ROW_MISSING']);
        const short = { ...b, time: { REGULAR: days(17), SICKNESS: days(4) } };
        expect(buildRecord({ periodLabel: OCTOBER, employerId: '1', activityRow: '64', profile, input: short, figures: figuresOf(b, profile), person: person('Бетов') }).problems).toEqual(['DAYS_DO_NOT_ADD_UP']);
        expect([divideName('Анна-Мария Иванова Петрова-Колева'), divideName('Ж. П. Петров'), activityCodeOf('62.01'), activityCodeOf('A62')]).toEqual([
            { familyName: 'ПЕТРОВА-КОЛЕВА', initials: 'АИ' }, null, '6201', null,
        ]);
    });
});

describe('January 2027, by itself', () => {
    // 20 working days. By hand, from the law's figures: 1,500.00 with 200.00 of vouchers; 1,800.00 with two children; 3,500.00 over the ceiling of 2,400.00.
    const at = (id: string, salaryMinor: number, over: Partial<PayrollInput> = {}) =>
        january({ employmentId: id, segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, salaryMinor })], worker: { ...january().worker, occupationGroup: '2' }, ...over });
    const people = [
        at('v', 150_000, { components: [component('FOOD_VOUCHER', 20_000)] }),
        at('k', 180_000, { reliefs: { statementId: 's', children: 2, disabledChildren: 0, reducedCapacity: false } }),
        at('m', 350_000),
    ];
    const figures = people.map((i) => figuresOf(i, PROFILE_2027));
    const records = people.map((input, n) => buildRecord({
        periodLabel: JANUARY, employerId: '123456786', activityRow: '64', profile: PROFILE_2027, input, figures: figures[n], person: person(['Алфов', 'Бетов', 'Гамов'][n]),
    }));
    const owedBy = (f: (l: string) => boolean) => figures.flatMap((x) => runLiabilities(x)).filter((l) => f(l.liability)).reduce((n, l) => n + l.amountMinor, 0);
    const input = (kind: ComposeInput['kind']) => month({
        kind, periodLabel: JANUARY, today: '2027-02-10', runs: [{ runKind: 'REGULAR', accrualOn: '2027-01-31' }], voucherTax: true,
        people: kind === 'TAX' ? [] : people.map((i, n) => ({ employmentId: i.employmentId, outcome: records[n] })),
        payroll: {
            stateInsuranceMinor: owedBy((l) => l === 'STATE_INSURANCE'), universalPensionMinor: owedBy((l) => l === 'SUPPLEMENTARY_PENSION'), professionalPensionMinor: 0,
            healthInsuranceMinor: owedBy((l) => l === 'HEALTH_INSURANCE'), incomeTaxMinor: owedBy((l) => l === 'INCOME_TAX'),
        },
    });

    it('states each person on the new ceiling, with the relief already in the tax', () => {
        expect(records.map((x) => x.problems)).toEqual([[], [], []]);
        expect(records.map(({ record }) => [record?.insuredDays, record?.hours, record?.insurableIncomeMinor, record?.taxableIncomeMinor, record?.incomeTaxMinor])).toEqual([
            [20, 160, 150_000, 150_000, 12_933], [20, 160, 180_000, 180_000, 7_186], [20, 160, 240_000, 350_000, 31_693],
        ]);
    });

    it('adds up to what January owes, and keeps the voucher tax out of both', () => {
        // State insurance 19.7%, the universal pension fund 5% and health 8% of 5,700.00, each side rounded for each person.
        const contributions = composeDeclaration(input('CONTRIBUTIONS'));
        expect(codes(contributions)).toEqual([]);
        expect(contributions.columns.map((c) => c.amounts)).toEqual([{ ...ZERO_D6, stateInsuranceMinor: 112_290, universalPensionMinor: 28_500, healthInsuranceMinor: 45_600 }]);
        expect([contributions.dueOn, contributions.payBy]).toEqual(['2027-02-25', '2027-02-25']);
        const tax = composeDeclaration(input('TAX'));
        expect(codes(tax)).toEqual(['VOUCHER_TAX_APART']);
        expect(tax.columns.map((c) => c.amounts)).toEqual([{ ...ZERO_D6, incomeTaxMinor: 12_933 + 7_186 + 31_693 }]);
        // 684 cents are owed for the vouchers, and no column holds them.
        expect(owedBy((l) => l === 'VOUCHER_TAX')).toBe(684);
    });
});

describe('a month put together', () => {
    it('ties both people, declaration 6 and the payroll to the cent', () => {
        const made = composeDeclaration(month());
        expect(codes(made)).toEqual([]);
        expect(made.records.map((r) => [r.employmentId, r.recordCode])).toEqual([['a', 'INITIAL'], ['b', 'INITIAL']]);
        expect(made.columns).toEqual([{
            columnMonth: OCTOBER, paymentCode: '5', columnDay: '2026-10-31', columnCode: 'REGULAR',
            amounts: { ...ZERO_D6, stateInsuranceMinor: 49_321, universalPensionMinor: 12_518, healthInsuranceMinor: 20_435 },
        }]);
        expect([made.dueOn, made.payBy]).toEqual(['2026-11-25', '2026-11-25']);
        const tax = composeDeclaration(month({ kind: 'TAX', people: [] }));
        expect(tax.records).toEqual([]);
        expect(tax.columns).toEqual([{ columnMonth: OCTOBER, paymentCode: '8', columnDay: '2026-10-31', columnCode: 'REGULAR', amounts: { ...ZERO_D6, incomeTaxMinor: 21_586 } }]);
    });

    it('one cent anywhere is a blocker naming the liability', () => {
        const owed = payrollOf(a, b);
        const made = composeDeclaration(month({ payroll: { ...owed, healthInsuranceMinor: owed.healthInsuranceMinor + 1 } }));
        expect(made.findings).toEqual([{ code: 'PAYROLL_DIFFERS', severity: 'BLOCKER', liability: 'HEALTH_INSURANCE' }]);
    });

    it('names whoever is missing, left out or declared twice', () => {
        const people = [{ employmentId: 'a', outcome: outcome(a) }, { employmentId: 'b', outcome: outcome(b, null) }];
        expect(composeDeclaration(month({ people })).findings).toEqual([{ code: 'IDENTITY_MISSING', severity: 'BLOCKER', employmentId: 'b' }]);
        expect(codes(composeDeclaration(month({ leftOut: ['c'], runWaiting: true, today: '2026-11-26' })))).toEqual(['PERSON_LEFT_OUT', 'PAY_RUN_WAITING', 'OVERDUE']);
        const twice = [{ employmentId: 'a', outcome: outcome(a) }, { employmentId: 'z', outcome: outcome(a) }];
        expect(codes(composeDeclaration(month({ people: twice, payroll: payrollOf(a, a) })))).toEqual(['SAME_PERSON_TWICE', 'SAME_PERSON_TWICE']);
    });
});

describe('after the authority answered', () => {
    const first = composeDeclaration(month());
    const filed = (took: readonly string[], columns: boolean) => ({
        filedRecords: first.records.map((r) => ({ ...r, accepted: took.includes(r.employmentId) })), filedColumns: first.columns.map((c) => ({ ...c, accepted: columns })),
    });

    it('files only the refused person again, and no declaration 6 when its totals stand', () => {
        const again = composeDeclaration(month(filed(['a'], true)));
        expect(again.records.map((r) => [r.employmentId, r.recordCode])).toEqual([['b', 'INITIAL']]);
        expect(again.columns).toEqual([]);
        // The month still owes the whole, so nothing more is paid.
        expect(again.owed).toEqual(first.owed);
    });

    it('files both forms again after the whole file was refused, and nothing once all is accepted', () => {
        const again = composeDeclaration(month(filed([], false)));
        expect([again.records.length, again.columns.length]).toEqual([2, 1]);
        const none = composeDeclaration(month(filed(['a', 'b'], true)));
        expect([none.records.length, none.columns.length]).toEqual([0, 0]);
    });

    it('corrects a person who earned less with their whole record and the column\'s full lower amounts', () => {
        const less = october('b', { segments: [segment({ from: '2026-10-01', to: '2026-10-31', scheduledDays: 22, salaryMinor: 100_000 })] });
        const people = [{ employmentId: 'a', outcome: outcome(a) }, { employmentId: 'b', outcome: outcome(less, person('Бетов')) }];
        const made = composeDeclaration(month({ ...filed(['a', 'b'], true), people, payroll: payrollOf(a, less), runs: [{ runKind: 'REGULAR', accrualOn: '2026-10-30' }, { runKind: 'DELTA', accrualOn: '2026-11-10' }] }));
        expect(made.records.map((r) => [r.employmentId, r.recordCode])).toEqual([['b', 'CORRECTION']]);
        expect(made.columns).toHaveLength(1);
        expect(made.columns[0]).toMatchObject({ columnCode: 'CORRECTION', columnDay: '2026-10-31', amounts: made.owed });
    });

    it('asks what more pay found after the 25th is, and files it on its own clock', () => {
        const more = october('b', { segments: [segment({ from: '2026-10-01', to: '2026-10-31', scheduledDays: 22, salaryMinor: 160_000 })] });
        const later = {
            ...filed(['a', 'b'], true), people: [{ employmentId: 'a', outcome: outcome(a) }, { employmentId: 'b', outcome: outcome(more, person('Бетов')) }], payroll: payrollOf(a, more),
            runs: [{ runKind: 'REGULAR' as const, accrualOn: '2026-10-30' }, { runKind: 'DELTA' as const, accrualOn: '2026-12-10' }], today: '2026-12-15',
        };
        expect(codes(composeDeclaration(month(later)))).toEqual(['INCREASE_BASIS_NEEDED']);
        const added = composeDeclaration(month({ ...later, increaseBasis: 'ADDITIONAL_INCOME' }));
        expect(added.columns.map((c) => [c.columnCode, c.paymentCode, c.columnDay])).toEqual([['REGULAR', '6', '2026-12-10']]);
        // Filed by the end of the month it was accrued in, paid by the 25th after it.
        expect([added.dueOn, added.payBy]).toEqual(['2026-12-31', '2027-01-25']);
        expect(composeDeclaration(month({ ...later, increaseBasis: 'PAY_FOR_MONTH' })).columns.map((c) => [c.paymentCode, c.columnDay])).toEqual([['5', '2026-12-31']]);
    });

    it('deletes a record filed under the wrong number, and files it new', () => {
        const right = outcome(b, { ...person('Бетов'), personalIdentifier: 'SYN0000099' });
        const made = composeDeclaration(month({ ...filed(['a', 'b'], true), people: [{ employmentId: 'a', outcome: outcome(a) }, { employmentId: 'b', outcome: right }] }));
        expect(made.records.map((r) => [r.employmentId, r.recordCode, r.record.personId])).toEqual([['b', 'DELETION', `SYN00000${'Б'.codePointAt(0)}`], ['b', 'INITIAL', 'SYN0000099']]);
    });

    it('keeps a wrong number on the list until its own deletion is taken', () => {
        const wrong = outcome(b).record!;
        const right = outcome(b, { ...person('Бетов'), personalIdentifier: 'SYN0000099' }).record!;
        const took = (deletion: boolean, initial: boolean) => acceptedRecords([
            { employmentId: 'b', recordCode: 'INITIAL', record: wrong, accepted: true },
            { employmentId: 'b', recordCode: 'DELETION', record: wrong, accepted: deletion },
            { employmentId: 'b', recordCode: 'INITIAL', record: right, accepted: initial },
        ]);
        const plan = (deletion: boolean, initial: boolean) => planRecords(new Map([['b', right]]), took(deletion, initial)).map((r) => [r.recordCode, r.record.personId]);
        expect([plan(false, true), plan(true, false), plan(false, false), plan(true, true)]).toEqual([
            [['DELETION', wrong.personId]], [['INITIAL', right.personId]], [['DELETION', wrong.personId], ['INITIAL', right.personId]], [],
        ]);
    });

    it('needs the authority\'s permission after the last free day', () => {
        expect(codes(composeDeclaration(month({ ...filed(['a'], true), today: '2027-05-01' })))).toEqual(['PERMISSION_NEEDED', 'OVERDUE']);
        expect(codes(composeDeclaration(month({ ...filed(['a'], true), today: '2027-05-01', permitted: true })))).toEqual(['OVERDUE']);
    });
});

describe('the columns of declaration 6', () => {
    const key = { columnMonth: OCTOBER, paymentCode: '5' as const, columnDay: '2026-10-31' };
    const late = { ...key, columnDay: '2026-11-30' };
    const state = (minor: number, health = 0): D6Amounts => ({ ...ZERO_D6, stateInsuranceMinor: minor, healthInsuranceMinor: health });
    const column = (at: typeof key, amounts: D6Amounts, columnCode: 'REGULAR' | 'CORRECTION' = 'REGULAR'): D6Column & { accepted: boolean } => ({ ...at, columnCode, amounts, accepted: true });

    it('takes less from the newest column first, then the one before', () => {
        const held = acceptedColumns([column(key, state(1_000)), column(late, state(300))]);
        expect(planColumns(state(600), held, late).columns.map((c) => [c.columnDay, c.columnCode, c.amounts.stateInsuranceMinor])).toEqual([
            ['2026-11-30', 'CORRECTION', 0], ['2026-10-31', 'CORRECTION', 600],
        ]);
    });
    it('raises one amount and lowers another in two columns, neither negative', () => {
        const made = planColumns(state(1_200, 50), acceptedColumns([column(key, state(1_000, 80))]), late).columns;
        expect(made).toEqual([{ ...key, columnCode: 'CORRECTION', amounts: state(1_000, 50) }, { ...late, columnCode: 'REGULAR', amounts: state(200) }]);
    });
    it('does not guess which of two columns a correction would replace', () => {
        const held = acceptedColumns([column(key, state(1_000)), column(key, state(100))]);
        expect(held).toEqual([{ ...key, amounts: state(1_100), parts: 2 }]);
        expect(planColumns(state(900), held, late).problem).toBe('COLUMN_STATED_TWICE');
        expect(acceptedColumns([column(key, state(1_000)), column(key, state(100)), column(key, state(900), 'CORRECTION')])).toEqual([{ ...key, amounts: state(900), parts: 1 }]);
    });
    it('refuses a negative total', () => {
        expect(planColumns(state(-1), [], key)).toEqual({ columns: [], problem: 'NEGATIVE_AMOUNT' });
    });
});

it('counts every deadline on its own clock', () => {
    // Pay earned in July and withheld in August: contributions by 25 August, tax by 25 September.
    expect([declarationDueOn('CONTRIBUTIONS', '2026-07'), declarationDueOn('TAX', '2026-08')]).toEqual(['2026-08-25', '2026-09-25']);
    expect([lateAccrualDueOn('2026-09-03'), recordFreeUntil('2026-12'), columnFreeUntil('2026-11-30'), refileDueOn('2026-12-29')]).toEqual(['2026-09-30', '2027-04-30', '2027-01-31', '2027-01-05']);
});

it('lists a record and the columns as the forms do', () => {
    const fields = recordFields(recordOf(b), 'INITIAL', 'bg');
    expect(fields.find((f) => f.item === '17')).toEqual({ item: '17', label: 'Доход за здравни вноски при болест', value: '84.57' });
    expect(fields.find((f) => f.item === '22')?.value).toBe('19.30');
    expect(columnSheet(composeDeclaration(month()).columns, 'en')[1]).toEqual(['regular', '5', '10.2026', '493.21', '125.18', '0.00', '204.35', '0.00', '31.10.2026']);
});

it('plans nothing over the same records in another key order', () => {
    const held = recordOf(a);
    const shuffled = Object.fromEntries(Object.entries(held).reverse()) as unknown as D1Record;
    expect(planRecords(new Map([['a', held]]), new Map([['a', [shuffled]]]))).toEqual([]);
});
