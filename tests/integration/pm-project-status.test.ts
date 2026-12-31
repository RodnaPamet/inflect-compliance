/**
 * A project's status over a period (Islestone module 7.4a), on a real
 * database, as `app_user`, over planted histories:
 *
 *   - what was done, added, moved out and is open is the Analytics page's own
 *     figure for the project and the period, and what came in less what left is
 *     the rise of its burn-up's scope, by hand and over random histories;
 *   - days begin and end in the zone of the project's team;
 *   - what slipped counts an item once, says nothing of what was not recorded,
 *     and says since when due dates are;
 *   - blocked items with their open blockers, those the reader does not see
 *     counted and never named;
 *   - the signals: the ages and the 85th percentile of the Analytics page, the
 *     links on the critical path of the project's timeline, the people the
 *     Workload page flags;
 *   - who is over capacity is told to a person who may see workload and to
 *     nobody else, apart from the facts, which name no person at all;
 *   - a guest is refused, another workspace finds nothing, the route asks the
 *     same, and a read writes nothing to the audit trail.
 */
import { NextRequest } from 'next/server';
import type { PrismaClient, WorkflowStateCategory } from '@prisma/client';
import fc from 'fast-check';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
}));

import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { scopeChangesOf } from '@/app-layer/domain/pm/status/changes';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import { getAnalyticsCounts, getDurations, getFlow } from '@/app-layer/usecases/pm/analytics';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { getProjectStatus, getProjectStatusFacts } from '@/app-layer/usecases/pm/project-status';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { getWorkload } from '@/app-layer/usecases/pm/workload';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { projectStatusPageContext } from '@/lib/pm/server/project-status-page.server';
import { STATUS_LIST_LIMIT, type StatusItem, type StatusList } from '@/lib/pm/status/types';
import { computeTimelineSchedule } from '@/lib/pm/work-items/timeline';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld, type PlantedRow } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

/** The moment of reading: Friday 21 March 2031, noon UTC. Mondays: 3, 10, 17 March. */
const NOW = new Date('2031-03-21T12:00:00.000Z');
const at = (s: string) => new Date(`2031-${s}:00.000Z`);
/** The two weeks before it. */
const PERIOD = { from: '2031-03-10', to: '2031-03-21' };
const titles = (list: StatusList<StatusItem>) => list.items.map((i) => i.title).sort();

describeFn("a project's status", () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-sts');
    const w2 = new PmAnalyticsWorld(prismaTestClient(), 'pm-stb');
    let owner: RequestContext;
    /** Nobody's name or id may stand in the facts, so this one is easy to find. */
    let zlatka = '';

    beforeAll(async () => {
        await w.open();
        await w2.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${w2.tenantId}`;
        owner = w.as('owner');
        zlatka = await w.addMember('zlatka', 'EDITOR', 'Zlatka Unmistakable');
    });
    afterAll(async () => {
        await w2.close();
        await w.close();
    });

    const project = async (world: PmAnalyticsWorld, name: string, keyPrefix: string, teamId = world.teamId) => (await createProject(world.as('owner'), { teamId, name, keyPrefix })).id;
    /** An item with a record of its own: its last row's state is the item's. */
    async function live(world: PmAnalyticsWorld, projectId: string, title: string, rows: PlantedRow[]) {
        const last = rows.at(-1)!;
        await world.item(title, last.category, last.projectId ?? projectId);
        await world.history(
            title,
            rows.map((r) => ({ projectId, ...r })),
        );
        if (last.deleted) await world.prisma.workItem.update({ where: { id: world.ids[title]! }, data: { deletedAt: last.at } });
        return world.ids[title]!;
    }

    describe('what happened in the period', () => {
        let p = '';
        let q = '';
        beforeAll(async () => {
            p = w.projectId;
            q = w.otherProjectId;
            const elsewhere = { projectId: w.otherProjectId, teamId: w.otherTeamId };
            const histories: Array<[string, PlantedRow[]]> = [
                ['finished', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('03-11T09:00'), category: 'STARTED' }, { at: at('03-13T09:00'), category: 'DONE' }]],
                ['finished twice', [{ at: at('02-03T09:00'), category: 'STARTED' }, { at: at('03-11T09:00'), category: 'DONE' }, { at: at('03-12T09:00'), category: 'STARTED' }, { at: at('03-18T09:00'), category: 'DONE' }]],
                ['reopened', [{ at: at('02-03T09:00'), category: 'STARTED' }, { at: at('03-11T09:00'), category: 'DONE' }, { at: at('03-14T09:00'), category: 'STARTED' }]],
                ['finished before', [{ at: at('02-03T09:00'), category: 'STARTED' }, { at: at('03-07T09:00'), category: 'DONE' }]],
                ['new', [{ at: at('03-14T09:00'), category: 'BACKLOG' }]],
                ['new and finished', [{ at: at('03-12T09:00'), category: 'STARTED' }, { at: at('03-13T09:00'), category: 'DONE' }]],
                ['new and cancelled', [{ at: at('03-12T09:00'), category: 'BACKLOG' }, { at: at('03-13T09:00'), category: 'CANCELLED' }]],
                ['new and deleted', [{ at: at('03-12T09:00'), category: 'BACKLOG' }, { at: at('03-13T09:00'), category: 'BACKLOG', deleted: true }]],
                ['new and moved out', [{ at: at('03-12T09:00'), category: 'BACKLOG' }, { at: at('03-14T09:00'), category: 'BACKLOG', ...elsewhere }]],
                ['moved in', [{ at: at('02-03T09:00'), category: 'UNSTARTED', ...elsewhere }, { at: at('03-13T09:00'), category: 'UNSTARTED' }]],
                ['moved out', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('03-17T09:00'), category: 'UNSTARTED', ...elsewhere }]],
                ['out and back', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('03-11T09:00'), category: 'UNSTARTED', ...elsewhere }, { at: at('03-17T09:00'), category: 'UNSTARTED' }]],
                ['taken up again', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('02-20T09:00'), category: 'CANCELLED' }, { at: at('03-16T09:00'), category: 'BACKLOG' }]],
                ['cancelled', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('03-19T09:00'), category: 'CANCELLED' }]],
                ['deleted since', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('03-19T09:00'), category: 'UNSTARTED', deleted: true }]],
                ['untouched', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }]],
            ];
            // guardrail-allow: n+1 — a test's items, one after another.
            for (const [title, rows] of histories) await live(w, p, title, rows);
        });

        it('says what was done, added and moved out, each item by its key and the day', async () => {
            const { done, added, left, openNow, project: named } = await getProjectStatusFacts(owner, p, PERIOD, NOW);
            expect(named).toEqual({ id: p, key: 'PLT', name: 'Platform' });
            // The newest first; an item finished twice is one, on the day it was last finished.
            expect(done.items.map((i) => i.on)).toEqual(['2031-03-18', '2031-03-13', '2031-03-13']);
            expect([done.items[0]!.title, titles(done)]).toEqual(['finished twice', ['finished', 'finished twice', 'new and finished']]);
            expect(done.items[0]!.key).toMatch(/^PLT-\d+$/);
            expect(added.items.map((i) => [i.title, i.how, i.on])).toEqual([
                ['taken up again', 'BACK', '2031-03-16'],
                ['new', 'CREATED', '2031-03-14'],
                ['moved in', 'MOVED_IN', '2031-03-13'],
                ...added.items.slice(3).map((i) => [i.title, 'CREATED', '2031-03-12']),
            ]);
            expect(titles(added)).toEqual(['moved in', 'new', 'new and cancelled', 'new and finished', 'new and moved out', 'taken up again']);
            expect(added.byHow).toEqual({ CREATED: 4, IMPORTED: 0, MOVED_IN: 1, BACK: 1 });
            expect(left.items.map((i) => [i.title, i.how, i.on])).toEqual([
                ['cancelled', 'CANCELLED', '2031-03-19'],
                ['moved out', 'MOVED', '2031-03-17'],
                ['new and moved out', 'MOVED', '2031-03-14'],
                ['new and cancelled', 'CANCELLED', '2031-03-13'],
            ]);
            // An item deleted since is counted and not named: only whoever may restore it sees it.
            expect(left).toMatchObject({ total: 5, more: 0, byHow: { MOVED: 2, CANCELLED: 2, DELETED: 1 } });
            expect(openNow).toBe(6);
        });

        it("agrees with the Analytics page on the same project and period", async () => {
            for (const [projectId, period] of [
                [p, PERIOD],
                [q, PERIOD],
                [p, { from: '2031-02-01', to: '2031-03-21' }],
                [p, { from: '2031-03-13', to: '2031-03-13' }],
                [p, { from: '2031-03-20', to: '2031-04-30' }],
                [p, { from: '2031-04-01', to: '2031-04-30' }],
            ] as const) {
                const facts = await getProjectStatusFacts(owner, projectId, period, NOW);
                const counts = await getAnalyticsCounts(owner, { projectId, ...period }, NOW);
                expect([period, facts.done.total, facts.added.byHow.CREATED, facts.openNow]).toEqual([period, counts.doneInWindow, counts.createdInWindow, counts.open]);
                expect(facts.period).toEqual({ from: counts.from, to: counts.to, asOf: counts.asOf, timeZone: counts.timeZone });
            }
        });

        it('the scope of the burn-up rose by what came in less what left', async () => {
            const { added, left } = await getProjectStatusFacts(owner, p, PERIOD, NOW);
            const { burnUp } = await getFlow(owner, { projectId: p, from: '2031-03-09', to: PERIOD.to, burnUp: true }, NOW);
            expect(burnUp!.points[0]!.date).toBe('2031-03-09');
            expect(burnUp!.points.at(-1)!.scope - burnUp!.points[0]!.scope).toBe(added.total - left.total);
            expect(added.total - left.total).toBe(1);
        });

        it('more came in than was finished: the scope grew, and not over a period where it did not', async () => {
            const { signals } = await getProjectStatusFacts(owner, p, PERIOD, NOW);
            expect(signals.scopeGrowth).toEqual({ raised: true, added: 6, done: 3, left: 5 });
            const later = await getProjectStatusFacts(owner, p, { from: '2031-03-18', to: '2031-03-21' }, NOW);
            expect(later.signals.scopeGrowth).toEqual({ raised: false, added: 0, done: 1, left: 2 });
        });

        it('an archived project answers as it stood, with its open items', async () => {
            const id = await project(w, 'Archived', 'ARC');
            await live(w, id, 'arc-done', [{ at: at('02-03T09:00'), category: 'STARTED' }, { at: at('03-13T09:00'), category: 'DONE' }]);
            await live(w, id, 'arc-open', [{ at: at('03-12T09:00'), category: 'STARTED' }]);
            await setProjectArchived(owner, id, true);
            const facts = await getProjectStatusFacts(owner, id, PERIOD, NOW);
            const counts = await getAnalyticsCounts(owner, { projectId: id, ...PERIOD, includeArchived: true }, NOW);
            expect([facts.done.total, facts.added.byHow.CREATED, facts.openNow]).toEqual([1, 1, 1]);
            expect([counts.doneInWindow, counts.createdInWindow, counts.open]).toEqual([1, 1, 1]);
        });

        it('an empty project has nothing to say, and raises nothing', async () => {
            const { period: _p, project: _n, signals, ...rest } = await getProjectStatusFacts(owner, await project(w, 'Empty', 'EMP'), PERIOD, NOW);
            const none = { total: 0, items: [], more: 0 };
            expect(rest).toEqual({
                openNow: 0,
                done: none,
                added: { ...none, byHow: { CREATED: 0, IMPORTED: 0, MOVED_IN: 0, BACK: 0 } },
                left: { ...none, byHow: { MOVED: 0, CANCELLED: 0, DELETED: 0 } },
                slipped: { ...none, record: { covers: 'WHOLE' }, undated: none, earlier: 0 },
                blocked: none,
            });
            expect([signals.longStarted.raised, signals.criticalBlockers.raised, signals.scopeGrowth.raised]).toEqual([false, false, false]);
            expect(signals.criticalBlockers.schedule).toBe('NO_DATES');
        });

        it('a period past 366 days, or backwards, is refused as the Analytics page refuses it', async () => {
            for (const period of [{ from: '2030-03-20', to: '2031-03-21' }, { from: '2031-03-21', to: '2031-03-20' }]) {
                await expect(getProjectStatusFacts(owner, p, period, NOW)).rejects.toMatchObject({ status: 400, details: { reason: 'ANALYTICS_RANGE' } });
            }
        });
    });

    describe("the days are the project's team's", () => {
        let tokyo = '';
        beforeAll(async () => {
            const team = await createTeam(owner, { name: 'Tokyo' });
            await setTeamWorkingCalendar(owner, team.id, { timeZone: 'Asia/Tokyo', workingWeekdays: [1, 2, 3, 4, 5] } as never);
            tokyo = await project(w, 'Tokyo', 'TKY', team.id);
            const here = { projectId: tokyo, teamId: team.id };
            const done = (end: string): PlantedRow[] => [{ ...here, at: at('02-03T09:00'), category: 'STARTED' }, { ...here, at: at(end), category: 'DONE' }];
            // Midnight in Tokyo is 15:00 UTC the day before.
            await live(w, tokyo, 'the evening before', done('03-09T14:59'));
            await live(w, tokyo, 'the first minute', done('03-09T15:00'));
            await live(w, tokyo, 'the last minute', done('03-14T14:59'));
            await live(w, tokyo, 'the minute after', done('03-14T15:00'));
            await live(w, tokyo, 'due moved', [
                { ...here, at: at('02-03T09:00'), category: 'STARTED', due: '2031-03-12' },
                { ...here, at: at('03-14T14:59'), category: 'STARTED', due: '2031-03-17', datesOnly: true },
                { ...here, at: at('03-14T15:00'), category: 'STARTED', due: '2031-04-30', datesOnly: true },
            ]);
        });

        it('an item done in the first or last minute of the period is in it, the minutes beside them are not', async () => {
            const period = { from: '2031-03-10', to: '2031-03-14' };
            const facts = await getProjectStatusFacts(owner, tokyo, period, NOW);
            expect(facts.period.timeZone).toBe('Asia/Tokyo');
            expect(facts.done.items.map((i) => [i.title, i.on])).toEqual([['the last minute', '2031-03-14'], ['the first minute', '2031-03-10']]);
            expect(facts.done.total).toBe((await getAnalyticsCounts(owner, { projectId: tokyo, ...period }, NOW)).doneInWindow);
            // The date at the period's end, not the one a minute later.
            expect(facts.slipped.items.map((i) => [i.title, i.from, i.to])).toEqual([['due moved', '2031-03-12', '2031-03-17']]);
        });
    });

    describe('what slipped', () => {
        let s = '';
        const moved = (first: string | null, ...then: Array<[string, string | null]>): PlantedRow[] => [
            { at: at('02-03T09:00'), category: 'UNSTARTED', due: first },
            ...then.map(([when, due]): PlantedRow => ({ at: at(when), category: 'UNSTARTED', due, datesOnly: true })),
        ];
        beforeAll(async () => {
            s = await project(w, 'Slips', 'SLP');
            await live(w, s, 'moved twice', moved('2031-03-12', ['03-11T09:00', '2031-03-14'], ['03-13T09:00', '2031-03-24']));
            await live(w, s, 'moved a day', moved('2031-03-12', ['03-11T09:00', '2031-03-13']));
            await live(w, s, 'moved with its state', [...moved('2031-03-12'), { at: at('03-12T09:00'), category: 'STARTED', due: '2031-03-19' }]);
            await live(w, s, 'moved before the period too', moved('2031-02-20', ['03-05T09:00', '2031-03-12'], ['03-12T09:00', '2031-03-18']));
            await live(w, s, 'first date', moved(null, ['03-11T09:00', '2031-04-30']));
            await live(w, s, 'first date, then moved', moved(null, ['03-11T09:00', '2031-03-12'], ['03-12T09:00', '2031-03-14']));
            await live(w, s, 'made with a date', [{ at: at('03-11T09:00'), category: 'UNSTARTED', due: '2031-04-30' }]);
            await live(w, s, 'there and back', moved('2031-03-12', ['03-11T09:00', '2031-03-20'], ['03-12T09:00', '2031-03-12']));
            await live(w, s, 'brought forward', moved('2031-03-28', ['03-11T09:00', '2031-03-20']));
            await live(w, s, 'date taken away', moved('2031-03-12', ['03-11T09:00', '2031-03-14'], ['03-12T09:00', null]));
            await live(w, s, 'moved and cancelled', [...moved('2031-03-12', ['03-11T09:00', '2031-03-20']), { at: at('03-12T09:00'), category: 'CANCELLED', due: '2031-03-20' }]);
            await live(w, s, 'moved and deleted', [...moved('2031-03-12', ['03-11T09:00', '2031-03-20']), { at: at('03-12T09:00'), category: 'UNSTARTED', due: '2031-03-20', deleted: true }]);
            await live(w, s, 'moved elsewhere, then here', [
                { at: at('02-03T09:00'), category: 'UNSTARTED', due: '2031-03-12', projectId: w.otherProjectId, teamId: w.otherTeamId },
                { at: at('03-11T09:00'), category: 'UNSTARTED', due: '2031-03-20', datesOnly: true, projectId: w.otherProjectId, teamId: w.otherTeamId },
                { at: at('03-12T09:00'), category: 'UNSTARTED', due: '2031-03-20' },
            ]);
        });

        it('counts each item once, from its date before the first change to its date at the end', async () => {
            const { slipped } = await getProjectStatusFacts(owner, s, PERIOD, NOW);
            expect(slipped.items.map((i) => [i.title, i.from, i.to, i.workingDays])).toEqual([
                ['moved twice', '2031-03-12', '2031-03-24', 8],
                ['moved with its state', '2031-03-12', '2031-03-19', 5],
                ['moved before the period too', '2031-03-12', '2031-03-18', 4],
                ['first date, then moved', '2031-03-12', '2031-03-14', 2],
                ['moved a day', '2031-03-12', '2031-03-13', 1],
            ]);
            expect(slipped.undated.items.map((i) => [i.title, i.from])).toEqual([['date taken away', '2031-03-12']]);
            expect(slipped.earlier).toBe(1);
            expect(slipped.record).toEqual({ covers: 'WHOLE' });
        });

        it('a date moved alone is no work: nothing but the slips changes', async () => {
            const facts = await getProjectStatusFacts(owner, s, PERIOD, NOW);
            expect([facts.done.total, titles(facts.added), titles(facts.left)]).toEqual([0, ['made with a date', 'moved elsewhere, then here'], ['moved and cancelled']]);
        });

        it('says since when due dates are recorded, and nothing of the time before', async () => {
            const old = await project(w2, 'Old', 'OLD');
            const other = await project(w2, 'Other', 'OTH');
            const own = w2.as('owner');
            const record = async () => (await getProjectStatusFacts(own, old, PERIOD, NOW)).slipped;
            // Rows from before the dates were kept: whatever happened to the date, nobody wrote it down.
            await live(w2, old, 'older', [{ at: at('02-03T09:00'), category: 'UNSTARTED' }, { at: at('03-12T09:00'), category: 'STARTED' }]);
            expect(await record()).toMatchObject({ total: 0, record: { covers: 'NONE' } });
            // The first row with its dates, in another project of the workspace, says that they are kept from then on.
            await live(w2, other, 'newer', [{ at: at('03-17T09:00'), category: 'UNSTARTED', due: null }]);
            expect(await record()).toMatchObject({ total: 0, record: { covers: 'PART', since: '2031-03-17' } });
            // A change of a date alone found earlier says it of its own day.
            await live(w2, old, 'moved early', [
                { at: at('02-03T09:00'), category: 'UNSTARTED' },
                { at: at('03-14T09:00'), category: 'UNSTARTED', due: '2031-03-20', datesOnly: true },
            ]);
            await w2.prisma.workItemTransition.updateMany({ where: { tenantId: w2.tenantId, workItemId: w2.ids['moved early']!, datesOnly: true }, data: { fromDueDate: new Date('2031-03-14') } });
            expect(await record()).toMatchObject({ total: 1, record: { covers: 'PART', since: '2031-03-14' } });
            // A later period is covered whole; a project whose own first row has its dates always is.
            expect((await getProjectStatusFacts(own, old, { from: '2031-03-18', to: '2031-03-21' }, NOW)).slipped.record).toEqual({ covers: 'WHOLE' });
            expect((await getProjectStatusFacts(own, other, PERIOD, NOW)).slipped.record).toEqual({ covers: 'WHOLE' });
        });
    });

    describe('what is blocked', () => {
        let b = '';
        const make = async (title: string, extra: Record<string, unknown> = {}) => (w.ids[title] = (await createWorkItem(owner, { projectId: b, typeId: w.typeId, title, ...extra })).id);
        beforeAll(async () => {
            b = await project(w, 'Blocks', 'BLK');
            await make('held by one', { dueDate: '2031-04-10' });
            await make('held by five', { dueDate: '2031-04-01' });
            await make('held by a finished one');
            await make('held by a deleted one');
            await make('finished itself');
            for (const n of [1, 2, 3, 4, 5]) await make(`blocker ${n}`, n === 3 ? { dueDate: '2031-03-30' } : {});
            await make('over there', { projectId: w.otherProjectId });
            const blocks = (from: string, to: string) => addWorkItemRelation(owner, w.ids[from]!, { type: 'BLOCKS', toId: w.ids[to]! });
            await blocks('over there', 'held by one');
            for (const n of [1, 2, 3, 4, 5]) await blocks(`blocker ${n}`, 'held by five');
            await make('was a blocker');
            await blocks('was a blocker', 'held by a finished one');
            await make('gone blocker');
            await blocks('gone blocker', 'held by a deleted one');
            await blocks('blocker 1', 'finished itself');
            const done = w.states.DONE;
            await setWorkItemState(owner, w.ids['was a blocker']!, { stateId: done });
            await setWorkItemState(owner, w.ids['finished itself']!, { stateId: done });
            await prisma.workItem.update({ where: { id: w.ids['gone blocker']! }, data: { deletedAt: new Date() } });
        });

        it('names the open items an open item blocks, the first due first, with who holds them', async () => {
            const { blocked } = await getProjectStatusFacts(owner, b, PERIOD, NOW);
            expect(blocked.total).toBe(2);
            expect(blocked.items.map((i) => ({ title: i.title, due: i.dueDate, by: i.blockers.map((x) => x.title), more: i.moreBlockers, hidden: i.hiddenBlockers }))).toEqual([
                { title: 'held by five', due: '2031-04-01', by: ['blocker 3', 'blocker 1', 'blocker 2'], more: 2, hidden: 0 },
                // From another project: a blocker is one wherever it is.
                { title: 'held by one', due: '2031-04-10', by: ['over there'], more: 0, hidden: 0 },
            ]);
        });

        it('a blocker the reader does not see is counted and never named', async () => {
            // An API key limited to one project: of the others it learns that there is a blocker, and no more.
            const key = (projectId: string): RequestContext => ({ ...w.as('owner'), apiKeyId: 'key-1', apiKeyModuleLimits: { PM: { projectIds: [projectId] } } }) as RequestContext;
            const facts = await getProjectStatusFacts(key(b), b, PERIOD, NOW);
            expect(facts.blocked.items.map((i) => [i.title, i.blockers.length, i.moreBlockers, i.hiddenBlockers])).toEqual([['held by five', 3, 2, 0], ['held by one', 0, 0, 1]]);
            expect(JSON.stringify(facts)).not.toContain('over there');
            // Nor is an item named that has moved to a project the key does not reach.
            const { left } = await getProjectStatusFacts(key(w.projectId), w.projectId, PERIOD, NOW);
            expect([titles(left), left.total, left.more]).toEqual([['cancelled', 'new and cancelled'], 5, 2]);
            await expect(getProjectStatusFacts(key(b), w.projectId, PERIOD, NOW)).rejects.toMatchObject({ status: 404 });
        });
    });

    describe('the signals', () => {
        it('started for longer than the team takes: the ages and the percentile of the Analytics page, and only with enough history', async () => {
            const team = await createTeam(owner, { name: 'Quick' });
            const id = await project(w, 'Quick', 'QCK', team.id);
            const here = { projectId: id, teamId: team.id };
            const long = async () => (await getProjectStatusFacts(owner, id, PERIOD, NOW)).signals.longStarted;
            await live(w, id, 'stuck', [{ ...here, at: at('03-03T09:00'), category: 'STARTED' }]);
            await live(w, id, 'fresh', [{ ...here, at: at('03-21T09:00'), category: 'STARTED' }]);
            const finish = async (n: number) => live(w, id, `quick ${n}`, [{ ...here, at: at('03-10T09:00'), category: 'STARTED' }, { ...here, at: at(`03-${n % 2 ? 11 : 12}T09:00`), category: 'DONE' }]);
            for (let n = 1; n <= 19; n++) await finish(n);
            expect(await long()).toEqual({ raised: false, limit: null, history: { from: '2030-12-28', to: '2031-03-21', measured: 19, needed: 20 }, items: { total: 0, items: [], more: 0 } });

            for (let n = 20; n <= 28; n++) await finish(n);
            const signal = await long();
            const { from, to } = signal.history;
            const ofTeam = await getDurations(owner, { teamId: team.id, from, to }, NOW);
            const ofProject = await getDurations(owner, { projectId: id, ...PERIOD }, NOW);
            expect([signal.limit, signal.history.measured]).toEqual([ofTeam.cycleTime.p85, ofTeam.cycleTime.count]);
            expect(signal.raised).toBe(true);
            expect(signal.items.items.map((i) => [i.title, i.startedOn, i.age])).toEqual(ofProject.age.filter((a) => a.age > signal.limit!).map((a) => [a.title, a.startedOn, a.age]));
            expect(signal.items.items.map((i) => i.title)).toEqual(['stuck']);

            // A list names 25 and says how many more.
            const { done } = await getProjectStatusFacts(owner, id, PERIOD, NOW);
            expect([done.total, done.items.length, done.more]).toEqual([28, STATUS_LIST_LIMIT, 3]);
        });

        it('a blocker on the critical path: the links the timeline draws', async () => {
            const id = await project(w, 'Path', 'PTH');
            const make = async (title: string, startDate: string, dueDate: string) => (w.ids[title] = (await createWorkItem(owner, { projectId: id, typeId: w.typeId, title, startDate, dueDate })).id);
            await make('foundation', '2031-04-07', '2031-04-09');
            await make('walls', '2031-04-10', '2031-04-18');
            await make('garden', '2031-04-10', '2031-04-10');
            await addWorkItemRelation(owner, w.ids.foundation!, { type: 'BLOCKS', toId: w.ids.walls! });
            await addWorkItemRelation(owner, w.ids.foundation!, { type: 'BLOCKS', toId: w.ids.garden! });
            const read = async () => (await getProjectStatusFacts(owner, id, PERIOD, NOW)).signals.criticalBlockers;
            const signal = await read();
            expect(signal).toMatchObject({ raised: true, schedule: 'KNOWN' });
            expect(signal.items.items.map((i) => [i.title, i.holdsUp.map((h) => h.title)])).toEqual([['foundation', ['walls']]]);
            const drawn = computeTimelineSchedule(await getWorkItemTimeline(owner, { projectId: id }));
            expect(drawn.ok && drawn.criticalEdges).toEqual([{ from: w.ids.foundation, to: w.ids.walls }]);

            await setWorkItemState(owner, w.ids.foundation!, { stateId: w.states.DONE });
            expect(await read()).toMatchObject({ raised: false, schedule: 'KNOWN', items: { total: 0 } });
        });
    });

    describe('who is over capacity', () => {
        let h = '';
        /** The next Monday of the real calendar, plus `n` days: the Workload page counts from today. */
        const next = (n: number) => fromEpochDay(toEpochDay(new Date(Date.now()).toISOString().slice(0, 10)) - ((new Date().getUTCDay() + 6) % 7) + 7 + n);
        const today = new Date().toISOString().slice(0, 10);
        const period = { from: today, to: today };
        beforeAll(async () => {
            const team = await createTeam(owner, { name: 'Hours' });
            await updateTeam(owner, team.id, { estimateUnit: 'HOURS' });
            h = await project(w, 'Hours', 'HRS', team.id);
            await createWorkItem(owner, { projectId: h, typeId: w.typeId, title: 'Too much', assigneeId: zlatka, startDate: next(0), dueDate: next(4), estimateMinutes: 3000 });
            await createWorkItem(owner, { projectId: h, typeId: w.typeId, title: 'Little', assigneeId: w.users.member, startDate: next(0), dueDate: next(4), estimateMinutes: 60 });
        });
        /** A person of the workspace holding `role`'s keys, but for the workload. */
        const without = (key: string, role: 'MEMBER' | 'ADMIN'): RequestContext => {
            const ctx = structuredClone(w.as(key, role));
            ctx.appPermissions.pm_workload.view = false;
            return ctx;
        };

        it('says what the Workload page says, to a person who may see it', async () => {
            for (const role of ['owner', 'admin', 'member', 'viewer']) {
                const { notForReports } = await getProjectStatus(w.as(role), h, period);
                const page = await getWorkload(w.as(role), { projectId: h, over: 'true' });
                expect(notForReports).toEqual({
                    known: true,
                    overCapacity: { total: 1, more: 0, items: [{ userId: zlatka, name: 'Zlatka Unmistakable', weeks: page.weeks.flatMap((week, i) => (page.people[0]!.over[i]! > 0 ? [{ week, overMinutes: page.people[0]!.over[i] }] : [])) }] },
                });
                expect(notForReports!.overCapacity.items[0]!.weeks).toEqual([{ week: next(0), overMinutes: 600 }]);
            }
        });

        it('is absent for a member who may not see workload, a key, an agent and a job', async () => {
            const holders: Array<[string, RequestContext]> = [
                ['a member without the key', without('member', 'MEMBER')],
                ['an API key', { ...w.as('owner'), apiKeyId: 'key-1' }],
                ['an agent', { ...w.as('owner'), agentId: 'agent-1' }],
                ['a job', { ...w.as('owner'), actorType: 'JOB' } as RequestContext],
            ];
            for (const [name, ctx] of holders) {
                const answer = await getProjectStatus(ctx, h, period).catch((err: { status?: number }) => ({ refused: err.status }));
                expect([name, 'notForReports' in answer]).toEqual([name, false]);
                expect(JSON.stringify(answer)).not.toMatch(/Zlatka/);
            }
            expect(Object.keys(await getProjectStatus(without('member', 'MEMBER'), h, period))).toEqual(['facts']);
        });

        it('the facts name nobody, hold plain JSON, and are the same whoever reads them', async () => {
            const facts = await getProjectStatusFacts(owner, h, period);
            const text = JSON.stringify(facts);
            for (const word of ['Zlatka', ...Object.values(w.users), '@example.com', 'overCapacity', 'capacity']) expect([word, text.includes(word)]).toEqual([word, false]);
            // No field of them is about a person, whatever it holds today.
            const keys = new Set<string>();
            JSON.parse(text, (key, value) => (keys.add(key), value));
            expect([...keys].filter((k) => /user|assignee|person|people|member|reporter|owner|email/i.test(k))).toEqual([]);
            expect(JSON.parse(text)).toEqual(facts);
            expect((await getProjectStatus(owner, h, period)).facts).toEqual(facts);
            expect(await getProjectStatusFacts(without('member', 'MEMBER'), h, period)).toEqual(facts);
        });
    });

    describe('who may read it', () => {
        const call = async (ctx: RequestContext, projectId: string, query: string) => {
            mockCtx = ctx;
            const { GET } = await import('@/app/api/t/[tenantSlug]/pm/projects/[projectId]/status/route');
            return GET(new NextRequest(`http://localhost/api/t/${ctx.tenantSlug}/pm/projects/${projectId}/status${query}`), { params: Promise.resolve({ tenantSlug: ctx.tenantSlug!, projectId }) } as never);
        };
        const QUERY = `?from=${PERIOD.from}&to=${PERIOD.to}`;

        it('a guest is refused, and so is a reader without the analytics key', async () => {
            await expect(getProjectStatusFacts(w.as('guest'), w.projectId, PERIOD, NOW)).rejects.toMatchObject({ status: 403 });
            await expect(getProjectStatus(w.as('guest'), w.projectId, PERIOD, NOW)).rejects.toMatchObject({ status: 403 });
            const ctx = structuredClone(w.as('member'));
            ctx.appPermissions.pm_analytics.view = false;
            await expect(getProjectStatus(ctx, w.projectId, PERIOD, NOW)).rejects.toMatchObject({ status: 403 });
            expect((await call(w.as('guest'), w.projectId, QUERY)).status).toBe(403);
        });

        it("another workspace's project is not there, by the usecase, the route or the page", async () => {
            const stranger = w2.as('owner');
            await expect(getProjectStatus(stranger, w.projectId, PERIOD, NOW)).rejects.toMatchObject({ status: 404 });
            await expect(getProjectStatus(owner, w2.projectId, PERIOD, NOW)).rejects.toMatchObject({ status: 404 });
            const res = await call(stranger, w.projectId, QUERY);
            expect([res.status, await res.text()]).toEqual([404, expect.not.stringContaining('Platform')]);
            // Both workspaces have a project PLT; each finds its own.
            mockCtx = stranger;
            expect((await projectStatusPageContext(w2.tenantId, 'plt')).project).toEqual({ id: w2.projectId, name: 'Platform', isPrivate: false, archived: false });
            await expect(projectStatusPageContext(w2.tenantId, 'SLP')).rejects.toThrow('NEXT_NOT_FOUND');
            mockCtx = w.as('guest');
            await expect(projectStatusPageContext(w.tenantId, 'PLT')).rejects.toThrow('NEXT_NOT_FOUND');
        });

        it('the route wants both days, and nothing else', async () => {
            for (const query of ['', '?from=2031-03-10', '?from=2031-03-10&to=soon', `${QUERY}&userId=x`]) expect([query, (await call(owner, w.projectId, query)).status]).toEqual([query, 400]);
            const res = await call(w.as('viewer'), w.projectId, QUERY);
            expect(res.status).toBe(200);
            expect(await res.json()).toMatchObject({ facts: { project: { id: w.projectId, key: 'PLT' }, period: PERIOD } });
        });

        it('a read writes nothing to the audit trail', async () => {
            const count = () => prisma.auditLog.count({ where: { tenantId: w.tenantId } });
            const before = await count();
            await getProjectStatus(owner, w.projectId, PERIOD, NOW);
            expect(await count()).toBe(before);
        });
    });

    /**
     * The database finds the steps, the pure rule judges them; over any history
     * the two together are the Analytics page's figures.
     */
    it("over random histories: created, done and the burn-up's scope", async () => {
        const id = await project(w, 'Random', 'RND');
        const places = { here: { projectId: id, teamId: w.teamId }, there: { projectId: w.otherProjectId, teamId: w.otherTeamId } };
        const ROW = fc.record({
            item: fc.integer({ min: 0, max: 6 }),
            hour: fc.integer({ min: 0, max: 30 * 24 }),
            category: fc.constantFrom<WorkflowStateCategory>('BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'DONE', 'CANCELLED'),
            place: fc.constantFrom<keyof typeof places>('here', 'here', 'here', 'there'),
            deleted: fc.integer({ min: 0, max: 7 }).map((n) => n === 0),
            old: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
        });
        let round = 0;
        let changed = 0;
        await fc.assert(
            fc.asyncProperty(fc.array(ROW, { minLength: 1, maxLength: 40, size: 'max' }), fc.integer({ min: 1, max: 20 }), fc.integer({ min: 0, max: 14 }), async (rows, offset, length) => {
                round += 1;
                const start = Date.UTC(2031, 1, 1);
                const sorted = rows.map((r, i) => ({ ...r, at: new Date(start + r.hour * 3_600_000 + i * 1_000) })).sort((a, b) => a.at.getTime() - b.at.getTime());
                const last = new Map<number, WorkflowStateCategory>();
                await prisma.workItemTransition.deleteMany({ where: { tenantId: w.tenantId, workItemId: { startsWith: `${w.suite}-rnd-` } } });
                await prisma.workItemTransition.createMany({
                    data: sorted.map((r) => {
                        // An item older than the record has no row of its making.
                        const from = last.get(r.item) ?? (r.old ? 'UNSTARTED' : null);
                        last.set(r.item, r.category);
                        return { tenantId: w.tenantId, workItemId: `${w.suite}-rnd-${round}-${r.item}`, ...places[r.place], stateId: w.states.UNSTARTED, stateCategory: r.category, fromStateCategory: from, deleted: r.deleted, at: r.at };
                    }),
                });
                const from = fromEpochDay(toEpochDay('2031-02-01') + offset);
                const to = fromEpochDay(toEpochDay(from) + length);
                const window = { from: new Date(from), to: new Date(Date.parse(to) + 86_400_000), asOf: new Date(Date.parse(to) + 86_400_000) };
                const steps = await runInPmReadContext(owner, (db) => WorkItemTransitionRepository.projectPlaceChanges(db, owner, id, window, 20_000));
                const { added, left } = scopeChangesOf(steps);
                const counts = await getAnalyticsCounts(owner, { projectId: id, from, to }, NOW);
                expect(added.filter((a) => a.how === 'CREATED')).toHaveLength(counts.createdInWindow);
                const { burnUp } = await getFlow(owner, { projectId: id, from: fromEpochDay(toEpochDay(from) - 1), to, burnUp: true }, NOW);
                const scope = burnUp!.points.map((x) => x.scope);
                // The Analytics page meets an item older than the record at its first row; the rule here says that it was in the scope already.
                const firsts = sorted.filter((r, i) => sorted.findIndex((x) => x.item === r.item) === i);
                const unseen = firsts.filter((r) => r.old && r.place === 'here' && r.at >= window.from && r.at < window.to).length;
                expect(scope.at(-1)! - scope[0]!).toBe(added.length - left.length + unseen);
                if (added.length + left.length > 0) changed += 1;
            }),
            { numRuns: 60, seed: 74 },
        );
        // The histories have teeth.
        expect(changed).toBeGreaterThan(40);
    });
});
