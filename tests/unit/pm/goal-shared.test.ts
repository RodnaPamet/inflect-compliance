/**
 * What the PM module's goals and initiatives share (Islestone module A16),
 * without a database: the lists' order, the filters' parsing and refusals, a
 * title's and a name's rules, a due date, and progress' two bounds, which no
 * real workspace reaches: over 1,000 projects of one row the row says how many
 * and counts nothing, and over 10,000 projects of one read the read is refused
 * with the count, never cut.
 */
import { NO_SUMMARY, GOAL_PROGRESS_PROJECT_CAP, goalSummariesInTx, initiativeSummariesInTx } from '@/app-layer/usecases/pm/goal-progress';
import { byStatusDueTitle, checkedDescription, checkedName, checkedTitle, parseDueDate, parseHealth, parseStatuses } from '@/app-layer/usecases/pm/goal-shared';
import { GoalRepository, GOALS_LIST_TAKE } from '@/app-layer/repositories/pm/GoalRepository';
import { InitiativeRepository } from '@/app-layer/repositories/pm/InitiativeRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { GOAL_TITLE_MAX, INITIATIVE_NAME_MAX } from '@/lib/pm/goals/limits';

import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('OWNER', { tenantId: 'tn-1' });
const db = {} as never;
const ALL = { kind: 'ALL' } as const;

afterEach(() => jest.restoreAllMocks());

describe("the PM goals' and initiatives' lists", () => {
    it('order by Started, Planned, Completed, Cancelled, then due date with none last, then title, then id', () => {
        const row = (id: string, status: 'PLANNED' | 'STARTED' | 'COMPLETED' | 'CANCELLED', due: string | null, title: string) => ({ id, status, dueDate: due ? new Date(`${due}T00:00:00Z`) : null, title });
        const rows = [
            row('1', 'CANCELLED', null, 'a'),
            row('2', 'PLANNED', null, 'a'),
            row('3', 'PLANNED', '2027-01-02', 'b'),
            row('4', 'STARTED', null, 'z'),
            row('5', 'COMPLETED', '2026-01-01', 'a'),
            row('7', 'PLANNED', '2027-01-02', 'a'),
            row('6', 'PLANNED', '2027-01-02', 'a'),
        ];
        expect(rows.sort(byStatusDueTitle((r) => r.title)).map((r) => r.id)).toEqual(['4', '6', '7', '3', '2', '5', '1']);
    });

    it('refuse a status or a health they do not know, and read `none` as no health set', () => {
        expect(parseStatuses(undefined)).toBeUndefined();
        expect(parseStatuses('STARTED, PLANNED')).toEqual(['STARTED', 'PLANNED']);
        expect(() => parseStatuses('ACTIVE')).toThrow('Invalid status');
        expect(parseHealth('none,AT_RISK')).toEqual([null, 'AT_RISK']);
        expect(() => parseHealth('FINE')).toThrow('Invalid health');
    });

    it('hold a title and a name to one line within their length, and a due date to a real date', () => {
        expect(checkedTitle(' Ship\nit ')).toBe('Ship it');
        expect(() => checkedTitle(' \n ')).toThrow('A goal needs a title.');
        expect(() => checkedTitle('x'.repeat(GOAL_TITLE_MAX + 1))).toThrow("A goal's title is at most");
        expect(checkedName('x'.repeat(INITIATIVE_NAME_MAX))).toHaveLength(INITIATIVE_NAME_MAX);
        expect(() => checkedName('')).toThrow('An initiative needs a name.');
        expect(() => checkedName('x'.repeat(INITIATIVE_NAME_MAX + 1))).toThrow("An initiative's name is at most");
        expect([checkedDescription(undefined), checkedDescription(null), checkedDescription('  '), checkedDescription(' why ')]).toEqual([undefined, null, null, 'why']);
        expect(parseDueDate('2027-03-01')).toEqual(new Date('2027-03-01T00:00:00Z'));
        expect([parseDueDate(undefined), parseDueDate(null)]).toEqual([undefined, null]);
        expect(() => parseDueDate('2027-02-30')).toThrow('is not a date');
    });
});

describe("the bounds of PM goals' progress", () => {
    const links = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, initiativeId: 'i1' }));
    const row = { id: 'i1', dueDate: new Date('2020-01-01T00:00:00Z') };

    it('a row over 1,000 projects says how many and shows no progress; at 1,000 it counts', async () => {
        const linked = jest.spyOn(ProjectRepository, 'linksOfInitiatives').mockResolvedValue(links(GOAL_PROGRESS_PROJECT_CAP + 1));
        jest.spyOn(WorkItemRepository, 'countsByProjects').mockResolvedValue([{ projectId: 'p0', stateCategory: 'STARTED', count: 2 }]);
        const over = await initiativeSummariesInTx(db, ctx, ALL, [row], 30_000);
        expect(over.get('i1')).toEqual({ progress: null, late: false, tooManyProjects: GOAL_PROGRESS_PROJECT_CAP + 1 });
        linked.mockResolvedValue(links(GOAL_PROGRESS_PROJECT_CAP));
        const at = await initiativeSummariesInTx(db, ctx, ALL, [row], 30_000);
        expect(at.get('i1')).toEqual({ progress: { scope: 2, done: 0, started: 2 }, late: true, tooManyProjects: null });
        expect(await initiativeSummariesInTx(db, ctx, ALL, [], 30_000)).toEqual(new Map());
        expect(NO_SUMMARY.progress).toBeNull();
    });

    it('a read over 10,000 projects or 2,000 goals is refused with the count (422), never cut', async () => {
        jest.spyOn(ProjectRepository, 'linksOfInitiatives').mockResolvedValue(links(10_001));
        await expect(initiativeSummariesInTx(db, ctx, ALL, [row], 30_000)).rejects.toMatchObject({ status: 422, details: { reason: 'GOAL_PROGRESS_TOO_LARGE', count: 10_001, limit: 10_000 } });
        jest.spyOn(GoalRepository, 'liveTree').mockResolvedValue(Array.from({ length: GOALS_LIST_TAKE + 1 }, (_, i) => ({ id: `g${i}`, parentId: null })) as never);
        const initiatives = jest.spyOn(InitiativeRepository, 'liveOfGoals');
        await expect(goalSummariesInTx(db, ctx, ALL, [{ id: 'g0', dueDate: null }], 30_000)).rejects.toMatchObject({ status: 422, details: { reason: 'GOAL_PROGRESS_TOO_LARGE' } });
        expect(initiatives).not.toHaveBeenCalled();
    });
});
