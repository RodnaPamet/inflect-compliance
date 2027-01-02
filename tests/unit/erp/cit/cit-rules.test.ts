/** The edges of the corporate tax rules (P19): limits, rounding, losses that run out, advances and what is left to a person. */
import { nextAdvances } from '@/lib/erp/cit/advances';
import { citRowsShown, isCitAmount } from '@/lib/erp/cit/cit-ui';
import { CIT_ENTRY_MAX_MINOR, citFinding, CIT_FINDING_CODES, entryMinor, factMinor, type CitInterestInputs, type CitNextYear } from '@/lib/erp/cit/contract';
import { carRateFinding, citYearFindings, type CitYearChecks } from '@/lib/erp/cit/findings';
import { donationLimit, interestLimit } from '@/lib/erp/cit/limits';
import { CIT_ROWS } from '@/lib/erp/cit/rows';
import { CIT_RULESETS, citRulesetFor } from '@/lib/erp/cit/ruleset';
import { citContent, citScheduleCsv } from '@/lib/erp/cit/schedule';
import { cents, codesOf, compute, rowsOf, rulesOf, text } from './cit-support';

const ZERO = BigInt(0);
const EUR = rulesOf(2026);

describe('the rule sets', () => {
    it('hold one set per tax year, none reviewed, and none for a year without rules', () => {
        expect(CIT_RULESETS.map((r) => [r.taxYear, r.version, r.status, r.form.published])).toEqual([
            [2025, 'BG_CIT_2025/2', 'NOT_REVIEWED', true], [2026, 'BG_CIT_2026/2', 'NOT_REVIEWED', false], [2027, 'BG_CIT_2027/2', 'NOT_REVIEWED', false],
        ]);
        expect(citRulesetFor(2028)).toBeNull();
    });

    it('key every row on one code, under a parent that exists, with a number on the 2025 form', () => {
        const codes = CIT_ROWS.map((r) => r.code);
        expect(new Set(codes).size).toBe(codes.length);
        expect(CIT_ROWS.filter((r) => r.parent !== null && !codes.includes(r.parent))).toEqual([]);
        expect(CIT_ROWS.filter((r) => !r.numbers[2025])).toEqual([]);
    });

    it('hold thresholds that are the leva ones at the fixed rate', () => {
        expect(Number(EUR.nextAdvances.noneUpToMinor)).toBe(Math.round(30_000_000 / 1.95583));
        expect(Number(EUR.nextAdvances.quarterlyUpToMinor)).toBe(Math.round(300_000_000 / 1.95583));
        expect(Number(rulesOf(2025).interestLimit.thresholdMinor)).toBe(Math.round(300_000_000 * 1.95583));
    });
});

describe('the tax row', () => {
    it.each([[0.04, '0'], [0.05, '1'], [0.14, '1'], [0.15, '2'], [1_000.05, '10001']])('rounds 10%% of %s half up', (result, tax) => {
        expect(rowsOf(compute({ result }), '1400')).toEqual({ '1400': tax });
    });

    it('is zero on a result of zero, which is neither a profit nor a loss', () => {
        const c = compute({ result: 1_000, stated: [['8220', 1_000]] });
        expect(rowsOf(c, '1210', '1220', '1400', '1700')).toEqual({ '1210': '0', '1220': '0', '1400': '0', '1700': '0' });
        expect(c.losses.years).toEqual([]);
    });

    it('takes foreign tax relief and ceded tax off, and blocks more than the tax itself', () => {
        const c = compute({ result: 100_000, stated: [['1500', 9_000], ['1600', 2_000]] });
        expect(c.taxDueMinor).toBe(text(7_000));
        expect(codesOf(c)).toEqual(expect.arrayContaining(['CIT_ANNEX_NEEDED:1011', 'CIT_ANNEX_NEEDED:1012']));
        expect(codesOf(compute({ result: 100_000, stated: [['1500', 10_000.01]] }))).toContain('CIT_CREDIT_ABOVE_TAX:1500');
        const ceded = compute({ result: 100_000, stated: [['1600', 10_000.01]] });
        expect(ceded.taxDueMinor).toBe('0');
        expect(codesOf(ceded)).toContain('CIT_REDUCTION_ABOVE_TAX:1600');
    });
});

describe('a line where zero is an answer', () => {
    it('is line 15 alone: foreign tax relief that takes the whole tax leaves a tax of zero, never the tax before it', () => {
        expect(CIT_ROWS.filter((r) => r.zeroAnswers).map((r) => r.code)).toEqual(['1500']);
        const silent = compute({ result: 100_000 });
        const zero = compute({ result: 100_000, stated: [['1500', 0], ['7092', 0]] });
        expect(silent.rows.find((r) => r.code === '1500')?.sources).toEqual([]);
        expect(zero.rows.find((r) => r.code === '1500')).toMatchObject({ amountMinor: '0', sources: [{ kind: 'ENTRY', entryId: 'entry-0', amountMinor: '0' }] });
        // A nothing on any other line is no statement at all.
        expect(zero.rows.find((r) => r.code === '7092')?.sources).toEqual([]);
        expect([silent.taxDueMinor, zero.taxDueMinor]).toEqual([text(10_000), '0']);
        expect(codesOf(silent)).not.toContain('CIT_ANNEX_NEEDED:1012');
        expect(codesOf(zero)).toContain('CIT_ANNEX_NEEDED:1012');
    });

    it('stays on the page beside the lines that carry money', () => {
        const zero = compute({ result: 100_000, stated: [['1500', 0], ['7092', 0]] });
        const shown = citRowsShown(zero.rows, false).map((r) => r.code);
        expect(shown).toContain('1500');
        expect(shown).not.toContain('7092');
    });

    it.each<[string, boolean, number | null]>([
        ['0', false, null], ['0', true, 0], ['0.00', true, 0], ['12.30', false, 1_230], ['20000000.01', false, 2_000_000_001], ['21474836.47', false, CIT_ENTRY_MAX_MINOR],
        ['21474836.48', false, null], ['-1', true, null], ['1.234', true, null], ['', true, null],
    ])('reads %s where a zero answers: %s', (typed, zeroAnswers, minor) => {
        expect(entryMinor(typed, zeroAnswers)).toBe(minor);
        expect(isCitAmount(typed, zeroAnswers)).toBe(minor !== null);
    });
});

describe('the rows', () => {
    it('leave rows 4 and 5 out of the result before anything is added', () => {
        expect(rowsOf(compute({ result: 10_000, stated: [['0400', 3_000], ['0500', 500]] }), '0310', '0610', '1210')).toEqual({
            '0310': text(10_000), '0610': text(7_500), '1210': text(7_500),
        });
    });

    it('say where each amount came from', () => {
        const c = compute({ result: 1_000, assets: [['7010', 200]], stated: [['7010', 30]] });
        const row = c.rows.find((r) => r.code === '7010');
        expect(row).toMatchObject({ amountMinor: text(230), number: '1' });
        expect(row?.sources).toEqual([
            { kind: 'ASSETS', about: '7010', amountMinor: text(200) }, { kind: 'ENTRY', about: '7010', amountMinor: text(30), entryId: 'entry-0' },
        ]);
    });

    it('never count an "of which" row twice', () => {
        const c = compute({ result: 1_000, stated: [['7093', 10], ['7092', 20], ['8101', 5]] });
        expect(rowsOf(c, '7090', '0700', '8100', '0800', '1210')).toEqual({ '7090': text(30), '0700': text(30), '8100': text(5), '0800': text(5), '1210': text(1_025) });
    });
});

describe('donations', () => {
    const given = (over: Record<string, number>) => ({ limit10: '0', limit50: '0', limit15: '0', outside: '0', ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, text(v)])) });

    it('are limited one by one and at 65% together', () => {
        const d = donationLimit(EUR, cents(1_000), given({ limit10: 200, limit50: 600, limit15: 200 }));
        expect(d).toEqual({ givenMinor: cents(1_000), recognisedMinor: cents(650), refusedMinor: cents(350) });
        expect(donationLimit(EUR, cents(1_000), given({ limit10: 50, limit50: 700 })).recognisedMinor).toBe(cents(550));
    });

    it('to anybody else are refused whole, and a limit never rounds up', () => {
        expect(donationLimit(EUR, cents(1_000), given({ outside: 40 })).refusedMinor).toBe(cents(40));
        expect(donationLimit(EUR, BigInt(99), given({ limit10: 1 })).recognisedMinor).toBe(BigInt(9));
    });

    it('are recognised at nothing on a result of zero or a loss', () => {
        expect(donationLimit(EUR, ZERO, given({ limit50: 10 })).recognisedMinor).toBe(ZERO);
        expect(donationLimit(EUR, cents(-10), given({ limit50: 10 })).refusedMinor).toBe(cents(10));
    });
});

describe('interest', () => {
    const NONE: CitInterestInputs = {
        scopedExpense: '0', allExpense: '0', allIncome: '0', debtOpening: '0', debtClosing: '0', equityOpening: '0', equityClosing: '0', borrowingCosts: '0', borrowingIncome: '0',
    };
    const figures = { accountingResultMinor: cents(10_000), taxResultMinor: cents(10_000), taxDepreciationMinor: ZERO };
    const heavy = { ...NONE, scopedExpense: text(50_000), allExpense: text(50_000), allIncome: text(2_000), debtOpening: text(400_000), debtClosing: text(400_000), equityOpening: text(100_000), equityClosing: text(100_000) };

    it('of a company with little of its own is limited to 75% of the result before interest', () => {
        // 50,000 - 2,000 - 0.75 x (10,000 + 50,000 - 2,000)
        expect(interestLimit(EUR, heavy, figures)).toEqual({ thinMinor: cents(4_500), excessMinor: null, appliedCode: '7060', refusedMinor: cents(4_500) });
    });

    it('is outside чл. 43 at exactly three times the equity, and counts a negative result as nothing', () => {
        expect(interestLimit(EUR, { ...heavy, debtClosing: text(200_000) }, figures).thinMinor).toBeNull();
        expect(interestLimit(EUR, heavy, { ...figures, accountingResultMinor: cents(-60_000) }).refusedMinor).toBe(cents(48_000));
        expect(interestLimit(EUR, { ...heavy, equityOpening: text(-10_000), equityClosing: '0', debtOpening: '0', debtClosing: '0' }, figures).thinMinor).toBe(cents(4_500));
    });

    it('above EUR 3,000,000 net is limited to 30% under чл. 43а, and one euro at the threshold is not', () => {
        const big = { ...NONE, borrowingCosts: text(4_000_000), borrowingIncome: text(500_000) };
        // 3,500,000 - 30% x (1,000,000 + 500,000 - 500,000 + 4,000,000)
        expect(interestLimit(EUR, big, { ...figures, taxResultMinor: cents(1_000_000), taxDepreciationMinor: cents(500_000) })).toMatchObject({ excessMinor: cents(2_000_000), appliedCode: '7070' });
        expect(interestLimit(EUR, { ...big, borrowingCosts: text(3_500_000) }, figures).excessMinor).toBeNull();
    });

    it('is added once, the larger of the two, when both rules refuse something', () => {
        const both = { ...heavy, scopedExpense: text(4_000_000), allExpense: text(4_000_000), borrowingCosts: text(4_000_000), debtOpening: text(9_000_000) };
        const c = compute({ income: 9_000_000, result: 10_000, facts: { interest: both } });
        const [thin, excess] = [BigInt(rowsOf(c, '7060')['7060'] ?? '0'), BigInt(rowsOf(c, '7070')['7070'] ?? '0')];
        expect([thin > ZERO, excess > ZERO]).toEqual([false, true]);
        // 4,000,000 - 30% x (10,000 + 4,000,000) is 2,797,000; чл. 43 alone gives 992,000.
        expect(excess).toBe(cents(2_797_000));
        expect(codesOf(c)).toContain('CIT_INTEREST_BOTH_RULES:7070');
    });

    it('that nobody stated is a warning once the books hold financial expenses', () => {
        expect(codesOf(compute({ result: 1, financial: 10 }))).toContain('CIT_INTEREST_NOT_STATED');
        expect(codesOf(compute({ result: 1, financial: 10, facts: { interest: NONE } }))).not.toContain('CIT_INTEREST_NOT_STATED');
        expect(codesOf(compute({ result: 1 }))).not.toContain('CIT_INTEREST_NOT_STATED');
    });
});

describe('losses', () => {
    it('go oldest first, and one past its five years is not used', () => {
        const c = compute({ result: 10_000, losses: [[2023, 5_000, 0], [2020, 4_000, 0], [2021, 7_000, 0]], facts: { lossElection: 'ELECTED' } });
        expect(c.losses.years.map((y) => [y.year, y.state, y.usedMinor, y.leftMinor])).toEqual([
            [2020, 'EXPIRED', '0', '0'], [2021, 'USED_UP', text(7_000), '0'], [2023, 'CARRIED', text(3_000), text(2_000)],
        ]);
        expect(codesOf(c)).toContain('CIT_LOSS_EXPIRED:2020');
    });

    it('of 2021 left at the end of 2026 run on to 2031, and those of 2020 are not brought back in 2027', () => {
        const last = compute({ result: 1_000, losses: [[2021, 7_000, 0]], facts: { lossElection: 'ELECTED' } });
        expect(last.losses.years[0]).toMatchObject({ state: 'CARRIED', leftMinor: text(6_000), lastYear: 2031 });
        const after = compute({ year: 2027, result: 1_000, losses: [[2020, 4_000, 0]], facts: { lossElection: 'ELECTED' } });
        expect(after.losses).toMatchObject({ deductedMinor: '0' });
        expect(after.losses.years[0].state).toBe('EXPIRED');
    });

    it('need the choice stated once there is a profit to use them on, and nothing is deducted until it is', () => {
        const c = compute({ result: 1_000, losses: [[2024, 5_000, 0]] });
        expect(c.findings).toContainEqual({ code: 'CIT_LOSS_ELECTION_MISSING', severity: 'BLOCKER' });
        expect(c.losses.deductedMinor).toBe('0');
        expect(codesOf(compute({ result: -1_000, losses: [[2024, 5_000, 0]] }))).not.toContain('CIT_LOSS_ELECTION_MISSING');
    });

    it('take 70% to the cent below, from 2027', () => {
        expect(compute({ year: 2027, result: 0.99, losses: [[2024, 5_000, 0]], facts: { lossElection: 'ELECTED' } }).losses).toMatchObject({ capMinor: '69', deductedMinor: '69' });
    });
});

describe('advances', () => {
    const next = (over: Partial<CitNextYear> = {}): CitNextYear => ({ netSales: '0', forecastProfit: text(120_000), formedInYear: null, choosesQuarterly: false, ...over });

    it('come monthly above the upper threshold, on the next working day', () => {
        const a = nextAdvances(EUR, 2026, next({ netSales: '153387565' }));
        expect(a).toMatchObject({ year: 2027, regime: 'MONTHLY', why: 'NET_SALES', declareFrom: '2027-03-01', declareBy: '2027-04-15', changeBy: '2027-11-15' });
        expect(a.instalments.map((i) => i.dueDay)).toEqual([
            '2027-04-15', '2027-04-15', '2027-04-15', '2027-04-15', '2027-05-17', '2027-06-15', '2027-07-15', '2027-08-16', '2027-09-15', '2027-10-15', '2027-11-15', '2027-12-01',
        ]);
        expect(new Set(a.instalments.map((i) => i.amountMinor))).toEqual(new Set([text(1_000)]));
    });

    it('come quarterly between the thresholds, with none for the fourth quarter', () => {
        const a = nextAdvances(EUR, 2026, next({ netSales: '153387564' }));
        expect(a.instalments).toEqual([
            { part: 'Q1', nominalDay: '2027-04-15', dueDay: '2027-04-15', amountMinor: text(3_000) },
            { part: 'Q2', nominalDay: '2027-07-15', dueDay: '2027-07-15', amountMinor: text(3_000) },
            { part: 'Q3', nominalDay: '2027-12-01', dueDay: '2027-12-01', amountMinor: text(3_000) },
        ]);
    });

    it('are not owed at the lower threshold or by a new company, which may still choose them', () => {
        expect(nextAdvances(EUR, 2026, next({ netSales: '15338756' }))).toMatchObject({ regime: 'NONE', why: 'NET_SALES', instalments: [] });
        expect(nextAdvances(EUR, 2026, next({ netSales: '999999999', formedInYear: 2026 }))).toMatchObject({ regime: 'NONE', why: 'NEW_COMPANY' });
        expect(nextAdvances(EUR, 2026, next({ choosesQuarterly: true }))).toMatchObject({ regime: 'QUARTERLY', why: 'CHOSEN' });
    });

    it.each([['MONTHLY', 120_000, 162_000, 12_000], ['QUARTERLY', 75_000, 130_000, 3_750]] as const)('%s ones of %s against a tax of %s bear interest on %s', (advanceRegime, determined, tax, excess) => {
        const c = compute({ income: 3_000_000, result: tax * 10, facts: { advanceRegime, advancesDetermined: text(determined) } });
        expect(c.advanceCheck?.excessMinor).toBe(text(excess));
    });
});

describe('what is left to a person', () => {
    it('is blocked without the stated facts, and warned about a regime nobody stated', () => {
        expect(compute({ result: 1, facts: null }).findings).toContainEqual({ code: 'CIT_FACTS_MISSING', severity: 'BLOCKER' });
        expect(codesOf(compute({ result: 1, facts: { advanceRegime: null } }))).toContain('CIT_ADVANCE_REGIME_MISSING');
        expect(codesOf(compute({ result: 1, facts: { advanceRegime: 'QUARTERLY' } }))).toContain('CIT_ADVANCES_NOT_STATED:QUARTERLY');
    });

    it('a year without activity needs no return, and postings contradict it', () => {
        const quiet = compute({ income: 0, result: 0, resultMoved: false, facts: { activity: 'NONE' } });
        expect(quiet).toMatchObject({ accountingResultMinor: '0', taxDueMinor: '0' });
        expect(codesOf(quiet)).toContain('CIT_NO_RETURN_NEEDED');
        expect(compute({ result: 5, facts: { activity: 'NONE' } }).findings).toContainEqual({ code: 'CIT_ACTIVITY_CONTRADICTED', severity: 'BLOCKER' });
    });

    it('names each finding once in the vocabulary', () => {
        expect(new Set(CIT_FINDING_CODES).size).toBe(CIT_FINDING_CODES.length);
        expect(citFinding('CIT_BOOKED_TAX_DIFFERS').severity).toBe('BLOCKER');
    });
});

describe('the year against its close', () => {
    const agrees: CitYearChecks = {
        basis: 'LOCKED', resultMinor: cents(10), frozenResultMinor: cents(10), taxDueMinor: cents(1), bookedTaxMinor: cents(1), deferredTaxMinor: ZERO, otherTaxMinor: ZERO, openedMinor: ZERO,
        ledgerDepreciationMinor: ZERO, registerDepreciationMinor: ZERO, taxDue: [], chargedInDisposalMonth: [], taxPlanGoesOn: [], categoryV: [], statements: { toCorrect: false },
        activityReport: { incomingNumber: 'NSI-1', toCorrect: false }, losses: [], priorLosses: null,
    };
    const found = (over: Partial<CitYearChecks>) => citYearFindings(EUR, { ...agrees, ...over }).map((f) => `${f.severity} ${f.code}${f.subject ? ` ${f.subject}` : ''}`);

    it('says nothing when everything agrees', () => {
        expect(found({})).toEqual([]);
    });

    it('blocks a result that is not the frozen one, tax booked at another amount and tax depreciation still due', () => {
        expect(found({ frozenResultMinor: cents(11) })).toEqual(['BLOCKER CIT_RESULT_NOT_FROZEN']);
        expect(found({ bookedTaxMinor: ZERO })).toEqual(['BLOCKER CIT_BOOKED_TAX_DIFFERS']);
        expect(found({ taxDue: [{ assetNumber: 7, amountMinor: cents(3) }] })).toEqual(['BLOCKER CIT_TAX_DEPRECIATION_DUE 7']);
    });

    it('does not ask for booked tax or statements before the lock', () => {
        expect(found({ basis: 'PROVISIONAL', bookedTaxMinor: ZERO, statements: null })).toEqual([]);
    });

    it('warns of what a person has to look at', () => {
        expect(found({ otherTaxMinor: cents(1), openedMinor: cents(2), ledgerDepreciationMinor: cents(3), statements: null })).toEqual([
            'WARNING CIT_TAX_LEFT_OUT', 'WARNING CIT_OPENING_RESULT', 'WARNING CIT_DEPRECIATION_OUTSIDE_REGISTER', 'WARNING CIT_STATEMENTS_NOT_APPROVED',
        ]);
        expect(found({ statements: { toCorrect: true } })).toEqual(['WARNING CIT_STATEMENTS_TO_CORRECT']);
        expect(found({ taxPlanGoesOn: [{ assetNumber: 4, amountMinor: cents(9) }] })).toEqual(['WARNING CIT_TAX_PLAN_GOES_ON 4']);
        expect(found({ chargedInDisposalMonth: [{ assetNumber: 3, periodCode: '2026-07', amountMinor: cents(1) }] })).toEqual(['WARNING CIT_DISPOSAL_MONTH_CHARGED 3']);
    });

    it('shows deferred tax beside the tax that is due, and never counts it as booked', () => {
        const out = citYearFindings(EUR, { ...agrees, deferredTaxMinor: cents(4) });
        expect(out).toEqual([{ code: 'CIT_DEFERRED_TAX', severity: 'WARNING', values: { amountMinor: '400' } }]);
        expect(found({ deferredTaxMinor: cents(1), bookedTaxMinor: ZERO })).toEqual(['BLOCKER CIT_BOOKED_TAX_DIFFERS', 'WARNING CIT_DEFERRED_TAX']);
    });

    it('names twenty assets and counts the rest', () => {
        const many = Array.from({ length: 23 }, (_, i) => ({ assetNumber: i + 1, amountMinor: cents(1) }));
        const out = citYearFindings(EUR, { ...agrees, taxDue: many });
        expect(out).toHaveLength(21);
        expect(out[20]).toEqual({ code: 'CIT_TAX_DEPRECIATION_DUE', severity: 'BLOCKER', values: { more: '3' } });
    });

    it('warns of a car above 25%, and of an electric one only above 50%', () => {
        const car = (annualRateBp: number, inServiceOn: string, electric = false, year = 2026) => carRateFinding(rulesOf(year), { assetNumber: 1, annualRateBp, inServiceOn, electric });
        expect(car(2_500, '2026-02-01')).toBeNull();
        expect(car(5_000, '2026-02-01')?.values).toMatchObject({ ratePercent: '50', maxPercent: '25' });
        expect(car(5_000, '2026-02-01', true)).toBeNull();
        expect(car(5_001, '2026-02-01', true)?.values).toMatchObject({ ratePercent: '50.01' });
        expect(car(2_501, '2025-03-01', false, 2025)?.values).toEqual({ ratePercent: '25.01', maxPercent: '25' });
    });

    it('blocks the return until the activity report has its number, and while that report waits for a correction', () => {
        expect(found({ activityReport: null })).toEqual(['BLOCKER CIT_ACTIVITY_REPORT_NOT_FILED']);
        expect(found({ activityReport: { incomingNumber: 'NSI-1', toCorrect: true } })).toEqual(['BLOCKER CIT_ACTIVITY_REPORT_TO_CORRECT NSI-1']);
        expect(found({ activityReport: 'NOT_OWED' })).toEqual([]);
        // An estimate asks for nothing that only a closed year has.
        expect(found({ basis: 'PROVISIONAL', activityReport: null })).toEqual([]);
    });

    it("compares the losses stated with last year's approved return, give or take a cent", () => {
        const loss = { year: 2024, openingMinor: '1000', usedMinor: '0', leftMinor: '1000', lastYear: 2034, state: 'CARRIED' as const };
        expect(found({ losses: [loss], priorLosses: [{ year: 2024, leftMinor: BigInt(1001) }] })).toEqual([]);
        expect(found({ losses: [loss], priorLosses: [{ year: 2024, leftMinor: BigInt(1002) }] })).toEqual(['WARNING CIT_LOSS_DIFFERS_FROM_PRIOR 2024']);
        expect(found({ losses: [], priorLosses: [{ year: 2023, leftMinor: BigInt(500) }] })).toEqual(['WARNING CIT_LOSS_DIFFERS_FROM_PRIOR 2023']);
    });
});

describe('the schedule', () => {
    const close = { basis: 'LOCKED' as const, frozen: null, bookedTaxMinor: '0', deferredTaxMinor: '0', approvedStatements: null };
    const content = citContent({ ruleset: EUR, bookCode: 'MAIN', entity: '=cmd', close, computation: compute({ result: 100_000, stated: [['7092', 2_000]], losses: [[2024, 10, 0]] }) });

    it("states that it is a working schedule and not НАП's form, that the form is not published, and what it leaves out", () => {
        expect(content).toMatchObject({ document: 'WORKING_SCHEDULE', form: { number: '1010', year: 2026, published: false } });
        expect(content.notice).toContain('not the form');
        expect(content.noticeBg).toContain('Не е образецът на НАП');
        expect(content.notIncluded).toContain('ANNEX_1013');
        expect(content.computation).not.toHaveProperty('findings');
    });

    it('writes each row with its code, number, amount and source, and no live formula', () => {
        const cells = citScheduleCsv(content).split('\n').map((l) => l.split('","').map((c) => c.replace(/"/g, '')));
        expect(cells).toContainEqual(['7092', '9.3', 'Глоби, конфискации, санкции и лихви за просрочие', 'чл. 26, т. 6', '2000.00', 'ENTRY 7092 entry-0 2000.00']);
        expect(cells).toContainEqual(['8250', '22', 'Историческа цена на нематериален актив от развойна дейност', 'чл. 69', '0.00', '']);
        expect(cells).toContainEqual(['entity', "'=cmd"]);
        expect(cells).toContainEqual(['2024', 'CARRIED', '2034', '10.00', '0.00', '10.00']);
        expect(cells.filter((c) => c.length === 6 && /^\d{4}$/.test(c[0]) && !/^[A-Z]/.test(c[1])).map((c) => c[0])).toEqual(CIT_ROWS.map((r) => r.code));
    });
});

describe('an amount a person states', () => {
    it.each([['0', '0'], ['12.3', '1230'], ['12.34', '1234'], ['9999999999999', '999999999999900']])('reads %s', (typed, minor) => expect(factMinor(typed)).toBe(minor));
    it.each([['-1'], ['01'], ['1.234'], ['1,5'], [''], ['1e3'], [12]])('refuses %s', (typed) => expect(factMinor(typed)).toBeNull());
    it('takes a minus sign only where equity may be negative', () => expect(factMinor('-1.5', true)).toBe('-150'));
});
