/**
 * The minimum insurable income by activity and group (P32.2): the whole table
 * against the sources it was taken from, the lookup by code, and when a floor
 * under it stops a profile.
 */
import { createHash } from 'crypto';
import { insuranceFloorOf, insuranceFloorRows, publishedFloorsFor } from '@/lib/erp/payroll/insurance-floors';
import { employerProfileProblems, proposedProfileProblems, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import type { PayrollRuleset } from '@/lib/erp/payroll/types';
import { august, january, outcomeOf, PROFILE, PROFILE_2027 } from './fixtures';

const MONTHS = ['2026-01', '2026-08', '2027-01'];
const GROUPS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const rules = (month: string) => rulesetForPeriod(month) as PayrollRuleset;
const row = (month: string, n: number) => GROUPS.map((group) => insuranceFloorOf(month, n, group));

describe('the published table', () => {
    it('is the one in the sources, cell by cell', () => {
        const cells = MONTHS.flatMap((month) =>
            Array.from({ length: 86 }, (_, i) => i + 1).flatMap((n) => row(month, n).flatMap((minor, i) => (minor === null ? [] : [`${month};${n};${i + 1};${minor}`]))),
        );
        // Three tables of 82 whole rows and four that have six amounts between them. The digest was made from
        // the tax authority's export (2026) and the published table (2027), not from this code.
        expect(cells).toHaveLength(3 * (82 * 9 + 6));
        expect(createHash('sha256').update(cells.join('\n')).digest('hex')).toBe('f4186a2e081dc0d52f1bc094b8dff166eb5505af2a431ab2d764aa8eb728e131');
    });

    it('gives every group of a row, as read by a person', () => {
        expect(row('2026-07', 70)).toEqual(GROUPS.map(() => 55_066));
        expect(row('2026-12', 70)).toEqual([93_600, 82_600, 77_100, 71_600, 62_020, 62_020, 66_100, 66_100, 62_020]);
        expect(row('2027-12', 70)).toEqual([99_600, 87_900, 82_000, 76_200, 66_000, 66_000, 70_300, 70_300, 66_000]);
        expect(MONTHS.map((month) => insuranceFloorOf(month, 33, 1))).toEqual([90_141, 153_200, 163_000]);
        expect(row('2027-01', 81)).toEqual([null, null, 82_000, null, null, null, null, null, null]);
    });

    it('holds nothing outside its years, rows and groups', () => {
        expect([insuranceFloorOf('2025-12', 70, 1), insuranceFloorOf('2028-01', 70, 1), insuranceFloorOf('2027-01', 99, 1), insuranceFloorOf('2027-01', 70, 10)]).toEqual([null, null, null, null]);
    });
});

describe('the rows of an activity', () => {
    it.each([
        ['62.10', [70]], ['6920', [70]], ['72 10', [72]], ['0148', [3]], ['0111', [1]], ['10.11', [13]], ['10.12', [14]], ['10.85', [19]],
        ['42.11', [56]], ['42.12', [55]], ['46.46', [59]], ['46.47', [58]], ['94.91', [86]],
        // split by what is dug, carried or traded, or by who the person is
        ['0811', [7, 8, 9]], ['35.40', [49, 50]], ['52.10', [62, 66]], ['86.10', [76, 84, 85]], ['93.12', [78, 81]],
        // no such code, or a division the classification no longer has
        ['62', []], ['45.11', []], ['98.10', []], ['', []],
    ])('%s', (code, expected) => expect(insuranceFloorRows(code)).toEqual(expected));

    it('gives a range where the rows of a code differ', () => {
        expect(publishedFloorsFor('86.10', '2027-01')?.byGroup['1']).toEqual({ leastMinor: 99_600, mostMinor: 123_500 });
        expect(publishedFloorsFor('86.10', '2027-01')?.byGroup['4']).toEqual({ leastMinor: 76_200, mostMinor: 76_200 });
        expect(Object.keys(publishedFloorsFor('94.91', '2027-01')?.byGroup ?? {})).toEqual(['2']);
        expect(publishedFloorsFor('45.11', '2027-01')).toBeNull();
        expect(publishedFloorsFor('62.10', '2028-01')).toBeNull();
    });
});

describe('a floor under the published one', () => {
    const with2027 = (floors: Record<string, number>, over = {}) => ({ ...PROFILE_2027, ...over, occupationFloorsMinor: floors });

    it('is a named problem from 2027, group by group', () => {
        for (const [i, minor] of row('2027-01', 70).entries()) {
            const group = String(i + 1);
            expect(employerProfileProblems(with2027({ [group]: minor as number }), rules('2027-01'))).toEqual([]);
            // Five groups have more than the minimum wage; under that the older problem is the one named.
            expect(employerProfileProblems(with2027({ [group]: (minor as number) - 1 }), rules('2027-01'))).toEqual([minor === 66_000 ? 'FLOOR_BELOW_MINIMUM_WAGE' : 'FLOOR_BELOW_PUBLISHED']);
        }
    });

    it('is held to the lowest row of a code that has several', () => {
        const hospital = { economicActivityCode: '86.10', workAccidentBp: 50 };
        expect(employerProfileProblems(with2027({ '1': 99_600 }, hospital), rules('2027-01'))).toEqual([]);
        expect(employerProfileProblems(with2027({ '1': 99_599 }, hospital), rules('2027-01'))).toEqual(['FLOOR_BELOW_PUBLISHED']);
    });

    it('leaves that person out in 2027, and changes nothing in 2026', () => {
        const under = { ...PROFILE_2027.occupationFloorsMinor, '4': 70_000 };
        expect(outcomeOf(january(), PROFILE_2027).kind).toBe('CALCULATED');
        expect(outcomeOf(january(), with2027(under))).toMatchObject({ kind: 'ISOLATED', isolation: 'INPUT_INVALID' });
        // Approved for August before the amounts were held here, at the minimum wage instead of 716.
        expect(outcomeOf(august(), { ...PROFILE, occupationFloorsMinor: { '4': 62_020 } }).kind).toBe('CALCULATED');
    });

    it('is refused when somebody proposes it, in 2026 too', () => {
        const typed = (floors: Record<string, number>) => ({ ...PROFILE, occupationFloorsMinor: floors });
        expect(proposedProfileProblems(typed({ '1': 93_599 }), rules('2026-08'), '2026-08')).toEqual(['FLOOR_BELOW_PUBLISHED']);
        expect(proposedProfileProblems(typed({ '1': 93_600 }), rules('2026-08'), '2026-08')).toEqual([]);
        // Until August the amount of most rows was under the minimum wage.
        expect(proposedProfileProblems(typed({ '1': 62_020 }), rules('2026-07'), '2026-07')).toEqual([]);
        expect(proposedProfileProblems(with2027({ '1': 70_000 }), rules('2027-01'), '2027-01')).toEqual(['FLOOR_BELOW_PUBLISHED']);
        // An activity the table does not know is the person's to answer for.
        expect(proposedProfileProblems({ ...typed({ '1': 62_020 }), economicActivityCode: '45.11' }, rules('2026-08'), '2026-08')).toEqual([]);
    });
});
