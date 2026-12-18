/**
 * The PM module's clock seam for "today" (Islestone; module map, F2;
 * `src/lib/pm/clock.ts`). Without `PM_E2E_TODAY` the seam returns the real
 * instant; with it, an instant on that date in every zone, so a day read from
 * it is one fixed day. Production refuses the variable outside the E2E server
 * (`src/env.ts`), which `tests/unit/env.test.ts`'s schema checks cover.
 */
import { fixedTestToday, isCalendarDate, noonIn, todayClock } from '@/lib/pm/clock';

const SAVED = process.env.PM_E2E_TODAY;

function setToday(value: string | undefined) {
    if (value === undefined) delete process.env.PM_E2E_TODAY;
    else process.env.PM_E2E_TODAY = value;
}

afterEach(() => setToday(SAVED));

const ZONES = [
    'UTC',
    'Europe/London',
    'Europe/Sofia',
    'America/Los_Angeles',
    'Pacific/Pago_Pago', // UTC-11
    'Etc/GMT+12', // UTC-12
    'Pacific/Kiritimati', // UTC+14
    'Pacific/Auckland',
    'Asia/Kolkata', // a half-hour offset
    'Australia/Lord_Howe', // a half-hour daylight-saving change
];

/** The calendar date of `instant` as seen in `zone`. */
function dayIn(instant: Date, zone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

describe('todayClock', () => {
    it('returns the real instant without PM_E2E_TODAY', () => {
        const now = new Date('2026-11-26T23:30:00Z');
        setToday(undefined);
        expect(fixedTestToday()).toBeNull();
        expect(todayClock('Europe/Sofia', now)).toBe(now);
    });

    it('returns the real instant when PM_E2E_TODAY is not a real date', () => {
        const now = new Date('2026-11-26T08:00:00Z');
        for (const value of ['2026-02-30', '2026-13-01', 'tomorrow', '']) {
            setToday(value);
            expect({ value, fixed: fixedTestToday() }).toEqual({ value, fixed: null });
            expect(todayClock('UTC', now)).toBe(now);
        }
    });

    it('fixes today in every zone with PM_E2E_TODAY, on a daylight-saving day too', () => {
        setToday('2026-03-29'); // Europe's spring change
        for (const zone of ZONES) {
            const instant = todayClock(zone, new Date('2031-07-04T12:00:00Z'));
            expect({ zone, day: dayIn(instant, zone) }).toEqual({ zone, day: '2026-03-29' });
        }
    });
});

describe('noonIn', () => {
    it('is noon on that date in the zone, across a year of daylight-saving changes', () => {
        for (const zone of ZONES) {
            for (let month = 1; month <= 12; month++) {
                for (const day of [1, 15, 28]) {
                    const ymd = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                    const instant = noonIn(ymd, zone);
                    expect({ zone, ymd, day: dayIn(instant, zone) }).toEqual({ zone, ymd, day: ymd });
                    const hour = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(instant);
                    // Lord Howe's half-hour change can put the wall clock at 12 or 11:30.
                    expect({ zone, ymd, hour: ['11', '12'].includes(hour) }).toEqual({ zone, ymd, hour: true });
                }
            }
        }
    });
});

describe('isCalendarDate', () => {
    it('accepts real dates and refuses the rest', () => {
        expect(isCalendarDate('2028-02-29')).toBe(true);
        expect(isCalendarDate('2026-02-29')).toBe(false);
        expect(isCalendarDate('2026-1-01')).toBe(false);
        expect(isCalendarDate('2026-01-01T00:00')).toBe(false);
    });
});
