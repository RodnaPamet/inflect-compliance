/**
 * P32.3 — THE YEAR'S TAX, BY THE LAW'S OWN RULES (Inflect Business). Pure:
 * what payslips add up to over a year, what the main employer settles, what
 * the statement of чл. 73, ал. 6 then holds, and what has to be paid. Every
 * name and identifier here is made up.
 */
import { checkOfficialXml } from '@/lib/erp/official/open.server';
import { certificateModel, renderIncomeCertificate } from '@/lib/erp/hr/year-end/certificate';
import { NO_MONTHLY_RELIEF, type PayrollYear, type YearFacts, type YearFigures } from '@/lib/erp/hr/year-end/contract';
import { yearDuties } from '@/lib/erp/hr/year-end/duties';
import { EMPTY_PAYROLL_YEAR, payrollYearOf } from '@/lib/erp/hr/year-end/payroll-year';
import { yearRulesOf } from '@/lib/erp/hr/year-end/rules';
import { settleYear, type SettleInput } from '@/lib/erp/hr/year-end/settle';
import { acceptedPeople, movedFits, planStatement, statedOf, statementTotals, writeYearStatement, type StatementPerson } from '@/lib/erp/hr/year-end/statement';
import type { PayslipFigures } from '@/lib/erp/payroll/types';

const PAPER = '2026-12-10';
const facts = (more: Partial<YearFacts> = {}): YearFacts => ({
    firstName: 'Синтетична', middleName: 'Тестова', familyName: 'Първа', mainEmployer: true, statementReference: 'SYN-1', debts: 'NONE', debtsPaperOn: PAPER, capacity: null, insurance: null, lifeHealth: null,
    retirement: null, donations: null, children: null, disabledChildren: null, otherEmployers: [], untaxed: [], typedReliefs: null, sickPay: null, rounding: 'EXACT', ...more,
});
const paid = (taxableMinor: number, taxMinor: number, contributionsMinor = 0, more: Partial<PayrollYear> = {}): PayrollYear => ({ ...EMPTY_PAYROLL_YEAR, taxableMinor, taxMinor, contributionsMinor, ...more });
const input = (payroll: PayrollYear, f: Partial<YearFacts> = {}, more: Partial<SettleInput> = {}): SettleInput => ({
    rules: yearRulesOf(2026)!, today: '2027-01-10', facts: facts(f), payroll, employer: { id: '123456786', name: 'Синтетика ООД' },
    person: { statutoryName: 'Синтетична  Тестова Първа', identType: 0, identifier: '8001010000' }, employedAtYearEnd: true,
    runs: { waiting: false, leftOut: false, datesSplit: false, unposted: false, monthsMissing: false, decemberMissing: false, count: 12 }, settledBefore: false, ...more,
});
const codes = (s: ReturnType<typeof settleYear>, severity = 'BLOCKER') => s.findings.filter((f) => f.severity === severity).map((f) => f.code);
const settled = (i: SettleInput): YearFigures => {
    const s = settleYear(i);
    expect(codes(s)).toEqual([]);
    return s.figures!;
};
const other = { employerId: '131313131', name: 'Друг работодател', taxableMinor: 500_000, contributionsMinor: 60_000, abroadMinor: 0, taxMinor: 44_000, capacityMinor: 0, insuranceMinor: 0, lifeHealthMinor: 0, reference: 'SYN-45' };

describe('the year out of payslips', () => {
    const slip = (taxableCashMinor: number, taxMinor: number, lines: PayslipFigures['lines'] = []): PayslipFigures => ({
        engine: 'payroll-engine/2', rulesetCode: 'X', funds: [], notices: [], carry: { dailyGrossMinor: null, leaveDailyMinor: null },
        totals: { cashGrossMinor: 0, benefitsInKindMinor: 0, insurableBaseMinor: 0, employeeContributionsMinor: 10, employerContributionsMinor: 0, taxBaseMinor: 0, incomeTaxMinor: taxMinor, netDeductionsMinor: 0, netPayMinor: 0, employerCostMinor: 0 },
        lines: [...lines, { key: 'tax-base', section: 'TAX', code: 'TAX_BASE', amountMinor: 0, operands: { taxableCashMinor, taxableBenefitsMinor: 0, employeeContributionsMinor: 10, reliefMinor: lines.filter((l) => l.code.endsWith('RELIEF')).reduce((n, l) => n + l.amountMinor, 0) }, rule: null, sourceId: null }],
    });
    it('keeps the sick pay payroll left untaxed apart from the sick pay it taxed', () => {
        const sick = { key: 'sick-pay:2027-01-12', section: 'EARNINGS', code: 'EMPLOYER_SICK_PAY', amountMinor: 300, operands: {}, rule: null, sourceId: null } as const;
        const taxed = slip(1000, 90, [sick]);
        const untaxed = { ...taxed, lines: taxed.lines.map((l) => (l.key === 'tax-base' ? { ...l, operands: { ...l.operands, untaxedSickPayMinor: 300 } } : l)) };
        const yearOf = (figures: PayslipFigures) => payrollYearOf([{ employmentId: 'e', periodCode: '2027-01', sequence: 0, counts: true, figures }]);
        expect(yearOf(taxed)).toMatchObject({ taxableMinor: 1000, sickPayMinor: 300, untaxedSickPayMinor: 0 });
        expect(yearOf(untaxed)).toMatchObject({ taxableMinor: 1000, sickPayMinor: 0, untaxedSickPayMinor: 300 });
    });
    it('counts a correction once, in the year it was paid in', () => {
        const slips = [
            { employmentId: 'e', periodCode: '2026-01', sequence: 0, counts: true, figures: slip(1000, 90) },
            { employmentId: 'e', periodCode: '2026-01', sequence: 1, counts: true, figures: slip(1500, 140) },
            { employmentId: 'e', periodCode: '2026-02', sequence: 0, counts: true, figures: slip(1000, 90) },
            { employmentId: 'e', periodCode: '2026-02', sequence: 1, counts: false, figures: slip(5000, 490) },
        ];
        expect(payrollYearOf(slips)).toMatchObject({ taxableMinor: 2500, taxMinor: 230, contributionsMinor: 20 });
        // The next year holds only what its own correction added.
        expect(payrollYearOf(slips.map((s) => ({ ...s, counts: !s.counts })))).toMatchObject({ taxableMinor: 4000, taxMinor: 400, contributionsMinor: 0 });
    });
    it('tells the reliefs used in advance apart, and leaves a typed amount unnamed', () => {
        const line = (key: string, code: string, amountMinor: number, operands = {}) => ({ key, section: 'TAX' as const, code, amountMinor, operands, rule: null, sourceId: null });
        const y = payrollYearOf([{ employmentId: 'e', periodCode: '2027-01', sequence: 0, counts: true, figures: slip(900, 1, [line('relief:capacity', 'REDUCED_CAPACITY_RELIEF', 440), line('relief:children', 'CHILD_RELIEF', 450, { childrenMinor: 416, disabledMinor: 1000 })]) }]);
        expect(y.reliefs).toEqual({ ...NO_MONTHLY_RELIEF, capacity: 440, children: 416, disabledChildren: 34 });
        expect(y.typedReliefMinor).toBe(0);
    });
});

describe('the settlement', () => {
    it('gives НАП\'s own example: capacity lost in May, 1 000 a month, 236.24 to return', () => {
        const f = settled(input(paid(1_200_000, 103_130), { capacity: { paperOn: PAPER } }));
        expect(f.settled).toMatchObject({ baseMinor: 1_200_000, reducedBaseMinor: 795_057, taxMinor: 79_506, differenceMinor: -23_624 });
        expect(settled(input(paid(1_200_000, 103_130), { capacity: { paperOn: PAPER }, rounding: 'WHOLE_EURO' })).settled!.differenceMinor).toBe(-23_600);
    });
    it('takes the yearly relief instead of the one used in advance, never both', () => {
        const rules = yearRulesOf(2027)!;
        const payroll = paid(3_000_000, 250_000, 400_000, { reliefs: { ...NO_MONTHLY_RELIEF, children: 499_992 } });
        const more = { rules, today: '2028-01-10' };
        const paper = '2027-12-01';
        expect(settled(input(payroll, { children: { count: 1, paperOn: paper }, debtsPaperOn: paper }, more)).settled).toMatchObject({ reducedBaseMinor: 2_100_000, taxMinor: 210_000 });
        const without = settleYear(input(payroll, {}, more));
        expect(without.figures!.settled).toMatchObject({ reducedBaseMinor: 2_600_000, taxMinor: 260_000, differenceMinor: 10_000 });
        expect(codes(without, 'WARNING')).toContain('MONTHLY_RELIEF_TAKEN_BACK');
    });
    it('adds another employer by its certificate, and owes what two small advances left', () => {
        const f = settled(input(paid(1_000_000, 80_000, 140_000), { otherEmployers: [other, { ...other, taxableMinor: 100_000, contributionsMinor: 0, taxMinor: 0 }] }));
        expect(f.incomes).toHaveLength(2);
        expect(f.incomes[1]).toMatchObject({ taxableMinor: 600_000, contributionsMinor: 60_000, taxMinor: 44_000 });
        expect(f.settled).toMatchObject({ baseMinor: 1_400_000, taxMinor: 140_000, differenceMinor: 16_000 });
        expect(codes(settleYear(input(paid(1, 0), { otherEmployers: [{ ...other, employerId: '123456786' }] })))).toEqual(['OTHER_EMPLOYER_IS_THIS_ONE']);
    });
    it('holds each relief to its share of the base and to the income there is', () => {
        const s = settleYear(input(paid(1_000_000, 100_000), {
            insurance: { amountMinor: 150_000, paperOn: PAPER }, donations: { amounts: { '01': 60_000, '02': 200_000, '03': 600_000 }, paperOn: PAPER }, children: { count: 4, paperOn: PAPER },
        }));
        expect(s.figures!.settled).toMatchObject({ reliefs: { insurance: 100_000, children: 250_000 }, donations: { '01': 50_000, '02': 150_000, '03': 450_000 }, reducedBaseMinor: 0, taxMinor: 0, differenceMinor: -100_000 });
        expect(codes(s, 'WARNING').filter((c) => c === 'RELIEF_LIMITED')).toHaveLength(5);
    });
    it('refuses a relief by the papers it lacks', () => {
        const year = paid(1_000_000, 100_000);
        expect(settleYear(input(year, { children: { count: 1, paperOn: null } }))).toMatchObject({ figures: null });
        expect(settleYear(input(year, { children: { count: 1, paperOn: null } })).findings).toContainEqual({ code: 'RELIEF_PAPER_MISSING', severity: 'BLOCKER', about: 'children' });
        expect(codes(settleYear(input(year, { capacity: { paperOn: '2026-11-29' } })))).toEqual(['RELIEF_PAPER_OUTSIDE_TERM']);
        expect(codes(settleYear(input(year, { capacity: { paperOn: '2026-11-30' } })))).toEqual([]);
        expect(codes(settleYear(input(year, { capacity: { paperOn: PAPER }, debts: null })))).toEqual(['DEBTS_STATEMENT_MISSING']);
        // Nothing claimed asks for no statement.
        expect(codes(settleYear(input(year, { debts: null, debtsPaperOn: null })))).toEqual([]);
    });
    it('settles nothing for an employer who is not the main one', () => {
        const f = settled(input(paid(400_000, 35_000, 50_000), { mainEmployer: false, rounding: null }, { employedAtYearEnd: false, today: '2026-08-01' }));
        expect(f).toMatchObject({ settled: null, withheldMinor: 35_000 });
        expect(codes(settleYear(input(paid(1, 0), { mainEmployer: false, otherEmployers: [other] })))).toEqual(['ONLY_MAIN_EMPLOYER_SETTLES']);
        expect(codes(settleYear(input(paid(1, 0), { mainEmployer: false }, { settledBefore: true })))).toEqual(['ONLY_MAIN_EMPLOYER_SETTLES']);
        expect(codes(settleYear(input(paid(1, 0), {}, { employedAtYearEnd: false, today: '2026-12-30' })))).toEqual(['NOT_EMPLOYED_AT_YEAR_END', 'YEAR_NOT_OVER']);
    });
    it('asks what nobody may guess: sick pay, untaxed money, a typed relief, the rounding', () => {
        const year = paid(1_000_000, 90_000, 0, { sickPayMinor: 10_000, exemptMinor: 5_000, typedReliefMinor: 7_000, vouchersMinor: 2_000 });
        expect(codes(settleYear(input(year, { rounding: null })))).toEqual(['TYPED_RELIEF_NOT_SORTED', 'UNTAXED_NOT_SORTED', 'SICK_PAY_NOT_DECIDED', 'ROUNDING_NOT_CHOSEN']);
        const sorted = { untaxed: [{ code: '109' as const, amountMinor: 5_000 }], typedReliefs: { ...NO_MONTHLY_RELIEF, insurance: 7_000 } };
        expect(settled(input(year, { ...sorted, sickPay: 'TAXED' }))).toMatchObject({ settled: { baseMinor: 1_000_000 }, untaxed: [{ code: '104', amountMinor: 2_000 }, { code: '109', amountMinor: 5_000 }] });
        expect(settled(input(year, { ...sorted, sickPay: 'EXEMPT' }))).toMatchObject({ settled: { baseMinor: 990_000 }, untaxed: [{ code: '104' }, { code: '107', amountMinor: 10_000 }, { code: '109' }] });
    });
    it('takes untaxed pay no form has a code for, states it nowhere and says so', () => {
        const year = paid(1_000_000, 100_000, 0, { exemptMinor: 5_000 });
        const s = settleYear(input(year, { untaxed: [{ code: '109', amountMinor: 2_000 }, { code: 'OTHER', amountMinor: 3_000 }] }));
        expect(s.figures?.untaxed).toEqual([{ code: '109', amountMinor: 2_000 }]);
        expect(s.findings).toContainEqual({ code: 'UNTAXED_NOT_STATED', severity: 'WARNING' });
    });
    it('names every state of payroll that leaves the year open', () => {
        const runs = { waiting: true, leftOut: true, datesSplit: true, unposted: true, monthsMissing: true, decemberMissing: true, count: 0 };
        const s = settleYear(input({ ...paid(-1, 0) }, { familyName: 'Втора' }, { runs, employer: { id: null, name: 'X' } }));
        expect(codes(s)).toEqual(['RUN_WAITING', 'LEFT_OUT_OF_PAYROLL', 'MONTHS_NOT_IN_PAYROLL', 'PAID_AND_TAXED_IN_DIFFERENT_YEARS', 'NOTHING_PAID', 'TAKEN_BACK_MORE_THAN_PAID', 'EMPLOYER_ID_MISSING', 'NAME_DIFFERS']);
        expect(codes(settleYear(input(paid(1, 0), {}, { person: null })))).toEqual(['IDENTIFIER_MISSING']);
        expect(yearRulesOf(2025)).toBeNull();
    });
});

describe('what the year owes', () => {
    it('sets a return larger than one month\'s tax off against the months after it', () => {
        const d = yearDuties(2026, [-50_000, 12_000, -10_000, 0], [{ month: '2027-02', taxMinor: 30_000 }, { month: '2027-01', taxMinor: 25_000 }]);
        expect(d).toMatchObject({ withholdMinor: 12_000, refundMinor: 60_000, settleBy: '2027-01-31', payBy: '2027-02-25', waitingMinor: 5_000, declare: { paymentCode: '9', month: '2026-12', taxMinor: 12_000, dueOn: '2027-02-25' } });
        expect(d.setOff).toEqual([{ month: '2027-01', taxMinor: 25_000, setOffMinor: 25_000, payMinor: 0 }, { month: '2027-02', taxMinor: 30_000, setOffMinor: 30_000, payMinor: 0 }]);
        expect(yearDuties(2026, [-1_000], [{ month: '2027-01', taxMinor: 25_000 }])).toMatchObject({ declare: null, waitingMinor: 0, setOff: [{ setOffMinor: 1_000, payMinor: 24_000 }] });
    });
});

describe('the statement', () => {
    const filer = { employerId: '123456786', name: 'Синтетика ООД', phone: '02 000 0000', email: null, representative: 'Синтетична Управителка' };
    const person = (n: number, taxableMinor = 1_000_000, moved?: number): StatementPerson => {
        const f = settled(input(paid(taxableMinor, 103_130, 120_000), { otherEmployers: [other], children: { count: 1, paperOn: PAPER } }));
        return { ...statedOf(f, moved ?? f.settled!.differenceMinor), person: { firstName: 'Синтетична', middleName: '', familyName: 'Първа', identType: 0, identifier: `80010100${String(n).padStart(2, '0')}` } };
    };
    const ten = new Map(Array.from({ length: 10 }, (_, n) => [`p${n}`, person(n)]));

    it('files everybody once, and then the one of ten who changed', () => {
        const first = planStatement(ten, new Map());
        expect(first.map((r) => r.code)).toEqual(Array(10).fill(0));
        const held = acceptedPeople([first]);
        expect(planStatement(ten, held)).toEqual([]);
        const changed = new Map([...ten, ['p3', person(3, 1_100_000)]]);
        expect(planStatement(changed, held)).toEqual([{ employeeId: 'p3', code: 1, stated: changed.get('p3') }]);
    });
    it('deletes an entry whose identifier was wrong before it files the right one', () => {
        const held = acceptedPeople([planStatement(ten, new Map())]);
        const renamed = new Map([...ten, ['p3', person(33)]]);
        const [deletion, ...rest] = planStatement(renamed, held);
        expect([deletion, rest]).toEqual([{ employeeId: 'p3', code: 8, stated: ten.get('p3') }, []]);
        expect(planStatement(renamed, acceptedPeople([planStatement(ten, new Map()), [deletion]]))).toEqual([{ employeeId: 'p3', code: 0, stated: renamed.get('p3') }]);
        const gone = new Map([...ten].filter(([id]) => id !== 'p9'));
        expect(planStatement(gone, held)).toEqual([{ employeeId: 'p9', code: 8, stated: ten.get('p9') }]);
    });
    it('writes НАП\'s layout for a main employer, another one and a deletion', () => {
        const notMain = statedOf(settled(input(paid(400_000, 35_000, 50_000, { vouchersMinor: 500, reliefs: { ...NO_MONTHLY_RELIEF, children: 10_000 } }), { mainEmployer: false, rounding: null })), 0);
        const xml = writeYearStatement(2026, filer, [{ employeeId: 'a', code: 0, stated: person(1) }, { employeeId: 'b', code: 1, stated: notMain }, { employeeId: 'c', code: 8, stated: person(2) }]);
        expect(checkOfficialXml('NAP_ART_73_6', xml)).toEqual([]);
        expect(xml).toContain('<diff18>-458.07</diff18><sum19refund>458.07</sum19refund></taxbase49><sumtaxdeducted>1013.23</sumtaxdeducted>');
        expect(xml).toContain('<taxbase49><taxreductionchildren>100.00</taxreductionchildren></taxbase49><sumtaxdeducted>350.00</sumtaxdeducted>');
        expect(xml).toContain('<incomecode>104</incomecode><employereik>123456786</employereik>');
        expect(xml.endsWith('<ident>8001010002</ident><ismainemployer>1</ismainemployer></rowsenum></part2></dec736>')).toBe(true);
    });
    it('says only what of a difference was really returned', () => {
        const xml = writeYearStatement(2026, filer, [{ employeeId: 'a', code: 0, stated: person(1, 1_000_000, 0) }]);
        expect(writeYearStatement(2026, filer, [{ employeeId: 'a', code: 0, stated: person(1, 1_000_000, -5_000) }])).toContain('<diff18>-458.07</diff18><sum19refund>50.00</sum19refund></taxbase49><sumtaxdeducted>1421.30</sumtaxdeducted>');
        expect(xml).toContain('<diff18>-458.07</diff18></taxbase49><sumtaxdeducted>1471.30</sumtaxdeducted>');
    });
    it('lets nobody\'s money pass the difference or go the other way, because НАП refuses the whole file', () => {
        // The difference is 458.07 to give back.
        expect([0, -45_807, -5_000, -45_808, 1].map((moved) => movedFits(person(1, 1_000_000, moved)))).toEqual([true, true, true, false, false]);
        expect([0, -1].map((movedMinor) => movedFits({ settled: null, movedMinor }))).toEqual([true, false]);
    });
    it('adds up what this employer paid, without the other one', () => {
        expect(statementTotals(ten.values())).toEqual({ incomeMinor: 10_000_000, contributionsMinor: 1_200_000, taxMinor: 1_031_300, untaxedMinor: 0 });
    });
});

describe('the certificate', () => {
    const made = (figures: YearFigures, movedMinor = figures.settled?.differenceMinor ?? 0) => ({ taxYear: 2026, figures, movedMinor, contentHash: 'a'.repeat(64), approvedAt: new Date('2027-01-10T00:00:00Z'), rehearsal: false });
    const at = (figures: YearFigures, no: string, moved?: number) => certificateModel(made(figures, moved)).rows.find((r) => r.no === no)!.amount;
    it('states the whole settlement for the main employer', () => {
        const f = settled(input(paid(1_200_000, 103_130), { capacity: { paperOn: PAPER } }));
        expect(['6', '7', '11.1', '16', '17', '18', '19', '20'].map((no) => at(f, no).replace(/\u00A0/g, ' '))).toEqual(['12 000,00 EUR', '4 049,43 EUR', '', '795,06 EUR', '-236,24 EUR', '0,00 EUR', '236,24 EUR', '795,06 EUR']);
        expect(at(f, '20', 0).replace(/\u00A0/g, ' ')).toBe('1 031,30 EUR');
        expect(certificateModel(made(f)).untaxed).toBeNull();
    });
    it('leaves the yearly rows empty for any other employer, and prints the untaxed form', async () => {
        const f = settled(input(paid(400_000, 35_000, 50_000, { vouchersMinor: 500 }), { mainEmployer: false, rounding: null }));
        expect(['2', '6', '10', '12.1', '15', '16', '17', '18', '19'].map((no) => at(f, no))).toEqual(Array(9).fill(''));
        expect(certificateModel(made(f))).toMatchObject({ mainEmployer: 'НЕ', untaxed: { rows: [{ no: '104' }] } });
        const pdf = await renderIncomeCertificate(made(f));
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
        expect((await renderIncomeCertificate(made(f))).equals(pdf)).toBe(true);
    });
});
