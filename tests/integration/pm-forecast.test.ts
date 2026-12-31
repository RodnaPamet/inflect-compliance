/**
 * The PM module's forecast read against a real Postgres (Islestone module
 * A23a; Islestone's `tests/integration/analytics-forecast.test.ts`, same
 * licensor; its owner decisions 318 to 325 and 329):
 *
 *   - a project's open items forecast from its own completions: the dates, the
 *     based-on line, the window, the seed derived and stable on reload, the
 *     chance by the project's due date, the histogram and the curve, and the
 *     scope's own record over planted weeks;
 *   - the share, a subset of projects, the team and the workspace as the
 *     history; a team asked for a scope over two teams and a history project
 *     outside the scope refused (400 `FORECAST_HISTORY`);
 *   - a cycle forecast from its team by default, its end the due date; a
 *     milestone's, a goal's and an initiative's due date;
 *   - refusals as answers, never dates: nothing open, too few completions, too
 *     few working days of record;
 *   - the history read as the record stands: a completion reopened or deleted
 *     is not in the sample, and the record's spans equal the completions read
 *     on random histories;
 *   - every role that reads analytics answered, a guest refused; nothing audited.
 *
 * The history's rows are planted by the test client: `WorkItemTransition` has
 * no key to `WorkItem`, so its items need no rows of their own. The open items
 * are made through the usecases.
 */
import type { PrismaClient, WorkflowStateCategory } from '@prisma/client';

import { daySpansOfItems } from '@/app-layer/domain/pm/analytics/completion';
import { epochDayOf, startOfEpochDay } from '@/app-layer/domain/pm/analytics/zone';
import { isoWeekday, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import type { RequestContext } from '@/app-layer/types';
import { getForecast } from '@/app-layer/usecases/pm/analytics-forecast';
import { createCycle } from '@/app-layer/usecases/pm/cycle';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createInitiative, setProjectInitiative } from '@/app-layer/usecases/pm/initiative';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, deleteProject, updateProject } from '@/app-layer/usecases/pm/project';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { draw } from '../helpers/pm-seeded-random';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

/** The moment of reading: Friday 21 March 2031, noon UTC. */
const NOW = new Date('2031-03-21T12:00:00.000Z');
const TODAY = toEpochDay('2031-03-21');
const dayAt = (d: number, hour = 10) => new Date(startOfEpochDay(d, 'UTC').getTime() + hour * 3_600_000);
const weekday = (d: number) => isoWeekday(d) <= 5;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describeFn('the PM forecast read', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-fcst');
    let owner: RequestContext;
    /** Platform: a steady history of 45 weeks. Web: the same team, a thin one. Mobile: another team, none. */
    let platform = '';
    let web = '';
    let mobile = '';
    let planted = 0;

    /** One history item's rows: each the item's picture after a change. */
    function rows(projectId: string, spec: ReadonlyArray<{ at: Date; category: WorkflowStateCategory; deleted?: boolean }>) {
        planted += 1;
        const workItemId = `${w.suite}h${planted}`;
        return spec.map((r, i) => ({
            tenantId: w.tenantId,
            workItemId,
            projectId,
            teamId: projectId === mobile ? w.otherTeamId : w.teamId,
            stateId: w.states[r.category],
            stateCategory: r.category,
            fromStateCategory: spec[i - 1]?.category ?? null,
            deleted: r.deleted ?? false,
            at: r.at,
        }));
    }
    const plant = (data: ReturnType<typeof rows>) => prisma.workItemTransition.createMany({ data });

    async function open(projectId: string, n: number, extra: { cycleId?: string; milestoneId?: string; goalId?: string } = {}) {
        for (const i of range(n)) await createWorkItem(owner, { projectId, typeId: w.typeId, title: `open ${i}`, ...extra });
    }

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        platform = w.projectId;
        mobile = w.otherProjectId;
        web = (await createProject(owner, { teamId: w.teamId, name: 'Web', keyPrefix: 'WEB' })).id;

        // Platform: 45 weeks of history, created a week before; 1 to 5 completions every working day.
        const first = TODAY - 7 * 45;
        await plant([
            ...rows(platform, [{ at: dayAt(first - 7), category: 'BACKLOG' }]),
            ...range(7 * 45)
                .map((i) => first + i)
                .filter(weekday)
                .flatMap((d) =>
                    range(1 + ((d * 7) % 5)).flatMap((k) =>
                        rows(platform, [
                            { at: dayAt(d - 3), category: 'UNSTARTED' },
                            { at: dayAt(d - 1), category: 'STARTED' },
                            { at: dayAt(d, 9 + k), category: 'DONE' },
                        ]),
                    ),
                ),
            // Web: 8 completions over two weeks.
            ...range(8).flatMap((i) => rows(web, [{ at: dayAt(TODAY - 14 + i), category: 'UNSTARTED' }, { at: dayAt(TODAY - 13 + i), category: 'DONE' }])),
        ]);
        await open(platform, 30);
        await updateProject(owner, platform, { dueDate: '2031-06-30' });
    });
    afterAll(() => w.close());

    it('forecasts a project from its own completions, with its due date, histogram, curve, seed and record', async () => {
        const asked = { projectId: platform, record: true };
        const f = await getForecast(owner, asked, NOW);
        expect(f).toMatchObject({
            refused: null,
            remaining: 30,
            scope: { kind: 'project', dueDate: '2031-06-30' },
            basedOn: { kind: 'projects', projects: [{ id: platform, name: 'Platform', keyPrefix: 'PLT' }], team: null },
            offered: { team: { id: w.teamId, name: 'Core' } },
            history: { weeks: 12, from: '2030-12-27', to: '2031-03-20', workingDays: 60 },
            share: 100,
            trials: 10_000,
            cautions: [],
            due: { date: '2031-06-30', finished: 10_000, passed: false },
            histogram: { resolution: 'day' },
            // Weekly origins over the last 52 weeks with a full window, each the next 30 completions.
            record: { status: 'SHOWN', size: 30 },
        });
        expect(f.history.completions).toBeGreaterThan(150);
        // About three a day: thirty items are about two weeks away.
        const dates = [f.likely!.p50.date, f.likely!.p85.date, f.likely!.p95.date];
        expect(dates).toEqual([...dates].sort());
        expect(dates[0]! > '2031-03-21' && dates[0]! < '2031-04-15').toBe(true);
        expect(f.histogram!.buckets.reduce((s, b) => s + b.trials, 0)).toBe(10_000);
        expect(f.curve!.at(-1)!.finished).toBe(10_000);
        const record = f.record.status === 'SHOWN' ? f.record : null;
        expect(record!.p85.scorable).toBeGreaterThanOrEqual(25);
        expect(record!.p50.held).toBeLessThanOrEqual(record!.p85.held);
        // The same data on the same day gives the same answer, seed included; another day draws again.
        expect(await getForecast(owner, asked, new Date(NOW.getTime() + 3_600_000))).toEqual(f);
        expect((await getForecast(owner, asked, new Date(NOW.getTime() + 86_400_000))).seed).not.toBe(f.seed);
        // A summary shows no record and asks for none; the rest is the same answer.
        expect(await getForecast(owner, { projectId: platform }, NOW)).toEqual({ ...f, record: { status: 'NOT_ASKED' } });
    });

    it('takes a share, a window, the team and the workspace as the history, and says them', async () => {
        const full = await getForecast(owner, { projectId: platform }, NOW);
        const half = await getForecast(owner, { projectId: platform, share: 50 }, NOW);
        expect(half.share).toBe(50);
        expect(half.likely!.p50.date > full.likely!.p50.date).toBe(true);
        const four = await getForecast(owner, { projectId: platform, historyWeeks: 4 }, NOW);
        expect(four.history).toMatchObject({ weeks: 4, from: '2031-02-21', workingDays: 20 });
        const team = await getForecast(owner, { projectId: platform, basedOn: 'team' }, NOW);
        expect(team.basedOn).toEqual({ kind: 'team', projects: [], team: { id: w.teamId, name: 'Core' } });
        // The team's history adds Web's eight completions of the last two weeks.
        expect(team.history.completions).toBe(full.history.completions + 8);
        const workspace = await getForecast(owner, { projectId: platform, basedOn: 'workspace' }, NOW);
        expect(workspace.basedOn).toEqual({ kind: 'workspace', projects: [], team: null });
        expect(workspace.history.completions).toBe(team.history.completions);
    });

    it('names the status filters it set aside', async () => {
        const f = await getForecast(owner, { projectId: platform, stateCategory: 'DONE', due: 'overdue' }, NOW);
        expect(f).toMatchObject({ remaining: 30, setAside: ['stateCategory', 'due'] });
    });

    it('refuses a team over two teams and a history project outside the scope', async () => {
        await open(mobile, 1);
        const projectId = `${platform},${mobile}`;
        const both = await getForecast(owner, { projectId }, NOW);
        expect(both).toMatchObject({ scope: { kind: 'filter' }, offered: { team: null } });
        expect(both.offered.projects.map((x) => x.name)).toEqual(['Mobile', 'Platform']);
        const subset = await getForecast(owner, { projectId, historyProjectIds: [platform] }, NOW);
        expect(subset.basedOn.projects.map((x) => x.id)).toEqual([platform]);
        expect(subset.remaining).toBe(31);
        const refused = { status: 400, details: { reason: 'FORECAST_HISTORY' } };
        await expect(getForecast(owner, { projectId, basedOn: 'team' }, NOW)).rejects.toMatchObject(refused);
        await expect(getForecast(owner, { projectId: platform, historyProjectIds: [web] }, NOW)).rejects.toMatchObject(refused);
        await expect(getForecast(owner, { projectId: platform, basedOn: 'workspace', historyProjectIds: [platform] }, NOW)).rejects.toMatchObject(refused);
    });

    it('forecasts a cycle from its team by default, by its end, and a milestone by its due date', async () => {
        const cycle = await createCycle(owner, { teamId: w.teamId, startsOn: '2031-03-17', endsOn: '2031-03-28' });
        await open(platform, 3, { cycleId: cycle.id });
        const c = await getForecast(owner, { teamId: w.teamId, cycleId: cycle.id }, NOW);
        expect(c).toMatchObject({ scope: { kind: 'cycle', dueDate: '2031-03-28' }, basedOn: { kind: 'team' }, remaining: 3, due: { date: '2031-03-28', finished: 10_000, passed: false } });

        const milestone = await createMilestone(owner, platform, { name: 'Beta', dueDate: '2031-03-24' });
        await open(platform, 25, { milestoneId: milestone.id });
        const m = await getForecast(owner, { projectId: platform, milestoneId: milestone.id }, NOW);
        expect(m).toMatchObject({ scope: { kind: 'milestone', dueDate: '2031-03-24' }, remaining: 25 });
        // One working day (Monday 24) at about three a day: 25 items are unlikely by then.
        expect(m.due!.finished!).toBeLessThan(1_000);
    });

    it("forecasts a goal and an initiative by their due dates, and says nothing of a deleted project's milestone", async () => {
        const goal = await createGoal(owner, { title: 'Grow', dueDate: '2031-03-20' });
        const initiative = await createInitiative(owner, { name: 'Launch', dueDate: '2031-05-30' });
        await setProjectInitiative(owner, platform, { initiativeId: initiative.id });
        await open(platform, 2, { goalId: goal.id });
        const g = await getForecast(owner, { goalId: goal.id }, NOW);
        // Its due date was yesterday: no chance is given for a passed day.
        expect(g).toMatchObject({ scope: { kind: 'goal', dueDate: '2031-03-20' }, remaining: 2, due: { date: '2031-03-20', finished: null, passed: true } });
        const i = await getForecast(owner, { initiativeId: initiative.id }, NOW);
        expect(i).toMatchObject({ scope: { kind: 'initiative', dueDate: '2031-05-30' }, basedOn: { projects: [{ id: platform }] } });
        const gone = await createProject(owner, { teamId: w.teamId, name: 'Gone', keyPrefix: 'GON' });
        const hidden = await createMilestone(owner, gone.id, { name: 'Secret', dueDate: '2031-04-01' });
        await deleteProject(owner, gone.id);
        expect(await getForecast(owner, { milestoneId: hidden.id }, NOW)).toMatchObject({ scope: { kind: 'filter', dueDate: null }, remaining: 0, refused: { reason: 'NOTHING_REMAINING' }, due: null });
    });

    it('refuses with its counts, never a date: nothing open, too few completions, too few working days', async () => {
        expect(await getForecast(owner, { projectId: web, record: true }, NOW)).toMatchObject({ remaining: 0, refused: { reason: 'NOTHING_REMAINING' }, likely: null, histogram: null, curve: null, record: { status: 'NONE' } });
        await open(web, 4);
        // The items made now carry rows of the real day, years before NOW: keep only the planted history.
        await prisma.workItemTransition.deleteMany({ where: { projectId: web, at: { lt: dayAt(TODAY - 20) } } });
        const thin = await getForecast(owner, { projectId: web }, NOW);
        // Eight completions, recorded from fourteen days ago: too few completions comes first.
        expect(thin).toMatchObject({ refused: { reason: 'TOO_FEW_COMPLETIONS', completions: 8, needed: 20, weeks: 12 }, likely: null, history: { from: '2031-03-07', completions: 8 } });
        const young = (await createProject(owner, { teamId: w.teamId, name: 'Young', keyPrefix: 'YNG' })).id;
        await open(young, 2);
        await prisma.workItemTransition.deleteMany({ where: { projectId: young } });
        await plant(range(30).flatMap(() => rows(young, [{ at: dayAt(TODAY - 6, 8), category: 'BACKLOG' }, { at: dayAt(TODAY - 5, 9), category: 'DONE' }])));
        // Recorded from Saturday 15 March: Monday 17 to Thursday 20 are its working days (today is never history).
        expect(await getForecast(owner, { projectId: young }, NOW)).toMatchObject({ refused: { reason: 'TOO_FEW_WORKING_DAYS', workingDays: 4, needed: 20 }, likely: null });
    });

    it('reads the history as the record stands: a reopened or deleted completion is not in the sample', async () => {
        const churn = (await createProject(owner, { teamId: w.teamId, name: 'Churn', keyPrefix: 'CHN' })).id;
        const days = range(40)
            .map((i) => TODAY - 40 + i)
            .filter(weekday);
        await plant([
            ...days.flatMap((d) => rows(churn, [{ at: dayAt(d - 50), category: 'UNSTARTED' }, { at: dayAt(d), category: 'DONE' }])),
            ...rows(churn, [{ at: dayAt(TODAY - 60), category: 'UNSTARTED' }, { at: dayAt(TODAY - 10), category: 'DONE' }, { at: dayAt(TODAY - 9), category: 'STARTED' }]),
            ...rows(churn, [{ at: dayAt(TODAY - 60), category: 'UNSTARTED' }, { at: dayAt(TODAY - 10), category: 'DONE' }, { at: dayAt(TODAY - 8), category: 'DONE', deleted: true }]),
        ]);
        await open(churn, 5);
        expect((await getForecast(owner, { projectId: churn }, NOW)).history.completions).toBe(days.length);
    });

    it("gives the record's spans the completions the throughput read counts, on random histories", async () => {
        const random = (await createProject(owner, { teamId: w.teamId, name: 'Random', keyPrefix: 'RND' })).id;
        const categories: readonly WorkflowStateCategory[] = ['BACKLOG', 'STARTED', 'DONE', 'DONE', 'CANCELLED'];
        const read = () =>
            runInPmReadContext(owner, async (db) => {
                const scope = { visibility: await visibleProjects(owner, db), projectIds: [random], teamIds: null, cycle: null, milestone: null, itemIds: null };
                const from = startOfEpochDay(TODAY - 200, 'UTC');
                const perDay = await WorkItemTransitionRepository.completionsPerDay(db, owner, scope, { from, to: startOfEpochDay(TODAY + 1, 'UTC'), asOf: NOW, tz: 'UTC' });
                const spanRows = await WorkItemTransitionRepository.completionSpanRows(db, owner, scope, { from, asOf: NOW }, 1_000);
                return { perDay, spans: daySpansOfItems(spanRows, (at) => epochDayOf(at, 'UTC')) };
            });
        const unequal: number[] = [];
        let completions = 0;
        for (const seed of range(15)) {
            const d = draw(seed + 1);
            await prisma.workItemTransition.deleteMany({ where: { projectId: random } });
            await plant(
                range(d.int(1, 20)).flatMap(() => {
                    let day = TODAY - 120;
                    return rows(random, range(d.int(1, 6)).map(() => ({ at: dayAt((day += d.int(1, 9))), category: d.pick(categories), deleted: d.chance(0.3) })));
                }),
            );
            const { perDay, spans } = await read();
            const counting = spans.filter((s) => s.seenUntil === null).map((s) => s.day);
            const expected = perDay.flatMap((r) => new Array<number>(r.count).fill(r.day));
            completions += expected.length;
            if (JSON.stringify(counting.sort((a, b) => a - b)) !== JSON.stringify(expected.sort((a, b) => a - b))) unequal.push(seed + 1);
        }
        expect(unequal).toEqual([]);
        expect(completions).toBeGreaterThan(20);
    });

    it('answers every role that reads analytics, refuses a guest, and audits no read', async () => {
        const audited = () => prisma.auditLog.count({ where: { tenantId: w.tenantId } });
        const before = await audited();
        const answers = await Promise.all((['admin', 'member', 'viewer'] as const).map((role) => getForecast(w.as(role), { projectId: platform }, NOW)));
        expect(answers.map((f) => f.refused)).toEqual([null, null, null]);
        expect(await audited()).toBe(before);
        await expect(getForecast(w.as('guest'), { projectId: platform }, NOW)).rejects.toMatchObject({ status: 403 });
    });
});
