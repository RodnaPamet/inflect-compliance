/**
 * The minimum insurable income by activity and occupational group (P32.2). Pure.
 *
 * Annex 1 of the State Social Security Budget Act has 86 numbered rows. A row
 * is one or more activities of КИД-2025, and gives an amount a month to each
 * of the nine occupational groups. The row's number is also what declaration 1
 * asks for in field 12.3. The employer's MAIN activity decides the row, not
 * the work of one person; rows 81 and 83 to 85 are for certain staff alone.
 * Row 82, the Central Cooperative Union, has no code.
 *
 * Where the figures come from:
 *  - 2026, both halves: the tables `VT23_202601` and `VT23_202608` of the tax
 *    authority's declaration checker, file `BULNOK1.MDB`, sha256
 *    a164568b4be9a24a50478f8edc313efe32c054b66d6c127dbe55d26b66291de3.
 *  - 2027, and which codes belong to a row: a published table of annex 1,
 *    kik-info.com/spravochnik/mod.php, read on 2 January 2027 (a secondary
 *    source; the State Gazette's page stops before the annex). The checker's
 *    row names for 2026 are the same rows, so the codes serve 2026 too.
 * NO ACCOUNTANT HAS REVIEWED THIS YET.
 *
 * What is not here: row 99 of the checker, which is the minimum wage for
 * employers the minimum does not apply to (budget enterprises, the managers of
 * a condominium), and the half rate of enterprises of people with disabilities.
 *
 * @module lib/erp/payroll/insurance-floors
 */
import { activityDigits } from './accident-rates';

/** Each row with the beginnings of its activity codes. The longest beginning wins, so `01 без 01.48` needs no exception. */
const ROWS: ReadonlyArray<readonly [row: number, codes: string]> = [
    [1, '01 03'], [2, '02'], [3, '0148'], [4, '05'], [5, '06'], [6, '07'], [7, '0811'], [8, '0811'], [9, '0811'], [10, '0812'],
    [11, '0812'], [12, '089 09'], [13, '101 102'], [14, '1012'], [15, '103'], [16, '104'], [17, '105'], [18, '106'], [19, '107 108'], [20, '1081 1082'],
    [21, '109'], [22, '11'], [23, '1105 1106'], [24, '1107'], [25, '12'], [26, '13'], [27, '14'], [28, '141'], [29, '15'], [30, '16'],
    [31, '17'], [32, '18 58 59'], [33, '19'], [34, '20'], [35, '21'], [36, '22'], [37, '23'], [38, '24'], [39, '245'], [40, '25'],
    [41, '26'], [42, '27'], [43, '253 28'], [44, '2811'], [45, '29 30'], [46, '31'], [47, '32 33'], [48, '325'], [49, '351 354'], [50, '352 354 495'],
    [51, '353'], [52, '36 37'], [53, '3811 382 39'], [54, '3812 383'], [55, '41 42 43'], [56, '4211'], [57, '4222'], [58, '46 47 953'], [59, '4646 4773 4774'], [60, '79'],
    [61, '55 56'], [62, '491 492 52'], [63, '493 494'], [64, '50'], [65, '51'], [66, '52'], [67, '53'], [68, '60 61'], [69, '64 65 66'],
    [70, '62 63 68 69 70 71 73 74 77 78 81 82'],
    [71, '80'], [72, '72'], [73, '84'], [74, '85'], [75, '75 86'], [76, '861'], [77, '87 88'], [78, '90 91 92 93 9312'], [79, '951 952 954 96 97'], [80, '94 99'],
    [81, '9312'], [82, ''], [83, '86'], [84, '861'], [85, '861'], [86, '9491'],
];

/** The rows that have an amount for some groups only. */
const ONLY_GROUPS: Readonly<Record<number, string>> = { 81: '3', 84: '1', 85: '123', 86: '2' };

interface FloorTable {
    readonly from: string;
    readonly to: string;
    /** Groups 1 to 9, in cents. */
    readonly usual: readonly number[];
    /** Groups 1 and 2 of the rows that differ; no row differs in another group. */
    readonly differs: Readonly<Record<number, readonly [first: number, second?: number]>>;
}

const TABLES: readonly FloorTable[] = [
    {
        from: '2026-01', to: '2026-07',
        usual: [55_066, 55_066, 55_066, 55_066, 55_066, 55_066, 55_066, 55_066, 55_066],
        differs: {
            13: [75_978], 14: [62_684], 18: [63_758], 20: [58_441], 21: [57_367], 33: [90_141, 66_979], 50: [74_700], 58: [66_417],
            61: [64_730, 55_731], 65: [61_406, 56_395], 69: [81_244], 76: [68_309], 84: [56_395],
        },
    },
    {
        from: '2026-08', to: '2026-12',
        usual: [93_600, 82_600, 77_100, 71_600, 62_020, 62_020, 66_100, 66_100, 62_020],
        differs: {
            13: [129_200], 14: [106_600], 18: [108_400], 20: [99_300], 21: [97_500], 33: [153_200, 100_500], 50: [127_000], 58: [112_900],
            61: [110_000, 83_600], 65: [104_400, 84_600], 69: [138_100], 76: [116_100], 84: [95_900],
        },
    },
    {
        from: '2027-01', to: '2027-12',
        usual: [99_600, 87_900, 82_000, 76_200, 66_000, 66_000, 70_300, 70_300, 66_000],
        differs: {
            13: [137_500], 14: [113_400], 18: [115_300], 20: [105_700], 21: [103_700], 33: [163_000, 106_900], 50: [135_100], 58: [120_100],
            61: [117_000, 89_000], 65: [111_100, 90_000], 69: [146_900], 76: [123_500], 84: [102_000],
        },
    },
];

/** Every row an activity code belongs to. More than one where the annex splits a code by the kind of work or of staff. */
export function insuranceFloorRows(activityCode: string): readonly number[] {
    const digits = activityDigits(activityCode);
    if (digits === null) return [];
    for (let length = 4; length >= 2; length--) {
        const start = digits.slice(0, length);
        const rows = ROWS.filter(([, codes]) => codes.split(' ').includes(start)).map(([row]) => row);
        if (rows.length > 0) return rows;
    }
    return [];
}

/** What the annex gives one row and group in a month, in cents; null where it gives nothing or no table is held. */
export function insuranceFloorOf(periodCode: string, row: number, group: number): number | null {
    const table = TABLES.find((t) => t.from <= periodCode && periodCode <= t.to);
    if (!table || !ROWS.some(([known]) => known === row)) return null;
    if (!(ONLY_GROUPS[row] ?? '123456789').includes(String(group))) return null;
    return table.differs[row]?.[group - 1] ?? table.usual[group - 1] ?? null;
}

/** The lowest and the highest amount a group may have; one and the same unless the code has rows that differ. */
export interface PublishedFloor {
    readonly leastMinor: number;
    readonly mostMinor: number;
}

export interface PublishedFloors {
    readonly rows: readonly number[];
    /** By group, `1` to `9`. A group the rows have no amount for is absent. */
    readonly byGroup: Readonly<Record<string, PublishedFloor>>;
}

/** The published amounts of an activity in a month, or null when none are held for it. */
export function publishedFloorsFor(activityCode: string, periodCode: string): PublishedFloors | null {
    const rows = insuranceFloorRows(activityCode);
    const byGroup: Record<string, PublishedFloor> = {};
    for (let group = 1; group <= 9; group++) {
        const amounts = rows.map((row) => insuranceFloorOf(periodCode, row, group)).filter((minor) => minor !== null);
        if (amounts.length > 0) byGroup[group] = { leastMinor: Math.min(...amounts), mostMinor: Math.max(...amounts) };
    }
    return Object.keys(byGroup).length > 0 ? { rows, byGroup } : null;
}
