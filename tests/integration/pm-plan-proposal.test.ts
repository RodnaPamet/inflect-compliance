/**
 * A whole plan of a project as one proposal (Islestone module 7.1a), against a
 * real database as `app_user`: what is stored of what an agent sent, who may
 * approve it, and what approving makes.
 *
 *   1. PROPOSING writes one pending row with ids, positions and the days the
 *      team's calendar gives, or refuses with every fault at once.
 *   2. APPROVING makes every milestone, item and link in ONE transaction, as the
 *      approver, marked as an agent's. A failure at the last link leaves nothing,
 *      and a plan already made is never made again, two at once included.
 *   3. WHAT CHANGED SINCE, an archived project, a required field, a label, a type,
 *      a milestone, the days themselves, is refused before the approval is
 *      recorded, and the same row is approved once that is put right.
 *   4. ANOTHER WORKSPACE, and a person without one of the three keys, make nothing.
 *   5. THE LARGEST PLAN is made well inside its transaction's bound.
 *
 * No release offers the tool yet (`offered: false`); one test holds that, and the
 * rest take the mark out, as 7.1b will. The day is fixed: Monday 2027-02-22.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

let mockOffered = true;
let mockToday = '2027-02-22';
/** The link whose making fails, counted from 1; 0 for none. */
let mockFailAtLink = 0;
jest.mock('@/lib/modules/pm/agent-proposals', () => {
    const actual = jest.requireActual<typeof import('@/lib/modules/pm/agent-proposals')>('@/lib/modules/pm/agent-proposals');
    const PM_AGENT_PROPOSALS = actual.PM_AGENT_PROPOSALS.map((a) => (a.offered === false ? Object.defineProperty({ ...a }, 'offered', { enumerable: true, get: () => (mockOffered ? undefined : false) }) : a));
    return { ...actual, PM_AGENT_PROPOSALS };
});
jest.mock('@/lib/pm/clock', () => {
    const actual = jest.requireActual<typeof import('@/lib/pm/clock')>('@/lib/pm/clock');
    return { ...actual, todayClock: (timeZone: string) => actual.noonIn(mockToday, timeZone) };
});
jest.mock('@/app-layer/usecases/pm/work-item-relations', () => {
    const actual = jest.requireActual<typeof import('@/app-layer/usecases/pm/work-item-relations')>('@/app-layer/usecases/pm/work-item-relations');
    return {
        ...actual,
        relateWorkItemsInTx: async (...args: Parameters<typeof actual.relateWorkItemsInTx>) => {
            if (mockFailAtLink > 0 && (mockFailAtLink -= 1) === 0) throw new Error('The database went away.');
            return actual.relateWorkItemsInTx(...args);
        },
    };
});

import type { RequestContext } from '@/app-layer/types';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import { approveAgentProposal, createAgentProposal, getAgentProposal, listAgentProposals, MODULE_PROPOSAL_APPROVER_NEEDS_KEY, MODULE_PROPOSALS_NOT_AVAILABLE, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { setProjectTypeField, setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createLabel, deleteLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone, deleteMilestone, listMilestones, updateMilestone } from '@/app-layer/usecases/pm/milestone';
import { makeProposedPlan, PM_PLAN_DATES_PASSED, PM_PLAN_INVALID, PM_PLAN_OUTDATED } from '@/app-layer/usecases/pm/plan-proposal';
import { createProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';
import { decideSuggestion, getSuggestions } from '@/app-layer/usecases/pm/suggestions';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { addTeamHolidays, setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import type { PlanRequestItem } from '@/lib/pm/plan/request';
import { PLAN_LIMITS, PlanStored, type PlanProposal } from '@/lib/pm/plan/types';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-plan-a-${SUITE}`;
const B = `pm-plan-b-${SUITE}`;
const TENANTS = [A, B];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const users: Record<string, string> = {};
let orgId = '';
let teamId = '';
let taskType = '';
const labels: Record<string, string> = {};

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
/** Who set the work up and asks for a plan; who decides it; the owner of another workspace. */
const olive = () => as('olive');
const adam = () => as('adam', 'ADMIN', 'ADMIN');
const bea = () => as('bea', 'OWNER', 'OWNER', B);

let made = 0;
const newProject = async (name: string) => (await createProject(olive(), { teamId, name, keyPrefix: `PL${String.fromCharCode(65 + made++)}` })).id;

type Item = PlanRequestItem['items'][number];
const item = (key: string, over: Partial<Item> = {}): Item => ({ key, title: `Item ${key}`, type: 'Step', days: 1, ...over });

const request = (plan: PlanRequestItem, over: Record<string, unknown> = {}) => ({ kind: 'MODULE' as const, moduleAction: { module: 'PM' as const, action: 'plan' }, payload: plan, policyCardVersion: 0, ...over });
const propose = async (plan: PlanRequestItem, by = olive()): Promise<string> => (await createAgentProposal(by, request(plan))).id;
const stored = async (id: string): Promise<PlanProposal> => PlanStored.parse(JSON.parse((await getAgentProposal(adam(), id)).payloadJson));
const queued = () => prisma.agentProposal.count({ where: { tenantId: A } });
const refusedAs = (reason: string, status = 409) => ({ status, details: expect.objectContaining({ reason }) });

/** What the workspace's module holds of a project, as counts. */
async function holds(projectId: string) {
    const where = { tenantId: A, projectId };
    const items = await prisma.workItem.findMany({ where, select: { id: true } });
    return {
        items: items.length,
        milestones: await prisma.milestone.count({ where }),
        links: await prisma.workItemRelation.count({ where: { tenantId: A, fromId: { in: items.map((i) => i.id) } } }),
        plans: await prisma.pmPlanResult.count({ where }),
    };
}
const NOTHING = { items: 0, milestones: 0, links: 0, plans: 0 };
/** The row still waits, unsigned, and the project is as it was. */
async function expectWaiting(id: string, projectId: string, there = NOTHING): Promise<void> {
    expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { status: true, createdEntityId: true } })).toEqual({ status: 'PENDING', createdEntityId: null });
    expect(await prisma.agentProposalApproval.count({ where: { proposalId: id } })).toBe(0);
    expect(await holds(projectId)).toEqual(there);
}

/** Two milestones, a tree of three levels, and links between them. */
const launch = (projectId: string, over: Partial<PlanRequestItem> = {}): PlanRequestItem => ({
    projectId,
    title: 'Пускане на портала',
    startOn: '2027-03-01',
    milestones: [{ key: 'm1', name: 'Beta' }, { key: 'm2', name: 'Launch' }],
    items: [
        item('b', { title: 'Tell customers', milestone: 'm2', days: 2, waitsFor: ['a'], estimate: 1 }),
        item('a', { title: 'Build the portal', milestone: 'm1', days: null, description: 'Sign in,\nand one list.' }),
        item('a1', { title: 'Проектиране', parent: 'a', days: 2, labels: ['Design'], estimate: 3 }),
        item('a2', { title: 'Develop', parent: 'a', days: null, waitsFor: ['a1'] }),
        item('a21', { title: 'Sign in', parent: 'a2', days: 2, estimate: '5' }),
    ],
    assumptions: ['Дизайнът е готов.'],
    openQuestions: ['Who signs it off?'],
    ...over,
});

describeFn('a plan of a project as one proposal', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `pm-plan-${SUITE}`, slug: `pm-plan-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role] of [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['nora', A, 'EDITOR'], ['bea', B, 'OWNER']] as Array<[string, string, Role]>) {
            const email = `pm-plan-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        teamId = (await createTeam(olive(), { name: 'Platform' })).id;
        await updateTeam(olive(), teamId, { estimateUnit: 'POINTS' });
        await setTeamWorkingCalendar(olive(), teamId, { timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] });
        await addTeamHolidays(olive(), teamId, { holidays: [{ day: '2027-03-03', name: 'Освобождение' }] });
        taskType = (await createWorkItemType(olive(), { name: 'Step' })).id;
        labels.design = (await createLabel(olive(), { name: 'Design', teamId })).id;
    });

    beforeEach(() => {
        mockOffered = true;
        mockToday = '2027-02-22';
        mockFailAtLink = 0;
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
        it('stores ids, positions and the team’s own days, over a weekend and a holiday, and writes nothing else', async () => {
            const projectId = await newProject('Portal');
            const before = await createWorkItem(olive(), { projectId, typeId: taskType, title: 'Sketch' });
            const plan = await stored(await propose(launch(projectId, { reliedOn: [before.key] })));

            expect(plan).toMatchObject({ project: { id: projectId, name: 'Portal' }, startDate: '2027-03-01', finishDate: '2027-03-09', wishedStart: '2027-03-01', estimateUnit: 'POINTS', warnings: [] });
            expect(plan.milestones).toEqual([
                { name: 'Beta', existingId: null, dueDate: '2027-03-05' },
                { name: 'Launch', existingId: null, dueDate: '2027-03-09' },
            ]);
            // Monday and Tuesday; Wednesday is a holiday, so Thursday and Friday; then Monday and Tuesday.
            expect(plan.items.map((i) => [i.title, i.parent, i.milestone, i.waitsFor, i.days, i.startDate, i.dueDate, i.estimate])).toEqual([
                ['Build the portal', null, 0, [], null, '2027-03-01', '2027-03-05', null],
                ['Проектиране', 0, 0, [], 2, '2027-03-01', '2027-03-02', 3],
                ['Develop', 0, 0, [1], null, '2027-03-04', '2027-03-05', null],
                ['Sign in', 2, 0, [], 2, '2027-03-04', '2027-03-05', 5],
                ['Tell customers', null, 1, [0], 2, '2027-03-08', '2027-03-09', 1],
            ]);
            expect(plan.items[1]).toMatchObject({ type: { id: taskType, name: 'Step' }, labels: [{ id: labels.design, name: 'Design' }] });
            expect(plan.reliedOn).toEqual([{ id: before.id, key: before.key, title: 'Sketch' }]);
            expect(await holds(projectId)).toEqual({ ...NOTHING, items: 1 });
        });

        it('names every fault at once: types, labels, estimates, items it cannot see, and what the types ask', async () => {
            const projectId = await newProject('Faults');
            const strict = (await createWorkItemType(olive(), { name: 'Incident' })).id;
            await setTypeField(olive(), strict, { field: 'description', requirement: 'REQUIRED' });
            const owned = (await createWorkItemType(olive(), { name: 'Owned' })).id;
            await setTypeField(olive(), owned, { field: 'assignee', requirement: 'REQUIRED' });
            const before = await queued();
            const refusal = propose({
                projectId,
                title: 'Faults',
                items: [
                    item('a', { type: 'Epic' }),
                    item('b', { labels: ['Design', 'Nowhere'] }),
                    item('c', { estimate: 2.5 }),
                    item('d', { type: 'incident' }),
                    item('e', { type: 'Owned' }),
                    item('f', { type: 'Owned' }),
                ],
                reliedOn: ['ZZZ-1'],
            });
            await expect(refusal).rejects.toMatchObject(refusedAs(PM_PLAN_INVALID, 400));
            const said = String(await refusal.catch((e: Error) => e.message));
            expect(said).toMatch(/a: there is no type "Epic"\. The types are .*Step/);
            expect(said).toMatch(/b: there is no label "Nowhere"\. The labels are Design/);
            expect(said).toContain('c: its estimate is not a number of points');
            expect(said).toMatch(/d: the type Incident needs [^.]*\. Fill that in\./);
            expect(said).toMatch(/e, f: the type Owned needs [^.]*, which a plan cannot fill\./);
            expect(said).toContain('"ZZZ-1", which is not a work item you can see');
            expect(await queued()).toBe(before);
        });

        it('refuses an archived project and a wished start that has passed', async () => {
            const projectId = await newProject('Closed');
            await expect(propose(launch(projectId, { startOn: '2027-02-19' }))).rejects.toMatchObject({ status: 400, message: expect.stringContaining('today is 2027-02-22') });
            await setProjectArchived(olive(), projectId, true);
            await expect(propose(launch(projectId))).rejects.toMatchObject({ message: expect.stringMatching(/archived/i) });
        });

        it('is refused to everybody while this release only reads plans', async () => {
            const projectId = await newProject('Not offered');
            const before = await queued();
            mockOffered = false;
            await expect(propose(launch(projectId))).rejects.toMatchObject(refusedAs(MODULE_PROPOSALS_NOT_AVAILABLE, 400));
            expect(await queued()).toBe(before);
        });
    });

    describe('approving', () => {
        it('shows the reviewer the whole plan, and makes all of it as them, marked as an agent’s, once', async () => {
            const projectId = await newProject('Ledger');
            const beta = await createMilestone(olive(), projectId, { name: 'beta', dueDate: '2027-03-02' });
            const id = await propose(launch(projectId));
            // A plan written by the release after is read, decided and made by this one.
            mockOffered = false;
            const plan = await stored(id);
            // The project's own milestone keeps its name and its day, and the plan is said to miss it, by the item that is work.
            expect(plan.milestones[0]).toEqual({ name: 'beta', existingId: beta.id, dueDate: '2027-03-02' });
            expect(plan.warnings).toEqual([{ code: 'AFTER_MILESTONE_DUE', date: '2027-03-02', items: [3], milestone: 0 }]);

            const diff = (await buildProposalDiffs(adam(), [await getAgentProposal(adam(), id)])).get(id)!;
            expect(diff).toMatchObject({ status: 'CREATE', modulePreview: { module: 'PM', action: 'plan', payload: plan } });
            expect(diff.fields.find((f) => f.field === 'items')?.after).toContain('Проектиране');

            const outcome = await approveAgentProposal(adam(), id);
            expect(outcome).toMatchObject({ status: 'ACCEPTED', createdEntityId: projectId });
            expect(await holds(projectId)).toEqual({ items: 5, milestones: 2, links: 2, plans: 1 });

            const rows = await prisma.workItem.findMany({ where: { tenantId: A, projectId }, orderBy: { number: 'asc' } });
            const milestones = await listMilestones(olive(), projectId);
            expect(milestones.map((m) => [m.name, m.dueDate])).toEqual([['beta', '2027-03-02'], ['Launch', '2027-03-09']]);
            const at = new Map(rows.map((r, i) => [r.id, i]));
            const where = new Map(milestones.map((m, i) => [m.id, i]));
            const day = (d: Date | null) => d?.toISOString().slice(0, 10);
            expect(rows.map((r) => [r.title, r.parentId && at.get(r.parentId), r.milestoneId && where.get(r.milestoneId), day(r.startDate), day(r.dueDate), r.estimatePoints])).toEqual(
                plan.items.map((i) => [i.title, i.parent, i.milestone, i.startDate, i.dueDate, i.estimate]),
            );
            expect(rows.every((r) => r.createdByUserId === users.adam && r.assigneeId === null)).toBe(true);
            const links = await prisma.workItemRelation.findMany({ where: { tenantId: A, fromId: { in: rows.map((r) => r.id) } } });
            expect(links.map((l) => [l.type, at.get(l.fromId), at.get(l.toId)]).sort()).toEqual([['BLOCKS', 0, 4], ['BLOCKS', 1, 2]]);
            expect(await getWorkItem(olive(), rows[1]!.id)).toMatchObject({ labels: [expect.objectContaining({ id: labels.design })] });

            const result = await prisma.pmPlanResult.findUniqueOrThrow({ where: { tenantId_proposalId: { tenantId: A, proposalId: id } }, include: { records: true } });
            expect(result).toMatchObject({ projectId, itemCount: 5, milestoneCount: 1, linkCount: 2 });
            // The milestone that was there is not one this plan made.
            expect(result.records.map((r) => r.workItemId ?? r.milestoneId).sort()).toEqual([...rows.map((r) => r.id), milestones[1]!.id].sort());

            const trail = await prisma.auditLog.findMany({ where: { tenantId: A, userId: users.adam, entityId: { in: [projectId, milestones[1]!.id, ...rows.map((r) => r.id)] } } });
            expect(trail.filter((r) => r.action === 'PROJECT_PLAN_APPLIED')).toHaveLength(1);
            // Each of the seven has a row that says it came from this proposal.
            const from = trail.filter((r) => JSON.stringify(r.metadataJson).includes('"via":"agent-proposal"') && JSON.stringify(r.metadataJson).includes(id));
            expect(new Set(from.map((r) => r.entityId)).size).toBe(7);

            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 400 });
            expect(await makeProposedPlan(adam(), plan, id)).toBe(projectId);
            expect(await holds(projectId)).toEqual({ items: 5, milestones: 2, links: 2, plans: 1 });
        });

        it('makes one plan of two approvals at the same moment', async () => {
            const projectId = await newProject('Twice');
            const plan = await stored(await propose(launch(projectId)));
            expect(await Promise.all([1, 2, 3].map(() => makeProposedPlan(adam(), plan, 'one-proposal')))).toEqual([projectId, projectId, projectId]);
            expect(await holds(projectId)).toEqual({ items: 5, milestones: 2, links: 2, plans: 1 });
        });

        it('leaves nothing of a plan whose last link fails, and makes it whole when tried again', async () => {
            const projectId = await newProject('Broken off');
            const id = await propose(launch(projectId));
            mockFailAtLink = 2;
            await expect(approveAgentProposal(adam(), id)).rejects.toThrow('The database went away.');
            expect(await holds(projectId)).toEqual(NOTHING);
            expect(await prisma.pmPlanResultRecord.count({ where: { tenantId: A, planResult: { proposalId: id } } })).toBe(0);
            // The queue keeps the claim of a write that broke off, for a person to look at, as for every proposal.
            expect(await makeProposedPlan(adam(), await stored(id), id)).toBe(projectId);
            expect(await holds(projectId)).toEqual({ items: 5, milestones: 2, links: 2, plans: 1 });
        });

        it('rejecting makes nothing', async () => {
            const projectId = await newProject('Rejected');
            const id = await propose(launch(projectId));
            await rejectAgentProposal(adam(), id);
            expect(await holds(projectId)).toEqual(NOTHING);
        });

        it('is decided on the assistant’s card by who asked, and leads to the project', async () => {
            const projectId = await newProject('Asked');
            const nora = as('nora', 'MEMBER', 'EDITOR');
            const { id } = await createAgentProposal(nora, request(launch(projectId), { askedInAssistant: true }));
            const [waiting] = (await getSuggestions(nora, [id])).suggestions;
            expect(waiting).toMatchObject({ state: 'WAITING', mayDecide: true, made: false, item: null, project: { id: projectId, name: 'Asked' }, review: { diff: { modulePreview: { action: 'plan' } } } });
            const [done] = (await decideSuggestion(nora, id, 'approve')).suggestions;
            expect(done).toMatchObject({ state: 'APPROVED', made: true, item: null, project: { id: projectId } });
            expect(await holds(projectId)).toEqual({ items: 5, milestones: 2, links: 2, plans: 1 });
        });
    });

    describe('what changed in between', () => {
        it('an archived project refuses it, and takes it once it is open again', async () => {
            const projectId = await newProject('Archived later');
            const id = await propose(launch(projectId));
            await setProjectArchived(olive(), projectId, true);
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 409 });
            await expectWaiting(id, projectId);
            await setProjectArchived(olive(), projectId, false);
            expect((await approveAgentProposal(adam(), id)).createdEntityId).toBe(projectId);
        });

        it('a field made required refuses it by name, and takes it once it is optional again', async () => {
            const projectId = await newProject('Required later');
            const id = await propose(launch(projectId));
            const field = await createCustomField(olive(), projectId, { name: 'Поръчка', type: 'TEXT' });
            const set = (requirement: 'REQUIRED' | 'OPTIONAL') => setProjectTypeField(olive(), projectId, { typeId: taskType, customFieldId: field.id, requirement });
            await set('REQUIRED');
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_PLAN_OUTDATED), message: expect.stringContaining('Поръчка') });
            await expectWaiting(id, projectId);
            await expect(propose(launch(projectId))).rejects.toMatchObject({ message: expect.stringMatching(/Поръчка, which a plan cannot fill/) });
            await set('OPTIONAL');
            expect((await approveAgentProposal(adam(), id)).createdEntityId).toBe(projectId);
        });

        it('a hidden field, a lost label, another unit, a taken or lost milestone each refuse it', async () => {
            const type = (await createWorkItemType(olive(), { name: 'Passing' })).id;
            const passing = await createLabel(olive(), { name: 'Passing', teamId });
            const cases: Array<[name: string, plan: Partial<PlanRequestItem>, change: (projectId: string) => Promise<unknown>, says: RegExp]> = [
                ['Hides', { items: [item('a', { type: 'Passing', description: 'Here.' })], milestones: [] }, () => setTypeField(olive(), type, { field: 'description', requirement: 'HIDDEN' }), /no longer have these fields/],
                ['Label', { items: [item('a', { labels: ['Passing'] })], milestones: [] }, () => deleteLabel(olive(), passing.id), /label Passing/],
                ['Taken', {}, (projectId) => createMilestone(olive(), projectId, { name: 'Launch' }), /now has a milestone Launch/],
                ['Unit', {}, () => updateTeam(olive(), teamId, { estimateUnit: 'HOURS' }), /no longer estimates/],
            ];
            for (const [name, plan, change, says] of cases) {
                const projectId = await newProject(name);
                const id = await propose(launch(projectId, plan));
                await change(projectId);
                await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_PLAN_OUTDATED), message: expect.stringMatching(says) });
                await expectWaiting(id, projectId, name === 'Taken' ? { ...NOTHING, milestones: 1 } : NOTHING);
            }
            await updateTeam(olive(), teamId, { estimateUnit: 'POINTS' });

            const projectId = await newProject('Lost');
            const milestone = await createMilestone(olive(), projectId, { name: 'Launch' });
            const id = await propose(launch(projectId));
            await deleteMilestone(olive(), projectId, milestone.id);
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_PLAN_OUTDATED), message: expect.stringContaining('no longer has the milestone Launch') });
            await expectWaiting(id, projectId);
        });

        it('a due date moved before the plan ends refuses it, unless the plan was shown to miss that day', async () => {
            const projectId = await newProject('Sooner');
            const beta = await createMilestone(olive(), projectId, { name: 'Beta', dueDate: '2027-03-05' });
            await updateProject(olive(), projectId, { dueDate: '2027-03-09' });
            const id = await propose(launch(projectId));
            // Everything ends in time, so the card says nothing against it.
            expect((await stored(id)).warnings).toEqual([]);
            const there = { ...NOTHING, milestones: 1 };

            await updateProject(olive(), projectId, { dueDate: '2027-03-08' });
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_PLAN_OUTDATED), message: expect.stringContaining('project is now due on 2027-03-08') });
            await expectWaiting(id, projectId, there);
            await updateProject(olive(), projectId, { dueDate: '2027-03-31' });

            await updateMilestone(olive(), projectId, beta.id, { dueDate: '2027-03-04' });
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_PLAN_OUTDATED), message: expect.stringContaining('milestone Beta is now due on 2027-03-04') });
            await expectWaiting(id, projectId, there);

            // One proposed now says it on its card, and whoever reads that may approve it.
            const told = await propose(launch(projectId));
            expect((await stored(told)).warnings).toEqual([{ code: 'AFTER_MILESTONE_DUE', date: '2027-03-04', items: [3], milestone: 0 }]);
            expect((await approveAgentProposal(adam(), told)).createdEntityId).toBe(projectId);
        });

        it('its first item’s last day is the last day to approve it', async () => {
            const projectId = await newProject('Late');
            const id = await propose(launch(projectId));
            mockToday = '2027-03-03';
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ ...refusedAs(PM_PLAN_DATES_PASSED), message: expect.stringContaining('1.1 Проектиране was to be done by 2027-03-02') });
            await expectWaiting(id, projectId);
            mockToday = '2027-03-02';
            expect((await approveAgentProposal(adam(), id)).createdEntityId).toBe(projectId);
        });
    });

    describe('whose it is', () => {
        it('an approver needs the key of everything a plan makes', async () => {
            const projectId = await newProject('Keys');
            const id = await propose(launch(projectId));
            await expect(approveAgentProposal(as('nora', 'VIEWER', 'ADMIN'), id)).rejects.toMatchObject(refusedAs(MODULE_PROPOSAL_APPROVER_NEEDS_KEY, 403));
            for (const [domain, key] of [['pm_work_items', 'create'], ['pm_work_items', 'edit'], ['pm_projects', 'edit']] as const) {
                const without = adam();
                const permissions = structuredClone(without.appPermissions) as unknown as Record<string, Record<string, boolean>>;
                permissions[domain]![key] = false;
                const ctx = { ...without, appPermissions: permissions as never };
                await expect(approveAgentProposal(ctx, id)).rejects.toMatchObject(refusedAs(MODULE_PROPOSAL_APPROVER_NEEDS_KEY, 403));
                // The write asks again, whoever calls it.
                await expect(makeProposedPlan(ctx, await stored(id), id)).rejects.toMatchObject({ status: 403 });
            }
            await expectWaiting(id, projectId);
        });

        it('another workspace proposes for none of its projects, sees none of its plans and makes none', async () => {
            const projectId = await newProject('Ours');
            const id = await propose(launch(projectId));
            await expect(propose(launch(projectId), bea())).rejects.toMatchObject({ status: 404 });
            expect((await listAgentProposals(bea(), {})).map((p) => p.id)).not.toContain(id);
            await expect(approveAgentProposal(bea(), id)).rejects.toMatchObject({ status: 404 });
            await expect(makeProposedPlan(bea(), await stored(id), id)).rejects.toMatchObject({ status: 404 });
            await expectWaiting(id, projectId);

            await approveAgentProposal(adam(), id);
            const seen = (ctx: RequestContext) => runInPmContext(ctx, async (db) => [await db.pmPlanResult.count({ where: { proposalId: id } }), await db.pmPlanResultRecord.count({ where: { planResult: { proposalId: id } } })]);
            expect(await seen(adam())).toEqual([1, 7]);
            expect(await seen(bea())).toEqual([0, 0]);
            // Nor can it write one that names this workspace, or this workspace's project.
            for (const tenantId of [A, B]) {
                await expect(runInPmContext(bea(), (db) => db.pmPlanResult.create({ data: { tenantId, proposalId: `p-${tenantId}`, projectId, itemCount: 0, milestoneCount: 0, linkCount: 0 } }))).rejects.toThrow();
            }
        });
    });

    it('the largest plan is clean to the guard and made well inside its bound', async () => {
        const projectId = await newProject('Largest');
        const words = [
            ['Свържете се с клиента и потвърдете датите', 'Клиентът изпраща списък на хората, които ще работят с портала.\nБез него не можем да започнем.'],
            ['Review the sign-in flow with the security team', 'Go through /auth/refresh and the password rules. Write down what has to change before the beta, and who signs it off.'],
        ];
        // Ten milestones of six items each: two at the top, the first with a sub-item that has three of its own.
        const items = Array.from({ length: PLAN_LIMITS.milestones }, (_, m): Item[] => {
            const k = (n: number) => `m${m}-${n}`;
            const text = (n: number) => ({ title: `${words[(m + n) % 2]![0]} ${m}.${n}`, description: words[(m + n) % 2]![1], labels: ['Design'], estimate: 3 });
            const earlier = m > 0 ? [`m${m - 1}-5`] : [];
            return [
                item(k(0), { ...text(0), milestone: `m${m}`, days: null, waitsFor: earlier }),
                item(k(1), { ...text(1), parent: k(0), days: null, waitsFor: earlier }),
                item(k(2), { ...text(2), parent: k(1), days: 2, waitsFor: earlier }),
                item(k(3), { ...text(3), parent: k(1), days: 3, waitsFor: [k(2), ...earlier] }),
                item(k(4), { ...text(4), parent: k(1), days: 1, waitsFor: [k(2), k(3), ...earlier] }),
                item(k(5), { ...text(5), milestone: `m${m}`, days: 2, waitsFor: [k(0), k(1), ...(m > 4 ? earlier : [])] }),
            ];
        }).flat();
        const links = items.reduce((sum, i) => sum + (i.waitsFor?.length ?? 0), 0);
        const id = await propose({ projectId, title: 'Largest', milestones: Array.from({ length: PLAN_LIMITS.milestones }, (_, m) => ({ key: `m${m}`, name: `Етап ${m + 1}` })), items, assumptions: ['Екипът е на разположение през целия период.'], openQuestions: ['Who approves the budget?'] });
        expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { guardVerdict: true, status: true } })).toEqual({ guardVerdict: 'CLEAN', status: 'PENDING' });

        const started = performance.now();
        await approveAgentProposal(adam(), id);
        const took = performance.now() - started;
        process.stdout.write(`\n[7.1a] ${items.length} items, ${links} links approved in ${Math.round(took)} ms\n`);
        expect([items.length, links]).toEqual([PLAN_LIMITS.items, PLAN_LIMITS.links]);
        expect(await holds(projectId)).toEqual({ items: PLAN_LIMITS.items, milestones: PLAN_LIMITS.milestones, links, plans: 1 });
        // The transaction may take 60 seconds; half of that would already be a reason to look.
        expect(took).toBeLessThan(30_000);
    });
});
