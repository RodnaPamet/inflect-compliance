/**
 * "Why is this late?" and "What if" (roadmap 7.5a), on a real database, as
 * `app_user`, on a fixed Friday:
 *
 *   - an item's chain and a milestone's are what the engine says over the same
 *     project's timeline, day for day;
 *   - a blocker the reader may not see (a key limited to one project) is
 *     counted, never named, and moves no date; one in another project the
 *     reader does see is named, and said to be from there;
 *   - a guest is refused, another workspace finds nothing, a milestone asked
 *     for in another project is not there, and the routes answer the same;
 *   - today is the workspace calendar's;
 *   - a loop through a parent, which the relations' own check lets pass, and a
 *     project too large for a timeline are states of the answer;
 *   - "what if" says what the timeline would after the same change, and stores
 *     nothing: no row, no version, no audit entry;
 *   - the assistant's tool says what the panel says.
 */
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
/** The moment of reading: Friday 21 March 2031, noon UTC. */
let mockNow = new Date('2031-03-21T12:00:00.000Z');
jest.mock('@/lib/pm/clock', () => ({ ...jest.requireActual('@/lib/pm/clock'), todayClock: () => mockNow }));

import { scanEgress, scanInjection } from '@/app-layer/ai/guard';
import { DEFAULT_LOOP_BOUNDS } from '@/app-layer/ai/assistant/tool-loop';
import { assistantTools } from '@/app-layer/ai/assistant/tools';
import { toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { answerWhyLate, whyInWords } from '@/app-layer/usecases/pm/assistant-why-late';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getWhyItemLate, getWhyMilestoneLate } from '@/app-layer/usecases/pm/why-late';
import { createWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { setWorkspaceWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { computeTimelineSchedule, TIMELINE_ITEM_LIMIT, type TimelineData } from '@/lib/pm/work-items/timeline';
import { explainItem, WHY_FIRST_STEPS, WHY_LAST_STEPS, type WhyLate } from '@/lib/pm/work-items/why-late';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const chain = (why: WhyLate) => why.chain.map((l) => `${l.item.title}:${l.reason}:${l.startDate.slice(5)}:${l.finishDate.slice(5)}`);

/** Every text of a catalogue's part, by its path. */
const flat = (tree: Record<string, unknown>, at = ''): Record<string, string> =>
    Object.assign({}, ...Object.entries(tree).map(([k, v]) => (typeof v === 'string' ? { [`${at}${k}`]: v } : flat(v as Record<string, unknown>, `${at}${k}.`))));

describeFn('why something is late', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-why');
    const w2 = new PmAnalyticsWorld(prismaTestClient(), 'pm-whb');
    let owner: RequestContext;
    let beta = '';
    const ids: Record<string, string> = {};

    /** An item with its two dates. */
    const item = async (title: string, startDate: string | null, dueDate: string | null, extra: { projectId?: string; parentId?: string } = {}): Promise<string> => {
        const made = await createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, title, startDate: startDate && `2031-${startDate}`, dueDate: dueDate && `2031-${dueDate}`, ...extra });
        return (ids[title] = made.id);
    };
    const blocks = (from: string, to: string) => addWorkItemRelation(owner, ids[from]!, { type: 'BLOCKS', toId: ids[to]! });
    const keyOf = (projectId: string) => ({ ...w.as('owner'), apiKeyId: 'key-1', apiKeyModuleLimits: { PM: { projectIds: [projectId] } } }) as RequestContext;
    /** The engine's own day for an item, over the timeline the page would read. */
    const engineFinish = async (id: string, ctx = owner): Promise<number> => {
        const { projectId } = await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { projectId: true } });
        const schedule = computeTimelineSchedule(await getWorkItemTimeline(ctx, { projectId, includeArchived: true }));
        if (!schedule.ok) throw new Error(schedule.error);
        return schedule.items.find((i) => i.id === id)!.earliestFinish;
    };

    beforeAll(async () => {
        await w.open();
        await w2.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${w2.tenantId}`;
        owner = w.as('owner');
        // 24 to 28 March; then two days, over a weekend; then two more, one past the milestone.
        await item('foundation', '03-24', '03-28');
        await item('walls', '03-26', '03-27');
        await item('roof', '03-31', '04-01');
        await item('paint', '04-01', '04-04');
        await item('garden', null, null);
        await blocks('foundation', 'walls');
        await blocks('walls', 'roof');
        beta = (await createMilestone(owner, w.projectId, { name: 'Beta', dueDate: '2031-04-02' })).id;
        for (const title of ['roof', 'paint', 'garden']) await setWorkItemMilestone(owner, ids[title]!, { milestoneId: beta });
    });
    afterAll(async () => {
        await w2.close();
        await w.close();
    });

    describe('the chain', () => {
        it("walks from a late item to the date a person set, and ends on the engine's day", async () => {
            const why = await getWhyItemLate(owner, ids.roof!);
            expect(why).toMatchObject({
                state: 'WILL_BE_LATE',
                asOf: '2031-03-21',
                finishDate: '2031-04-03',
                missed: [
                    { deadline: 'DUE_DATE', date: '2031-04-01', days: 2, passed: false },
                    { deadline: 'MILESTONE', name: 'Beta', date: '2031-04-02', days: 1, passed: false },
                ],
                hiddenBlockers: 0,
                leftOut: 0,
            });
            expect(chain(why)).toEqual(['foundation:START_DATE:03-24:03-28', 'walls:BLOCKED:03-31:04-01', 'roof:BLOCKED:04-02:04-03']);
            expect(why.chain[1]).toMatchObject({ waitsFor: { item: { workItemId: ids.foundation }, finishDate: '2031-03-28' }, gap: { from: '2031-03-29', to: '2031-03-30', weekend: 2, holidays: 0 } });
            expect(why.chain[0]!.freeFrom).toBe('2031-03-21');
            expect(toEpochDay(why.finishDate!)).toBe(await engineFinish(ids.roof!));
        });

        it('an item on time that makes a later one miss its milestone says which', async () => {
            const why = await getWhyItemLate(owner, ids.foundation!);
            expect(why).toMatchObject({ state: 'HOLDS_UP', missed: [], affected: { item: { title: 'roof' }, subItem: false, finishDate: '2031-04-03', missed: [{ deadline: 'MILESTONE', name: 'Beta', days: 1 }] } });
            expect(chain(why)).toEqual(['foundation:START_DATE:03-24:03-28']);
        });

        it("a milestone's is its last item's, with the other late items and those without dates", async () => {
            const why = await getWhyMilestoneLate(owner, beta, { projectId: w.projectId });
            expect(why).toMatchObject({ state: 'WILL_BE_LATE', finishDate: '2031-04-04', undatedItems: 1, missed: [{ deadline: 'MILESTONE', name: 'Beta', days: 2 }] });
            expect(why.lateItems).toMatchObject({ total: 2, more: 0, items: [{ item: { title: 'paint' }, finishDate: '2031-04-04', days: 2 }, { item: { title: 'roof' }, finishDate: '2031-04-03', days: 1 }] });
            expect(chain(why)).toEqual(['paint:START_DATE:04-01:04-04']);
        });

        it('says so when an item is on time, has no dates, or is closed', async () => {
            await item('shed', '03-24', '03-25');
            expect(await getWhyItemLate(owner, ids.shed!)).toMatchObject({ state: 'ON_TIME', chain: [], finishDate: '2031-03-25' });
            expect(await getWhyItemLate(owner, ids.garden!)).toMatchObject({ state: 'NO_DATES', chain: [], finishDate: null });
            await item('house', '03-10', '03-19');
            await item('cellar', null, null, { parentId: ids.house! });
            // Its sub-item's dates would place it, and there are none; the day it was due is known all the same.
            expect(await getWhyItemLate(owner, ids.house!)).toMatchObject({ state: 'NO_DATES', chain: [], undatedItems: 1, missed: [{ deadline: 'DUE_DATE', date: '2031-03-19', days: 2, passed: true }] });
            await item('over', '03-10', '03-11');
            expect(await getWhyItemLate(owner, ids.over!)).toMatchObject({ state: 'LATE', chain: [{ reason: 'NOT_STARTED', startDate: '2031-03-21' }] });
            await setWorkItemState(owner, ids.over!, { stateId: w.states.DONE });
            expect(await getWhyItemLate(owner, ids.over!)).toMatchObject({ state: 'CLOSED', chain: [], asOf: '2031-03-21' });
        });

        it("today is today in the workspace calendar's time zone", async () => {
            // 21 March, 22:00 in UTC is Saturday the 22nd in Auckland.
            mockNow = new Date('2031-03-21T22:00:00.000Z');
            await item('zone', '03-10', '03-10');
            expect(await getWhyItemLate(owner, ids.zone!)).toMatchObject({ asOf: '2031-03-21', chain: [{ startDate: '2031-03-21', gap: null }] });
            await setWorkspaceWorkingCalendar(owner, { timeZone: 'Pacific/Auckland', workingWeekdays: [1, 2, 3, 4, 5] });
            try {
                expect(await getWhyItemLate(owner, ids.zone!)).toMatchObject({ asOf: '2031-03-22', chain: [{ startDate: '2031-03-24', gap: { from: '2031-03-22', to: '2031-03-23', weekend: 2 } }] });
            } finally {
                await setWorkspaceWorkingCalendar(owner, { timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5] });
                mockNow = new Date('2031-03-21T12:00:00.000Z');
            }
        });
    });

    describe('what the reader may not see', () => {
        beforeAll(async () => {
            await item('permit secret', '04-07', '04-11', { projectId: w.otherProjectId });
            await item('fence', '03-24', '03-25');
            await item('gate', '03-26', '03-26');
            await blocks('permit secret', 'fence');
            await blocks('fence', 'gate');
        });

        it('a blocker in another project is named to who sees it, and said to be from there', async () => {
            const why = await getWhyItemLate(owner, ids.gate!);
            expect(chain(why)).toEqual(['permit secret:START_DATE:04-07:04-11', 'fence:BLOCKED:04-14:04-15', 'gate:BLOCKED:04-16:04-16']);
            expect(why.chain.map((l) => [l.item.otherProject, l.hiddenBlockers])).toEqual([[true, 0], [false, 0], [false, 0]]);
        });

        it('a key limited to one project learns that there is one, on the item it holds, and no more', async () => {
            const why = await getWhyItemLate(keyOf(w.projectId), ids.gate!);
            // Nothing it sees makes the gate late: the day is the one its own timeline has.
            expect(why).toMatchObject({ state: 'ON_TIME', chain: [], finishDate: '2031-03-26', hiddenBlockers: 0 });
            expect(await getWhyItemLate(keyOf(w.projectId), ids.fence!)).toMatchObject({ state: 'ON_TIME', hiddenBlockers: 1 });
            // Made late by a date it sees, the chain says on which link the unseen one bears.
            const fence = await updateWorkItem(owner, ids.fence!, { startDate: '2031-03-26', dueDate: '2031-03-27' });
            const late = await getWhyItemLate(keyOf(w.projectId), ids.gate!);
            expect(chain(late)).toEqual(['fence:START_DATE:03-26:03-27', 'gate:BLOCKED:03-28:03-28']);
            expect(late.chain.map((l) => l.hiddenBlockers)).toEqual([1, 0]);
            expect(toEpochDay(late.finishDate!)).toBe(await engineFinish(ids.gate!, keyOf(w.projectId)));
            const text = JSON.stringify(late);
            for (const word of ['secret', 'MOB', 'Mobile', ids['permit secret']!]) expect([word, text.includes(word)]).toEqual([word, false]);
            expect(fence.id).toBe(ids.fence);
        });

        it('an item, a milestone and a change in a project out of reach are not there', async () => {
            const key = keyOf(w.otherProjectId);
            await expect(getWhyItemLate(key, ids.gate!)).rejects.toMatchObject({ status: 404 });
            await expect(getWhyMilestoneLate(key, beta)).rejects.toMatchObject({ status: 404 });
            // A closed one is answered without the timeline's read, so the first read alone has to refuse it.
            await item('closed gate', '03-10', '03-11');
            await setWorkItemState(owner, ids['closed gate']!, { stateId: w.states.DONE });
            expect(await getWhyItemLate(keyOf(w.projectId), ids['closed gate']!)).toMatchObject({ state: 'CLOSED' });
            await expect(getWhyItemLate(key, ids['closed gate']!)).rejects.toMatchObject({ status: 404 });
            await expect(getWhyItemLate(keyOf(w.projectId), ids.gate!, { workItemId: ids['permit secret']!, days: 1 })).rejects.toMatchObject({ status: 400, message: 'Choose the item itself or one that holds it up.' });
        });

        it('a guest is refused, and another workspace finds nothing', async () => {
            await expect(getWhyItemLate(w.as('guest'), ids.roof!)).rejects.toMatchObject({ status: 403 });
            await expect(getWhyMilestoneLate(w.as('guest'), beta)).rejects.toMatchObject({ status: 403 });
            await expect(getWhyItemLate(w2.as('owner'), ids.roof!)).rejects.toMatchObject({ status: 404 });
            await expect(getWhyMilestoneLate(w2.as('owner'), beta)).rejects.toMatchObject({ status: 404 });
            await expect(getWhyMilestoneLate(owner, beta, { projectId: w.otherProjectId })).rejects.toMatchObject({ status: 404 });
        });
    });

    describe('when the engine computes nothing', () => {
        it('a loop through a parent is named, and says what has passed already', async () => {
            const project = (await createProject(owner, { teamId: w.teamId, name: 'Loop', keyPrefix: 'LOO' })).id;
            await item('parent', null, null, { projectId: project });
            await item('child', '03-10', '03-14', { projectId: project, parentId: ids.parent! });
            await item('beside', '03-17', '03-18', { projectId: project });
            await blocks('child', 'beside');
            await blocks('beside', 'parent');
            const why = await getWhyItemLate(owner, ids.child!);
            expect(why).toMatchObject({ state: 'CYCLE', chain: [], finishDate: null, missed: [{ deadline: 'DUE_DATE', date: '2031-03-14', days: 5, passed: true }] });
            expect(why.loop!.items.map((i) => i.title).sort()).toEqual(['beside', 'child']);
        });

        it('a project past the timeline’s limit says how large it is, with no error', async () => {
            const project = (await createProject(owner, { teamId: w.teamId, name: 'Large', keyPrefix: 'LRG' })).id;
            const big = await item('one of many', '03-10', '03-14', { projectId: project });
            const { stateId, stateCategory, sortKey } = await prisma.workItem.findUniqueOrThrow({ where: { id: big } });
            await prisma.workItem.createMany({
                data: Array.from({ length: TIMELINE_ITEM_LIMIT }, (_, i) => ({
                    tenantId: w.tenantId,
                    projectId: project,
                    teamId: w.teamId,
                    typeId: w.typeId,
                    stateId,
                    stateCategory,
                    number: 100_000 + i,
                    title: `bulk ${i}`,
                    sortKey,
                    createdByUserId: w.users.owner!,
                })),
            });
            expect(await getWhyItemLate(owner, big)).toMatchObject({
                state: 'TOO_LARGE',
                asOf: '2031-03-21',
                chain: [],
                missed: [{ deadline: 'DUE_DATE', days: 5, passed: true }],
                size: { count: TIMELINE_ITEM_LIMIT + 1, limit: TIMELINE_ITEM_LIMIT, what: 'items' },
            });
            await prisma.workItem.deleteMany({ where: { projectId: project, title: { startsWith: 'bulk ' } } });
        });
    });

    describe('what if', () => {
        it('says what the timeline says once the change is really made', async () => {
            // Three days in place of five: the walls start two days sooner, on Thursday the 27th.
            const why = await getWhyItemLate(owner, ids.roof!, { workItemId: ids.foundation!, days: 3 });
            expect(why.whatIf).toMatchObject({ field: 'days', startDate: '2031-03-24', dueDate: '2031-03-26', workingDays: 3 });
            // The roof starts on its own start date then, the 31st.
            expect(why.whatIf!.effects.map((e) => [e.of, e.before.finishDate, e.after.finishDate, e.moved, e.after.missed.map((m) => m.deadline)])).toEqual([
                ['ITEM', '2031-04-03', '2031-04-01', -2, []],
                ['MILESTONE', '2031-04-04', '2031-04-04', 0, ['MILESTONE']],
                ['PROJECT', expect.any(String), expect.any(String), 0, []],
            ]);
            // The answer beside it is still the one for the dates as they are.
            expect(why.finishDate).toBe('2031-04-03');

            await updateWorkItem(owner, ids.foundation!, { startDate: why.whatIf!.startDate, dueDate: why.whatIf!.dueDate });
            expect(await engineFinish(ids.roof!)).toBe(toEpochDay('2031-04-01'));
            await updateWorkItem(owner, ids.foundation!, { startDate: '2031-03-24', dueDate: '2031-03-28' });
        });

        it("a milestone's what if moves the milestone; the item's own due date is held to what was asked", async () => {
            const why = await getWhyMilestoneLate(owner, beta, { whatIf: { workItemId: ids.paint!, startDate: '2031-03-24' } });
            expect(why.whatIf!.effects[0]).toMatchObject({ of: 'MILESTONE', before: { finishDate: '2031-04-04' }, after: { finishDate: '2031-04-03', missed: [{ days: 1 }] }, moved: -1 });
            const due = await getWhyItemLate(owner, ids.roof!, { workItemId: ids.roof!, dueDate: '2031-04-03' });
            // A later due date makes it longer from its start date: four days, from 2 April.
            expect(due.whatIf).toMatchObject({ dueDate: '2031-04-03', workingDays: 4 });
            expect(due.whatIf!.effects[0]!.after).toMatchObject({ finishDate: '2031-04-07', missed: [{ deadline: 'DUE_DATE', date: '2031-04-03', days: 2 }, { deadline: 'MILESTONE' }] });
        });

        it('stores nothing', async () => {
            const picture = async () => [
                await prisma.workItem.findMany({ where: { tenantId: w.tenantId }, orderBy: { id: 'asc' }, select: { id: true, version: true, startDate: true, dueDate: true, updatedAt: true } }),
                await prisma.auditLog.count({ where: { tenantId: w.tenantId } }),
                await prisma.workItemTransition.count({ where: { tenantId: w.tenantId } }),
            ];
            const before = await picture();
            for (const change of [{ days: 1 }, { startDate: '2031-05-01' }, { dueDate: '2031-05-01' }]) await getWhyItemLate(owner, ids.roof!, { workItemId: ids.walls!, ...change });
            await getWhyMilestoneLate(owner, beta, { whatIf: { workItemId: ids.paint!, days: 9 } });
            expect(await picture()).toEqual(before);
        });
    });

    describe("the assistant's tool", () => {
        /** One call as the assistant makes it for a person: the whole text a model would read. */
        const call = async (ctx: RequestContext, args: Record<string, unknown>): Promise<string> => {
            const { tools } = assistantTools(await resolveMcpInvocation(ctx, { askedInAssistant: true }));
            return tools.find((t) => t.name === 'pm_explain_dates')!.run(args, new AbortController().signal);
        };
        const keyOfItem = async (id: string) => (await getWhyItemLate(owner, id)).of as Extract<WhyLate['of'], { kind: 'ITEM' }>;

        it("returns the panel's chain as facts, by an item's key or its id", async () => {
            const panel = await getWhyItemLate(owner, ids.roof!);
            const { item: roof } = await keyOfItem(ids.roof!);
            const said = await answerWhyLate(owner, { about: 'work_item', id: roof.key });
            expect(await answerWhyLate(owner, { about: 'work_item', id: ids.roof! })).toEqual(said);
            expect(said).toMatchObject({ about: { workItem: { id: ids.roof, key: roof.key, title: 'roof' } }, today: panel.asOf, lateness: panel.state, endsOn: panel.finishDate, says: 'By the plan it ends on 2031-04-03:' });
            expect(said.misses).toEqual([
                { dueDate: '2031-04-01', workingDaysLate: 2, says: 'Past its due date, 2031-04-01, by 2 working days' },
                { dueDate: '2031-04-02', workingDaysLate: 1, says: 'Past the date of the milestone Beta, 2031-04-02, by 1 working day' },
            ]);
            expect(said.chain.map((l) => [l.id, l.key, l.startsOn, l.endsOn, l.workingDays, l.cause])).toEqual(panel.chain.map((l) => [l.item.workItemId, l.item.key, l.startDate, l.finishDate, l.workingDays, l.reason]));
            expect(said.chain[1]!.says).toBe(`It waits for ${panel.chain[0]!.item.key}, which ends on 2031-03-28. In between is a weekend, 2031-03-29 to 2031-03-30.`);
        });

        it("answers for a milestone, under the reader's own visibility, and refuses what is not there", async () => {
            const panel = await getWhyMilestoneLate(owner, beta);
            const said = await answerWhyLate(owner, { about: 'milestone', id: beta });
            expect(said).toMatchObject({ about: { milestone: { id: beta, name: 'Beta', projectKey: 'PLT' } }, endsOn: panel.finishDate, notes: ['1 open item of the milestone has no dates, so nothing is known of its end.'] });
            expect(said.lateItems!.items.map((i) => [i.id, i.endsOn, i.workingDaysLate])).toEqual(panel.lateItems!.items.map((i) => [i.item.workItemId, i.finishDate, i.days]));
            const theirs = await answerWhyLate(keyOf(w.projectId), { about: 'work_item', id: ids.gate! });
            expect(JSON.stringify(theirs)).not.toContain('secret');
            expect(theirs.chain[0]!.says).toContain('1 item you may not see blocks it too.');
            await expect(answerWhyLate(w2.as('owner'), { about: 'milestone', id: beta })).rejects.toMatchObject({ status: 404 });
            await expect(answerWhyLate(owner, { about: 'work_item', id: 'PLT-9999' })).rejects.toMatchObject({ status: 404 });
        });

        it('is offered to a person who may read work items, and says it through the guard', async () => {
            const said = await call(w.as('viewer'), { about: 'work_item', id: ids.roof! });
            expect(said).toContain('2031-04-03');
            expect(said).not.toMatch(/^ERROR/);
            const offered = async (ctx: RequestContext) => assistantTools(await resolveMcpInvocation(ctx, { askedInAssistant: true })).tools.map((t) => t.name);
            expect(await offered(w.as('guest'))).not.toContain('pm_explain_dates');
            expect(await offered(keyOf(w.projectId))).not.toContain('pm_explain_dates');
        });

        it('every sentence it can say passes the guard, and the longest answer fits one result', async () => {
            const t = await workspaceTranslator('en', 'modules.pm.whyLate');
            const long = 'Ж'.repeat(500);
            const rows: TimelineData['rows'] = Array.from({ length: 60 }, (_, i) => ({
                id: `c${String(i).padStart(24, '0')}`,
                key: `LONGPREFIX-${10_000 + i}`,
                title: long,
                projectId: 'p',
                teamId: 't',
                typeId: 'y',
                stateCategory: 'UNSTARTED',
                assigneeId: null,
                parentId: null,
                sortKey: 'a',
                startDate: '2031-03-01',
                dueDate: '2031-03-04',
                actualStart: null,
                actualFinish: null,
                milestoneId: 'm',
                calendarId: 'c',
                version: 1,
                context: i === 0,
            }));
            // Two rows of thirty, each item waiting for both of the step before it, so every step has a tie.
            const edges = rows.slice(2).flatMap((r, i) => [0, 1].map((k) => ({ id: `${i}-${k}`, fromId: rows[i - (i % 2) + k]!.id, toId: r.id })));
            const data: TimelineData = {
                asOf: '2031-03-21',
                rows,
                edges,
                calendars: [{ id: 'c', teamId: null, timeZone: 'UTC', workingWeekdays: [1, 2, 3, 4, 5], holidays: ['2031-03-24'] }],
                milestones: [{ id: 'm', projectId: 'p', name: 'Beta', dueDate: '2031-03-10' }],
                projects: [{ id: 'p', name: 'Platform', keyPrefix: 'LONGPREFIX', dueDate: '2031-03-10', archived: false }],
                hiddenDependencies: 0,
                omittedContextRows: 0,
            };
            const longest = explainItem(data, rows.at(-1)!.id)!;
            expect([longest.chain.length, longest.leftOut]).toEqual([WHY_FIRST_STEPS + WHY_LAST_STEPS, 30 - WHY_FIRST_STEPS - WHY_LAST_STEPS]);
            const said = JSON.stringify(whyInWords({ ...longest, chain: longest.chain.map((l) => ({ ...l, hiddenBlockers: 3 })) }, { t, date: (d) => d }));
            expect(Buffer.byteLength(said)).toBeLessThan(DEFAULT_LOOP_BOUNDS.resultBytes);
            const sentences = Object.values(flat((await import('../../messages/en.json')).default.modules.pm.whyLate)).join('\n');
            for (const text of [said, sentences]) expect([scanInjection(text).verdict, scanEgress(text).verdict]).toEqual(['clean', 'clean']);
        });
    });

    describe('the routes', () => {
        const itemWhy = async (ctx: RequestContext, id: string, query = '') => {
            mockCtx = ctx;
            const { GET } = await import('@/app/api/t/[tenantSlug]/pm/work-items/[workItemId]/why-late/route');
            return GET(new NextRequest(`http://localhost/api/t/${ctx.tenantSlug}/pm/work-items/${id}/why-late${query}`), { params: Promise.resolve({ tenantSlug: ctx.tenantSlug!, workItemId: id }) } as never);
        };
        const milestoneWhy = async (ctx: RequestContext, projectId: string, id: string, query = '') => {
            mockCtx = ctx;
            const { GET } = await import('@/app/api/t/[tenantSlug]/pm/projects/[projectId]/milestones/[milestoneId]/why-late/route');
            const url = `http://localhost/api/t/${ctx.tenantSlug}/pm/projects/${projectId}/milestones/${id}/why-late${query}`;
            return GET(new NextRequest(url), { params: Promise.resolve({ tenantSlug: ctx.tenantSlug!, projectId, milestoneId: id }) } as never);
        };

        it("answer the usecase's own answer to anyone who may read the items", async () => {
            const viewer = w.as('viewer');
            const res = await itemWhy(viewer, ids.roof!, `?workItemId=${ids.walls}&days=1`);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual(JSON.parse(JSON.stringify(await getWhyItemLate(viewer, ids.roof!, { workItemId: ids.walls!, days: 1 }))));
            const milestone = await milestoneWhy(viewer, w.projectId, beta);
            expect(milestone.status).toBe(200);
            expect(await milestone.json()).toEqual(JSON.parse(JSON.stringify(await getWhyMilestoneLate(viewer, beta))));
        });

        it('refuse a guest, hide what is not there, and take one item with one change or nothing', async () => {
            expect((await itemWhy(w.as('guest'), ids.roof!)).status).toBe(403);
            expect((await itemWhy(w2.as('owner'), ids.roof!)).status).toBe(404);
            expect((await milestoneWhy(owner, w.otherProjectId, beta)).status).toBe(404);
            const one = `workItemId=${ids.walls}`;
            for (const query of [
                '?days=2',
                `?${one}`,
                `?${one}&days=2&startDate=2031-04-01`,
                `?${one}&days=0`,
                `?${one}&days=1001`,
                `?${one}&days=1.5`,
                `?${one}&dueDate=2031-02-30`,
                `?${one}&dueDate=9999-01-01`,
                `?${one}&days=2&projectId=x`,
                `?workItemId=${ids.paint}&days=2`,
            ]) {
                expect([query, (await itemWhy(owner, ids.roof!, query)).status]).toEqual([query, 400]);
            }
        });
    });
});
