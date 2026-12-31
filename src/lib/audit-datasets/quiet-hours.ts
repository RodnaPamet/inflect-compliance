/**
 * WHEN CLIENT DATA IS NOT WORKED ON (Infleqt Audit 6c): from 00:00 to 05:30 UTC.
 * The month's start, the nightly copy of the database and the chain of checks
 * after it run then, and an import beside them would slow each. One that is
 * running stops where it can go on from.
 *
 * Pure.
 */
const QUIET_FOR_MS = 5.5 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/**
 * When the quiet hours end, if it is one of them now or will be before `needMs`
 * have passed; null when there is time. For work that cannot stop half-way,
 * `needMs` is the longest it may take.
 */
export function quietUntil(now: Date, needMs = 0): Date | null {
    const ofTheNight = (at: number) => at - (at % DAY_MS) + QUIET_FOR_MS;
    const [start, end] = [now.getTime(), now.getTime() + needMs];
    if (start < ofTheNight(start)) return new Date(ofTheNight(start));
    return end - (end % DAY_MS) > start ? new Date(ofTheNight(end)) : null;
}

/** Whether something that goes on at this time waits for the end of the quiet hours, as a page says it. */
export function isQuietEnd(at: Date): boolean {
    return at.getTime() % DAY_MS === QUIET_FOR_MS;
}
