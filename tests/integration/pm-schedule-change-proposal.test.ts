/**
 * A change of a project's dates as one proposal (Islestone module 7.5b), against
 * a real database as `app_user`: what is stored of what an agent asked, who may
 * approve it, and what approving writes.
 *
 *   1. PROPOSING writes one pending row with the dates the schedule engine gives
 *      and the version of every item they rest on, or refuses with every fault at
 *      once. No date of an item changes before somebody approves.
 *   2. APPROVING writes all of the dates or none, as the approver, marked as an
 *      agent's, once; who does the work is never touched.
 *   3. WHAT CHANGED SINCE, an item of it, one it rests on, a new blocker, the days
 *      themselves, is refused before the approval is recorded.
 *   4. A PRIVATE PROJECT: an item that waits for one its proposer may not see does
 *      not move, and nobody is told more than that there is such an item.
 *   5. ANOTHER WORKSPACE, and a person without the key, change nothing.
 *
 * No release offers the tool yet (`offered: false`); one test holds that, and the
 * rest take the mark out, as 7.5c will. The day is fixed: Monday 2027-02-22.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

let mockOffered = true;
jest.mock('@/lib/modules/pm/agent-proposals', () => {
    const actual = jest.requireActual<typeof import('@/lib/modules/pm/agent-proposals')>('@/lib/modules/pm/agent-proposals');
    const PM_AGENT_PROPOSALS = actual.PM_AGENT_PROPOSALS.map((a) => (a.offered === false ? Object.defineProperty({ ...a }, 'offered', { enumerable: true, get: () => (mockOffered ? undefined : false) }) : a));
    return { ...actual, PM_AGENT_PROPOSALS };
});
let mockToday = '2027-02-22';
jest.mock('@/lib/pm/clock', () => {
    const actual = jest.requireActual<typeof import('@/lib/pm/clock')>('@/lib/pm/clock');
    return { ...actual, todayClock: (timeZone: string) => actual.noonIn(mockToday, timeZone) };
});

import type { RequestContext } from '@/app-layer/types';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import { approveAgentProposal, createAgentProposal, getAgentProposal, listAgentProposals, listQuarantinedAgentProposals, MODULE_PROPOSAL_APPROVER_NEEDS_KEY, MODULE_PROPOSALS_NOT_AVAILABLE, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { applyScheduleChange, PM_SCHEDULE_CHANGE_INVALID, PM_SCHEDULE_CHANGE_OUTDATED } from '@/app-layer/usecases/pm/schedule-change';
import { decideSuggestion, getSuggestions } from '@/app-layer/usecases/pm/suggestions';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { getProjectTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ScheduleChangeRequestItem } from '@/lib/pm/schedule-change/request';
import { SCHEDULE_CHANGE_LIMITS, ScheduleChangeStored, type ScheduleChange } from '@/lib/pm/schedule-change/types';
import { computeTimelineSchedule, scopeFinishOf } from '@/lib/pm/work-items/timeline';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-dates-a-${SUITE}`;
const B = `pm-dates-b-${SUITE}`;
const TENANTS = [A, B];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const users: Record<string, string> = {};
let orgId = '';
let teamId = '';
let taskType = '';
const states: Record<string, string> = {};

function as(key: string, pmRole: string | null = 'OWNER', role: Role = 'OWNER', tenantId = A): RequestContext {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(role, {
        requestId: randomUUID(),
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}
/** The owner, who sees every project; an admin and a member, who see no private one they are not in; the owner of another workspace. */
const olive = () => as('olive');
const adam = () => as('adam', 'ADMIN', 'ADMIN');
const nora = () => as('nora', 'MEMBER', 'EDITOR');
const bea = () => as('bea', 'OWNER', 'OWNER', B);

let made = 0;
const newProject = async (name: string, isPrivate = false) => (await createProject(olive(), { teamId, name, keyPrefix: `DT${String.fromCharCode(65 + Math.floor(made / 26))}${String.fromCharCode(65 + (made++ % 26))}`, isPrivate })).id;
const newItem = (projectId: string, title: string, startDate: string | null, dueDate: string | null, over: Record<string, unknown> = {}) => createWorkItem(olive(), { projectId, typeId: taskType, title, startDate, dueDate, ...over });
type Item = Awaited<ReturnType<typeof newItem>>;
const blocks = (from: Item, to: Item) => addWorkItemRelation(olive(), from.id, { type: 'BLOCKS', toId: to.id });
const version = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;

/** Three items one after another, with a day between the second and the third, and a milestone of the last. */
async function chain(name: string) {
    const projectId = await newProject(name);
    const milestone = await createMilestone(olive(), projectId, { name: 'Бета', dueDate: '2027-03-09' });
    const a = await newItem(projectId, 'Sketch', '2027-03-01', '2027-03-02', { assigneeId: users.nora });
    const b = await newItem(projectId, 'Build', '2027-03-03', '2027-03-04');
    const c = await newItem(projectId, 'Launch', '2027-03-08', '2027-03-09', { milestoneId: milestone.id });
    await blocks(a, b);
    await blocks(b, c);
    return { projectId, milestone, a, b, c };
}

type Constraint = ScheduleChangeRequestItem['constraints'][number];
const request = (constraints: Constraint[], over: Record<string, unknown> = {}) => ({ kind: 'MODULE' as const, moduleAction: { module: 'PM' as const, action: 'schedule_change' }, payload: { constraints }, policyCardVersion: 0, ...over });
const propose = async (constraints: Constraint[], by = olive()): Promise<string> => (await createAgentProposal(by, request(constraints))).id;
const stored = async (id: string): Promise<ScheduleChange> => ScheduleChangeStored.parse(JSON.parse((await getAgentProposal(olive(), id)).payloadJson));
const queued = () => prisma.agentProposal.count({ where: { tenantId: A } });
const refusedAs = (reason: string, status = 409) => ({ status, details: expect.objectContaining({ reason }) });

/** What the items of a project hold: dates, version and who does them. */
async function plan(projectId: string) {
    const rows = await prisma.workItem.findMany({ where: { tenantId: A, projectId }, orderBy: { number: 'asc' }, select: { title: true, startDate: true, dueDate: true, version: true, assigneeId: true } });
    const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
    return rows.map((r) => [r.title, day(r.startDate), day(r.dueDate), r.version, r.assigneeId]);
}
/** The row still waits, unsigned, and no date moved. */
async function expectWaiting(id: string, projectId: string, was: Awaited<ReturnType<typeof plan>>): Promise<void> {
    expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { status: true, createdEntityId: true } })).toEqual({ status: 'PENDING', createdEntityId: null });
    expect(await prisma.agentProposalApproval.count({ where: { proposalId: id } })).toBe(0);
    expect(await plan(projectId)).toEqual(was);
}

describeFn('a change of a project’s dates as one proposal', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `pm-dates-${SUITE}`, slug: `pm-dates-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role] of [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['nora', A, 'EDITOR'], ['bea', B, 'OWNER']] as Array<[string, string, Role]>) {
            const email = `pm-dates-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        teamId = (await createTeam(olive(), { name: 'Platform' })).id;
        await setTeamWorkingCalendar(olive(), teamId, { timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] });
        taskType = (await createWorkItemType(olive(), { name: 'Step' })).id;
        for (const s of await prisma.workflowState.findMany({ where: { tenantId: A, teamId }, orderBy: { sortKey: 'asc' } })) states[s.category] ??= s.id;
    });

    beforeEach(() => {
        mockOffered = true;
        mockToday = '2027-02-22';
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: { in: TENANTS } } };
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.agentProposalApproval.deleteMany(mine);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    describe('proposing', () => {
        it('nobody may propose one in this release, and one that waits can be decided', async () => {
            const { projectId, a } = await chain('Not offered');
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }]);
            mockOffered = false;
            const before = await queued();
            await expect(propose([{ workItem: a.key, notBefore: '2027-03-05' }])).rejects.toMatchObject(refusedAs(MODULE_PROPOSALS_NOT_AVAILABLE, 400));
            expect(await queued()).toBe(before);
            expect(await approveAgentProposal(adam(), id)).toMatchObject({ status: 'ACCEPTED', createdEntityId: projectId });
        });

        it('stores the dates the engine gives with what moves because of what, and moves nothing', async () => {
            const { projectId, milestone, a, b, c } = await chain('Portal');
            const was = await plan(projectId);
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }, { workItem: c.id, finishBy: '2027-03-10' }]);
            const change = await stored(id);

            const named = (item: Item) => ({ id: item.id, key: item.key, title: item.title });
            expect(change).toMatchObject({ project: { id: projectId, name: 'Portal' }, asOf: '2027-02-22', stays: { items: [], more: 0 } });
            // Thursday and Friday; then Monday and Tuesday; then Wednesday and Thursday.
            expect(change.moves).toEqual([
                { workItem: named(a), version: await version(a.id), from: { startDate: '2027-03-01', dueDate: '2027-03-02' }, to: { startDate: '2027-03-04', dueDate: '2027-03-05' }, because: { kind: 'CONSTRAINT', constraint: 0 } },
                { workItem: named(b), version: await version(b.id), from: { startDate: '2027-03-03', dueDate: '2027-03-04' }, to: { startDate: '2027-03-08', dueDate: '2027-03-09' }, because: { kind: 'AFTER', workItem: named(a) } },
                { workItem: named(c), version: await version(c.id), from: { startDate: '2027-03-08', dueDate: '2027-03-09' }, to: { startDate: '2027-03-10', dueDate: '2027-03-11' }, because: { kind: 'AFTER', workItem: named(b) } },
            ]);
            expect(change.unmet).toEqual([{ constraint: 1, workItem: named(c), day: '2027-03-11', hold: { kind: 'CONSTRAINT', constraint: 0 } }]);
            expect(change.milestones).toEqual([{ id: milestone.id, name: 'Бета', dueDate: '2027-03-09', before: '2027-03-09', after: '2027-03-11' }]);
            expect(change.finish).toEqual({ dueDate: null, before: '2027-03-09', after: '2027-03-11' });
            expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { guardVerdict: true, status: true, moduleScopeId: true } })).toEqual({ guardVerdict: 'CLEAN', status: 'PENDING', moduleScopeId: projectId });
            expect(await plan(projectId)).toEqual(was);
        });

        it('names every fault at once, by the item as the agent may see it', async () => {
            const { projectId, a, b, c } = await chain('Faults');
            const other = await newItem(await newProject('Elsewhere'), 'Elsewhere', '2027-03-01', '2027-03-02');
            const undated = await newItem(projectId, 'Undated', null, null);
            const started = await newItem(projectId, 'Started', '2027-02-22', '2027-02-26');
            await setWorkItemState(olive(), started.id, { stateId: states.STARTED! });
            const done = await newItem(projectId, 'Done', '2027-02-22', '2027-02-22');
            await setWorkItemState(olive(), done.id, { stateId: states.DONE! });
            const before = await queued();
            const refusal = propose([
                { workItem: 'ZZZ-1', fixed: true },
                { workItem: a.key },
                { workItem: a.id, fixed: true, notBefore: '2027-03-04' },
                { workItem: b.key, notBefore: '2027-02-19', finishBy: '2027-02-18' },
                { workItem: c.key, finishBy: '2040-01-01' },
                { workItem: other.key, fixed: true },
                { workItem: undated.key, notBefore: '2027-03-04' },
                { workItem: started.key, finishBy: '2027-02-24' },
                { workItem: done.key, fixed: true },
            ]);
            await expect(refusal).rejects.toMatchObject(refusedAs(PM_SCHEDULE_CHANGE_INVALID, 400));
            const said = String(await refusal.catch((e: Error) => e.message));
            for (const line of [
                '"ZZZ-1" is not a work item you can see.',
                `${a.key}: name fixed, notBefore or finishBy for it.`,
                `${a.key}: it is named more than once.`,
                `${a.key}: fixed keeps both its dates.`,
                `${b.key}: notBefore has passed: today is 2027-02-22.`,
                `${b.key}: finishBy has passed: today is 2027-02-22.`,
                `${b.key}: notBefore is after finishBy.`,
                `${c.key}: finishBy is more than 5 years ahead.`,
                `${other.key}: it is not in the project Faults.`,
                `${undated.key}: it has no dates to move.`,
                `${started.key}: it has started`,
                `${done.key}: it is closed`,
            ]) expect(said).toContain(line);
            expect(await queued()).toBe(before);
        });

        it('says why there is nothing to propose', async () => {
            const { projectId, a, c } = await chain('Nothing');
            await expect(propose([{ workItem: a.key, notBefore: '2027-03-01' }])).rejects.toMatchObject({ status: 400, message: expect.stringContaining('hold all of this already') });
            await expect(propose([{ workItem: a.key, fixed: true }, { workItem: c.key, fixed: true }])).rejects.toMatchObject({ message: expect.stringContaining('hold all of this already') });
            const rush = await newItem(projectId, 'Rush', '2027-02-22', '2027-02-26');
            await expect(propose([{ workItem: rush.key, finishBy: '2027-02-24' }])).rejects.toMatchObject({ message: expect.stringContaining(`${rush.key} cannot be done by 2027-02-24: 2027-02-26 is the earliest, because there are too few working days from today on`) });
            await expect(propose([{ workItem: 'ZZZ-1', fixed: true }])).rejects.toMatchObject(refusedAs(PM_SCHEDULE_CHANGE_INVALID, 400));
            await setProjectArchived(olive(), projectId, true);
            await expect(propose([{ workItem: a.key, notBefore: '2027-03-04' }])).rejects.toMatchObject({ message: expect.stringMatching(/archived/i) });
        });
    });

    describe('approving', () => {
        it('shows the reviewer the whole change, and writes all of it as them, marked as an agent’s, once', async () => {
            const { projectId, a, b, c } = await chain('Ledger');
            const was = await plan(projectId);
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }]);
            const change = await stored(id);
            const diff = (await buildProposalDiffs(adam(), [await getAgentProposal(adam(), id)])).get(id)!;
            expect(diff).toMatchObject({ status: 'CREATE', modulePreview: { module: 'PM', action: 'schedule_change', payload: change } });
            expect(diff.fields.find((f) => f.field === 'moves')?.after).toContain(`${b.key} Build: 2027-03-03 – 2027-03-04 → 2027-03-08 – 2027-03-09 (< ${a.key})`);

            expect(await approveAgentProposal(adam(), id)).toMatchObject({ status: 'ACCEPTED', createdEntityId: projectId });
            const is = await plan(projectId);
            // Dates and versions, and not who does the work.
            expect(is).toEqual(was.map(([title, , , v, assignee], at) => [title, change.moves[at]!.to.startDate, change.moves[at]!.to.dueDate, (v as number) + 1, assignee]));
            expect(is[0]![4]).toBe(users.nora);
            // The timeline page now ends where the reviewer was told it would.
            const read = await getProjectTimeline(olive(), projectId);
            if (!('timeline' in read)) throw new Error('too large');
            const schedule = computeTimelineSchedule(read.timeline);
            expect(schedule.ok && scopeFinishOf(read.timeline, schedule.items)).toBe(change.finish.after);

            const trail = await prisma.auditLog.findMany({ where: { tenantId: A, userId: users.adam, entityId: { in: [projectId, a.id, b.id, c.id] } } });
            const from = trail.filter((r) => JSON.stringify(r.metadataJson).includes('"via":"agent-proposal"') && JSON.stringify(r.metadataJson).includes(id));
            expect(from.map((r) => r.action).sort()).toEqual(['PROJECT_SCHEDULE_CHANGED', 'WORK_ITEM_UPDATED', 'WORK_ITEM_UPDATED', 'WORK_ITEM_UPDATED']);

            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 400 });
            expect(await applyScheduleChange(adam(), change, id)).toBe(projectId);
            expect(await plan(projectId)).toEqual(is);
        });

        it('is written once by three at the same moment', async () => {
            const { projectId, a } = await chain('Thrice');
            const change = await stored(await propose([{ workItem: a.key, notBefore: '2027-03-04' }]));
            expect(await Promise.all([1, 2, 3].map(() => applyScheduleChange(adam(), change, 'one-proposal')))).toEqual([projectId, projectId, projectId]);
            expect((await plan(projectId)).map((r) => r[1])).toEqual(change.moves.map((m) => m.to.startDate));
            expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: projectId, action: 'PROJECT_SCHEDULE_CHANGED' } })).toBe(1);
        });

        it('moves earlier what a day to be done by needs, and leaves nobody’s work to somebody else', async () => {
            const { projectId, a, c } = await chain('Sooner');
            const id = await propose([{ workItem: c.key, finishBy: '2027-03-03' }]);
            await approveAgentProposal(adam(), id);
            expect((await plan(projectId)).map((r) => [r[1], r[2]])).toEqual([['2027-02-24', '2027-02-25'], ['2027-02-26', '2027-03-01'], ['2027-03-02', '2027-03-03']]);
            expect(await prisma.workItem.findUniqueOrThrow({ where: { id: a.id }, select: { assigneeId: true } })).toEqual({ assigneeId: users.nora });
        });

        it('the largest change is clean to the guard and written well inside its bound; one item more is refused', async () => {
            const projectId = await newProject('Largest');
            const words = ['Свържете се с клиента и потвърдете датите', 'Review the sign-in flow: /auth/refresh & the "password" rules'];
            const { moves } = SCHEDULE_CHANGE_LIMITS;
            const items: Item[] = [];
            // guardrail-allow: n+1 — a test's own rows, made as a person makes them.
            for (let i = 0; i < moves; i++) items.push(await newItem(projectId, `${words[i % 2]} ${i}`, '2027-03-01', '2027-03-02'));
            // Ten rows of ten: an item waits for the one before it in its row.
            await prisma.workItemRelation.createMany({ data: items.flatMap((item, i) => (i % 10 === 0 ? [] : [{ tenantId: A, fromId: items[i - 1]!.id, toId: item.id, type: 'BLOCKS' as const, createdByUserId: users.olive! }])) });
            const all = items.map((i) => ({ workItem: i.key, notBefore: '2027-03-04' }));
            const id = await propose(all);
            expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { guardVerdict: true, status: true } })).toEqual({ guardVerdict: 'CLEAN', status: 'PENDING' });
            const started = performance.now();
            await approveAgentProposal(adam(), id);
            const took = performance.now() - started;
            process.stdout.write(`\n[7.5b] ${moves} items moved in ${Math.round(took)} ms\n`);
            const change = await stored(id);
            expect(change.moves).toHaveLength(moves);
            expect((await plan(projectId)).map((r) => r[1]).sort()).toEqual(change.moves.map((m) => m.to.startDate).sort());
            // The transaction may take 60 seconds; half of that would already be a reason to look.
            expect(took).toBeLessThan(30_000);

            const more = await newItem(projectId, 'One more', '2027-06-01', '2027-06-02');
            await blocks(items[9]!, more);
            await expect(propose(items.map((i) => ({ workItem: i.key, notBefore: '2027-07-01' })))).rejects.toMatchObject({ status: 400, message: expect.stringContaining(`It would move ${moves + 1} work items, and one change moves at most ${moves}.`) });
        });

        it('rejecting changes nothing', async () => {
            const { projectId, a } = await chain('Rejected');
            const was = await plan(projectId);
            await rejectAgentProposal(adam(), await propose([{ workItem: a.key, notBefore: '2027-03-04' }]));
            expect(await plan(projectId)).toEqual(was);
        });

        it('is decided on the assistant’s card by who asked, and leads to the project', async () => {
            const { projectId, a } = await chain('Asked');
            const { id } = await createAgentProposal(nora(), request([{ workItem: a.key, notBefore: '2027-03-04' }], { askedInAssistant: true }));
            const [waiting] = (await getSuggestions(nora(), [id])).suggestions;
            expect(waiting).toMatchObject({ state: 'WAITING', mayDecide: true, made: false, item: null, project: { id: projectId, name: 'Asked' }, review: { diff: { modulePreview: { action: 'schedule_change' } } } });
            const [done] = (await decideSuggestion(nora(), id, 'approve')).suggestions;
            expect(done).toMatchObject({ state: 'APPROVED', made: true, item: null, project: { id: projectId } });
            expect((await plan(projectId))[0]!.slice(1, 3)).toEqual(['2027-03-04', '2027-03-05']);
        });
    });

    describe('what changed in between', () => {
        type World = Awaited<ReturnType<typeof chain>>;
        const cases: Array<[name: string, change: (w: World) => Promise<unknown>, says: (w: World) => string | RegExp]> = [
            ['an item of it was edited', ({ b }) => updateWorkItem(olive(), b.id, { priority: 'HIGH' }), ({ b }) => `${b.key} changed since this was proposed.`],
            ['an item it rests on was edited', async ({ projectId }) => prisma.workItem.findFirstOrThrow({ where: { tenantId: A, projectId, title: 'Held' } }).then((held) => updateWorkItem(olive(), held.id, { priority: 'HIGH' })), () => /-\d+ changed since this was proposed\./],
            ['one was closed', ({ c }) => setWorkItemState(olive(), c.id, { stateId: states.DONE! }), ({ c }) => `${c.key} changed since`],
            ['one was deleted', ({ c }) => deleteWorkItem(olive(), c.id), () => 'no longer in the project, or you cannot see it'],
            [
                'something new holds one up',
                async ({ projectId, a }) => blocks(await newItem(projectId, 'Late news', '2027-03-08', '2027-03-12'), a),
                ({ a }) => `${a.key} can no longer move to 2027-03-04: something it waits for ends later now.`,
            ],
            ['the day has passed', async () => void (mockToday = '2027-03-05'), ({ a }) => `${a.key} was to move to 2027-03-04, which has passed.`],
        ];
        it.each(cases)('refuses it when %s, and records no approval', async (name, change, says) => {
            const world = await chain(name.slice(0, 40));
            const held = await newItem(world.projectId, 'Held', '2027-03-01', '2027-03-01');
            const id = await propose([{ workItem: world.a.key, notBefore: '2027-03-04' }, { workItem: held.key, fixed: true }]);
            await change(world);
            const was = await plan(world.projectId);
            const text = says(world);
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_SCHEDULE_CHANGE_OUTDATED), message: typeof text === 'string' ? expect.stringContaining(text) : expect.stringMatching(text) });
            await expectWaiting(id, world.projectId, was);
        });

        it('the write asks again: what changed after the check is not overwritten', async () => {
            const { projectId, a, b } = await chain('Raced');
            const change = await stored(await propose([{ workItem: a.key, notBefore: '2027-03-04' }]));
            await updateWorkItem(olive(), b.id, { dueDate: '2027-03-05' });
            const was = await plan(projectId);
            await expect(applyScheduleChange(adam(), change, 'raced')).rejects.toMatchObject(refusedAs(PM_SCHEDULE_CHANGE_OUTDATED));
            expect(await plan(projectId)).toEqual(was);
        });

        it('an archived project refuses it, and takes it once it is open again', async () => {
            const { projectId, a } = await chain('Archived later');
            const was = await plan(projectId);
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }]);
            await setProjectArchived(olive(), projectId, true);
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 409 });
            await expectWaiting(id, projectId, was);
            await setProjectArchived(olive(), projectId, false);
            expect((await approveAgentProposal(adam(), id)).createdEntityId).toBe(projectId);
        });

        it('a type that no longer shows a date refuses it, and its items stay in the next one', async () => {
            const type = (await createWorkItemType(olive(), { name: 'Passing' })).id;
            const { projectId, a, b } = await chain('Hides');
            const d = await newItem(projectId, 'Dated', '2027-03-05', '2027-03-08', { typeId: type });
            await blocks(b, d);
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }]);
            expect((await stored(id)).moves.map((m) => m.workItem.id)).toContain(d.id);
            const was = await plan(projectId);
            await setTypeField(olive(), type, { field: 'startDate', requirement: 'HIDDEN' });
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'FIELD_HIDDEN' }) });
            await expectWaiting(id, projectId, was);
            const next = await stored(await propose([{ workItem: a.key, notBefore: '2027-03-04' }]));
            expect(next.stays.items).toEqual([{ workItem: { id: d.id, key: d.key, title: 'Dated' }, why: 'HIDDEN_DATES' }]);
            await expect(propose([{ workItem: d.key, notBefore: '2027-03-15' }])).rejects.toMatchObject({ message: expect.stringContaining('its type does not show a date it has') });
        });
    });

    describe('a private project', () => {
        /** An open project whose second item waits for an item of a private one, and an item of the private one that waits for the third. */
        async function beside(name: string) {
            const world = await chain(name);
            const secret = await newProject(`Secret ${name}`, true);
            const hidden = await newItem(secret, 'Acquisition', '2027-03-01', '2027-03-01');
            const waits = await newItem(secret, 'Announcement', '2027-03-10', '2027-03-10');
            await blocks(hidden, world.b);
            await blocks(world.c, waits);
            const secrets = [hidden, waits].flatMap((i) => [i.id, i.key, i.title]).concat(secret, `Secret ${name}`);
            return { ...world, secret, hidden, waits, secrets };
        }
        const shownTo = async (ctx: RequestContext, id: string) => {
            const diff = (await buildProposalDiffs(ctx, [await getAgentProposal(ctx, id)])).get(id)!;
            return { diff, raw: JSON.stringify(diff), change: diff.modulePreview!.payload as unknown as ScheduleChange };
        };

        it('an item that waits for one of its items stays for whoever cannot see it, and the words say no more', async () => {
            const { a, b, secrets } = await beside('Next door');
            const refusal = propose([{ workItem: b.key, notBefore: '2027-03-08' }], nora());
            await expect(refusal).rejects.toMatchObject({ status: 400, message: expect.stringContaining(`${b.key}: it waits for a work item you cannot see, so its dates stay as they are.`) });
            const said = JSON.stringify(await refusal.catch((e: { message: string; details: unknown }) => [e.message, e.details]));
            for (const secret of secrets) expect(said).not.toContain(secret);

            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }], nora());
            const change = await stored(id);
            expect(change.stays.items).toEqual([{ workItem: { id: b.id, key: b.key, title: 'Build' }, why: 'UNSEEN_BLOCKER' }]);
            for (const secret of secrets) expect(JSON.stringify(change)).not.toContain(secret);
            // Whoever sees it all reads that the proposer could not; whoever does not, that they cannot either.
            expect((await shownTo(olive(), id)).change.stays.items[0]).toMatchObject({ why: 'UNSEEN_BLOCKER' });
            expect((await shownTo(adam(), id)).change.stays.items[0]).toMatchObject({ why: 'UNSEEN_BY_READER' });
        });

        it('a change its owner proposed names none of its items to a reader outside, in the drawing or in the lines', async () => {
            const { b, c, waits, hidden, secrets } = await beside('Owners');
            // The owner sees both: the private item that waits stays, and the one waited for holds.
            const id = await propose([{ workItem: b.key, notBefore: '2027-03-08' }]);
            expect((await stored(id)).stays.items).toEqual([{ workItem: { id: waits.id, key: waits.key, title: 'Announcement' }, why: 'OTHER_PROJECT' }]);
            const owner = await shownTo(olive(), id);
            expect(owner.raw).toContain('Announcement');
            const reader = await shownTo(adam(), id);
            for (const secret of secrets) expect(reader.raw).not.toContain(secret);
            expect(reader.change.stays.items).toEqual([null]);
            expect(reader.change.moves.map((m) => m.workItem.id)).toEqual([b.id, c.id]);

            // Now one that moves because of it, and rests on its version.
            await updateWorkItem(olive(), hidden.id, { startDate: '2027-03-03', dueDate: '2027-03-05' });
            const late = await propose([{ workItem: b.key, finishBy: '2027-03-31' }]);
            const change = await stored(late);
            expect(change.moves[0]).toMatchObject({ workItem: { id: b.id }, because: { kind: 'AFTER', workItem: { id: hidden.id } } });
            expect(change.restsOn.map((r) => r.id)).toContain(hidden.id);
            const outside = await shownTo(adam(), late);
            for (const secret of secrets) expect(outside.raw).not.toContain(secret);
            expect(outside.change.moves[0]).toMatchObject({ because: { kind: 'AFTER', workItem: null } });

            // It changes, and whoever approves is told that, and not what.
            await updateWorkItem(olive(), hidden.id, { priority: 'HIGH' });
            const refusal = approveAgentProposal(adam(), late);
            await expect(refusal).rejects.toMatchObject({ ...refusedAs(PM_SCHEDULE_CHANGE_OUTDATED), message: expect.stringContaining('A work item you cannot see changed since this was proposed.') });
            const said = JSON.stringify(await refusal.catch((e: { message: string; details: unknown }) => [e.message, e.details]));
            for (const secret of secrets) expect(said).not.toContain(secret);
            await expect(approveAgentProposal(olive(), late)).rejects.toMatchObject({ message: expect.stringContaining(`${hidden.key} changed since`) });

            // The page of what the guards held back prints a payload whole: the same is left out of it there.
            await prisma.agentProposal.updateMany({ where: { id: { in: [id, late] } }, data: { status: 'QUARANTINED' } });
            const triage = (await listQuarantinedAgentProposals(adam())).filter((p) => [id, late].includes(p.id));
            expect(triage.map((p) => p.payloadJson.includes(b.key))).toEqual([true, true]);
            for (const secret of secrets) expect(JSON.stringify(triage)).not.toContain(secret);
        });

        it('an item moved out of a reader’s sight since is a line without its name and dates in each part', async () => {
            const { a, b, c, secret, secrets } = await beside('Moved away');
            // It cannot be met: what it waits for may not start before then.
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-15' }, { workItem: c.key, finishBy: '2027-03-12' }]);
            const { unmet } = await stored(id);
            expect(unmet).toMatchObject([{ constraint: 1, workItem: { id: c.id } }]);
            await moveWorkItemToProject(olive(), c.id, { projectId: secret, confirmWhoSees: true });
            const { change, raw } = await shownTo(adam(), id);
            expect([change.constraints[1], change.unmet[0], change.moves.length]).toEqual([null, null, 3]);
            expect(change.moves.map((m) => m && m.workItem.id)).toEqual([a.id, b.id, null]);
            for (const gone of [...secrets, c.id, c.key, 'Launch', '2027-03-12']) expect(raw).not.toContain(gone);
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_SCHEDULE_CHANGE_OUTDATED), message: expect.stringContaining('no longer in the project, or you cannot see it') });
        });

        it('whoever approves is held to what they see: a blocker the proposer could not see refuses it', async () => {
            const { projectId, a, secret } = await beside('Approver');
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }], nora());
            // Behind the proposer's back, and out of their sight: something that ends after the new start.
            await blocks(await newItem(secret, 'Audit', '2027-03-08', '2027-03-12'), a);
            const was = await plan(projectId);
            await expect(approveAgentProposal(olive(), id)).rejects.toMatchObject({ ...refusedAs(PM_SCHEDULE_CHANGE_OUTDATED), message: expect.stringContaining('something it waits for ends later now') });
            await expectWaiting(id, projectId, was);
        });

        it('a change of a private project is shown to and decided by those who see it', async () => {
            const secret = await newProject('Private work', true);
            const item = await newItem(secret, 'Quiet', '2027-03-01', '2027-03-02');
            const id = await propose([{ workItem: item.key, notBefore: '2027-03-04' }]);
            expect((await listAgentProposals(adam(), {})).map((p) => p.id)).not.toContain(id);
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 404 });
            await expect(applyScheduleChange(adam(), await stored(id), id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('you cannot see it') });
            await expect(propose([{ workItem: item.key, notBefore: '2027-03-04' }], nora())).rejects.toMatchObject({ message: expect.stringContaining('is not a work item you can see') });
            expect((await approveAgentProposal(olive(), id)).createdEntityId).toBe(secret);
        });
    });

    describe('whose it is', () => {
        it('an approver needs the key to edit work items, and the write asks it again', async () => {
            const { projectId, a } = await chain('Keys');
            const was = await plan(projectId);
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }]);
            await expect(approveAgentProposal(as('nora', 'VIEWER', 'ADMIN'), id)).rejects.toMatchObject(refusedAs(MODULE_PROPOSAL_APPROVER_NEEDS_KEY, 403));
            await expect(applyScheduleChange(as('nora', 'VIEWER', 'EDITOR'), await stored(id), id)).rejects.toMatchObject({ status: 403 });
            await expectWaiting(id, projectId, was);
        });

        it('another workspace proposes for none of its items, sees none of its changes and writes none', async () => {
            const { projectId, a } = await chain('Ours');
            const was = await plan(projectId);
            const id = await propose([{ workItem: a.key, notBefore: '2027-03-04' }]);
            await expect(propose([{ workItem: a.id, notBefore: '2027-03-04' }], bea())).rejects.toMatchObject(refusedAs(PM_SCHEDULE_CHANGE_INVALID, 400));
            expect((await listAgentProposals(bea(), {})).map((p) => p.id)).not.toContain(id);
            await expect(approveAgentProposal(bea(), id)).rejects.toMatchObject({ status: 404 });
            await expect(applyScheduleChange(bea(), await stored(id), id)).rejects.toMatchObject({ status: 409 });
            await expectWaiting(id, projectId, was);
        });
    });
});
