/**
 * A work item's dates kept as they change (Islestone module 7.0), on a real
 * database, through the trigger `pm.work_item_transition_record`:
 *
 *   - what a row says: the dates after the change and before it, whether the
 *     dates alone changed (tried with every other column the trigger watches,
 *     read from the catalogue), and that a row from before the dates were kept
 *     is told from an item without a date;
 *   - one row an item and act: an edit, a bulk edit and a reschedule of a
 *     hundred items, a create, an import's arrival;
 *   - `app_user` reads the new columns and writes none of them;
 *   - NO FIGURE MOVES: two projects live the same history, one of them with its
 *     dates moved again and again, and every analytics page, the forecast and
 *     the cycle's burn-up answer the same for both. With the mark taken off
 *     those rows, the figures it protects do move, so the history has teeth.
 *
 * The rows are written by the trigger; the test client only sets the clock
 * back (`app_user` holds SELECT alone).
 */
import type { PrismaClient, WorkflowStateCategory } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { markTransactionImport } from '@/app-layer/repositories/pm/ImportRepository';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import { getAnalyticsCounts, getDurations, getFlow, getThroughput } from '@/app-layer/usecases/pm/analytics';
import { getForecast } from '@/app-layer/usecases/pm/analytics-forecast';
import { getTimeWaiting } from '@/app-layer/usecases/pm/analytics-waiting';
import { getCycleBurnUp } from '@/app-layer/usecases/pm/cycle';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createWorkItem, createWorkItemInTx, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { bulkSetWorkItemDueDate } from '@/app-layer/usecases/pm/work-item-bulk';
import { rescheduleWorkItems } from '@/app-layer/usecases/pm/work-item-reschedule';
import { runInTenantContext } from '@/lib/db-context';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const DATES = { startDate: true, fromStartDate: true, dueDate: true, fromDueDate: true, datesRecorded: true, datesOnly: true } as const;
const COLUMNS = Object.keys(DATES);
const on = (day: string | null) => (day === null ? null : new Date(`${day}T00:00:00.000Z`));
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describeFn("a work item's dates in the transition record", () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-dates');
    let owner: RequestContext;
    let projectId = '';

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        projectId = (await createProject(owner, { teamId: w.teamId, name: 'Dates', keyPrefix: 'DAT' })).id;
    });
    afterAll(() => w.close());

    const make = async (title: string, extra: Record<string, unknown> = {}) => (await createWorkItem(owner, { projectId, typeId: w.typeId, title, ...extra })).id;
    const rowsOf = (workItemId: string) =>
        prisma.workItemTransition.findMany({ where: { tenantId: w.tenantId, workItemId }, orderBy: { id: 'asc' }, select: { ...DATES, stateCategory: true, fromStateCategory: true, importId: true } });
    /** The dates of one row, as `start` and `due`, each "from > to". */
    const said = (r: Awaited<ReturnType<typeof rowsOf>>[number]) => {
        const d = (x: Date | null) => x?.toISOString().slice(0, 10) ?? '-';
        return { start: `${d(r.fromStartDate)} > ${d(r.startDate)}`, due: `${d(r.fromDueDate)} > ${d(r.dueDate)}`, only: r.datesOnly };
    };
    const countIn = (ids: readonly string[]) => prisma.workItemTransition.count({ where: { tenantId: w.tenantId, workItemId: { in: [...ids] } } });

    describe('what a row says', () => {
        it('a change of a date writes one row with the date before and after; the same date again, or a title, writes none', async () => {
            const id = await make('Edited', { dueDate: '2031-03-10' });
            await updateWorkItem(owner, id, { dueDate: '2031-03-17' }, 1);
            await updateWorkItem(owner, id, { dueDate: '2031-03-17' }, 2);
            await updateWorkItem(owner, id, { title: 'Renamed' }, 3);
            await updateWorkItem(owner, id, { startDate: '2031-03-03' }, 4);
            await updateWorkItem(owner, id, { title: 'Again', startDate: '2031-03-04', dueDate: '2031-03-12' }, 5);
            await updateWorkItem(owner, id, { dueDate: null }, 6);
            await setWorkItemState(owner, id, { stateId: w.states.DONE });
            const rows = await rowsOf(id);
            expect(rows.map(said)).toEqual([
                { start: '- > -', due: '- > 2031-03-10', only: false },
                { start: '- > -', due: '2031-03-10 > 2031-03-17', only: true },
                { start: '- > 2031-03-03', due: '2031-03-17 > 2031-03-17', only: true },
                { start: '2031-03-03 > 2031-03-04', due: '2031-03-17 > 2031-03-12', only: true },
                { start: '2031-03-04 > 2031-03-04', due: '2031-03-12 > -', only: true },
                // A completion says the dates that stood when the item was done.
                { start: '2031-03-04 > 2031-03-04', due: '- > -', only: false },
            ]);
            expect(rows.every((r) => r.datesRecorded)).toBe(true);
            // A date row is no creation and no completion: it came from the state it is in.
            expect(rows.filter((r) => r.datesOnly).map((r) => r.fromStateCategory)).toEqual(range(4).map(() => 'UNSTARTED'));
        });

        it('a date changed together with anything else the record holds is one row, and not a date row', async () => {
            const cycle = await prisma.cycle.create({ data: { tenantId: w.tenantId, teamId: w.teamId, number: 90, startsOn: new Date('2032-01-05'), endsOn: new Date('2032-01-18') } });
            const milestone = await prisma.milestone.create({ data: { tenantId: w.tenantId, projectId, name: 'Beta', sortKey: 'a0' } });
            const sibling = await createProject(owner, { teamId: w.teamId, name: 'Sibling', keyPrefix: 'SIB' });
            const firm = await prisma.firm.create({ data: { tenantId: w.tenantId, firmName: 'Acme', nameHash: 'acme', createdByUserId: w.users.owner! } });
            const id = await make('Beside');
            /** One change of each watched column; `milestoneId` goes before the move, which clears it. */
            const beside: Record<string, Record<string, unknown>> = {
                stateId: { stateId: w.states.STARTED, stateCategory: 'STARTED' },
                cycleId: { cycleId: cycle.id },
                milestoneId: { milestoneId: milestone.id },
                waitingOnFirmId: { waitingOnFirmId: firm.id },
                waitingOnUserId: { waitingOnUserId: w.users.member },
                estimatePoints: { estimatePoints: 3 },
                estimateMinutes: { estimateMinutes: 90 },
                deletedAt: { deletedAt: new Date() },
                projectId: { projectId: sibling.id, milestoneId: null },
            };
            // A column that joins the trigger must join this list, and the trigger's own `dates_only`.
            const watched = await prisma.$queryRaw<Array<{ name: string }>>`
                SELECT a.attname::text AS name FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY(t.tgattr)
                 WHERE t.tgname = 'work_item_transition_update' AND t.tgrelid = '"pm"."WorkItem"'::regclass`;
            expect(watched.map((c) => c.name).sort()).toEqual([...Object.keys(beside), 'dueDate', 'startDate'].sort());
            let day = 1;
            for (const data of Object.values(beside)) {
                // guardrail-allow: n+1 — one change after another, in a test.
                await prisma.workItem.update({ where: { id }, data: { ...data, dueDate: new Date(Date.UTC(2031, 4, day++)) } as never });
            }
            const rows = await rowsOf(id);
            expect(rows.slice(1).map((r) => r.datesOnly)).toEqual(Object.keys(beside).map(() => false));
            expect(rows.slice(1).every((r) => r.dueDate!.getTime() - (r.fromDueDate ?? new Date(Date.UTC(2031, 3, 30))).getTime() === 86_400_000)).toBe(true);
        });

        it('a row from before says that no dates were recorded, and the first change after it still says what it moved from', async () => {
            const id = await make('Old', { dueDate: '2031-03-10' });
            // The record as it stood before the columns: a row that names none of them.
            await prisma.workItemTransition.deleteMany({ where: { tenantId: w.tenantId, workItemId: id } });
            await prisma.$executeRaw`
                INSERT INTO "pm"."WorkItemTransition" ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "deleted")
                VALUES (${w.tenantId}, ${id}, ${projectId}, ${w.teamId}, ${w.states.UNSTARTED}, 'UNSTARTED', false)`;
            const bare = await make('Bare');
            await bulkSetWorkItemDueDate(owner, { workItemIds: [id], dueDate: '2031-03-24' });
            const [before, moved] = await rowsOf(id);
            const [none] = await rowsOf(bare);
            // Both say NULL; only one of them says that the item had no due date.
            expect([before!.dueDate, before!.datesRecorded]).toEqual([null, false]);
            expect([none!.dueDate, none!.datesRecorded]).toEqual([null, true]);
            expect(said(moved!)).toEqual({ start: '- > -', due: '2031-03-10 > 2031-03-24', only: true });
        });

        it('app_user reads the columns and writes none of them', async () => {
            const held = await prisma.$queryRaw<Array<{ column_name: string; privilege_type: string }>>`
                SELECT column_name::text, privilege_type::text FROM information_schema.column_privileges
                 WHERE table_schema = 'pm' AND table_name = 'WorkItemTransition' AND grantee = 'app_user' AND column_name = ANY(${COLUMNS})`;
            expect(held.map((h) => `${h.column_name} ${h.privilege_type}`).sort()).toEqual(COLUMNS.map((c) => `${c} SELECT`).sort());
            const forged = runInTenantContext(owner, (db) => db.$executeRaw`UPDATE "pm"."WorkItemTransition" SET "dueDate" = NULL WHERE "tenantId" = ${w.tenantId}`);
            await expect(forged).rejects.toThrow(/permission denied/);
        });

        it('the rows in which a due date moved have an index of their own, and the Status page reads them through it (f6)', async () => {
            const [index] = await prisma.$queryRaw<Array<{ def: string }>>`SELECT indexdef::text AS def FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'WorkItemTransition_due_date_moves'`;
            expect(index?.def).toMatch(/\("tenantId", "projectId", at\) WHERE \(\("fromStateCategory" IS NOT NULL\) AND \("dueDate" IS DISTINCT FROM "fromDueDate"\)\)$/);

            const id = await make('moved, for the index', { dueDate: '2031-04-01' });
            await updateWorkItem(owner, id, { dueDate: '2031-04-03' }, 1);
            const { scans, moves } = await runInPmReadContext(owner, async (db) => {
                // The table is a few pages long here, which a scan of it would answer as well,
                // or a bitmap of the project's other index: which costs least depends on what
                // other suites left there. Between plain reads of an index this one wins,
                // because its rows moved already and need no look at both dates.
                await db.$executeRaw`SET LOCAL enable_seqscan = off`;
                await db.$executeRaw`SET LOCAL enable_bitmapscan = off`;
                const used = async () => Number((await db.$queryRaw<Array<{ n: bigint }>>`SELECT pg_stat_get_xact_numscans('pm."WorkItemTransition_due_date_moves"'::regclass) AS n`)[0]!.n);
                const before = await used();
                const to = new Date(Date.now() + 86_400_000);
                const found = await WorkItemTransitionRepository.dueDateMoves(db, owner, projectId, { from: new Date(Date.now() - 86_400_000), to, asOf: to }, 1000);
                return { scans: (await used()) - before, moves: found };
            });
            // The predicate in the read is the index's, word for word: another spelling is not matched, and the read then takes every row of the project.
            expect(scans).toBeGreaterThan(0);
            expect(moves.filter((m) => m.workItemId === id)).toEqual([expect.objectContaining({ from: on('2031-04-01'), after: on('2031-04-03') })]);
        });
    });

    describe('one row an item and act', () => {
        it('a bulk edit of a hundred items writes a row for each that moved, and none for one that stood there', async () => {
            const ids: string[] = [];
            for (const i of range(100)) ids.push(await make(`Bulk ${i}`, i < 10 ? { dueDate: '2031-04-01' } : {}));
            const before = await countIn(ids);
            await bulkSetWorkItemDueDate(owner, { workItemIds: ids, dueDate: '2031-04-01' });
            expect(await countIn(ids)).toBe(before + 90);
        });

        it('a reschedule of a hundred items writes a row for each, with both dates', async () => {
            const ids: string[] = [];
            for (const i of range(100)) ids.push(await make(`Moved ${i}`, { startDate: '2031-04-07', dueDate: '2031-04-08' }));
            const [dragged, ...pushed] = ids;
            await prisma.workItemRelation.createMany({ data: pushed.map((toId) => ({ tenantId: w.tenantId, type: 'BLOCKS' as const, fromId: dragged!, toId, createdByUserId: w.users.owner! })) });
            const to = (id: string) => ({ id, version: 1, startDate: '2031-04-14', dueDate: '2031-04-15' });
            const before = await countIn(ids);
            await rescheduleWorkItems(owner, { dragged: to(dragged!), pushed: pushed.map(to) });
            expect(await countIn(ids)).toBe(before + 100);
            const moved = await prisma.workItemTransition.count({
                where: { tenantId: w.tenantId, workItemId: { in: ids }, datesOnly: true, fromStartDate: on('2031-04-07'), startDate: on('2031-04-14'), fromDueDate: on('2031-04-08'), dueDate: on('2031-04-15') },
            });
            expect(moved).toBe(100);
        });

        it("a create and an import's arrival write one row, which holds the dates the item came with", async () => {
            const made = await make('Made', { startDate: '2031-04-01', dueDate: '2031-04-02' });
            const arrived = await runInPmContext(owner, async (db) => {
                await markTransactionImport(db, 'imp-dates');
                const input = { projectId, typeId: w.typeId, title: 'Arrived', startDate: '2031-04-01', dueDate: '2031-04-02' };
                return (await createWorkItemInTx(db, owner, input, { projected: 'all', import: { importId: 'imp-dates' } })).id;
            });
            const [a, ...restA] = await rowsOf(made);
            const [b, ...restB] = await rowsOf(arrived);
            expect([restA, restB]).toEqual([[], []]);
            expect([said(a!), said(b!)]).toEqual(range(2).map(() => ({ start: '- > 2031-04-01', due: '- > 2031-04-02', only: false })));
            expect([a!.importId, b!.importId]).toEqual([null, 'imp-dates']);
        });
    });

    describe('no figure moves because a date did', () => {
        /** The moment of reading: Friday 21 March 2031, noon UTC; day 0 is that day. */
        const NOW = new Date('2031-03-21T12:00:00.000Z');
        const at = (day: number, hour = 9) => new Date(NOW.getTime() + day * 86_400_000 + (hour - 12) * 3_600_000);
        const WINDOW = { from: '2031-02-10', to: '2031-03-21' };

        interface Side {
            projectId: string;
            teamId: string;
            cycleId: string;
            states: Record<string, string>;
            ids: Map<string, string>;
            moves: boolean;
        }
        type Step = readonly [Date, (s: Side) => Promise<unknown>];
        const still = {} as Side;
        const moving = {} as Side;

        const state = (title: string, category: WorkflowStateCategory, data: () => Record<string, unknown> = () => ({})) => (s: Side) =>
            prisma.workItem.update({ where: { id: s.ids.get(title)! }, data: { stateId: s.states[category]!, stateCategory: category, ...data() } as never });
        const set = (title: string, data: (s: Side) => Record<string, unknown>) => (s: Side) => prisma.workItem.update({ where: { id: s.ids.get(title)! }, data: data(s) as never });
        let due = Date.UTC(2031, 3, 1);
        let dateRows = 0;
        /** The one thing the two sides do not share: here the dates move, there nothing happens. */
        const date = (title: string) => async (s: Side) => {
            if (!s.moves) return;
            due += 86_400_000;
            dateRows += 1;
            await prisma.workItem.update({ where: { id: s.ids.get(title)! }, data: { startDate: new Date(due - 5 * 86_400_000), dueDate: new Date(due) } });
        };
        const create = (title: string, category: WorkflowStateCategory, how: { old?: boolean; arrives?: boolean; points?: number; cycle?: boolean } = {}) => async (s: Side) => {
            const input = {
                projectId: s.projectId,
                typeId: w.typeId,
                title,
                stateId: s.states[category]!,
                ...(how.points !== undefined ? { estimatePoints: how.points } : {}),
                ...(how.cycle ? { cycleId: s.cycleId } : {}),
            };
            const id = await runInPmContext(owner, async (db) => {
                if (how.arrives) await markTransactionImport(db, 'imp');
                return (await createWorkItemInTx(db, owner, input, how.arrives ? { projected: 'all', import: { importId: 'imp' } } : {})).id;
            });
            s.ids.set(title, id);
            // An item from before the record has no row until it next changes.
            if (how.old) await prisma.workItemTransition.deleteMany({ where: { tenantId: w.tenantId, workItemId: id } });
        };

        /** The history both sides live, in time order. */
        const HISTORY: readonly Step[] = [
            // From before the record: a date is the first the record hears of them. One waits on somebody, one is done later, one is never touched again.
            [at(-62, 8), create('old-waiting', 'STARTED', { old: true, points: 2 })],
            [at(-62, 9), set('old-waiting', () => ({ waitingOnUserId: w.users.member }))],
            [at(-62, 10), (s) => prisma.workItemTransition.deleteMany({ where: { tenantId: w.tenantId, workItemId: s.ids.get('old-waiting')! } })],
            [at(-62, 11), create('old-done', 'STARTED', { old: true })],
            [at(-62, 12), create('old-open', 'UNSTARTED', { old: true })],
            [at(-60), date('old-waiting')],
            [at(-60, 10), date('old-done')],
            [at(-59), date('old-open')],
            // Thirty items done over seven weeks, so that there is a forecast.
            ...range(30).flatMap((i): Step[] => [
                [at(-48 + i, 6), create(`f${i}`, 'UNSTARTED', { points: 1 + (i % 3) })],
                [at(-47 + i, 7), state(`f${i}`, 'STARTED')],
                [at(-47 + i, 8), date(`f${i}`)],
                [at(-45 + i, 13), state(`f${i}`, 'DONE')],
            ]),
            // Brought by an import, already started: no entry into Started here, so no cycle time and no age.
            [at(-30), create('arrived-open', 'STARTED', { arrives: true, points: 5 })],
            [at(-30, 10), create('arrived-done', 'STARTED', { arrives: true })],
            [at(-25), date('arrived-open')],
            [at(-25, 10), date('arrived-done')],
            [at(-12), state('arrived-done', 'DONE')],
            // In a cycle, estimated anew, waiting on somebody, moved out of the cycle and back.
            [at(-20), create('cycled', 'BACKLOG', { points: 3 })],
            [at(-19), date('cycled')],
            [at(-16), set('cycled', (s) => ({ cycleId: s.cycleId }))],
            [at(-15), state('cycled', 'STARTED', () => ({ waitingOnUserId: w.users.member }))],
            [at(-14), date('cycled')],
            [at(-13), set('cycled', () => ({ estimatePoints: 8 }))],
            [at(-11), set('cycled', () => ({ waitingOnUserId: null }))],
            [at(-10), set('cycled', () => ({ cycleId: null }))],
            [at(-9), date('cycled')],
            [at(-8), set('cycled', (s) => ({ cycleId: s.cycleId }))],
            // Done, its date moved while done, opened again, done again.
            [at(-18), create('reopened', 'UNSTARTED', { points: 1, cycle: true })],
            [at(-17), state('reopened', 'STARTED')],
            [at(-14, 10), state('reopened', 'DONE')],
            [at(-13, 10), date('reopened')],
            [at(-12, 10), state('reopened', 'STARTED')],
            [at(-10, 10), state('reopened', 'DONE')],
            [at(-9, 10), date('reopened')],
            // Deleted with its date moved before and after, and brought back; cancelled.
            [at(-18, 11), create('deleted', 'STARTED', { cycle: true })],
            [at(-16, 11), date('deleted')],
            [at(-15, 11), set('deleted', () => ({ deletedAt: new Date() }))],
            [at(-14, 11), date('deleted')],
            [at(-7, 11), set('deleted', () => ({ deletedAt: null }))],
            [at(-6, 11), date('deleted')],
            [at(-18, 12), create('cancelled', 'STARTED', { cycle: true })],
            [at(-13, 12), state('cancelled', 'CANCELLED')],
            [at(-12, 12), date('cancelled')],
            // The one from before the record that is done in the end.
            [at(-5), state('old-done', 'DONE')],
            [at(-4), date('old-done')],
        ];

        /** One side lives the history: the trigger writes the rows, and only their clock is set back. */
        async function live(s: Side) {
            const steps = [...HISTORY].sort((a, b) => a[0].getTime() - b[0].getTime());
            for (const [when, act] of steps) {
                // guardrail-allow: n+1 — a history, one act after another, in a test.
                const [{ last }] = await prisma.$queryRaw<[{ last: bigint | null }]>`SELECT max("id") AS last FROM "pm"."WorkItemTransition"`;
                await act(s);
                await prisma.$executeRaw`UPDATE "pm"."WorkItemTransition" SET "at" = ${when.toISOString()}::timestamptz AT TIME ZONE 'UTC' WHERE "tenantId" = ${w.tenantId} AND "id" > ${last ?? BigInt(0)}`;
            }
        }

        /** Every figure a page shows from the record, for one side; its own names and ids made the same for both. */
        async function figures(s: Side): Promise<Record<string, unknown>> {
            const q = { projectId: s.projectId, ...WINDOW };
            const read = {
                counts: await getAnalyticsCounts(owner, q, NOW),
                throughput: await getThroughput(owner, { ...q, bin: 'day' }, NOW),
                durations: await getDurations(owner, q, NOW),
                flow: await getFlow(owner, { ...q, burnUp: true }, NOW),
                flowInPoints: await getFlow(owner, { ...q, burnUp: true, measure: 'points' }, NOW),
                waiting: await getTimeWaiting(owner, q, NOW),
                forecast: await getForecast(owner, { projectId: s.projectId, record: true }, NOW),
                cycleBurnUp: await getCycleBurnUp(owner, s.cycleId, NOW, 'items'),
                cycleBurnUpInPoints: await getCycleBurnUp(owner, s.cycleId, NOW, 'points'),
            };
            let text = JSON.stringify(read);
            for (const [title, id] of s.ids) text = text.replaceAll(id, title);
            for (const id of [s.projectId, s.teamId, s.cycleId]) text = text.replaceAll(id, 'own');
            const project = await prisma.project.findUniqueOrThrow({ where: { id: s.projectId }, select: { name: true, keyPrefix: true, team: { select: { name: true } } } });
            for (const name of [project.keyPrefix, project.name, project.team!.name]) text = text.replaceAll(name, 'Own');
            return JSON.parse(text) as Record<string, unknown>;
        }
        /** A forecast is drawn from a seed that names its project, so two projects compare by what the draw is made of. */
        const drawnFrom = (f: Record<string, unknown>): Record<string, unknown> => {
            const { remaining, history, refused, cautions } = f.forecast as Record<string, unknown>;
            return { ...f, forecast: { remaining, history, refused, cautions } };
        };

        let without: Record<string, unknown>;
        let withDates: Record<string, unknown>;

        beforeAll(async () => {
            await prisma.team.updateMany({ where: { tenantId: w.tenantId }, data: { estimateUnit: 'POINTS' } });
            const side = async (into: Side, projectOf: string, teamId: string, moves: boolean) => {
                const states = await prisma.workflowState.findMany({ where: { tenantId: w.tenantId, teamId, archivedAt: null }, orderBy: { sortKey: 'asc' } });
                const cycle = await prisma.cycle.create({ data: { tenantId: w.tenantId, teamId, number: 1, startsOn: new Date('2031-03-03'), endsOn: new Date('2031-03-23') } });
                Object.assign(into, { projectId: projectOf, teamId, cycleId: cycle.id, ids: new Map(), moves, states: Object.fromEntries([...states].reverse().map((x) => [x.category, x.id])) });
                await live(into);
            };
            await side(still, w.projectId, w.teamId, false);
            await side(moving, w.otherProjectId, w.otherTeamId, true);
            without = await figures(still);
            withDates = await figures(moving);
        });

        it('the two histories are the same but for the dates', async () => {
            const count = (s: Side, datesOnly: boolean) => prisma.workItemTransition.count({ where: { projectId: s.projectId, datesOnly } });
            expect(await count(still, true)).toBe(0);
            expect(dateRows).toBe(45);
            expect(await count(moving, true)).toBe(dateRows);
            expect(await count(moving, false)).toBe(await count(still, false));
        });

        it('there is something to see in every figure', () => {
            expect(withDates).toMatchObject({
                counts: { doneInWindow: 27 },
                durations: { ageTotal: 2, doneWithoutStarting: 2 },
                waiting: { totals: { waitingNow: 0, items: 1 } },
                forecast: { refused: null, history: { from: '2031-02-01' } },
            });
            expect((withDates.cycleBurnUp as { points: Array<{ scope: number }> }).points.map((p) => p.scope)).toContain(3);
        });

        it.each(['counts', 'throughput', 'durations', 'flow', 'flowInPoints', 'waiting', 'forecast', 'cycleBurnUp', 'cycleBurnUpInPoints'])('%s: the same with and without the changes of dates', (name) => {
            expect(drawnFrom(withDates)[name]).toEqual(drawnFrom(without)[name]);
        });

        it("the cycle's burn-up reads none of those rows, so it reaches the most rows it reads no sooner", async () => {
            const scope = { tenantId: w.tenantId, workItemId: { in: [...moving.ids.values()] } };
            const read = await runInPmReadContext(owner, (db) => WorkItemTransitionRepository.transitionsOf(db, owner, [...moving.ids.values()], NOW));
            expect(read).toHaveLength(await prisma.workItemTransition.count({ where: { ...scope, datesOnly: false } }));
            expect(await prisma.workItemTransition.count({ where: scope })).toBe(read.length + dateRows);
        });

        it('counted as other rows are, they would have moved five of them', async () => {
            const marked = { projectId: moving.projectId, datesOnly: true };
            const ids = (await prisma.workItemTransition.findMany({ where: marked, select: { id: true } })).map((r) => r.id);
            await prisma.workItemTransition.updateMany({ where: marked, data: { datesOnly: false } });
            const counted = await figures(moving);
            await prisma.workItemTransition.updateMany({ where: { id: { in: ids } }, data: { datesOnly: true } });
            expect(Object.keys(counted).filter((k) => JSON.stringify(counted[k]) !== JSON.stringify(withDates[k])).sort()).toEqual(['durations', 'flow', 'flowInPoints', 'forecast', 'waiting']);
        });

        it('and with the rows gone every answer is the same to the letter, the forecast included', async () => {
            await prisma.workItemTransition.deleteMany({ where: { projectId: moving.projectId, datesOnly: true } });
            expect(await figures(moving)).toEqual(withDates);
        });
    });
});
