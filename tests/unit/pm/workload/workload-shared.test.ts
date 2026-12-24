/**
 * What the capacity, time-off and workload usecases share (Islestone module
 * A21a): the workspace's today and its week come from the workspace calendar's
 * zone, whatever a team's calendar says, and a read never covers more people
 * than its bound.
 */
import { compileCalendar, fromEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { defaultResolvedCalendar, type ResolvedCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { assertPeopleBound, todayOfCalendars } from '@/app-layer/usecases/pm/workload-shared';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';

const inZone = (timeZone: string): ResolvedCalendar => {
    const base = defaultResolvedCalendar();
    return { ...base, timeZone, compiled: compileCalendar(base.spec) };
};
const setOf = (workspace: ResolvedCalendar) => ({ workspace, forTeam: () => inZone('Pacific/Pago_Pago'), all: () => [workspace] });

describe('the workspace today', () => {
    afterEach(() => jest.useRealTimers());

    it("is the date in the workspace calendar's zone, and its week starts on that date's Monday", () => {
        // Sunday 13 December 2026, 23:30 UTC: already Monday in Sofia, still Sunday in New York.
        jest.useFakeTimers({ now: new Date('2026-12-13T23:30:00Z') });
        const read = (zone: string) => {
            const { today, currentWeek, timeZone } = todayOfCalendars(setOf(inZone(zone)));
            return [fromEpochDay(today), fromEpochDay(currentWeek), timeZone];
        };
        expect(read('Europe/Sofia')).toEqual(['2026-12-14', '2026-12-14', 'Europe/Sofia']);
        expect(read('America/New_York')).toEqual(['2026-12-13', '2026-12-07', 'America/New_York']);
    });
});

describe('the most people one read covers', () => {
    it('admits the bound and refuses one past it with a 422 that names it', () => {
        expect(() => assertPeopleBound(WORKLOAD_LIMITS.personLimit)).not.toThrow();
        expect(() => assertPeopleBound(WORKLOAD_LIMITS.personLimit + 1)).toThrow(expect.objectContaining({ status: 422, details: { reason: 'WORKLOAD_TOO_LARGE', limit: 500 } }));
    });
});
