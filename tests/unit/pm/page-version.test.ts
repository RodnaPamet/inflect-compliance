/**
 * When a PM page's version is made and which automatic ones the compaction
 * keeps (Islestone module A27a; Islestone's
 * `tests/unit/domain/page-version.test.ts`, sub-phase 4.1e, same licensor; its
 * owner decisions 348, 349 and 362's cap).
 */
import {
    automaticVersionsToDelete,
    EMPTY_PAGE_CONTENT_JSON,
    isoWeekKey,
    PAGE_VERSION_AUTOMATIC_CAP,
    PAGE_VERSION_CONTRIBUTORS_MAX,
    planPageVersions,
    type PageVersionPlanInput,
} from '@/app-layer/domain/pm/page-version';

const MIN = 60_000;
const T0 = new Date('2027-01-10T09:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

function input(over: Partial<PageVersionPlanInput>): PageVersionPlanInput {
    return {
        now: at(0),
        prevStoreAt: null,
        prevContentJson: null,
        newContentJson: 'A',
        editingSince: null,
        accumulated: [],
        storeContributors: ['ann'],
        newest: null,
        requests: [],
        ...over,
    };
}

describe('planPageVersions', () => {
    it('the first store makes no version and starts a session', () => {
        const plan = planPageVersions(input({}));
        expect(plan.versions).toEqual([]);
        expect(plan.editingSince).toEqual(at(0));
        expect(plan.contributorIds).toEqual(['ann']);
    });

    it('a store ten minutes after the last records what the last session left, dated then', () => {
        const plan = planPageVersions(input({ now: at(30), prevStoreAt: at(5), prevContentJson: 'A', newContentJson: 'B', editingSince: at(0), accumulated: ['ann'], storeContributors: ['bob'] }));
        expect(plan.versions).toEqual([{ origin: 'AUTOMATIC', contentJson: 'A', createdAt: at(5), createdByUserId: null, contributorIds: ['ann'], name: null, stateFrom: 'previous' }]);
        expect(plan.editingSince).toEqual(at(30));
        expect(plan.contributorIds).toEqual(['bob']);
    });

    it('no quiet version when the content did not change, or the newest version holds it already', () => {
        expect(planPageVersions(input({ now: at(30), prevStoreAt: at(5), prevContentJson: 'A', newContentJson: 'A', accumulated: ['ann'] })).versions).toEqual([]);
        expect(planPageVersions(input({ now: at(30), prevStoreAt: at(5), prevContentJson: 'A', newContentJson: 'B', newest: { contentJson: 'A', createdAt: at(1) } })).versions).toEqual([]);
    });

    it('within a session: one automatic version an hour, never the newest version again', () => {
        const going = { prevContentJson: 'A', newContentJson: 'B', editingSince: at(0), accumulated: ['ann'] };
        expect(planPageVersions(input({ ...going, now: at(59), prevStoreAt: at(58) })).versions).toEqual([]);
        const hourly = planPageVersions(input({ ...going, now: at(60), prevStoreAt: at(58) }));
        expect(hourly.versions).toEqual([{ origin: 'AUTOMATIC', contentJson: 'B', createdAt: at(60), createdByUserId: null, contributorIds: ['ann'], name: null, stateFrom: 'new' }]);
        expect(hourly.contributorIds).toEqual([]);
        // The hour counts from the newest version when it is later than the session's start.
        expect(planPageVersions(input({ ...going, now: at(100), prevStoreAt: at(99), newest: { contentJson: 'Z', createdAt: at(60) } })).versions).toEqual([]);
        expect(planPageVersions(input({ ...going, now: at(120), prevStoreAt: at(119), newest: { contentJson: 'B', createdAt: at(60) } })).versions).toEqual([]);
    });

    it("a saved version records this store's content with its name and the people who edited", () => {
        const plan = planPageVersions(input({ now: at(3), prevStoreAt: at(2), prevContentJson: 'A', newContentJson: 'A', editingSince: at(0), accumulated: ['ann'], storeContributors: [], requests: [{ origin: 'SAVED', actorUserId: 'cy', name: 'Draft 1' }] }));
        expect(plan.versions).toEqual([{ origin: 'SAVED', contentJson: 'A', createdAt: at(3), createdByUserId: 'cy', contributorIds: ['ann'], name: 'Draft 1', stateFrom: 'new', request: 0 }]);
        expect(plan.contributorIds).toEqual([]);
        // A state that did not project saves what the page last held; an empty page, the empty projection.
        expect(planPageVersions(input({ prevContentJson: 'A', newContentJson: null, requests: [{ origin: 'SAVED', actorUserId: 'cy', name: null }] })).versions[0]).toMatchObject({ contentJson: 'A', stateFrom: 'previous' });
        expect(planPageVersions(input({ newContentJson: null, requests: [{ origin: 'SAVED', actorUserId: 'cy', name: null }] })).versions[0]!.contentJson).toBe(EMPTY_PAGE_CONTENT_JSON);
    });

    it("a restore records what the page held before it, and the restorer's change starts the next", () => {
        const plan = planPageVersions(
            input({
                now: at(40),
                prevStoreAt: at(5),
                prevContentJson: 'A',
                newContentJson: 'OLD',
                accumulated: ['ann'],
                storeContributors: ['cy'],
                requests: [{ origin: 'BEFORE_RESTORE', actorUserId: 'cy', beforeContentJson: 'A', editorsBefore: ['bob'], restored: { id: 'v1', number: 1 } }],
            }),
        );
        // The quiet version would hold the same content as the restore's own: only the restore's is written.
        expect(plan.versions).toEqual([{ origin: 'BEFORE_RESTORE', contentJson: 'A', createdAt: at(40), createdByUserId: 'cy', contributorIds: ['ann', 'bob'], name: null, stateFrom: 'request', request: 0 }]);
        expect(plan.contributorIds).toEqual(['cy']);
        expect(plan.editingSince).toEqual(at(40));
    });

    it('names at most the cap of contributors', () => {
        const many = Array.from({ length: PAGE_VERSION_CONTRIBUTORS_MAX + 20 }, (_, i) => `u${i}`);
        const plan = planPageVersions(input({ storeContributors: many }));
        expect(plan.contributorIds).toHaveLength(PAGE_VERSION_CONTRIBUTORS_MAX);
    });
});

describe('automaticVersionsToDelete', () => {
    const now = new Date('2027-06-30T12:00:00Z');
    const DAY = 86_400_000;
    const v = (id: string, ageMs: number, number = 0) => ({ id, number, createdAt: new Date(now.getTime() - ageMs) });

    it('keeps every version for seven days', () => {
        const versions = Array.from({ length: 50 }, (_, i) => v(`r${i}`, i * 3 * 3_600_000, 100 - i));
        expect(automaticVersionsToDelete(versions, now)).toEqual([]);
    });

    it('then the last of each day to 90 days, then the last of each ISO week', () => {
        const versions = [
            v('d10-late', 10 * DAY + 0, 10),
            v('d10-early', 10 * DAY + 3_600_000, 9),
            v('d30', 30 * DAY, 8),
            v('w-late', 120 * DAY, 7),
            v('w-early', 120 * DAY + 1 * 3_600_000, 6),
        ];
        expect(automaticVersionsToDelete(versions, now).sort()).toEqual(['d10-early', 'w-early']);
    });

    it('keeps the newest 500 at most, and never the newest', () => {
        const versions = Array.from({ length: PAGE_VERSION_AUTOMATIC_CAP + 7 }, (_, i) => v(`n${i}`, i * MIN, 10_000 - i));
        const deleted = automaticVersionsToDelete(versions, now);
        expect(deleted).toHaveLength(7);
        expect(deleted).not.toContain('n0');
        expect(new Set(deleted)).toEqual(new Set(['n500', 'n501', 'n502', 'n503', 'n504', 'n505', 'n506']));
    });

    it('is idempotent: what it keeps, it keeps again', () => {
        const versions = Array.from({ length: 400 }, (_, i) => v(`k${i}`, i * 9 * 3_600_000, 1_000 - i));
        const deleted = new Set(automaticVersionsToDelete(versions, now));
        const kept = versions.filter((x) => !deleted.has(x.id));
        expect(automaticVersionsToDelete(kept, now)).toEqual([]);
    });

    it('reads ISO weeks by the Thursday rule', () => {
        expect(isoWeekKey(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
        expect(isoWeekKey(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
        expect(isoWeekKey(new Date('2026-12-31T23:59:59Z'))).toBe('2026-W53');
    });
});
