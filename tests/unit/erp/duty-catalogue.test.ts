/**
 * The duties with a date (Inflect Business P30.3): each once, with a source,
 * and a day that says when it is not confirmed. The days are checked against
 * the rules the other ERP pages already follow.
 */
import { certificateDueOn } from '@/lib/erp/benefits/deadlines';
import { declarationDueOn } from '@/lib/erp/declarations/deadlines';
import {
    coveringYear, DUTIES, DUTY_AUTHORITIES, dutiesOfYear, dutyOccurrence, dutyOf, isDutyPeriod, NOTED_EVENTS, type DutyCode,
} from '@/lib/erp/duties/catalogue';
import { deadlineYearOf, dutyShown, isComing, type DutyRowWire } from '@/lib/erp/duties/duties-ui';
import { filingDeadline } from '@/lib/erp/filing/calendar';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { isWorkingDay } from '@/lib/working-days';

const due = (code: DutyCode, period: string) => dutyOccurrence(code, period);

it('gives every duty one authority, a text in the law and its address', () => {
    expect(new Set(DUTIES.map((d) => d.code)).size).toBe(DUTIES.length);
    for (const d of DUTIES) {
        expect(DUTY_AUTHORITIES).toContain(d.authority);
        expect(d.source.text).toMatch(/чл\. \d/);
        expect(d.source.url).toMatch(/^https:\/\/(dv\.parliament\.bg|www\.noi\.bg|www\.mlsp\.government\.bg|www\.registryagency\.bg)\//);
    }
    expect(new Set(DUTIES.map((d) => d.authority))).toEqual(new Set(DUTY_AUTHORITIES));
});

it('lists each duty of a year once, in the order of its days', () => {
    const year = dutiesOfYear(2027);
    expect(new Set(year.map((o) => `${o.code}|${o.period}`)).size).toBe(year.length);
    expect(year.map((o) => o.dueDay)).toEqual([...year.map((o) => o.dueDay)].sort());
    expect(year.every((o) => o.nominalDay.startsWith('2027-'))).toBe(true);
});

it('gives January 2027 whole', () => {
    const january = dutiesOfYear(2027).filter((o) => o.nominalDay.startsWith('2027-01'));
    expect(january.map((o) => [o.dueDay, o.code, o.period])).toEqual([
        ['2027-01-10', 'BENEFIT_CERTIFICATES', '2026-12'],
        ['2027-01-14', 'VAT_RETURN', '2026-12'], ['2027-01-14', 'VAT_PAYMENT', '2026-12'], ['2027-01-14', 'VIES_RETURN', '2026-12'],
        ['2027-01-25', 'CONTRIBUTION_DECLARATIONS', '2026-12'], ['2027-01-25', 'CONTRIBUTION_PAYMENT', '2026-12'], ['2027-01-25', 'WAGE_TAX_DECLARATION', '2026-12'], ['2027-01-25', 'WAGE_TAX', '2026-12'],
        ['2027-01-31', 'OVERTIME_REPORT', '2026'],
        ['2027-02-01', 'SAFT_MONTH', '2026-12'], ['2027-02-01', 'PERSONAL_TAX_DECLARATION', '2026-Q4'], ['2027-02-01', 'FOREIGN_TAX_DECLARATION', '2026-Q4'], ['2027-02-01', 'DIVIDEND_TAX', '2026-Q4'], ['2027-02-01', 'FOREIGN_WITHHOLDING_TAX', '2026-Q4'], ['2027-02-01', 'WAGE_TAX_YEAR_END', '2026'],
    ]);
});

it('agrees with the days the VAT, tax filing, payroll and benefit pages use', () => {
    for (const month of ['2026-12', '2027-01', '2027-02', '2027-03', '2027-07', '2027-10']) {
        const rules = rulesetForPeriod(month);
        if (!rules) throw new Error(`no VAT rules for ${month}`);
        expect(due('VAT_RETURN', month)).toMatchObject({ dueDay: taxDeadline(rules, month).dueDay });
        expect(due('SAFT_MONTH', month)).toMatchObject({ dueDay: filingDeadline('SAF_T', month)?.dueDay });
        expect(due('CONTRIBUTION_DECLARATIONS', month)).toMatchObject({ nominalDay: declarationDueOn('CONTRIBUTIONS', month) });
        expect(due('WAGE_TAX_DECLARATION', month)).toMatchObject({ nominalDay: declarationDueOn('TAX', month) });
        expect(due('BENEFIT_CERTIFICATES', month)).toMatchObject({ nominalDay: certificateDueOn(`${month}-15`) });
    }
    expect(due('PROFIT_TAX_RETURN', '2026')).toMatchObject({ dueDay: filingDeadline('CIT_ANNUAL_RETURN', '2026')?.dueDay });
});

it('brings a day moved into January from the year before', () => {
    // 31 December 2028 is a Sunday.
    expect(dutiesOfYear(2029).find((o) => o.code === 'SAFT_MONTH' && o.period === '2028-11')).toMatchObject({ nominalDay: '2028-12-31', moved: true });
});

it('moves a tax day off a day off, and only says that another might move', () => {
    expect(due('VAT_RETURN', '2027-01')).toMatchObject({ nominalDay: '2027-02-14', dueDay: '2027-02-15', moved: true, possiblyUntil: null, doubts: [] });
    expect(due('DIVIDEND_TAX', '2027-Q1')).toMatchObject({ nominalDay: '2027-04-30', dueDay: '2027-05-05', moved: true });
    expect(due('CONTRIBUTION_PAYMENT', '2027-03')).toMatchObject({ nominalDay: '2027-04-25', dueDay: '2027-04-25', moved: false, possiblyUntil: '2027-04-26', doubts: ['MOVE_UNREAD'] });
    for (const o of dutiesOfYear(2027)) if (dutyOf(o.code)?.moves === 'TAX') expect(isWorkingDay(o.dueDay)).toBe(true);
});

it('marks a partly read text and a year nobody read the laws for', () => {
    expect(due('NO_ACTIVITY_DECLARATION', '2026')?.doubts).toEqual(['SOURCE_IN_PART']);
    expect(dutiesOfYear(2028).every((o) => o.nominalDay < '2028' || o.doubts.includes('YEAR_UNREAD'))).toBe(true);
    expect(due('VAT_RETURN', '2026-12')?.doubts).toEqual([]);
});

it('asks for nothing where the law asks for nothing', () => {
    expect(due('VOUCHER_TAX', '2026-12')).toBeNull();
    expect(due('VOUCHER_TAX', '2027-01')).toMatchObject({ nominalDay: '2027-02-28', dueDay: '2027-03-01' });
    expect(due('CIVIL_CONTRACT_TAX', '2026-Q4')).toBeNull();
    expect(due('PROFIT_TAX_ADVANCE', '2027-12')).toMatchObject({ nominalDay: '2027-12-01' });
});

it('counts a noted event from the day it happened', () => {
    expect(NOTED_EVENTS.map((e) => [e, due(e, '2027-01-04')?.dueDay])).toEqual([['WORK_ACCIDENT', '2027-01-11'], ['REGISTER_CHANGE', '2027-01-11'], ['BENEFICIAL_OWNER_CHANGE', '2027-01-11']]);
    expect(isDutyPeriod('REGISTER_CHANGE', '2027-01')).toBe(false);
    expect(isDutyPeriod('VAT_RETURN', '2027-01-04')).toBe(false);
    expect(isDutyPeriod('PROFIT_TAX_ADVANCE', '2027-02')).toBe(false);
});

it('lets a whole year be answered only where a duty comes more than once in it', () => {
    expect([coveringYear('DIVIDEND_TAX', '2027-Q2'), coveringYear('VAT_RETURN', '2026-12'), coveringYear('PROFIT_TAX_RETURN', '2026'), coveringYear('REGISTER_CHANGE', '2027-01-04')]).toEqual(['2027', '2026', null, null]);
});

describe('what the page says of a duty', () => {
    const row = (over: Partial<DutyRowWire>) => ({ standing: 'OPEN', position: 'OWED', overdue: false, dueDay: '2027-02-15', ...over }) as DutyRowWire;
    const today = '2027-01-20';
    it.each([
        ['OWED', {}], ['DUE_SOON', { dueDay: '2027-01-27' }], ['OVERDUE', { dueDay: '2027-01-14', overdue: true }],
        ['CONDITIONAL', { position: 'CONDITIONAL' }], ['UNANSWERED', { position: 'CONDITIONAL', dueDay: '2027-01-14' }], ['UNDECIDED', { position: 'UNDECIDED' }],
        ['DONE', { standing: 'DONE', dueDay: '2027-01-14' }], ['NOT_OWED', { standing: 'NOT_OWED' }], ['KEPT_ELSEWHERE', { standing: 'KEPT_ELSEWHERE' }],
    ] as const)('%s', (shown, over) => expect(dutyShown(row(over as Partial<DutyRowWire>), today)).toBe(shown));
    it('opens on what is ahead or not answered', () => {
        expect(isComing(row({ dueDay: '2027-01-14', position: 'CONDITIONAL' }), today)).toBe(true);
        expect(isComing(row({ dueDay: '2027-01-14', standing: 'DONE' }), today)).toBe(false);
    });
    it('reads the year it is asked for, and today\'s otherwise', () => {
        expect([deadlineYearOf('2026', today), deadlineYearOf('1999', today), deadlineYearOf(null, today)]).toEqual(['2026', '2027', '2027']);
    });
});
