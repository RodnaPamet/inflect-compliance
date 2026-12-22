/**
 * When a module's nightly job runs (Islestone module A12c): one with a local
 * time in its manifest (`nightlyJobTimes`) is enqueued by the nightly pass and
 * delayed until the clock next reads that time, in any zone and across a
 * clock change; every other runs with the pass.
 */
import { delayUntilLocalTime } from '@/app-layer/jobs/module-maintenance-dispatch';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';

const at = (iso: string, zone: string, time = '08:00') => {
    const now = new Date(iso);
    return new Date(now.getTime() + delayUntilLocalTime(time, now, zone)).toISOString();
};

describe('delayUntilLocalTime', () => {
    it.each([
        // The pass is at 03:25 UTC.
        ['2026-12-22T03:25:00Z', 'Europe/London', '2026-12-22T08:00:00.000Z'],
        ['2026-12-22T03:25:00Z', 'Europe/Sofia', '2026-12-22T06:00:00.000Z'],
        ['2026-07-01T03:25:00Z', 'Europe/Sofia', '2026-07-01T05:00:00.000Z'],
        // Evening of the day before there: the next 08:00 is that zone's tomorrow.
        ['2026-12-22T03:25:00Z', 'America/Los_Angeles', '2026-12-22T16:00:00.000Z'],
        // Already past 08:00 there: tomorrow's.
        ['2026-12-22T03:25:00Z', 'Asia/Tokyo', '2026-12-22T23:00:00.000Z'],
        // The clocks go forward that night (03:00 becomes 04:00), and back.
        ['2026-03-29T00:25:00Z', 'Europe/Sofia', '2026-03-29T05:00:00.000Z'],
        ['2026-10-25T00:25:00Z', 'Europe/Sofia', '2026-10-25T06:00:00.000Z'],
        ['2026-10-24T12:00:00Z', 'Europe/Sofia', '2026-10-25T06:00:00.000Z'],
    ])('%s in %s runs at %s', (now, zone, runs) => {
        expect(at(now, zone)).toBe(runs);
    });

    it('a time just past on a 25-hour day is the next day’s', () => {
        // 00:10 in Sofia on the day the clocks go back; 24 hours later it is 23:10 the same day.
        expect(at('2026-10-24T21:10:00Z', 'Europe/Sofia', '00:05')).toBe('2026-10-25T22:05:00.000Z');
    });

    it('now is that time: no delay; no such time: refused', () => {
        expect(delayUntilLocalTime('08:00', new Date('2026-12-22T08:00:00Z'), 'Europe/London')).toBe(0);
        for (const time of ['8:00', '24:00', '08:60', '']) expect(() => delayUntilLocalTime(time, new Date(), 'UTC')).toThrow(RangeError);
    });
});

describe('the manifests', () => {
    it('a nightly job is a job of its module, and only a nightly job names a time', () => {
        let timed = 0;
        for (const manifest of Object.values(GRANTED_MODULE_MANIFESTS)) {
            const nightly = manifest.nightlyJobs ?? [];
            expect(manifest.jobs).toEqual(expect.arrayContaining([...nightly]));
            for (const [job, time] of Object.entries(manifest.nightlyJobTimes ?? {})) {
                timed++;
                expect(nightly).toContain(job);
                expect(() => delayUntilLocalTime(time, new Date(), 'UTC')).not.toThrow();
            }
        }
        expect(timed).toBeGreaterThan(0);
    });
});
