/**
 * The forecast's open items per project against a real Postgres (Islestone
 * module A23a; Islestone's
 * `tests/integration/analytics-forecast-open-counts.test.ts`, same licensor;
 * its owner decision 557).
 *
 * `WorkItemRepository.openCountsByProject` counts each project's open items
 * with one index probe per project in scope, applying the forecast's item
 * filters itself; a filter it does not apply keeps a grouped read under the
 * list's own `where`. Either way the answer must be the one the list's `where`
 * gives: a grouped count under `_buildWhere` is compared with it over random
 * visibility and random filters, on items covering every column the probe
 * reads (deleted, closed and cancelled items, an archived and a deleted
 * project, sub-items, cycles, milestones, goals, assignees, creators, waiting
 * on, types, priorities and a label).
 */
import type { PrismaClient, WorkflowStateCategory, WorkItemPriority } from '@prisma/client';

import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { WorkItemRepository, type WorkItemFilters } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { createCycle } from '@/app-layer/usecases/pm/cycle';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, deleteProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { draw, type Draw } from '../helpers/pm-seeded-random';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const PRIORITIES: readonly WorkItemPriority[] = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'];
const CATEGORIES: readonly WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];
const OPEN: WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED'];
/** A day `n` days from today, date-only (a cycle must not end in the past). */
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** One grouped count under the list's own `where`: the reference. */
async function reference(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, filters: WorkItemFilters) {
    const where = WorkItemRepository._buildWhere(ctx, v, { ...filters, includeArchived: false });
    const rows = await db.workItem.groupBy({
        by: ['projectId'],
        where: { AND: [where, { tenantId: ctx.tenantId, deletedAt: null, stateCategory: { in: OPEN } }] },
        _count: { _all: true },
        orderBy: { projectId: 'asc' },
    });
    return rows.map((r) => ({ projectId: r.projectId, count: r._count._all }));
}

describeFn("the forecast's open items per project", () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-fopen');
    let owner: RequestContext;
    let member: RequestContext;
    let projects: string[] = [];
    let types: string[] = [];
    let label = '';
    let people: string[] = [];
    const cycles: string[] = [];
    const milestones: string[] = [];
    const goals: string[] = [];
    const parents: string[] = [];

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        member = w.as('member');
        people = [w.users.owner!, w.users.member!];
        types = [w.typeId, (await createWorkItemType(owner, { name: 'Errand' })).id];
        label = (await createLabel(owner, { name: 'Bug' })).id;
        const extra = async (teamId: string, name: string, keyPrefix: string) => (await createProject(owner, { teamId, name, keyPrefix })).id;
        projects = [w.projectId, await extra(w.teamId, 'Web', 'WEB'), w.otherProjectId, await extra(w.otherTeamId, 'Archived', 'ARC'), await extra(w.teamId, 'Deleted', 'DEL')];
        const teamOf = (p: number) => (p === 2 || p === 3 ? w.otherTeamId : w.teamId);
        for (const teamId of [w.teamId, w.otherTeamId]) cycles.push((await createCycle(owner, { teamId, startsOn: day(1), endsOn: day(14) })).id);
        for (const projectId of projects.slice(0, 3)) milestones.push((await createMilestone(owner, projectId, { name: 'M' })).id);
        for (const title of ['Grow', 'Keep']) goals.push((await createGoal(owner, { title })).id);
        const states = await prisma.workflowState.findMany({ where: { tenantId: w.tenantId, archivedAt: null }, orderBy: { id: 'asc' } });
        const stateOf = (teamId: string, category: WorkflowStateCategory) => states.find((s) => s.teamId === teamId && s.category === category)!.id;

        // Items across every column the probe reads, made through the usecase so every invariant holds.
        let n = 0;
        for (const [p, projectId] of projects.entries()) {
            for (let k = 0; k < 14; k += 1) {
                n += 1;
                const category = CATEGORIES[(n * 3 + k) % CATEGORIES.length]!;
                const item = await createWorkItem(n % 3 === 0 ? member : owner, {
                    projectId,
                    typeId: types[n % 2]!,
                    title: `item ${n}`,
                    stateId: stateOf(teamOf(p), category),
                    priority: PRIORITIES[n % PRIORITIES.length],
                    assigneeId: n % 4 === 0 ? null : people[n % 2],
                    cycleId: n % 3 === 1 ? cycles[teamOf(p) === w.teamId ? 0 : 1] : null,
                    milestoneId: p < 3 && n % 5 !== 0 ? milestones[p] : null,
                    goalId: n % 4 === 1 ? goals[n % 2] : null,
                    waitingOnUserId: OPEN.includes(category) && n % 3 === 2 ? people[(n + 1) % 2] : null,
                    parentId: k > 0 && k % 6 === 0 ? parents.at(-1) : null,
                    labelIds: n % 2 === 0 ? [label] : [],
                });
                if (k === 0) parents.push(item.id);
                if (k === 13) await deleteWorkItem(owner, item.id);
            }
        }
        await setProjectArchived(owner, projects[3]!, true);
        await deleteProject(owner, projects[4]!);
    });
    afterAll(() => w.close());

    /** One to all of these values. */
    const some = <T>(d: Draw, xs: readonly T[]) => d.shuffle(xs).slice(0, d.int(1, xs.length));
    const idList = (d: Draw, xs: readonly string[], none = false) => some(d, [...xs, 'missing-id', ...(none ? ['none'] : [])]).join(',');

    /** Each filter present in one draw of five, so most draws combine a few and still match items; one in six takes the grouped read. */
    function filtersOf(d: Draw): WorkItemFilters {
        const f: WorkItemFilters = { customFields: [] };
        const maybe = (set: () => void) => {
            if (d.chance(0.2)) set();
        };
        maybe(() => (f.projectId = idList(d, projects)));
        maybe(() => (f.teamId = idList(d, [w.teamId, w.otherTeamId])));
        maybe(() => (f.typeId = idList(d, types)));
        maybe(() => (f.priority = some(d, PRIORITIES).join(',')));
        maybe(() => (f.parentId = d.pick(['none', parents[0]!, parents[1]!, parents.slice(0, 3).join(',')])));
        maybe(() => (f.assigneeId = d.pick(['none', ...people])));
        maybe(() => (f.createdById = some(d, people).join(',')));
        maybe(() => (f.waitingOnId = some(d, [...people, 'me', 'none']).join(',')));
        maybe(() => (f.cycleId = d.chance(0.1) ? '' : idList(d, cycles, true)));
        maybe(() => (f.milestoneId = idList(d, milestones, true)));
        maybe(() => {
            f.goalId = goals[0];
            f.goalScope = { projectIds: some(d, projects.slice(0, 3)).slice(d.int(0, 1)), goalIds: some(d, goals) };
        });
        maybe(() => {
            f.initiativeId = 'an-initiative';
            f.initiativeProjectIds = some(d, projects);
        });
        if (d.int(0, 5) === 0) f.labelId = label;
        return f;
    }

    it("answers what the list's where answers, on random visibility and filters, for the probe and the grouped read alike", async () => {
        const seen = { probed: 0, grouped: 0, answered: 0, unequal: [] as number[] };
        for (let seed = 1; seed <= 200; seed += 1) {
            const d = draw(seed);
            const filters = filtersOf(d);
            const v: ProjectVisibility = d.chance(0.5) ? { kind: 'ALL' } : { kind: 'GRANTED', projectIds: some(d, projects) };
            const [expected, actual] = await runInPmReadContext(member, async (db) => [await reference(db, member, v, filters), await WorkItemRepository.openCountsByProject(db, member, v, filters, null)]);
            seen[filters.labelId ? 'grouped' : 'probed'] += 1;
            if (expected!.length > 0) seen.answered += 1;
            if (JSON.stringify(actual) !== JSON.stringify(expected)) seen.unequal.push(seed);
        }
        expect(seen.unequal).toEqual([]);
        // Both paths were exercised, the probe most, and not only on filters that match nothing.
        expect(seen.probed).toBeGreaterThan(100);
        expect(seen.grouped).toBeGreaterThan(10);
        expect(seen.answered).toBeGreaterThan(40);
    });

    it('leaves out deleted items, closed items and archived or deleted projects, whatever includeArchived says', async () => {
        const live = await prisma.workItem.groupBy({ by: ['projectId'], where: { projectId: { in: projects.slice(0, 3) }, deletedAt: null, stateCategory: { in: OPEN } }, _count: { _all: true }, orderBy: { projectId: 'asc' } });
        const counts = (v: ProjectVisibility, filters: WorkItemFilters) => runInPmReadContext(owner, (db) => WorkItemRepository.openCountsByProject(db, owner, v, filters, null));
        const expected = live.map((r) => ({ projectId: r.projectId, count: r._count._all }));
        expect(expected.map((r) => r.projectId)).toEqual(projects.slice(0, 3).sort());
        expect(await counts({ kind: 'ALL' }, { customFields: [], includeArchived: true })).toEqual(expected);
        // Nothing visible, nothing counted.
        expect(await counts({ kind: 'GRANTED', projectIds: [] }, {})).toEqual([]);
    });
});
