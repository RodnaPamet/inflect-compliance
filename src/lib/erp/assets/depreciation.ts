/**
 * How a fixed asset loses value (Inflect Business P18.1). Pure and
 * client-safe: no database and no clock.
 *
 * Every charge is CUMULATIVE. A schedule revision says how much is left to
 * depreciate and from which month; what should have been charged through a
 * month follows from it alone, and the amount due is that less what has been
 * charged. So a month asked twice is due nothing the second time, a late
 * asset catches up in the first open month, and rounding never drifts: the
 * last month takes what is left.
 *
 * The accounting (BOOK) schedule is spread evenly over a life in months. The
 * tax (TAX) schedule charges an annual rate on the cost, month by month,
 * until the cost is used up. Amounts are whole minor units, computed in
 * BigInt.
 *
 * @module lib/erp/assets/depreciation
 */
import { ASSET_TAX_RULESET, type TaxStartRule } from './tax-ruleset';

export const ERP_SCHEDULE_PURPOSES = ['BOOK', 'TAX'] as const;
export type SchedulePurpose = (typeof ERP_SCHEDULE_PURPOSES)[number];

export interface AssetSchedule {
    readonly purpose: SchedulePurpose;
    readonly revision: number;
    /** Still to be depreciated from `firstPeriod` on, residual value excluded. */
    readonly depreciableMinor: number;
    readonly residualMinor: number;
    /** BOOK: the months the amount is spread over. */
    readonly lifeMonths: number | null;
    /** TAX: the annual rate in basis points, on the component's cost. */
    readonly annualRateBp: number | null;
    /** TAX: the last month of that rate and the one after it, when the law's rule ends. */
    readonly rateThroughPeriod?: string | null;
    readonly laterRateBp?: number | null;
    /** Everything written off before `firstPeriod`. */
    readonly priorMinor: number;
    readonly firstPeriod: string;
}

/** A period's position on a line of months. */
function monthIndex(periodCode: string): number {
    return Number(periodCode.slice(0, 4)) * 12 + Number(periodCode.slice(5, 7)) - 1;
}

/** The period `count` months after a period (before it, when negative). */
export function addPeriods(periodCode: string, count: number): string {
    const at = monthIndex(periodCode) + count;
    return `${String(Math.floor(at / 12)).padStart(4, '0')}-${String((at % 12) + 1).padStart(2, '0')}`;
}

/** The months from `first` through `last`, both counted; 0 when `last` is earlier. */
export function periodsThrough(first: string, last: string): number {
    return Math.max(0, monthIndex(last) - monthIndex(first) + 1);
}

/** The first month of accounting depreciation: the month after the asset is in service. */
export function firstBookPeriod(inServiceOn: string): string {
    return addPeriods(inServiceOn.slice(0, 7), 1);
}

/** The first month of tax depreciation, by the ruleset's start rule. */
export function firstTaxPeriod(inServiceOn: string, rule: TaxStartRule = ASSET_TAX_RULESET.startRule): string {
    return addPeriods(inServiceOn.slice(0, 7), rule === 'MONTH_AFTER_IN_SERVICE' ? 1 : 0);
}

/** What a revision itself has charged after `months` months. */
export function chargedAfter(schedule: AssetSchedule, costMinor: number, months: number): number {
    if (months <= 0) return 0;
    const base = BigInt(schedule.depreciableMinor);
    if (schedule.purpose === 'BOOK') {
        const life = schedule.lifeMonths ?? 1;
        return months >= life ? schedule.depreciableMinor : Number((base * BigInt(months)) / BigInt(life));
    }
    const atFirst = schedule.rateThroughPeriod ? Math.min(months, periodsThrough(schedule.firstPeriod, schedule.rateThroughPeriod)) : months;
    const rateMonths = BigInt(schedule.annualRateBp ?? 0) * BigInt(atFirst) + BigInt(schedule.laterRateBp ?? 0) * BigInt(months - atFirst);
    const byRate = (BigInt(costMinor) * rateMonths) / BigInt(120_000);
    return Number(byRate < base ? byRate : base);
}

/** The annual tax rate a schedule charges in a month. */
export function annualRateIn(schedule: Pick<AssetSchedule, 'annualRateBp' | 'rateThroughPeriod' | 'laterRateBp'>, periodCode: string): number | null {
    return schedule.rateThroughPeriod && periodCode > schedule.rateThroughPeriod ? schedule.laterRateBp ?? null : schedule.annualRateBp;
}

/** The revision in force in a period: the newest one that has begun. */
export function scheduleIn(schedules: readonly AssetSchedule[], purpose: SchedulePurpose, periodCode: string): AssetSchedule | null {
    let found: AssetSchedule | null = null;
    for (const s of schedules) {
        if (s.purpose === purpose && s.firstPeriod <= periodCode && (!found || s.revision > found.revision)) found = s;
    }
    return found;
}

/** Everything that should have been written off through a period, or null before the first. */
export function writtenOffThrough(schedules: readonly AssetSchedule[], purpose: SchedulePurpose, costMinor: number, periodCode: string): number | null {
    const s = scheduleIn(schedules, purpose, periodCode);
    return s ? s.priorMinor + chargedAfter(s, costMinor, periodsThrough(s.firstPeriod, periodCode)) : null;
}

/** What is due through a period given what has been written off already. */
export function amountDue(schedules: readonly AssetSchedule[], purpose: SchedulePurpose, costMinor: number, periodCode: string, writtenOffMinor: number): number {
    const expected = writtenOffThrough(schedules, purpose, costMinor, periodCode);
    return expected === null ? 0 : Math.max(0, expected - writtenOffMinor);
}

export interface ForecastMonth {
    readonly periodCode: string;
    readonly amountMinor: number;
    readonly cumulativeMinor: number;
}

/** A forecast looks this many months ahead: a tiny rate on a tiny cost would otherwise take longer than the calendar has. */
const FORECAST_HORIZON_MONTHS = 1_200;

/** The charges still to come after `afterPeriod`, at most `max` months of them and never past the horizon. */
export function forecastAfter(
    schedules: readonly AssetSchedule[], purpose: SchedulePurpose, costMinor: number, afterPeriod: string, writtenOffMinor: number, max: number,
): { months: ForecastMonth[]; truncated: boolean } {
    const months: ForecastMonth[] = [];
    const own = schedules.filter((s) => s.purpose === purpose);
    const last = own.reduce<AssetSchedule | null>((a, s) => (!a || s.revision > a.revision ? s : a), null);
    if (!last) return { months, truncated: false };
    const end = last.priorMinor + last.depreciableMinor;
    let done = writtenOffMinor;
    let period = addPeriods(afterPeriod, 1);
    if (period < own[0].firstPeriod) period = own.reduce((p, s) => (s.firstPeriod < p ? s.firstPeriod : p), own[0].firstPeriod);
    for (let ahead = 0; done < end; ahead++) {
        if (ahead === FORECAST_HORIZON_MONTHS) return { months, truncated: true };
        const due = amountDue(schedules, purpose, costMinor, period, done);
        if (due > 0) {
            if (months.length === max) return { months, truncated: true };
            done += due;
            months.push({ periodCode: period, amountMinor: due, cumulativeMinor: done });
        }
        period = addPeriods(period, 1);
    }
    return { months, truncated: false };
}

/** Who carries a part of an asset's cost, in basis points of 10,000. */
export interface AssetShare {
    readonly costCenter: string | null;
    readonly department: string | null;
    readonly shareBp: number;
}

export const FULL_SHARE_BP = 10_000;

/**
 * An amount split by shares, every cent placed once: each share takes the
 * whole cents it is owed, and the cents left go to the largest remainders,
 * the earlier share first when two are equal.
 */
export function splitByShares(amountMinor: number, shares: readonly AssetShare[]): number[] {
    const total = BigInt(FULL_SHARE_BP);
    const parts = shares.map((s) => BigInt(amountMinor) * BigInt(s.shareBp));
    const out = parts.map((p) => Number(p / total));
    let left = amountMinor - out.reduce((a, b) => a + b, 0);
    const order = parts
        .map((p, i) => ({ i, rest: p % total }))
        .sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1));
    for (const { i } of order) {
        if (left <= 0) break;
        out[i] += 1;
        left -= 1;
    }
    return out;
}
