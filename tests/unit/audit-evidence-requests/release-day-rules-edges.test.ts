/**
 * The release-date rules' edges: a value that is not `YYYY-MM-DD` is not a
 * day, moving or storing a day that does not exist throws, and an opening
 * refusal maps to the failure the release job records (or to none, when the
 * refusal means a person already changed the draft).
 */
import { addDays, dayAsDate, parseDay, releaseDayRefusal, releaseFailureOf } from '@/lib/audit-evidence-requests/release';

describe('release day rules', () => {
    it('reads only the YYYY-MM-DD shape as a day', () => {
        expect(parseDay('2026/12/21')).toBeNull();
        expect(parseDay('21-12-2026')).toBeNull();
        expect(parseDay('2026-12-21')).toEqual({ y: 2026, m: 12, d: 21 });
        expect(releaseDayRefusal('tomorrow', '2026-12-21')).toBe('RELEASE_DATE_INVALID');
    });

    it('refuses to move or store a day that does not exist', () => {
        expect(() => addDays('2026-02-30', 1)).toThrow('Not a calendar day: 2026-02-30');
        expect(() => dayAsDate('2026-13-01')).toThrow('Not a calendar day: 2026-13-01');
    });

    it.each([
        ['NOT_A_REQUESTER', 'SCHEDULER_MAY_NOT_OPEN'],
        ['AUDIT_READ_ONLY', 'AUDIT_READ_ONLY'],
        ['NO_REQUESTEE', 'NO_REQUESTEE'],
        ['REQUESTER_NOT_ELIGIBLE', 'PEOPLE_NOT_ELIGIBLE'],
        ['REQUESTEE_NOT_ELIGIBLE', 'PEOPLE_NOT_ELIGIBLE'],
        ['TOO_MANY_REQUESTERS', 'PEOPLE_NOT_ELIGIBLE'],
        ['TOO_MANY_REQUESTEES', 'PEOPLE_NOT_ELIGIBLE'],
        ['ON_BOTH_SIDES', 'PEOPLE_NOT_ELIGIBLE'],
    ])('records %s as the failure %s', (reason, failure) => {
        expect(releaseFailureOf(reason)).toBe(failure);
    });

    it.each([['NOT_DRAFT'], [undefined]])('treats %s as no failure', (reason) => {
        expect(releaseFailureOf(reason)).toBeNull();
    });
});
