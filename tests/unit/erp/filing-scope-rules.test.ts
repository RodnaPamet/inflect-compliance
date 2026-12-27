/**
 * What the dated rules propose about owing a corporate tax return or a SAF-T
 * file (Inflect Business P19): the group a company falls in, the first month,
 * how sure the answer is, and by when a refused filing is replaced.
 */
import {
    FILING_SCOPE_RULES, parseFactMinor, positionFollowsRules, proposeFilingScope, rejectionCorrectionDay, saftDutyYear, SCOPE_FACT_MAX_MINOR, type SaftScopeFacts, type ScopePosition,
} from '@/lib/erp/filing/scope-rules';

const year = (y: number, size: 'MICRO' | 'SMALL' | 'MEDIUM' | 'LARGE', netSalesMinor: number | null = 0, napReceiptsMinor: number | null = 0) => ({ year: y, size, netSalesMinor, napReceiptsMinor });
const saft = (over: Partial<SaftScopeFacts> = {}): SaftScopeFacts => ({ service: 'SAF_T', foundedYear: 2005, vatRegistered: true, exemptKind: null, leftScopeOn: null, years: [], ...over });
/** BGN 300m of sales and BGN 3.5m of receipts at the fixed rate. */
const SALES_LINE = 15_338_756_436;
const RECEIPTS_LINE = 178_952_158;

describe('an amount a company states', () => {
    it('may be above the first group\'s sales line', () => {
        expect(parseFactMinor('153387564.37')).toBe(SALES_LINE + 1);
        expect([parseFactMinor('0'), parseFactMinor('12.5'), parseFactMinor('1000000000000')]).toEqual([0, 1250, SCOPE_FACT_MAX_MINOR]);
        expect(SCOPE_FACT_MAX_MINOR).toBe(100_000_000_000_000);
    });

    it('is refused when it is not written plainly, or is past the limit', () => {
        for (const text of ['', '-1', '01', '1,5', '1.234', '1e9', ' 1', '1000000000000.01', '10000000000000']) expect([text, parseFactMinor(text)]).toEqual([text, null]);
    });
});

describe('the SAF-T groups', () => {
    it('puts a large company over either line at the end of 2023 in the first group, which НАП confirmed', () => {
        for (const y of [year(2023, 'LARGE', SALES_LINE + 1, 0), year(2023, 'LARGE', 0, RECEIPTS_LINE + 1)]) {
            const p = proposeFilingScope(saft({ years: [y] }));
            expect(p).toMatchObject({ cohort: 1, firstPeriod: '2026-01', confidence: 'CONFIRMED', missing: [], questions: [] });
            expect(p.positions).toEqual([{ scopeDecision: 'IN_SCOPE', effectiveFrom: '2026-01-01', effectiveTo: null, basisCode: 'SAFT_COHORT_1' }]);
        }
    });

    it('does not count reaching a line as passing it', () => {
        const p = proposeFilingScope(saft({ years: [year(2023, 'LARGE', SALES_LINE, RECEIPTS_LINE), year(2024, 'LARGE', SALES_LINE + 1)] }));
        expect(p.cohort).toBe(2);
    });

    it('puts a medium company with large receipts alone in the second group, and says nobody confirmed it', () => {
        // BGN 200m of sales in 2024, below the line, and BGN 4m of receipts, above it.
        const p = proposeFilingScope(saft({ years: [year(2023, 'MEDIUM', SALES_LINE * 2), year(2024, 'MEDIUM', 10_225_837_624, 204_516_752)] }));
        expect(p).toMatchObject({ cohort: 2, firstPeriod: '2027-01', confidence: 'UNCONFIRMED', questions: ['LATER_GROUP_NOT_CONFIRMED'] });
        expect(p.positions.map((s) => [s.scopeDecision, s.effectiveFrom, s.effectiveTo])).toEqual([['OUT_OF_SCOPE', '2026-01-01', '2026-12-31'], ['IN_SCOPE', '2027-01-01', null]]);
    });

    it('walks on to the third, fourth and last group', () => {
        const before = [year(2023, 'SMALL'), year(2024, 'SMALL')];
        expect(proposeFilingScope(saft({ years: [...before, year(2025, 'SMALL', 766_937_823)] })).cohort).toBe(3);
        expect(proposeFilingScope(saft({ years: [...before, year(2025, 'SMALL'), year(2026, 'SMALL')] })).cohort).toBe(4);
        const micro = [2023, 2024, 2025, 2026].map((y) => year(y, 'MICRO'));
        expect(proposeFilingScope(saft({ years: micro }))).toMatchObject({ cohort: 5, firstPeriod: '2030-01' });
        expect(proposeFilingScope(saft({ years: micro, vatRegistered: false })).positions).toEqual([
            { scopeDecision: 'OUT_OF_SCOPE', effectiveFrom: '2026-01-01', effectiveTo: null, basisCode: 'SAFT_MICRO_NOT_VAT' },
        ]);
    });

    it('asks for what it does not know, and never answers past it', () => {
        const p = proposeFilingScope(saft({ years: [year(2023, 'SMALL'), year(2024, 'MEDIUM', null, 5), year(2025, 'LARGE', SALES_LINE)] }));
        expect(p).toMatchObject({ cohort: null, missing: ['NET_SALES_2024'], confidence: 'UNCONFIRMED' });
        // What is clear is that nothing is owed before the open group would begin.
        expect(p.positions).toEqual([{ scopeDecision: 'OUT_OF_SCOPE', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', basisCode: 'SAFT_NOT_YET_DUE' }]);
        expect(proposeFilingScope(saft())).toMatchObject({ positions: [], missing: ['SIZE_2023', 'SIZE_2024', 'SIZE_2025', 'SIZE_2026'] });
    });

    it('leaves out an exempt kind, and a company founded after the measured year needs no size for it', () => {
        expect(proposeFilingScope(saft({ exemptKind: 'PENSION_FUND' }))).toMatchObject({ cohort: null, positions: [{ scopeDecision: 'OUT_OF_SCOPE', basisCode: 'SAFT_EXEMPT_KIND' }] });
        expect(proposeFilingScope(saft({ foundedYear: 2025, years: [year(2025, 'LARGE', SALES_LINE)] })).cohort).toBe(3);
    });

    it('ends with the year the company left the law, and asks an accountant about it', () => {
        const large = [year(2023, 'LARGE', SALES_LINE + 1)];
        const p = proposeFilingScope(saft({ years: large, leftScopeOn: '2028-05-10' }));
        expect(p.positions.map((s) => [s.scopeDecision, s.effectiveFrom, s.effectiveTo])).toEqual([['IN_SCOPE', '2026-01-01', '2028-12-31'], ['OUT_OF_SCOPE', '2029-01-01', null]]);
        expect(p).toMatchObject({ confidence: 'UNCONFIRMED', questions: ['EXIT_FOLLOWS_THE_LAW_NOT_TURNOVER'] });
        expect(proposeFilingScope(saft({ years: large, leftScopeOn: '2025-05-10' })).positions).toEqual([
            { scopeDecision: 'OUT_OF_SCOPE', effectiveFrom: '2026-01-01', effectiveTo: null, basisCode: 'SAFT_LEFT_SCOPE' },
        ]);
    });
});

describe('the corporate tax return', () => {
    const cit = (...years: { year: number; hadActivity: boolean; taxDue: boolean }[]) => proposeFilingScope({ service: 'CIT_ANNUAL_RETURN', years });
    it('is owed, except for a year with neither activity nor tax, and the year after is owed again', () => {
        expect(cit({ year: 2025, hadActivity: true, taxDue: false }, { year: 2026, hadActivity: false, taxDue: false }).positions).toEqual([
            { scopeDecision: 'IN_SCOPE', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31', basisCode: 'CIT_COMPANY' },
            { scopeDecision: 'OUT_OF_SCOPE', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', basisCode: 'CIT_NO_ACTIVITY' },
            { scopeDecision: 'IN_SCOPE', effectiveFrom: '2027-01-01', effectiveTo: null, basisCode: 'CIT_COMPANY' },
        ]);
        expect(cit({ year: 2026, hadActivity: false, taxDue: true }).positions).toMatchObject([{ scopeDecision: 'IN_SCOPE', effectiveTo: null }]);
        expect(cit()).toMatchObject({ positions: [], missing: ['ACTIVITY'] });
    });
    it('keeps a year nobody spoke about owed', () => {
        const p = cit({ year: 2024, hadActivity: false, taxDue: false }, { year: 2026, hadActivity: false, taxDue: false });
        expect(p.positions.find((s) => s.effectiveFrom === '2025-01-01')).toMatchObject({ scopeDecision: 'IN_SCOPE', effectiveTo: '2025-12-31' });
    });
});

describe('stating what the rules gave', () => {
    const proposal = proposeFilingScope(saft({ years: [year(2023, 'SMALL'), year(2024, 'LARGE', SALES_LINE + 1)] }));
    const stated = (over: Partial<ScopePosition>): ScopePosition => ({ scopeDecision: 'IN_SCOPE', effectiveFrom: '2027-01-01', effectiveTo: null, basisCode: 'SAFT_COHORT_2', ...over });
    it('takes the position or a part of it, and nothing wider or on another basis', () => {
        expect(positionFollowsRules(stated({}), proposal)).toBe(true);
        expect(positionFollowsRules(stated({ effectiveFrom: '2027-06-01', effectiveTo: '2027-12-31' }), proposal)).toBe(true);
        expect(positionFollowsRules(stated({ effectiveFrom: '2026-12-01' }), proposal)).toBe(false);
        expect(positionFollowsRules(stated({ basisCode: 'SAFT_COHORT_1' }), proposal)).toBe(false);
        expect(positionFollowsRules(stated({ scopeDecision: 'OUT_OF_SCOPE', effectiveFrom: '2026-01-01', basisCode: 'SAFT_NOT_YET_DUE' }), proposal)).toBe(false);
    });
});

describe('replacing a refused filing', () => {
    it.each([
        ['SAF_T', '2026-11', '2027-01-05', 'SAFT_COHORT_1', '2027-03-01'],
        ['SAF_T', '2027-01', '2027-03-03', 'SAFT_COHORT_1', '2027-03-10'],
        ['SAF_T', '2027-01', '2027-03-03', 'SAFT_COHORT_2', '2028-02-29'],
        // The first year's window is over, so seven days are left.
        ['SAF_T', '2026-11', '2027-03-04', 'SAFT_COHORT_1', '2027-03-11'],
        // The annual file has no stated window, and an unknown group none either.
        ['SAF_T', '2026', '2027-07-05', 'SAFT_COHORT_1', '2027-07-12'],
        ['SAF_T', '2026-11', '2027-01-05', 'ADVISER_OPINION', '2027-01-12'],
        ['CIT_ANNUAL_RETURN', '2026', '2027-07-05', null, '2027-07-12'],
        // A Sunday moves to the working day after it.
        ['CIT_ANNUAL_RETURN', '2026', '2027-07-04', null, '2027-07-12'],
    ] as const)('%s %s refused on %s under %s: by %s', (service, period, on, basis, due) => {
        expect(rejectionCorrectionDay(service, period, on, basis)).toBe(due);
    });

    it('reads the duty year off every group, and off nothing else', () => {
        expect(['SAFT_COHORT_1', 'SAFT_COHORT_4', 'SAFT_COHORT_5', 'ADVISER_OPINION', null].map(saftDutyYear)).toEqual([2026, 2029, 2030, null, null]);
        expect(FILING_SCOPE_RULES.saft.cohorts.filter((c) => c.confirmed).map((c) => c.cohort)).toEqual([1]);
    });
});
