/**
 * The European Central Bank's reference rates and the one a document is
 * proposed (Inflect Business P30.2). Pure and client-safe.
 *
 * The VAT base of a document in another currency is converted at the last rate
 * the bank published when the tax became due (ЗДДС чл. 26 ал. 6). A rate is
 * PROPOSED and a person confirms it. The bank says its rates are for
 * information only, and the accountancy law names the rates of БНБ: whether
 * the same number serves the books is the accountant's answer, not this file's.
 *
 * The bank publishes around 16:00 in Frankfurt on every TARGET working day. A
 * proposal says which of four things it is: the day's own rate, the last one
 * before a day without any, one from before a working day the bank left out,
 * or one that may have been overtaken since the file was read.
 *
 * @module lib/erp/checks/ecb-rates
 */
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';

export interface PublishedRate {
    readonly currency: string;
    readonly day: CalendarDay;
    readonly unitsPerEuro: string;
}

const RATE = /^(0|[1-9][0-9]{0,8})([.][0-9]{1,6})?$/;
const MAX_RATES = 20_000;

/** Every rate of the bank's own file, or null when it is not that file. */
export function parseEcbRates(xml: string): PublishedRate[] | null {
    if (!/<(?:gesmes:)?Envelope\b/.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) return null;
    const rates: PublishedRate[] = [];
    const seen = new Set<string>();
    let day: string | null = null;
    for (const [, attributes] of xml.matchAll(/<Cube\b([^>]*)>/g)) {
        const of = (name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(attributes)?.[1] ?? null;
        const time = of('time');
        if (time !== null) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(time) || Number.isNaN(Date.parse(time))) return null;
            day = time;
            continue;
        }
        const currency = of('currency');
        const rate = of('rate');
        if (currency === null && rate === null) continue;
        if (day === null || !/^[A-Z]{3}$/.test(currency ?? '') || !RATE.test(rate ?? '') || !/[1-9]/.test(rate ?? '')) return null;
        const key = `${day}|${currency}`;
        if (seen.has(key) || rates.length >= MAX_RATES) return null;
        seen.add(key);
        rates.push({ currency: currency as string, day, unitsPerEuro: rate as string });
    }
    return rates.length > 0 ? rates : null;
}

/** Easter of the western churches, which the bank's calendar follows. */
export function westernEaster(year: number): CalendarDay {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const g = Math.floor((8 * b + 13) / 25);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const n = h + l - 7 * m + 114;
    return `${year}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

/** A day the bank publishes on: no weekend and none of TARGET's six closing days. Bulgarian holidays do not matter. */
export function isEcbWorkingDay(day: CalendarDay): boolean {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) return false;
    if (['01-01', '05-01', '12-25', '12-26'].includes(day.slice(5))) return false;
    const easter = westernEaster(Number(day.slice(0, 4)));
    return day !== addCalendarDays(easter, -2) && day !== addCalendarDays(easter, 1);
}

/** When a day's rates are out, with an hour to spare: 17:00 in Frankfurt. */
function frankfurt(at: Date): { day: CalendarDay; hour: number } {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at);
    const of = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return { day: `${of('year')}-${of('month')}-${of('day')}`, hour: Number(of('hour')) };
}

/** The last day whose rates a file read at `readAt` must hold, no later than `day`. */
export function lastPublishedDay(day: CalendarDay, readAt: Date): CalendarDay {
    const now = frankfurt(readAt);
    let last = now.day < day ? now.day : day;
    if (last === now.day && now.hour < 17) last = addCalendarDays(last, -1);
    while (!isEcbWorkingDay(last)) last = addCalendarDays(last, -1);
    return last;
}

export type RateStanding =
    /** The day's own rate. */
    | 'OF_THE_DAY'
    /** The day has none (a weekend, a closing day, or before 16:00 today): the last one before it. */
    | 'LAST_BEFORE'
    /** The bank left a working day out: the last one before it, and the gap is said. */
    | 'DAY_MISSING'
    /** The file was read before the day's rate could be in it: read it again first. */
    | 'READ_AGAIN';

export interface RateProposal {
    readonly currency: string;
    /** The day the tax became due, as asked. */
    readonly day: CalendarDay;
    readonly unitsPerEuro: string;
    /** The day the bank published it. */
    readonly rateDay: CalendarDay;
    readonly standing: RateStanding;
}

/** Further back than this, a rate is not the last one before a day but an old file. */
export const RATE_MAX_AGE_DAYS = 10;

/**
 * The rate proposed for a day: the newest of `rates` (one currency's) on or
 * before it. Null when none is near enough, and for a day still to come.
 */
export function proposeRate(rates: readonly PublishedRate[], currency: string, day: CalendarDay, readAt: Date | null, now: Date): RateProposal | null {
    if (readAt === null || day > frankfurt(now).day) return null;
    let found: PublishedRate | null = null;
    for (const r of rates) if (r.currency === currency && r.day <= day && (!found || r.day > found.day)) found = r;
    if (!found || found.day < addCalendarDays(day, -RATE_MAX_AGE_DAYS)) return null;
    const couldHold = lastPublishedDay(day, now);
    const fileHolds = lastPublishedDay(day, readAt);
    const standing: RateStanding = found.day === day ? 'OF_THE_DAY'
        : found.day >= couldHold ? 'LAST_BEFORE'
            : fileHolds < couldHold ? 'READ_AGAIN' : 'DAY_MISSING';
    return { currency, day, unitsPerEuro: found.unitsPerEuro, rateDay: found.day, standing };
}
