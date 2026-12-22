/**
 * The PM analytics reads through their usecases and routes, against a real
 * database, as `app_user` (Islestone module A22a; Islestone's
 * `tests/integration/analytics.test.ts`, same licensor):
 *
 *   - counts, throughput, cycle time, lead time and age, cumulative flow and
 *     the burn-up of one project over a planted history, by hand;
 *   - a moved item counts in each project for its time there (recorded fields
 *     as recorded), a label filter judges current values, the status filters
 *     are set aside and named;
 *   - an archived project's history counts and its open items are out of the
 *     figures about now (unless `includeArchived`); a deleted project's never
 *     count;
 *   - the scope's calendar draws the days (one project: its team's zone; two
 *     projects: the workspace's), and the cycle burn-up follows its team's
 *     calendar's zone;
 *   - the burn-up offers points only where every team in scope estimates in
 *     them (`MEASURE_UNAVAILABLE` otherwise);
 *   - a window over 366 days or reversed is a 400 `ANALYTICS_RANGE`; a guest
 *     is refused; a read writes nothing to the audit trail;
 *   - the routes ask `pm_analytics.view` and refuse what they do not know.
 */
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));

import { getAnalyticsCounts, getAnalyticsToday, getDurations, getFlow, getThroughput, type AnalyticsQuery } from '@/app-layer/usecases/pm/analytics';
import { createCycle, getCycleBurnUp } from '@/app-layer/usecases/pm/cycle';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createProject } from '@/app-layer/usecases/pm/project';
import { updateTeam } from '@/app-layer/usecases/pm/team';
import { addWorkItemLabels } from '@/app-layer/usecases/pm/work-item-labels';
import { setTeamWorkingCalendar, setWorkspaceWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

/** The moment of reading: Friday 21 March 2031, noon UTC. Mondays: 3, 10, 17 March. */
const NOW = new Date('2031-03-21T12:00:00.000Z');
const at = (s: string) => new Date(`2031-${s}:00.000Z`);
const WINDOW = { from: '2031-03-03', to: '2031-03-21' };

describeFn('the PM analytics reads', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-anl');
    let owner: RequestContext;
    let p = '';
    let q = '';
    let archived = '';
    let gone = '';
    let labelId = '';

    const query = (extra: Partial<AnalyticsQuery> = {}): AnalyticsQuery => ({ ...WINDOW, projectId: p, ...extra });

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        p = w.projectId;
        q = w.otherProjectId;
        archived = (await createProject(owner, { teamId: w.teamId, name: 'Old', keyPrefix: 'OLD' })).id;
        gone = (await createProject(owner, { teamId: w.teamId, name: 'Gone', keyPrefix: 'GON' })).id;
        labelId = (await createLabel(owner, { name: 'Bug' })).id;

        // Platform: a, started Tuesday 4 and done Thursday 6 (one working day of cycle time from 09:00 to 09:00 … 2 days).
        await w.item('a', 'DONE');
        await w.history('a', [
            { at: at('03-04T09:00'), category: 'UNSTARTED' },
            { at: at('03-05T09:00'), category: 'STARTED' },
            { at: at('03-07T09:00'), category: 'DONE' },
        ]);
        // b: done Monday 10 without starting; labelled Bug.
        await w.item('b', 'DONE');
        await w.history('b', [
            { at: at('03-03T10:00'), category: 'BACKLOG' },
            { at: at('03-10T10:00'), category: 'DONE' },
        ]);
        await addWorkItemLabels(owner, w.ids.b!, [labelId]);
        await w.history('b', [
            { at: at('03-03T10:00'), category: 'BACKLOG' },
            { at: at('03-10T10:00'), category: 'DONE' },
        ]);
        // c: started Monday 10, open now (age), reopened once.
        await w.item('c', 'STARTED');
        await w.history('c', [
            { at: at('03-03T08:00'), category: 'UNSTARTED' },
            { at: at('03-10T08:00'), category: 'STARTED' },
            { at: at('03-12T08:00'), category: 'DONE' },
            { at: at('03-13T08:00'), category: 'STARTED' },
        ]);
        // m: moved from Platform to Mobile on Wednesday 12, started throughout.
        await w.item('m', 'STARTED', q);
        await w.history('m', [
            { at: at('03-03T09:00'), category: 'STARTED' },
            { at: at('03-12T09:00'), category: 'STARTED', projectId: q, teamId: w.otherTeamId },
        ]);
        // x: cancelled; never counted.
        await w.item('x', 'CANCELLED');
        await w.history('x', [
            { at: at('03-04T09:00'), category: 'UNSTARTED' },
            { at: at('03-06T09:00'), category: 'CANCELLED' },
        ]);
        // o: done in the archived project on Tuesday 11; s: started there now.
        await w.item('o', 'DONE', archived);
        await w.history('o', [
            { at: at('03-04T09:00'), category: 'STARTED', projectId: archived },
            { at: at('03-11T09:00'), category: 'DONE', projectId: archived },
        ]);
        await w.item('s', 'STARTED', archived);
        await w.history('s', [{ at: at('03-04T09:00'), category: 'STARTED', projectId: archived }]);
        // g: done in a project deleted since.
        await w.item('g', 'DONE', gone);
        await w.history('g', [
            { at: at('03-04T09:00'), category: 'STARTED', projectId: gone },
            { at: at('03-05T09:00'), category: 'DONE', projectId: gone },
        ]);
        await prisma.project.update({ where: { id: archived }, data: { archivedAt: new Date() } });
        await prisma.project.update({ where: { id: gone }, data: { deletedAt: new Date() } });
    });

    afterAll(() => w.close());

    it('counts a project: open and started now, done and created in the window', async () => {
        const counts = await getAnalyticsCounts(owner, query(), NOW);
        // Now: c started; a and b done; x cancelled; m has moved to Mobile. Created in Platform in the window:
        // a, b, c, x and m (judged by its first row's recorded project).
        expect({ open: counts.open, started: counts.started, done: counts.doneInWindow, created: counts.createdInWindow }).toEqual({ open: 1, started: 1, done: 2, created: 5 });
        expect(counts).toMatchObject({ from: WINDOW.from, to: WINDOW.to, asOf: '2031-03-21', timeZone: 'UTC', calendarTeamId: null, setAside: [] });
    });

    it('bins throughput per ISO week and per day, the reopened item out until it is done again', async () => {
        const weekly = await getThroughput(owner, { ...query(), bin: 'week' }, NOW);
        expect(weekly.bins.map((b) => [b.start, b.end, b.count, b.whole])).toEqual([
            ['2031-03-03', '2031-03-09', 1, true],
            ['2031-03-10', '2031-03-16', 1, true],
            ['2031-03-17', '2031-03-21', 0, false],
        ]);
        expect(weekly.total).toBe(2);
        expect(weekly.median).toBe(1);
        const daily = await getThroughput(owner, { ...query(), bin: 'day' }, NOW);
        expect(daily.bins.filter((b) => b.count > 0).map((b) => b.start)).toEqual(['2031-03-07', '2031-03-10']);
        // As of the 12th afternoon, c was done (and counted); its reopen on the 13th takes it out.
        const before = await getThroughput(owner, { ...query({ to: '2031-03-12' }), bin: 'day' }, new Date('2031-03-12T18:00:00Z'));
        expect(before.bins.filter((b) => b.count > 0).map((b) => b.start)).toEqual(['2031-03-07', '2031-03-10', '2031-03-12']);
    });

    it('measures cycle time from the first start and lead time from creation, on working days, with age', async () => {
        const d = await getDurations(owner, { ...query(), measure: 'cycle' }, NOW);
        // a: Wednesday 09:00 to Friday 09:00, 2.0; created Tuesday: 3.0. b: Monday 3 10:00 to Monday 10 10:00 less a weekend: 5.0.
        expect(d.cycleTime).toEqual({ count: 1, p50: 2, p85: 2, p95: 2 });
        expect(d.leadTime).toEqual({ count: 2, p50: 3, p85: 5, p95: 5 });
        expect(d.doneWithoutStarting).toBe(1);
        expect(d.points.map((x) => [x.key.slice(0, 3), x.completedOn, x.cycleTime, x.leadTime])).toEqual([
            ['PLT', '2031-03-10', null, 5],
            ['PLT', '2031-03-07', 2, 3],
        ]);
        expect(d.pointsNewestOnly).toBe(false);
        // c: first started Monday 10 08:00, now Friday 21 12:00 less one weekend: 9.2 days.
        expect(d.age.map((x) => [x.title, x.startedOn, x.age])).toEqual([['c', '2031-03-10', 9.2]]);
        expect(d.ageTotal).toBe(1);
        const lead = await getDurations(owner, { ...query(), measure: 'lead' }, NOW);
        expect(lead.age).toEqual([]);
    });

    it('draws cumulative flow by recorded project: a moved item counts in each project for its time there', async () => {
        const inP = await getFlow(owner, query(), NOW);
        const day = (f: typeof inP, date: string) => f.days.find((x) => x.date === date)!;
        // The 11th: m still in Platform (started), c started, a done since the window started, b backlog.
        expect(day(inP, '2031-03-11')).toEqual({ date: '2031-03-11', backlog: 0, unstarted: 0, started: 2, done: 2 });
        // The 12th: m has left; c done.
        expect(day(inP, '2031-03-12')).toEqual({ date: '2031-03-12', backlog: 0, unstarted: 0, started: 0, done: 3 });
        expect(day(inP, '2031-03-21')).toEqual({ date: '2031-03-21', backlog: 0, unstarted: 0, started: 1, done: 2 });
        const inQ = await getFlow(owner, query({ projectId: q }), NOW);
        expect(day(inQ, '2031-03-11').started).toBe(0);
        expect(day(inQ, '2031-03-12').started).toBe(1);
        expect(inP.resolution).toBe('day');
        expect(inP.burnUp).toBeNull();
    });

    it('counts the burn-up for any scope; points only where every team in scope estimates in them', async () => {
        const f = await getFlow(owner, { ...query(), burnUp: true }, NOW);
        expect(f.burnUp!.measures).toEqual(['items']);
        expect(f.burnUp!.points.find((x) => x.date === '2031-03-21')).toEqual({ date: '2031-03-21', scope: 3, started: 3, completed: 2 });
        await expect(getFlow(owner, { ...query(), burnUp: true, measure: 'points' }, NOW)).rejects.toMatchObject({ details: { reason: 'MEASURE_UNAVAILABLE' } });
        await updateTeam(owner, w.teamId, { estimateUnit: 'POINTS' });
        try {
            const pts = await getFlow(owner, { ...query(), burnUp: true, measure: 'points' }, NOW);
            expect(pts.burnUp!.measures).toEqual(['items', 'points']);
            expect(pts.burnUp!.points.at(-1)).toMatchObject({ scope: 0, unestimated: 3 });
            // Two teams, one not estimating: items only.
            const both = await getFlow(owner, { ...query({ projectId: `${p},${q}` }), burnUp: true }, NOW);
            expect(both.burnUp!.measures).toEqual(['items']);
        } finally {
            await updateTeam(owner, w.teamId, { estimateUnit: null });
        }
    });

    it('judges a label filter by current values, and sets the status filters aside, naming them', async () => {
        const bugs = await getThroughput(owner, { ...query({ labelId }), bin: 'day' }, NOW);
        expect(bugs.total).toBe(1);
        const setAside = await getThroughput(owner, { ...query({ stateCategory: 'BACKLOG', due: 'overdue' }) }, NOW);
        expect(setAside.total).toBe(2);
        expect(setAside.setAside).toEqual(['stateCategory', 'due']);
    });

    it("holds the label filter's index, the project and the team in it and not among its keys (Islestone's decision 499)", async () => {
        const [row] = await prisma.$queryRaw<Array<{ def: string }>>`
            SELECT indexdef::text AS def FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'WorkItem_tenantId_id_covering'`;
        expect(row?.def).toBe('CREATE INDEX "WorkItem_tenantId_id_covering" ON pm."WorkItem" USING btree ("tenantId", id) INCLUDE ("projectId", "teamId")');
    });

    it("counts an archived project's history but not its open items now, and never a deleted project's", async () => {
        const ws = await getThroughput(owner, { ...WINDOW, bin: 'day' }, NOW);
        // a, b and the archived project's o; never g (its project is deleted).
        expect(ws.total).toBe(3);
        const counts = await getAnalyticsCounts(owner, WINDOW, NOW);
        // Started now: c and m; s is in an archived project.
        expect(counts.started).toBe(2);
        expect((await getAnalyticsCounts(owner, { ...WINDOW, includeArchived: true }, NOW)).started).toBe(3);
    });

    it("cuts days in the scope's calendar zone: one project its team's, two projects the workspace's", async () => {
        await setTeamWorkingCalendar(owner, w.teamId, { timeZone: 'Pacific/Kiritimati', workingWeekdays: [1, 2, 3, 4, 5] });
        try {
            const one = await getThroughput(owner, { ...query(), bin: 'day' }, NOW);
            expect(one.timeZone).toBe('Pacific/Kiritimati');
            expect(one.calendarTeamId).toBe(w.teamId);
            // a done Friday 7 at 09:00 UTC is 23:00 that day in UTC+14; b on Monday 10 at 10:00 UTC is Tuesday 11 there.
            expect(one.bins.filter((b) => b.count > 0).map((b) => b.start)).toEqual(['2031-03-07', '2031-03-11']);
            const two = await getThroughput(owner, { ...query({ projectId: `${p},${q}` }), bin: 'day' }, NOW);
            expect(two.timeZone).toBe('UTC');
            expect(two.calendarTeamId).toBeNull();
        } finally {
            await prisma.workingCalendar.deleteMany({ where: { tenantId: w.tenantId, teamId: w.teamId } });
        }
    });

    it("ends the page's window on today in the workspace calendar's zone, for a reader with the key", async () => {
        const lateOnThe21st = at('03-21T12:00');
        expect(await getAnalyticsToday(owner, lateOnThe21st)).toEqual({ today: '2031-03-21', timeZone: 'UTC' });
        await setWorkspaceWorkingCalendar(owner, { timeZone: 'Pacific/Kiritimati', workingWeekdays: [1, 2, 3, 4, 5] });
        try {
            expect(await getAnalyticsToday(w.as('viewer'), lateOnThe21st)).toEqual({ today: '2031-03-22', timeZone: 'Pacific/Kiritimati' });
        } finally {
            await prisma.workingCalendar.deleteMany({ where: { tenantId: w.tenantId, teamId: null } });
        }
        await expect(getAnalyticsToday(w.as('guest'), lateOnThe21st)).rejects.toMatchObject({ status: 403, details: { reason: 'PM_ANALYTICS_VIEW_REQUIRED' } });
    });

    it("draws the cycle burn-up's days in its team's calendar zone (Islestone's decision 316)", async () => {
        const cycleId = (await createCycle(owner, { teamId: w.teamId, name: 'March', startsOn: '2031-03-03', endsOn: '2031-03-16' })).id;
        await w.item('k', 'DONE');
        await w.history('k', [
            { at: at('03-03T09:00'), category: 'UNSTARTED', cycleId },
            { at: at('03-05T11:00'), category: 'DONE', cycleId },
        ]);
        const utc = await getCycleBurnUp(owner, cycleId, NOW);
        expect(utc.points.find((x) => x.date === '2031-03-05')!.completed).toBe(1);
        await setTeamWorkingCalendar(owner, w.teamId, { timeZone: 'Pacific/Kiritimati', workingWeekdays: [1, 2, 3, 4, 5] });
        try {
            // 11:00 UTC on the 5th is 01:00 on the 6th in UTC+14.
            const kiri = await getCycleBurnUp(owner, cycleId, NOW);
            expect(kiri.points.find((x) => x.date === '2031-03-05')!.completed).toBe(0);
            expect(kiri.points.find((x) => x.date === '2031-03-06')!.completed).toBe(1);
        } finally {
            await prisma.workingCalendar.deleteMany({ where: { tenantId: w.tenantId, teamId: w.teamId } });
        }
    });

    it('refuses a window over 366 days or reversed, and a guest; every other role reads', async () => {
        await expect(getThroughput(owner, { from: '2030-01-01', to: '2031-03-01' }, NOW)).rejects.toMatchObject({ details: { reason: 'ANALYTICS_RANGE' } });
        await expect(getFlow(owner, { from: '2031-03-10', to: '2031-03-01' }, NOW)).rejects.toMatchObject({ details: { reason: 'ANALYTICS_RANGE' } });
        await expect(getAnalyticsCounts(w.as('guest'), WINDOW, NOW)).rejects.toMatchObject({ status: 403, details: { reason: 'PM_ANALYTICS_VIEW_REQUIRED' } });
        for (const role of ['ADMIN', 'MEMBER', 'VIEWER'] as const) {
            // a, b and the cycle's k.
            expect((await getThroughput(w.as(role.toLowerCase()), query(), NOW)).total).toBe(3);
        }
    });

    it('writes nothing to the audit trail', async () => {
        const before = await prisma.auditLog.count({ where: { tenantId: w.tenantId } });
        await getFlow(owner, { ...query(), burnUp: true }, NOW);
        await getDurations(owner, query(), NOW);
        expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId } })).toBe(before);
    });

    describe('the routes', () => {
        const call = async (ctx: RequestContext, read: 'counts' | 'throughput' | 'durations' | 'flow', q: string) => {
            mockCtx = ctx;
            const mods = {
                counts: () => import('@/app/api/t/[tenantSlug]/pm/analytics/counts/route'),
                throughput: () => import('@/app/api/t/[tenantSlug]/pm/analytics/throughput/route'),
                durations: () => import('@/app/api/t/[tenantSlug]/pm/analytics/durations/route'),
                flow: () => import('@/app/api/t/[tenantSlug]/pm/analytics/flow/route'),
            };
            const mod = (await mods[read]()) as unknown as Record<string, (req: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>>;
            const res = await mod.GET!(new NextRequest(`http://localhost/api/t/${w.tenantId}/pm/analytics/${read}?${q}`), { params: Promise.resolve({ tenantSlug: w.tenantId }) });
            return { status: res.status, body: (await res.json()) as Record<string, unknown> };
        };
        const past = (extra = '') => `projectId=${p}&from=2031-03-03&to=2031-03-21${extra}`;

        it("answer the usecase's reads, the list's order and page size put aside", async () => {
            // The routes read the real clock: a window in the future (2031) is empty, but its frame and shape stand.
            const viewer = w.as('viewer');
            expect(await call(viewer, 'counts', past('&order=updated&limit=1'))).toMatchObject({ status: 200, body: { from: '2031-03-03', to: '2031-03-21', open: 1, started: 1, doneInWindow: 0 } });
            expect(await call(viewer, 'throughput', past('&bin=day'))).toMatchObject({ status: 200, body: { bin: 'day', bins: [], total: 0, median: null } });
            expect(await call(viewer, 'durations', past('&measure=lead'))).toMatchObject({ status: 200, body: { measure: 'lead', points: [], age: [] } });
            expect(await call(viewer, 'flow', past('&burnUp=1&measure=items'))).toMatchObject({ status: 200, body: { days: [], burnUp: { measure: 'items', measures: ['items'], points: [] } } });
        });

        it('refuse a missing or malformed window, an unknown parameter and another read’s own with a 400', async () => {
            const bad = [`projectId=${p}`, 'from=2031-02-30&to=2031-03-21', 'from=2030-01-01&to=2031-03-21', `colour=red&${past()}`, `bin=day&${past()}`];
            const statuses: number[] = [];
            for (const q of bad) statuses.push((await call(w.as('member'), 'counts', q)).status);
            expect(statuses).toEqual([400, 400, 400, 400, 400]);
        });

        it('refuse a guest, with an AUTHZ_DENIED row naming the key', async () => {
            const where = { tenantId: w.tenantId, action: 'AUTHZ_DENIED', entityId: 'pm_analytics.view' };
            const before = await prisma.auditLog.count({ where });
            const statuses: number[] = [];
            for (const read of ['counts', 'throughput', 'durations', 'flow'] as const) statuses.push((await call(w.as('guest'), read, past())).status);
            expect(statuses).toEqual([403, 403, 403, 403]);
            expect(await prisma.auditLog.count({ where })).toBe(before + 4);
        });
    });
});
