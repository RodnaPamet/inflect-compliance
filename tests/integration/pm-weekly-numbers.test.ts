/**
 * The module's weekly numbers against a real Postgres (Islestone module 9.1), over two
 * workspaces of one deployment:
 *
 *   - items, people, answered proposals and how far forecasts were off, of the last whole
 *     week alone, added up, a person of both workspaces counted once;
 *   - what is left out: imported and reopened work, a change outside the module, a job, a
 *     write an agent made by itself, a proposal of another module;
 *   - a workspace that cannot be read is left out and said; none readable fails the run,
 *     and the numbers set before stand;
 *   - what comes out names nobody and nothing.
 *
 * The history's rows are planted by the test client: `WorkItemTransition` has no key to
 * `WorkItem`, so its items need no rows of their own.
 */
import type { GrantedModule, PrismaClient, SuggestionItemStatus, WorkflowStateCategory } from '@prisma/client';

import { startOfEpochDay } from '@/app-layer/domain/pm/analytics/zone';
import { isoWeekday, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { WeeklyNumbersRepository } from '@/app-layer/repositories/pm/WeeklyNumbersRepository';
import { countModuleWeek, countWorkspaceWeek } from '@/app-layer/usecases/pm/weekly-numbers';
import { getPmWeeklyNumbers } from '@/lib/observability/business-metrics';
import { logger } from '@/lib/observability/logger';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

/** When the job runs: early on Monday 24 March 2031. The week counted is 17 to 23 March. */
const NOW = new Date('2031-03-24T04:45:00.000Z');
const MONDAY = toEpochDay('2031-03-17');
const at = (d: number, hour = 10) => new Date(startOfEpochDay(d, 'UTC').getTime() + hour * 3_600_000);
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describeFn('the weekly numbers of the PM module', () => {
    const prisma: PrismaClient = prismaTestClient();
    const a = new PmAnalyticsWorld(prisma, 'pm-week-a');
    const b = new PmAnalyticsWorld(prisma, 'pm-week-b');
    let planted = 0;

    type Row = { at: Date; category: WorkflowStateCategory; importId?: string; deleted?: boolean };
    async function plant(w: PmAnalyticsWorld, items: ReadonlyArray<readonly Row[]>): Promise<void> {
        await prisma.workItemTransition.createMany({
            data: items.flatMap((rows) => {
                planted += 1;
                const workItemId = `${w.suite}w${planted}`;
                return rows.map((r, i) => ({
                    tenantId: w.tenantId,
                    workItemId,
                    projectId: w.projectId,
                    teamId: w.teamId,
                    stateId: w.states[r.category],
                    stateCategory: r.category,
                    fromStateCategory: rows[i - 1]?.category ?? null,
                    deleted: r.deleted ?? false,
                    importId: r.importId ?? null,
                    at: r.at,
                }));
            }),
        });
    }
    const changed = (w: PmAnalyticsWorld, userId: string, entity: string, when: Date, actorType = 'USER') =>
        prisma.auditLog.create({ data: { tenantId: w.tenantId, userId, actorType, entity, entityId: 'x', action: 'WORK_ITEM_UPDATED', detailsJson: {}, createdAt: when } });
    const answered = (w: PmAnalyticsWorld, status: SuggestionItemStatus, when: Date, sourceModule: GrantedModule = 'PM') =>
        prisma.agentProposal.create({ data: { tenantId: w.tenantId, kind: 'MODULE', sourceModule, moduleAction: 'comment', status, payloadJson: '{}', reviewedAt: when, reviewedByUserId: w.users.owner } });

    beforeAll(async () => {
        await a.open();
        await b.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${a.tenantId},${b.tenantId}`;
        const steady = (days: readonly number[]) => days.filter((d) => isoWeekday(d) <= 5).map((d): Row[] => [{ at: at(MONDAY - 300), category: 'BACKLOG' }, { at: at(d), category: 'DONE' }]);
        const until = range(20 * 7).map((i) => MONDAY - 20 * 7 + i);
        const week = range(7).map((i) => MONDAY + i);
        // Both finish one item every working day. A stood still in the week of 10 March, so what was
        // forecast on Monday the 3rd for ten items (the 14th) came true on the 21st: 7 days off.
        await plant(a, steady([...until.filter((d) => d < MONDAY - 7), ...week]));
        await plant(b, steady([...until, ...week]));
        await plant(a, [
            // Created in the week, twice; one of them finished in it.
            [{ at: at(MONDAY + 1), category: 'BACKLOG' }],
            [{ at: at(MONDAY + 1), category: 'BACKLOG' }, { at: at(MONDAY + 5), category: 'DONE' }],
            // Finished in it and opened again since; brought by an import; created just before and just after.
            [{ at: at(MONDAY - 300), category: 'BACKLOG' }, { at: at(MONDAY + 2), category: 'DONE' }, { at: at(MONDAY + 7, 1), category: 'STARTED' }],
            [{ at: at(MONDAY + 2), category: 'DONE', importId: 'imp' }],
            [{ at: new Date(at(MONDAY, 0).getTime() - 1), category: 'BACKLOG' }],
            [{ at: at(MONDAY + 7, 0), category: 'BACKLOG' }],
        ]);

        // People: the owner of A is a member of B too.
        await prisma.tenantMembership.create({ data: { tenantId: b.tenantId, userId: a.users.owner!, role: 'EDITOR' } });
        await changed(a, a.users.owner!, 'WorkItem', at(MONDAY));
        await changed(a, a.users.owner!, 'Page', at(MONDAY + 6, 23));
        await changed(a, a.users.member!, 'PmComment', at(MONDAY + 3));
        await changed(b, a.users.owner!, 'WorkItem', at(MONDAY + 3));
        await changed(b, b.users.member!, 'TimeEntry', at(MONDAY + 3));
        // Not in the week, not in the module, not a person.
        await changed(a, a.users.viewer!, 'WorkItem', at(MONDAY - 1));
        await changed(a, a.users.viewer!, 'WorkItem', at(MONDAY + 7, 0));
        await changed(a, a.users.viewer!, 'Risk', at(MONDAY + 1));
        await changed(a, a.users.viewer!, 'FixedAsset', at(MONDAY + 1));
        await changed(a, a.users.admin!, 'WorkItem', at(MONDAY + 1), 'JOB');

        await answered(a, 'ACCEPTED', at(MONDAY + 1));
        await answered(a, 'EDITED', at(MONDAY + 1));
        await answered(b, 'ACCEPTED', at(MONDAY + 2));
        await answered(b, 'REJECTED', at(MONDAY + 2));
        await answered(a, 'REJECTED', at(MONDAY - 1));
        await answered(a, 'ACCEPTED', at(MONDAY + 1), 'CRM');
    });
    afterAll(async () => {
        // B first: a person of A is a member there.
        await b.close();
        await a.close();
    });

    it("counts one workspace's week: its items, its people, its answers and its forecasts", async () => {
        const week = await countWorkspaceWeek(await buildTenantSystemJobContext({ tenantId: a.tenantId, job: 'module-weekly-numbers' }), NOW);
        expect({ ...week, people: [...week.people].sort() }).toEqual({
            created: 2,
            done: 6,
            people: [a.users.owner!, a.users.member!].sort(),
            approved: 2,
            refused: 0,
            misses: [7],
        });
    });

    it('adds the workspaces up, a person of both once, and sets the numbers on the metrics', async () => {
        const line = jest.spyOn(logger, 'info');
        const outcome = await countModuleWeek({ tenantIds: [a.tenantId, b.tenantId], now: NOW });
        const numbers = { itemsCreated: 2, itemsDone: 11, activePeople: 3, proposalsApproved: 3, proposalsRefused: 1, forecasts: 2, forecastsOffDays: 3.5 };
        expect(outcome).toEqual({ week: '2031-03-17', workspaces: 2, failed: 0, numbers });
        expect(getPmWeeklyNumbers()).toEqual({ numbers, countedAt: NOW.getTime() });
        // Numbers and the week's Monday: no workspace, no person, no team.
        const said = JSON.stringify([outcome, line.mock.calls.filter(([message]) => /weekly numbers/.test(String(message)))]);
        for (const name of [a.tenantId, b.tenantId, a.teamId, b.teamId, ...Object.values(a.users), ...Object.values(b.users)]) expect(said).not.toContain(name);
        line.mockRestore();
        // A second run of the same week says the same.
        expect(await countModuleWeek({ tenantIds: [a.tenantId, b.tenantId], now: NOW })).toEqual(outcome);
    });

    it('leaves out a workspace it cannot read and says so; with none readable it fails, and what was set stands', async () => {
        const read = WeeklyNumbersRepository.activePeople;
        let unreadable = [a.tenantId, b.tenantId];
        const spy = jest.spyOn(WeeklyNumbersRepository, 'activePeople').mockImplementation((db, ctx, w) => (unreadable.includes(ctx.tenantId) ? Promise.reject(new Error('no answer')) : read(db, ctx, w)));
        const before = getPmWeeklyNumbers();
        const tenantIds = [a.tenantId, b.tenantId];

        await expect(countModuleWeek({ tenantIds, now: NOW })).rejects.toThrow('no answer');
        expect(getPmWeeklyNumbers()).toEqual(before);
        expect(await countModuleWeek({ tenantIds: [], now: NOW })).toEqual({ week: '2031-03-17', workspaces: 0, failed: 0, numbers: null });
        expect(getPmWeeklyNumbers()).toEqual(before);

        unreadable = [a.tenantId];
        const partly = await countModuleWeek({ tenantIds, now: NOW });
        expect(partly).toMatchObject({ workspaces: 1, failed: 1, numbers: { itemsDone: 5, activePeople: 2, forecasts: 1, forecastsOffDays: 0 } });
        spy.mockRestore();
    });
});
