/**
 * The worked years of the tax rules (P19), G1 to G5, to the cent. An
 * accountant can check every figure here by hand.
 */
import { compute, codesOf, rowsOf, rulesOf, text } from './cit-support';

describe('G1. An ordinary company, 2026', () => {
    const stated = [['7092', 2_000], ['8100', 1_000]] as const;

    it('adds, deducts, taxes at 10% and takes the advances off', () => {
        const c = compute({ result: 100_000, stated, advances: [['04', 3_500], ['07', 3_500]] });
        expect(rowsOf(c, '0310', '0610', '7092', '7090', '0700', '8100', '0800', '1210', '1220', '1400', '1700', '1800', '1910', '1920')).toEqual({
            '0310': text(100_000), '0610': text(100_000), '7092': text(2_000), '7090': text(2_000), '0700': text(2_000), '8100': text(1_000), '0800': text(1_000),
            '1210': text(101_000), '1220': '0', '1400': text(10_100), '1700': text(10_100), '1800': text(7_000), '1910': text(3_100), '1920': '0',
        });
        expect(c.balanceMinor).toBe(text(3_100));
    });

    it('gives the same tax with the income stated as another decrease', () => {
        expect(compute({ result: 100_000, stated: [['7092', 2_000], ['8220', 1_000]] }).taxDueMinor).toBe(text(10_100));
    });

    it('runs interest under чл. 89 on monthly advances that were too low, and not on quarterly ones', () => {
        const advances = [['04', 7_000]] as const;
        const quarterly = compute({ result: 100_000, stated, advances, facts: { advanceRegime: 'QUARTERLY' } });
        expect(quarterly.advanceCheck).toMatchObject({ excessMinor: text(-1_175), interestDays: 260 });
        expect(rowsOf(quarterly, '2710', '2720')).toEqual({ '2710': '0', '2720': '0' });
        expect(codesOf(quarterly)).not.toContain('CIT_ADVANCE_INTEREST:QUARTERLY');

        const monthly = compute({ result: 100_000, stated, advances, facts: { advanceRegime: 'MONTHLY' } });
        expect(monthly.advanceCheck).toMatchObject({ excessMinor: text(1_350), interestFrom: '2026-04-16', interestTo: '2026-12-31', interestDays: 260 });
        expect(rowsOf(monthly, '2710', '2720')).toEqual({ '2710': text(1_350), '2720': '0' });
        expect(codesOf(monthly)).toContain('CIT_ADVANCE_INTEREST:MONTHLY');
    });

    it('states tax overpaid, to refund or to offset as the company says', () => {
        const over = { result: 100_000, stated, advances: [['04', 12_000]] as const };
        const unsaid = compute(over);
        expect(rowsOf(unsaid, '1910', '1920', '2010', '2020')).toEqual({ '1910': '0', '1920': text(1_900), '2010': '0', '2020': '0' });
        expect(codesOf(unsaid)).toContain('CIT_OVERPAID_USE_MISSING');
        expect(rowsOf(compute({ ...over, facts: { overpaidUse: 'REFUND' } }), '2010', '2020')).toEqual({ '2010': text(1_900), '2020': '0' });
        expect(rowsOf(compute({ ...over, facts: { overpaidUse: 'OFFSET' } }), '2010', '2020')).toEqual({ '2010': '0', '2020': text(1_900) });
    });

    it('states a loss year as a loss, without tax, and carries the loss on', () => {
        const c = compute({ result: -5_000, stated });
        expect(rowsOf(c, '0310', '0320', '0620', '1210', '1220', '1400', '1910')).toEqual({
            '0310': '0', '0320': text(5_000), '0620': text(5_000), '1210': '0', '1220': text(4_000), '1400': '0', '1910': '0',
        });
        expect(c.losses.years).toEqual([{ year: 2026, openingMinor: text(4_000), usedMinor: '0', leftMinor: text(4_000), lastYear: 2036, state: 'ARISING' }]);
    });
});

describe('G2. Losses across the change of rules', () => {
    const elected = { lossElection: 'ELECTED' as const };

    it('takes the whole of 2025 and 2026 and 70% of 2027, and stops at what is left', () => {
        const y2025 = compute({ year: 2025, result: 20_000, losses: [[2024, 150_000, 0]], facts: elected });
        expect(rowsOf(y2025, '8210', '8211', '1210', '1400')).toEqual({ '8210': text(20_000), '8211': text(20_000), '1210': '0', '1400': '0' });
        expect(y2025.losses.years[0]).toMatchObject({ leftMinor: text(130_000), lastYear: 2029 });

        const y2026 = compute({ year: 2026, result: 40_000, losses: [[2024, 150_000, 20_000]], facts: elected });
        expect(rowsOf(y2026, '8210', '1210', '1400')).toEqual({ '8210': text(40_000), '1210': '0', '1400': '0' });
        expect(y2026.losses.years[0]).toMatchObject({ leftMinor: text(90_000), lastYear: 2034, state: 'CARRIED' });
        expect(codesOf(y2026)).toContain('CIT_LOSSES_CHANGE_RULES:2027');

        const y2027 = compute({ year: 2027, result: 100_000, losses: [[2024, 150_000, 60_000]], facts: elected });
        expect(y2027.losses).toMatchObject({ baseMinor: text(100_000), capMinor: text(70_000), deductedMinor: text(70_000) });
        expect(rowsOf(y2027, '8210', '1210', '1400')).toEqual({ '8210': text(70_000), '1210': text(30_000), '1400': text(3_000) });
        expect(y2027.losses.years[0].leftMinor).toBe(text(20_000));

        const y2028 = compute({ year: 2028, ruleset: rulesOf(2027), result: 50_000, losses: [[2024, 150_000, 130_000]], facts: elected });
        expect(y2028.losses).toMatchObject({ capMinor: text(35_000), deductedMinor: text(20_000) });
        expect(rowsOf(y2028, '1210', '1400')).toEqual({ '1210': text(30_000), '1400': text(3_000) });
        expect(y2028.losses.years[0]).toMatchObject({ leftMinor: '0', lastYear: null, state: 'USED_UP' });
    });

    it('deducts nothing in 2026 when the right was not chosen in 2025', () => {
        const c = compute({ year: 2026, result: 40_000, losses: [[2024, 150_000, 0]], facts: { lossElection: 'NOT_ELECTED' } });
        expect(rowsOf(c, '8210', '1210', '1400')).toEqual({ '8210': '0', '1210': text(40_000), '1400': text(4_000) });
        expect(c.losses.years[0]).toMatchObject({ state: 'RIGHT_LOST', leftMinor: '0', lastYear: null });
        expect(codesOf(c)).toContain('CIT_LOSS_RIGHT_LOST:2024');
    });
});

describe('G3. Tax against accounting depreciation, with a disposal', () => {
    it('gives 44,000 and 56,000, together the two accounting profits', () => {
        const y2025 = compute({ year: 2025, result: 50_000, assets: [['7010', 12_000], ['8010', 18_000]] });
        const y2026 = compute({ year: 2026, result: 50_000, assets: [['7010', 6_000], ['7020', 42_000], ['8010', 9_000], ['8020', 33_000]] });
        expect(rowsOf(y2025, '1210', '1400')).toEqual({ '1210': text(44_000), '1400': text(4_400) });
        expect(rowsOf(y2026, '1210', '1400')).toEqual({ '1210': text(56_000), '1400': text(5_600) });
        expect(BigInt(y2025.taxResultMinor) + BigInt(y2026.taxResultMinor)).toBe(BigInt(text(100_000)));
    });
});

describe('G4. Temporary differences reversing', () => {
    it('adds leave, unpaid income, an impaired receivable and late interest in 2026', () => {
        const c = compute({ result: 80_000, stated: [['7210', 15_000], ['7050', 4_000], ['7031', 10_000], ['7092', 300]] });
        expect(rowsOf(c, '7030', '7031', '0700', '1210', '1400')).toEqual({
            '7030': text(10_000), '7031': text(10_000), '0700': text(29_300), '1210': text(109_300), '1400': text(10_930),
        });
    });

    it('gives back the leave and the income once paid, in 2027', () => {
        const c = compute({ year: 2027, result: 80_000, stated: [['8220', 15_000], ['8050', 4_000]] });
        expect(rowsOf(c, '1210', '1400')).toEqual({ '1210': text(61_000), '1400': text(6_100) });
    });
});

describe('G5. A donation above the limit', () => {
    const donations = { limit10: text(14_000), limit50: '0', limit15: '0', outside: '0' };

    it('adds back what is above 10% of the accounting profit', () => {
        const c = compute({ result: 100_000, facts: { donations } });
        expect(rowsOf(c, '7096', '7090', '1210', '1400')).toEqual({ '7096': text(4_000), '7090': text(4_000), '1210': text(104_000), '1400': text(10_400) });
        expect(codesOf(c)).toContain('CIT_ROW_TO_CONFIRM:7096');
    });

    it('adds the whole donation back with an accounting loss', () => {
        expect(rowsOf(compute({ result: -5_000, facts: { donations } }), '7096', '1210')).toEqual({ '7096': text(14_000), '1210': text(9_000) });
    });
});
