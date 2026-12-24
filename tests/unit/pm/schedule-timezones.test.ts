/**
 * The PM module's scheduling engine and its calendar day under different
 * process time zones (Islestone module A14; Islestone's
 * `tests/unit/domain/schedule-timezones.test.ts`, same licensor; its H3,
 * "calendars correct across time zones and daylight-saving changes"). Each
 * zone runs in its own process with `TZ` set before any module loads:
 *
 *   - the engine over inputs whose windows cross the daylight-saving changes
 *     of both hemispheres (Europe's and North America's spring and autumn,
 *     Australia's and Chile's), with holidays and two calendars: every
 *     result byte-equal. The engine reads no clock and no zone: this fails
 *     if a `Date` with a local reading ever enters it;
 *   - `todayIn`, the one conversion from an instant to a calendar's day (an
 *     item's actual start and finish, "today"), one second either side of
 *     every 2026 offset change of five calendar zones in both hemispheres:
 *     the same day in every process, and the wall clock's day in that zone.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import type { ScheduleInput } from '@/app-layer/domain/pm/schedule/types';
import { draw } from '../../helpers/pm-seeded-random';

const ROOT = path.resolve(__dirname, '../../..');
const TSX = require.resolve('tsx/cli');
const SCRIPT = path.join(ROOT, 'tests', 'helpers', 'pm-schedule-under-tz.ts');
/** Process zones: no daylight saving, both hemispheres' daylight saving, a half-hour one, the date line. */
const ZONES = ['UTC', 'Europe/London', 'America/New_York', 'America/Sao_Paulo', 'America/Santiago', 'Australia/Sydney', 'Australia/Lord_Howe', 'Pacific/Apia'];
/** The calendars' zones whose 2026 offset changes `todayIn` is read across. */
const CALENDAR_ZONES = ['Europe/Sofia', 'America/New_York', 'America/Santiago', 'Australia/Sydney', 'Australia/Lord_Howe'];

/**
 * The days around which the inputs are drawn: 2026's daylight-saving changes
 * (Europe 29 March and 25 October, North America 8 March and 1 November,
 * Australia 5 April and 4 October, Chile 5 April and 6 September).
 */
const CHANGES = ['2026-03-08', '2026-03-29', '2026-04-05', '2026-09-06', '2026-10-04', '2026-10-25', '2026-11-01'];

/** A fixed input whose window crosses the change on `around`, with holidays and two calendars. */
function input(around: string, seed: number): ScheduleInput {
    const asOf = toEpochDay(around) - 11;
    const d = draw(seed);
    const items = Array.from({ length: 60 }, (_, i) => {
        const start = d.chance(0.8) ? d.int(asOf - 5, asOf + 40) : null;
        const length = d.int(0, 12);
        return {
            id: `i${String(i).padStart(2, '0')}`,
            calendarId: d.pick(['a', 'b']),
            parentId: null,
            plannedStart: start,
            plannedFinish: start === null ? null : start + length,
            status: 'open' as const,
            actualStart: null,
            actualFinish: null,
            milestoneDue: i % 7 === 0 ? asOf + 20 : null,
            projectDue: i % 11 === 0 ? asOf + 25 : null,
        };
    });
    const edges = items.slice(1).flatMap((it, i) => (i % 3 === 0 ? [{ from: items[i]!.id, to: it.id }] : []));
    return {
        asOf,
        calendars: [
            { id: 'a', workingWeekdays: [1, 2, 3, 4, 5], holidays: [asOf + 11, asOf + 12] },
            { id: 'b', workingWeekdays: [7, 1, 2, 3, 4], holidays: [asOf + 15] },
        ],
        items,
        edges,
    };
}

/** The instants (ms) in [from, to) where the zone's UTC offset changes, found every six hours then by bisection. */
function transitions(zone: string, from: number, to: number): number[] {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    const offset = (t: number) => f.formatToParts(new Date(t)).find((p) => p.type === 'timeZoneName')?.value ?? '';
    const out: number[] = [];
    const step = 6 * 3_600_000;
    let prev = offset(from);
    for (let t = from + step; t < to; t += step) {
        const cur = offset(t);
        if (cur === prev) continue;
        let lo = t - step;
        let hi = t;
        while (hi - lo > 1000) {
            const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
            if (offset(mid) === prev) lo = mid;
            else hi = mid;
        }
        out.push(hi);
        prev = cur;
    }
    return out;
}

describe('computeSchedule and todayIn under eight process time zones', () => {
    it('give byte-equal results, across both hemispheres\' daylight-saving changes', () => {
        const inputs = CHANGES.map((d, k) => input(d, 3101 + k));
        const instants: Array<[string, number]> = CALENDAR_ZONES.flatMap((zone) => {
            const ts = transitions(zone, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1));
            // Two changes a year in each (Lord Howe's is half an hour).
            expect(ts).toHaveLength(2);
            return ts.flatMap((t) => [t - 1000, t, t + 1000].map((at) => [zone, at] as [string, number]));
        });
        const body = JSON.stringify({ inputs, instants });
        const outputs = ZONES.map((tz) => {
            const out = execFileSync(process.execPath, [TSX, SCRIPT], { input: body, env: { ...process.env, TZ: tz }, cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
            const parsed = JSON.parse(out) as { tz: string; results: Array<{ ok: boolean }>; days: number[] };
            expect(parsed.tz).toBe(tz);
            return parsed;
        });
        for (const r of outputs[0]!.results) expect(r.ok).toBe(true);
        for (const o of outputs) expect(JSON.stringify(o.results)).toBe(JSON.stringify(outputs[0]!.results));
        // The day is the wall clock's in the calendar's zone, whatever the process's zone.
        const wall = instants.map(([zone, at]) => new Date(at).toLocaleString('sv-SE', { timeZone: zone }).slice(0, 10));
        for (const o of outputs) expect(o.days.map((d) => fromEpochDay(d))).toEqual(wall);
    }, 180_000);
});
