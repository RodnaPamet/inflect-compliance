/**
 * The PM analytics' SQL reads against the pure measures, on a real database
 * (Islestone module A22a; Islestone's `tests/integration/analytics-record.test.ts`,
 * same licensor; its owner decisions 310, 311 and 331):
 *
 *   - the catalogue: the partial indexes `WorkItemTransition_completions` and
 *     `_creations` with their exact predicates (the reads spell them);
 *   - the SQL reads equal the pure modules (`domain/pm/analytics/`) on random
 *     histories (reopens, deletions and restores, cancels, moves between
 *     projects, cycles and milestones, a deleted project, inserts into Done,
 *     ties at one instant) in five zones, under several scopes and
 *     visibilities: throughput per day, cycle time and lead time instants,
 *     created and completed counts, and cumulative flow and the burn-up. The
 *     changes of dates among the rows (7.0) are in the database and not in the
 *     facts the pure modules get, so a read that counted one would differ.
 *
 * The rows are planted by the test client (the login role; `app_user` holds
 * SELECT alone) and read back through `runInPmReadContext`, as `app_user`.
 */
import fc from 'fast-check';
import type { PrismaClient, WorkflowStateCategory } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { completionAsOf } from '@/app-layer/domain/pm/analytics/completion';
import { completionInstantsAsOf } from '@/app-layer/domain/pm/analytics/durations';
import { flowFromDeltas, flowSweep } from '@/app-layer/domain/pm/analytics/flow';
import { byItem, pictureAt, type RecordFact } from '@/app-layer/domain/pm/analytics/record';
import { epochDayOf, startOfEpochDay } from '@/app-layer/domain/pm/analytics/zone';
import { toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { WorkItemTransitionRepository, type RecordScope } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import { createProject } from '@/app-layer/usecases/pm/project';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const CATEGORY = fc.constantFrom<WorkflowStateCategory>('BACKLOG', 'UNSTARTED', 'STARTED', 'STARTED', 'DONE', 'DONE', 'CANCELLED');
const ZONE = fc.constantFrom('UTC', 'Europe/Sofia', 'America/New_York', 'Asia/Tokyo', 'Australia/Lord_Howe');
const BASE = Date.UTC(2031, 2, 1);

describeFn('the PM transition record and the analytics reads', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-anr');
    let ctx: RequestContext;
    let deletedProjectId = '';

    beforeAll(async () => {
        await w.open();
        ctx = w.as('owner');
        deletedProjectId = (await createProject(ctx, { teamId: w.teamId, name: 'Gone', keyPrefix: 'GON' })).id;
        await prisma.project.update({ where: { id: deletedProjectId }, data: { deletedAt: new Date() } });
    });
    afterAll(() => w.close());

    /** Each planted row's `fromStateCategory`, as the trigger writes it: the item's previous category in the record's order. */
    const chainCategories = (prefix: string) => prisma.$executeRaw`
        UPDATE "pm"."WorkItemTransition" AS t
           SET "fromStateCategory" = p."previous"
          FROM (SELECT "id", LAG("stateCategory") OVER (PARTITION BY "tenantId", "workItemId" ORDER BY "at", "id") AS "previous"
                  FROM "pm"."WorkItemTransition" WHERE "tenantId" = ${w.tenantId} AND "workItemId" LIKE ${`${prefix}%`}) AS p
         WHERE t."id" = p."id" AND p."previous" IS NOT NULL`;

    it('holds the partial indexes with their exact predicates', async () => {
        const rows = await prisma.$queryRaw<Array<{ name: string; def: string }>>`
            SELECT indexname::text AS name, indexdef::text AS def FROM pg_indexes
             WHERE schemaname = 'pm' AND indexname IN ('WorkItemTransition_completions', 'WorkItemTransition_creations') ORDER BY indexname`;
        expect(rows).toEqual([
            {
                name: 'WorkItemTransition_completions',
                def: 'CREATE INDEX "WorkItemTransition_completions" ON pm."WorkItemTransition" USING btree ("tenantId", "projectId", at) WHERE (("stateCategory" = \'DONE\'::pm."WorkflowStateCategory") AND ("fromStateCategory" IS DISTINCT FROM \'DONE\'::pm."WorkflowStateCategory") AND ("importId" IS NULL))',
            },
            { name: 'WorkItemTransition_creations', def: 'CREATE INDEX "WorkItemTransition_creations" ON pm."WorkItemTransition" USING btree ("tenantId", "projectId", at) WHERE (("fromStateCategory" IS NULL) AND ("importId" IS NULL))' },
        ]);
    });

    describe('the SQL reads equal the pure modules on random histories', () => {
        const ROW = fc.record({
            item: fc.integer({ min: 0, max: 9 }),
            hour: fc.integer({ min: 0, max: 40 * 24 }),
            ms: fc.integer({ min: 0, max: 3 }),
            category: CATEGORY,
            project: fc.constantFrom<'a' | 'b' | 'gone'>('a', 'a', 'a', 'b', 'gone'),
            cycle: fc.constantFrom<string | null>('c1', 'c1', null),
            milestone: fc.constantFrom<string | null>('m1', null),
            deleted: fc.integer({ min: 0, max: 6 }).map((n) => n === 0),
            points: fc.option(fc.integer({ min: 0, max: 8 }), { nil: null }),
            // An import's row (A39a; Islestone's decision 730): the item's arrival, where it is the item's first.
            arrival: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
        });

        /** A change of an item's dates alone (7.0): before its first row (an item from before the record), between two, after the last, or of an item with no other row. */
        const DATE_ROW = fc.record({ item: fc.integer({ min: 0, max: 10 }), hour: fc.integer({ min: 0, max: 40 * 24 }), ms: fc.integer({ min: 0, max: 3 }) });

        let round = 0;
        /** Plant a history, backfill `fromStateCategory`, and read it back as facts (the database's ids as sequence). */
        type Row = typeof ROW extends fc.Arbitrary<infer T> ? T : never;
        type DateRow = typeof DATE_ROW extends fc.Arbitrary<infer T> ? T : never;
        async function plant(raw: Row[], dateRows: DateRow[]) {
            round += 1;
            // Each history alone in the workspace: the earlier ones (and the cases above) are cleared first.
            await prisma.workItemTransition.deleteMany({ where: { tenantId: w.tenantId } });
            const projectOf = { a: w.projectId, b: w.otherProjectId, gone: deletedProjectId };
            const teamOf = { a: w.teamId, b: w.otherTeamId, gone: w.teamId };
            const prefix = `${w.suite}-r${round}-`;
            // The database marks an arrival on the item's insert alone, so only the first row of an item can be one.
            const firstOf = new Map<number, Row>();
            const at = (r: Pick<Row, 'hour' | 'ms'>) => BASE + r.hour * 3_600_000 + r.ms * 1_800_000;
            for (const r of raw) if (!firstOf.has(r.item) || at(r) < at(firstOf.get(r.item)!)) firstOf.set(r.item, r);
            await prisma.workItemTransition.createMany({
                data: raw.map((r) => ({
                    tenantId: w.tenantId,
                    workItemId: `${prefix}${r.item}`,
                    projectId: projectOf[r.project],
                    teamId: teamOf[r.project],
                    stateId: w.states.UNSTARTED,
                    stateCategory: r.category,
                    cycleId: r.cycle,
                    milestoneId: r.milestone,
                    deleted: r.deleted,
                    estimatePoints: r.points,
                    importId: r.arrival && firstOf.get(r.item) === r ? `${w.suite}-import` : null,
                    at: new Date(at(r)),
                })),
            });
            await chainCategories(prefix);
            const rows = await prisma.workItemTransition.findMany({ where: { tenantId: w.tenantId, workItemId: { startsWith: prefix } } });
            const facts: RecordFact[] = rows.map((r) => ({
                workItemId: r.workItemId,
                projectId: r.projectId,
                teamId: r.teamId,
                stateCategory: r.stateCategory,
                cycleId: r.cycleId,
                milestoneId: r.milestoneId,
                deleted: r.deleted,
                at: r.at,
                seq: Number(r.id),
                estimatePoints: r.estimatePoints,
                estimateMinutes: r.estimateMinutes,
                ...(r.importId !== null ? { arrival: true } : {}),
            }));
            // Each repeats the item's picture at its moment, as the trigger writes it.
            const items = byItem(rows.map((r) => ({ ...r, seq: Number(r.id) })));
            await prisma.workItemTransition.createMany({
                data: dateRows.map((d) => {
                    const when = new Date(at(d));
                    const own = items.get(`${prefix}${d.item}`) ?? [];
                    const p = pictureAt(own, when.getTime()) ?? own[0];
                    const category = p?.stateCategory ?? 'STARTED';
                    return {
                        tenantId: w.tenantId,
                        workItemId: `${prefix}${d.item}`,
                        projectId: p?.projectId ?? w.projectId,
                        teamId: p?.teamId ?? w.teamId,
                        stateId: w.states.UNSTARTED,
                        stateCategory: category,
                        fromStateCategory: category,
                        cycleId: p?.cycleId ?? null,
                        milestoneId: p?.milestoneId ?? null,
                        deleted: p?.deleted ?? false,
                        estimatePoints: p?.estimatePoints ?? null,
                        datesRecorded: true,
                        datesOnly: true,
                        at: when,
                    };
                }),
            });
            return { facts, prefix };
        }

        type ScopeCase = { name: string; visibility: ProjectVisibility; projectIds: string[] | null; cycle: RecordScope['cycle']; milestone: RecordScope['milestone']; items: number[] | null };
        const scopes = (): ScopeCase[] => [
            { name: 'everything visible', visibility: { kind: 'ALL' }, projectIds: null, cycle: null, milestone: null, items: null },
            { name: 'one project', visibility: { kind: 'ALL' }, projectIds: [w.projectId], cycle: null, milestone: null, items: null },
            { name: 'a cycle, no milestone', visibility: { kind: 'ALL' }, projectIds: null, cycle: { ids: ['c1'], none: false }, milestone: { ids: [], none: true }, items: null },
            { name: 'a granted project and some items', visibility: { kind: 'GRANTED', projectIds: [w.otherProjectId] }, projectIds: null, cycle: null, milestone: null, items: [1, 2, 3, 5, 8] },
        ];

        it('throughput, durations, counts and flow, in five zones and four scopes', async () => {
            await fc.assert(
                fc.asyncProperty(
                    // At their full size: left to itself fast-check draws about six rows, and one history in ten had a completion to time.
                    fc.array(ROW, { minLength: 1, maxLength: 45, size: 'max' }),
                    fc.array(DATE_ROW, { maxLength: 15, size: 'max' }),
                    ZONE,
                    fc.integer({ min: 0, max: 20 }),
                    fc.integer({ min: 0, max: 25 }),
                    fc.integer({ min: 0, max: 45 }),
                    async (raw, dateRows, tz, startOffset, length, nowOffsetDays) => {
                        const { facts, prefix } = await plant(raw, dateRows);
                        const visibleLive = new Set([w.projectId, w.otherProjectId]);
                        const fromDay = toEpochDay(new Date(BASE)) + startOffset;
                        const now = new Date(BASE + nowOffsetDays * 86_400_000 + 7 * 3_600_000 + 123);
                        const asOfDay = epochDayOf(now, tz);
                        const toDay = Math.min(fromDay + length, asOfDay);
                        if (toDay < fromDay) return;
                        const start = startOfEpochDay(fromDay, tz);
                        const end = startOfEpochDay(toDay + 1, tz);
                        const asOf = new Date(Math.min(now.getTime(), end.getTime()));

                        for (const sc of scopes()) {
                            const itemIds = sc.items ? sc.items.map((i) => `${prefix}${i}`) : null;
                            const scope: RecordScope = { visibility: sc.visibility, projectIds: sc.projectIds, teamIds: null, cycle: sc.cycle, milestone: sc.milestone, itemIds };
                            const visible = (p: string) => visibleLive.has(p) && (sc.visibility.kind === 'ALL' || sc.visibility.projectIds.includes(p));
                            const inScope = (r: RecordFact) =>
                                visible(r.projectId) &&
                                (!sc.projectIds || sc.projectIds.includes(r.projectId)) &&
                                (!sc.cycle || (r.cycleId === null ? sc.cycle.none : sc.cycle.ids.includes(r.cycleId))) &&
                                (!sc.milestone || ((r.milestoneId ?? null) === null ? sc.milestone.none : sc.milestone.ids.includes(r.milestoneId!)));
                            const mine = facts.filter((f) => !itemIds || itemIds.includes(f.workItemId));
                            const items = byItem(mine);
                            const R = asOf.getTime();

                            // Throughput per day.
                            const expectedPerDay = new Map<number, number>();
                            const expectedDurations: Array<{ workItemId: string; startedAt: number | null; createdAt: number | null; completedAt: number }> = [];
                            let expectedCreated = 0;
                            for (const rows of items.values()) {
                                const c = completionAsOf(rows, R);
                                if (c && c.row.at >= start && c.row.at < end && inScope(c.row)) {
                                    const day = epochDayOf(c.row.at, tz);
                                    expectedPerDay.set(day, (expectedPerDay.get(day) ?? 0) + 1);
                                    const inst = completionInstantsAsOf(rows, R)!;
                                    expectedDurations.push({ workItemId: inst.workItemId, startedAt: inst.startedAt?.getTime() ?? null, createdAt: inst.createdAt?.getTime() ?? null, completedAt: inst.completedAt.getTime() });
                                }
                                const first = rows[0]!;
                                const pic = pictureAt(rows, R);
                                if (!first.arrival && first.at >= start && first.at < end && first.at.getTime() <= R && inScope(first) && pic && !pic.deleted) expectedCreated += 1;
                            }
                            const got = await runInPmReadContext(ctx, async (db) => ({
                                perDay: await WorkItemTransitionRepository.completionsPerDay(db, ctx, scope, { from: start, to: end, asOf, tz }),
                                durations: await WorkItemTransitionRepository.completionDurations(db, ctx, scope, { from: start, to: end, asOf }, 1000),
                                counts: await WorkItemTransitionRepository.windowCounts(db, ctx, scope, { from: start, to: end, asOf }),
                                flowIds: await WorkItemTransitionRepository.flowItemIds(db, ctx, scope, asOf, 1000),
                            }));
                            const label = `${sc.name} in ${tz}`;
                            expect({ label, perDay: new Map(got.perDay.map((r) => [r.day, r.count])) }).toEqual({ label, perDay: expectedPerDay });
                            expect({ label, durations: got.durations.map((d) => ({ workItemId: d.workItemId, startedAt: d.startedAt?.getTime() ?? null, createdAt: d.createdAt?.getTime() ?? null, completedAt: d.completedAt.getTime() })).sort((a, b) => a.workItemId.localeCompare(b.workItemId)) }).toEqual({
                                label,
                                durations: expectedDurations.sort((a, b) => a.workItemId.localeCompare(b.workItemId)),
                            });
                            expect({ label, counts: got.counts }).toEqual({ label, counts: { done: [...expectedPerDay.values()].reduce((a, b) => a + b, 0), created: expectedCreated } });

                            // Cumulative flow (Done since the window's start) and the weighted burn-up.
                            for (const measure of ['items', 'points'] as const) {
                                const deltas = await runInPmReadContext(ctx, (db) =>
                                    WorkItemTransitionRepository.flowDeltas(db, ctx, scope, got.flowIds, { fromDay, end, asOf, tz, doneSince: start, measure }),
                                );
                                const sql = flowFromDeltas(fromDay, toDay, deltas);
                                const pure = flowSweep({ fromDay, toDay, now: asOf, timeZone: tz, facts: mine.filter((f) => f.at < end), inScope, doneSince: start, measure });
                                expect({ label, measure, sql }).toEqual({ label, measure, sql: pure });
                            }
                        }
                    },
                ),
                { numRuns: 60 },
            );
        }, 300_000);
    });
});
