/**
 * The next Europe/Sofia clock change a test can work with, as calendar days.
 *
 * A test pinned to one year's change stops testing anything the day that change
 * passes: the database refuses a hold in the past by its OWN clock, and a
 * reminder for a past deadline is never planned. So the year follows today.
 *
 * Both changes happen at 01:00 UTC on the last Sunday of the month. In March,
 * 03:00 local becomes 04:00; in October, 04:00 local becomes 03:00.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The change must be further off than every day a caller counts back from it. */
const LEAD_DAYS = 14;

const MONTH_INDEX = { spring: 2, autumn: 9 } as const;

function lastSunday(year: number, season: keyof typeof MONTH_INDEX): number {
    const lastDay = Date.UTC(year, MONTH_INDEX[season] + 1, 0);
    return lastDay - new Date(lastDay).getUTCDay() * DAY_MS;
}

function firstUsableYear(season: keyof typeof MONTH_INDEX): number {
    const year = new Date().getUTCFullYear();
    return lastSunday(year, season) - Date.now() > LEAD_DAYS * DAY_MS ? year : year + 1;
}

/** `day(0)` is the day of the change as `YYYY-MM-DD`, `day(-1)` the day before it. */
export type ClockChangeDay = (offsetDays: number) => string;

const dayFrom =
    (sunday: number): ClockChangeDay =>
    (offsetDays) =>
        new Date(sunday + offsetDays * DAY_MS).toISOString().slice(0, 10);

export function nextSofiaClockChange(season: keyof typeof MONTH_INDEX): ClockChangeDay {
    return dayFrom(lastSunday(firstUsableYear(season), season));
}

/** A spring change and the autumn change of the SAME year, for a test that walks from one to the other. */
export function nextSofiaClockChangePair(): { spring: ClockChangeDay; autumn: ClockChangeDay } {
    const year = firstUsableYear('spring');
    return { spring: dayFrom(lastSunday(year, 'spring')), autumn: dayFrom(lastSunday(year, 'autumn')) };
}
