/**
 * What an agent proposes in the PM module, through the ONE proposal queue
 * (Islestone module 6.2b; its ADR 0003 sections 4 and 8, owner decision 77).
 * The REAL `/api/mcp` route with a REAL agent-bound key proposes, and a person
 * decides:
 *
 *   1. PROPOSING queues a pending row and writes nothing; the reviewer reads
 *      names, and a change as what the item holds beside what is proposed. A
 *      key limited to a project proposes there alone, and a key that may only
 *      read proposes nothing.
 *   2. WHAT THE WRITE WOULD REFUSE is refused to the agent, by name: a required
 *      field left empty, an archived project, a person who is no member, a
 *      change that changes nothing, a formatted description.
 *   3. APPROVING makes it as the approver, once, and the audit trail says it
 *      came from a proposal; its text mentions nobody.
 *   4. A CHANGE WHOSE VALUES MOVED SINCE is refused as stale before the
 *      approval is recorded, so the row waits; anything else about the item may
 *      have changed.
 *   5. A PERSON WITHOUT A ROLE IN THE MODULE reads, counts and decides none of
 *      its proposals, and one without the write's key may not approve it.
 */
import { PrismaClient, type CustomFieldType, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import type { RequestContext } from '@/app-layer/types';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import {
    approveAgentProposal,
    bulkRejectAgentProposals,
    countAgentProposalsAwaitingReview,
    getAgentProposal,
    listAgentProposals,
    MODULE_PROPOSAL_APPROVER_NEEDS_KEY,
    rejectAgentProposal,
} from '@/app-layer/usecases/agent-proposals';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { overtakenProposals } from '@/app-layer/usecases/module-proposal-overtaken';
import { PM_PROPOSAL_STALE, readWorkItemChangeProposal, readWorkItemProposal } from '@/app-layer/usecases/pm/agent-proposals';
import { AGENT_SETUP_GOALS, getAgentWorkItem, getAgentWorkSetup } from '@/app-layer/usecases/pm/agent-reads';
import { createCustomField, listCustomFields, setWorkItemCustomFieldValue, updateCustomField, updateCustomFieldOption } from '@/app-layer/usecases/pm/custom-field';
import { createCycle, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { setProjectTypeField, setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createFirm, updateFirm } from '@/app-layer/usecases/pm/firms';
import { createGoal, setGoalArchived } from '@/app-layer/usecases/pm/goal';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, getWorkItem, setWorkItemState, setWorkItemWaitingOn, updateWorkItem, type WaitingOnInput } from '@/app-layer/usecases/pm/work-item';
import { addComment, addWatcher, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { setWorkItemEstimate } from '@/app-layer/usecases/pm/work-item-estimate';
import { setWorkItemGoal } from '@/app-layer/usecases/pm/work-item-goal';
import { setWorkItemLabels } from '@/app-layer/usecases/pm/work-item-labels';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { createWorkItemType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { MCP_MODULE_PROPOSE_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { runProposeTool } from '@/lib/mcp/tools/propose-tools';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { DESCRIPTION_BEFORE_MAX } from '@/lib/modules/pm/agent-proposals';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-prp-a-${SUITE}`;
const B = `pm-prp-b-${SUITE}`;
const TENANTS = [A, B];
/** The module's proposing tools that are open: one behind a skill waits for its record (`pm-plan-tool.test.ts`, `pm-answer-drafting.test.ts`). */
const TOOLS = MCP_MODULE_PROPOSE_TOOL_NAMES.PM.filter(toolMounted);
const PROPOSES = ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A new cycle must end today or later, so these are counted from today, never written as dates. */
const dayFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const FIRST_CYCLE = { startsOn: dayFromNow(4), endsOn: dayFromNow(17) };
const SECOND_CYCLE = { startsOn: dayFromNow(18), endsOn: dayFromNow(31) };

const users: Record<string, string> = {};
let agentId = '';
let orgId = '';
let teamId = '';
let otherTeamId = '';
let typeId = '';
const project: Record<string, string> = {};

function as(key: string, tenantId = A, pmRole: string | null = 'OWNER', inflectRole: Role = 'OWNER'): RequestContext {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
/** The person the agent acts for, and the one who decides. */
const olive = () => as('olive');
const adam = () => as('adam', A, 'ADMIN', 'ADMIN');

async function mint(scopes: string[] = PROPOSES, projectIds?: string[]): Promise<string> {
    const input = { name: `agent key ${randomUUID().slice(0, 6)}`, scopes, agentId, ...(projectIds ? { moduleLimits: { PM: { projectIds } } } : {}) };
    return (await createApiKey(olive(), input as never)).plaintext;
}

interface Reply {
    result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string }> };
    error?: { code: number; message: string };
}
async function rpc(token: string, method: string, params?: unknown): Promise<Reply> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    const res = await POST(req, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    return (await res.json()) as Reply;
}
const send = (token: string, name: string, ...items: unknown[]) => rpc(token, 'tools/call', { name, arguments: { items } });
/** The ids a tool queued; a refusal is a test failure that says why. */
async function propose(token: string, name: string, ...items: unknown[]): Promise<string[]> {
    const reply = await send(token, name, ...items);
    if (reply.error || reply.result?.isError) throw new Error(`${name}: ${JSON.stringify(reply)}`);
    return (JSON.parse(reply.result!.content![0]!.text) as { proposalIds: string[] }).proposalIds;
}
/** What the agent was told; nothing was queued. */
async function refusal(token: string, name: string, item: unknown): Promise<string> {
    const before = await prisma.agentProposal.count({ where: { tenantId: A } });
    const reply = await send(token, name, item);
    expect(reply.error !== undefined || reply.result?.isError === true).toBe(true);
    expect(await prisma.agentProposal.count({ where: { tenantId: A } })).toBe(before);
    return JSON.stringify(reply);
}
async function shown(id: string, by = adam()) {
    const diff = (await buildProposalDiffs(by, [await getAgentProposal(by, id)])).get(id)!;
    return { status: diff.status, lines: diff.fields.map((f) => [f.field, f.before, f.after, f.changed]) };
}
/** The row still waits, unsigned. */
async function expectWaiting(id: string): Promise<void> {
    const row = await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { status: true, createdEntityId: true } });
    expect(row).toEqual({ status: 'PENDING', createdEntityId: null });
    expect(await prisma.agentProposalApproval.count({ where: { proposalId: id } })).toBe(0);
}
/** The trail says who made it, and from which proposal. */
async function cameFrom(workItemId: string, proposalId: string): Promise<boolean> {
    const rows = await prisma.auditLog.findMany({ where: { tenantId: A, userId: users.adam }, select: { entityId: true, metadataJson: true, detailsJson: true } });
    return rows.map((r) => JSON.stringify(r)).some((r) => r.includes(workItemId) && r.includes('"via":"agent-proposal"') && r.includes(proposalId));
}
const newItem = (title: string, over: Record<string, unknown> = {}) => createWorkItem(olive(), { projectId: project.one!, typeId, title, ...over });
const versionOf = async (id: string) => (await getWorkItem(olive(), id)).version;
const nameOf = (key: string) => `prp ${key}`;

describeFn('what an agent proposes in the PM module', () => {
    let token = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `pm-prp-${SUITE}`, slug: `pm-prp-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role] of [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['nora', A, 'ADMIN'], ['bea', B, 'OWNER']] as Array<[string, string, Role]>) {
            const email = `pm-prp-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: nameOf(key) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Helper host ${SUITE}`, ownerUserId: users.olive! } });
        agentId = (
            await prisma.registeredAgent.create({
                data: {
                    tenantId: A,
                    aiSystemId: aiSystem.id,
                    name: `Helper ${SUITE}`,
                    autonomyLevel: 2,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: users.olive!,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            })
        ).id;
        await prisma.registeredAgentTool.createMany({ data: TOOLS.map((toolName) => ({ tenantId: A, agentId, toolName, grantedByUserId: users.olive! })) });
        teamId = (await createTeam(olive(), { name: 'Platform' })).id;
        otherTeamId = (await createTeam(olive(), { name: 'Finance' })).id;
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
        project.one = (await createProject(olive(), { teamId, name: 'Ledger', keyPrefix: 'PRA' })).id;
        project.two = (await createProject(olive(), { teamId: otherTeamId, name: 'Audit file', keyPrefix: 'PRB' })).id;
        token = await mint();
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: { in: TENANTS } } };
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.agentProposalApproval.deleteMany(mine);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.tenantApiKey.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.customFieldValue.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
    });

    it('a new work item waits for a person, who reads names; approving makes it as theirs, once', async () => {
        const parent = await newItem('Close the year');
        const [id] = await propose(token, 'pm_propose_work_item', {
            projectId: project.one,
            typeId,
            title: 'Reconcile December',
            description: 'Two lines.\nAsk @nora about the bank.',
            priority: 'HIGH',
            assigneeId: users.adam,
            parent: parent.key,
            dueDate: '2027-01-15',
        });
        expect(await prisma.workItem.count({ where: { tenantId: A, title: 'Reconcile December' } })).toBe(0);
        const type = (await listWorkItemTypes(olive()))[0]!.name;
        expect(await shown(id!)).toEqual({
            status: 'CREATE',
            lines: [
                ['title', null, 'Reconcile December', true],
                ['project', null, 'Ledger', true],
                ['type', null, type, true],
                ['priority', null, 'HIGH', true],
                ['assignee', null, nameOf('adam'), true],
                ['parent', null, `${parent.key} Close the year`, true],
                ['dueDate', null, '2027-01-15', true],
                ['description', null, 'Two lines.\nAsk @nora about the bank.', true],
            ],
        });

        const outcome = await approveAgentProposal(adam(), id!);
        expect(outcome.status).toBe('ACCEPTED');
        const made = await getWorkItem(olive(), outcome.createdEntityId!);
        expect(made).toMatchObject({ title: 'Reconcile December', priority: 'HIGH', dueDate: '2027-01-15', assigneeId: users.adam, parentId: parent.id });
        expect(await runInPmContext(adam(), (db) => PmProposalResultRepository.find(db, adam(), id!))).toEqual({ workItemId: made.id, commentId: null });
        expect(await runInPmContext(as('bea', B), (db) => PmProposalResultRepository.find(db, as('bea', B), id!))).toBeNull();

        // A retried apply makes no second item, and a second approval is refused.
        const stored = JSON.parse((await getAgentProposal(adam(), id!)).payloadJson);
        await expect(moduleProposalAction('PM', 'work_item')!.apply(adam(), stored, { proposalId: id! })).resolves.toEqual({ entityId: made.id });
        await expect(approveAgentProposal(adam(), id!)).rejects.toThrow(/already ACCEPTED/);
        expect(await prisma.workItem.count({ where: { tenantId: A, title: 'Reconcile December' } })).toBe(1);

        expect(await cameFrom(made.id, id!)).toBe(true);
    });

    it('a change shows both sides, and is made as the approver though something else moved meanwhile', async () => {
        const item = await newItem('Draft the letter', { priority: 'LOW', dueDate: '2027-02-01' });
        const [id] = await propose(token, 'pm_propose_work_item_change', { workItem: item.key, title: 'Send the letter', dueDate: null, priority: 'LOW' });
        expect(await shown(id!)).toEqual({
            status: 'UPDATE',
            lines: [
                ['workItem', `${item.key} Draft the letter`, `${item.key} Draft the letter`, false],
                ['title', 'Draft the letter', 'Send the letter', true],
                ['dueDate', '2027-02-01', null, true],
            ],
        });
        await assignWorkItem(olive(), item.id, { assigneeId: users.nora! }, await versionOf(item.id));

        expect((await approveAgentProposal(adam(), id!)).createdEntityId).toBe(item.id);
        expect(await getWorkItem(olive(), item.id)).toMatchObject({ title: 'Send the letter', dueDate: null, priority: 'LOW', assigneeId: users.nora });

        const moved = (await getWorkItem(olive(), item.id)).state;
        const next = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } });
        const [status] = await propose(token, 'pm_propose_work_item_change', { workItem: item.id, statusId: next.id });
        expect((await shown(status!)).lines[1]).toEqual(['status', moved.name, next.name, true]);
        await approveAgentProposal(adam(), status!);
        expect((await getWorkItem(olive(), item.id)).state.id).toBe(next.id);
    });

    it('a change whose values moved since is refused before it is signed, and waits to be rejected', async () => {
        const item = await newItem('Book the room');
        const [change] = await propose(token, 'pm_propose_work_item_change', { workItem: item.key, title: 'Book the hall' });
        const [assignment] = await propose(token, 'pm_propose_assignment', { workItem: item.key, assigneeId: users.adam });
        await updateWorkItem(olive(), item.id, { title: 'Book the small room' }, await versionOf(item.id));
        await assignWorkItem(olive(), item.id, { assigneeId: users.nora! }, await versionOf(item.id));

        for (const [id, field] of [[change!, 'title'], [assignment!, 'assignee']] as const) {
            await expect(approveAgentProposal(adam(), id)).rejects.toMatchObject({ status: 409, details: { reason: PM_PROPOSAL_STALE, fields: [field] } });
            await expectWaiting(id);
            await rejectAgentProposal(adam(), id);
        }
        expect(await getWorkItem(olive(), item.id)).toMatchObject({ title: 'Book the small room', assigneeId: users.nora });

        // Moved between the check and the write: the write asks again, with the item held, and nothing is overwritten.
        const [late] = await propose(token, 'pm_propose_work_item_change', { workItem: item.key, title: 'Book the hall', priority: 'HIGH' });
        const stored = JSON.parse((await getAgentProposal(adam(), late!)).payloadJson);
        await updateWorkItem(olive(), item.id, { title: 'Book the garden' }, await versionOf(item.id));
        await expect(moduleProposalAction('PM', 'work_item_change')!.apply(adam(), stored, { proposalId: late! })).rejects.toMatchObject({ details: { reason: PM_PROPOSAL_STALE, fields: ['title'] } });
        expect(await getWorkItem(olive(), item.id)).toMatchObject({ title: 'Book the garden', priority: 'NONE' });
        await rejectAgentProposal(adam(), late!);

        // Somebody made the same change by hand: approving it is done, and writes nothing.
        const [same] = await propose(token, 'pm_propose_work_item_change', { workItem: item.key, title: 'Book the hall' });
        await updateWorkItem(olive(), item.id, { title: 'Book the hall' }, await versionOf(item.id));
        const version = await versionOf(item.id);
        await approveAgentProposal(adam(), same!);
        expect(await versionOf(item.id)).toBe(version);

        // The item is gone: refused, and the row waits.
        const [gone] = await propose(token, 'pm_propose_comment', { workItem: item.key, comment: 'Which floor?' });
        await deleteWorkItem(olive(), item.id);
        await expect(approveAgentProposal(adam(), gone!)).rejects.toMatchObject({ status: 404 });
        await expectWaiting(gone!);
    });

    it('a refusal of what nobody could approve any more is told apart from one of its quality (H7)', async () => {
        const [stands, moves, goes] = [await newItem('Order the chairs'), await newItem('Order the tables'), await newItem('Order the lamps')];
        const ask = async (workItem: string) => (await propose(token, 'pm_propose_work_item_change', { workItem, title: 'Order nothing' }))[0]!;
        const first = [await ask(stands.key), await ask(moves.key), await ask(goes.key)];
        const second = [await ask(stands.key), await ask(moves.key), await ask(goes.key)];
        const third = await ask(moves.key);
        await updateWorkItem(olive(), moves.id, { title: 'Order the desks' }, await versionOf(moves.id));
        await deleteWorkItem(olive(), goes.id);

        for (const id of first) await rejectAgentProposal(adam(), id);
        expect((await bulkRejectAgentProposals(adam(), second)).rejected).toHaveLength(3);
        // Whoever may not approve it cannot say how the record stands: an ordinary refusal.
        await rejectAgentProposal(as('nora', A, 'VIEWER', 'ADMIN'), third);
        const rows = await prisma.agentProposal.findMany({ where: { id: { in: [...first, ...second, third] } }, select: { id: true, status: true, overtaken: true } });
        const of = (ids: string[]) => ids.map((id) => rows.find((r) => r.id === id)).map((r) => [r!.status, r!.overtaken]);
        const told = [['REJECTED', false], ['REJECTED', true], ['REJECTED', true]];
        expect(of(first)).toEqual(told);
        expect(of(second)).toEqual(told);
        expect(of([third])).toEqual([['REJECTED', false]]);

        // It could not be asked: the refusal goes through, and counts as an ordinary one.
        const last = await ask(stands.key);
        const lost = jest.spyOn(WorkItemRepository, 'getById').mockRejectedValue(new Error('the connection was lost'));
        try {
            expect(await overtakenProposals(adam(), [await getAgentProposal(adam(), last)])).toEqual(new Set());
            expect(lost).toHaveBeenCalled();
            await rejectAgentProposal(adam(), last);
        } finally {
            lost.mockRestore();
        }
        expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id: last }, select: { status: true, overtaken: true } })).toEqual({ status: 'REJECTED', overtaken: false });
    });

    describe('whose hand overtook it says whether a refusal is a word on the proposal (H7)', () => {
        const change = async (workItem: string, to: object) => (await propose(token, 'pm_propose_work_item_change', { workItem, ...to }))[0]!;
        const give = async (workItem: string, to: string) => (await propose(token, 'pm_propose_assignment', { workItem, assigneeId: to }))[0]!;
        const rename = async (ctx: RequestContext, id: string, title: string) => updateWorkItem(ctx, id, { title }, await versionOf(id));
        const overtakenFor = async (ctx: RequestContext, ids: string[]) => {
            expect((await bulkRejectAgentProposals(ctx, ids)).rejected).toHaveLength(ids.length);
            const rows = await prisma.agentProposal.findMany({ where: { id: { in: ids } }, select: { id: true, overtaken: true } });
            return ids.map((id) => rows.find((r) => r.id === id)!.overtaken);
        };

        it('one where the refuser set just that to something else, and none where somebody else did', async () => {
            const [named, given, moved] = [await newItem('Order the shelves'), await newItem('Order the rugs'), await newItem('Order the bins')];
            const stateIn = (category: 'STARTED' | 'DONE') => prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category } });
            const [started, done] = [await stateIn('STARTED'), await stateIn('DONE')];
            const ask = async () => [await change(named.key, { title: 'Order nothing' }), await give(given.key, users.nora!), await change(moved.key, { statusId: done.id })];
            const [mine, theirs] = [await ask(), await ask()];
            await rename(adam(), named.id, 'Order the cupboards');
            await assignWorkItem(adam(), given.id, { assigneeId: users.olive! }, await versionOf(given.id));
            await setWorkItemState(adam(), moved.id, { stateId: started.id }, await versionOf(moved.id));
            expect(await overtakenFor(adam(), mine)).toEqual([false, false, false]);
            expect(await overtakenFor(olive(), theirs)).toEqual([true, true, true]);
        });

        it('none where the refuser touched something else of the item, or an agent’s proposal that they approved overtook it', async () => {
            const [touched, twice] = [await newItem('Order the lamps'), await newItem('Order the desks')];
            const first = await change(touched.key, { title: 'Order nothing' });
            const [worse, better] = [await change(twice.key, { title: 'Order a desk' }), await change(twice.key, { title: 'Order six desks' })];
            await updateWorkItem(adam(), touched.id, { priority: 'LOW' }, await versionOf(touched.id));
            await rename(olive(), touched.id, 'Order twelve lamps');
            await approveAgentProposal(adam(), better);
            expect(await overtakenFor(adam(), [first, worse])).toEqual([true, true]);
        });

        it('none where the item reads as proposed already, by whoever’s hand, or is gone', async () => {
            const [named, given, gone] = [await newItem('Order the vases'), await newItem('Order the plants'), await newItem('Order the clocks')];
            const asked = [await change(named.key, { title: 'Order two vases' }), await give(given.key, users.nora!), await change(gone.key, { title: 'Order nothing' })];
            await rename(adam(), named.id, 'Order two vases');
            await assignWorkItem(olive(), given.id, { assigneeId: users.nora! }, await versionOf(given.id));
            await deleteWorkItem(adam(), gone.id);
            expect(await overtakenFor(adam(), asked)).toEqual([true, true, true]);
        });
    });

    it('what waits while its skill is paused is approved and refused as ever (H7)', async () => {
        const item = await newItem('Order the clocks');
        const ask = async (title: string) => (await propose(token, 'pm_propose_work_item_change', { workItem: item.key, title }))[0]!;
        const [taken, refused] = [await ask('Order two clocks'), await ask('Order ten clocks')];
        await prisma.moduleSkillPause.create({ data: { tenantId: A, module: 'PM', skill: 'work_item_change', decided: 20, refused: 11 } });
        try {
            await rejectAgentProposal(adam(), refused);
            await approveAgentProposal(adam(), taken);
        } finally {
            await prisma.moduleSkillPause.deleteMany({ where: { tenantId: A } });
        }
        expect((await getWorkItem(olive(), item.id)).title).toBe('Order two clocks');
        expect(await prisma.agentProposal.findUniqueOrThrow({ where: { id: refused }, select: { status: true, overtaken: true } })).toEqual({ status: 'REJECTED', overtaken: false });
    });

    it('an assignment names both people, and may leave the item with nobody', async () => {
        const item = await newItem('Count the stock', { assigneeId: users.nora });
        const [id] = await propose(token, 'pm_propose_assignment', { workItem: item.key, assigneeId: users.adam });
        expect((await shown(id!)).lines[1]).toEqual(['assignee', nameOf('nora'), nameOf('adam'), true]);
        await approveAgentProposal(adam(), id!);
        const [none] = await propose(token, 'pm_propose_assignment', { workItem: item.key, assigneeId: null });
        expect((await shown(none!)).lines[1]).toEqual(['assignee', nameOf('adam'), null, true]);
        await approveAgentProposal(adam(), none!);
        expect((await getWorkItem(olive(), item.id)).assigneeId).toBeNull();
    });

    it('a comment is the approver’s own, posted once, and mentions nobody', async () => {
        const item = await newItem('Order the paper');
        const text = `Ask <@${users.nora}> first.`;
        const [id] = await propose(token, 'pm_propose_comment', { workItem: item.key, comment: text });
        expect(await shown(id!)).toEqual({ status: 'CREATE', lines: [['workItem', null, `${item.key} Order the paper`, true], ['comment', null, text, true]] });
        const outcome = await approveAgentProposal(adam(), id!);
        const stored = JSON.parse((await getAgentProposal(adam(), id!)).payloadJson);
        await expect(moduleProposalAction('PM', 'comment')!.apply(adam(), stored, { proposalId: id! })).resolves.toEqual({ entityId: outcome.createdEntityId });

        const comments = (await listComments(olive(), item.id)).items;
        expect(comments).toHaveLength(1);
        expect(comments[0]).toMatchObject({ id: outcome.createdEntityId, authorUserId: users.adam });
        expect(comments[0]!.mentions).toEqual([]);
        expect(await prisma.mention.count({ where: { tenantId: A, workItemId: item.id } })).toBe(0);
        expect(await prisma.notification.count({ where: { tenantId: A, userId: users.nora, type: 'PM_WORK_ITEM_MENTIONED' } })).toBe(0);
        expect(await cameFrom(item.id, id!)).toBe(true);
    });

    it('refuses the agent what the write would refuse, and says why', async () => {
        const strict = (await createWorkItemType(olive(), { name: 'Incident' })).id;
        await setTypeField(olive(), strict, { field: 'dueDate', requirement: 'REQUIRED' });
        const base = { projectId: project.one, typeId, title: 'Anything' };
        expect(await refusal(token, 'pm_propose_work_item', { ...base, typeId: strict })).toMatch(/dueDate|Due/);
        expect(await refusal(token, 'pm_propose_work_item', { ...base, assigneeId: users.bea })).toMatch(/member/i);
        expect(await refusal(token, 'pm_propose_work_item', { ...base, startDate: '2027-03-02', dueDate: '2027-03-01' })).toMatch(/start/i);
        expect(await refusal(token, 'pm_propose_work_item', { ...base, tenantId: B })).toMatch(/tenantId/);
        const foreign = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId: otherTeamId } });
        expect(await refusal(token, 'pm_propose_work_item', { ...base, statusId: foreign.id })).toMatch(/another team/);

        const plain = await newItem('Plain', { description: 'One line' });
        expect(await refusal(token, 'pm_propose_work_item_change', { workItem: plain.key, title: 'Plain' })).toMatch(/nothing would change/);
        expect(await refusal(token, 'pm_propose_work_item_change', { workItem: plain.key })).toMatch(/at least one field/);
        expect(await refusal(token, 'pm_propose_work_item_change', { workItem: plain.key, title: 'New', statusId: foreign.id })).toMatch(/statusId alone/);
        expect(await refusal(token, 'pm_propose_work_item_change', { workItem: 'PRA-99999', title: 'New' })).toMatch(/not found/i);
        await expect(propose(token, 'pm_propose_work_item_change', { workItem: plain.key, description: 'Two lines' })).resolves.toHaveLength(1);

        const rich = await newItem('Formatted');
        const bold = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bold', marks: [{ type: 'bold' }] }] }] };
        await updateWorkItem(olive(), rich.id, { description: bold }, await versionOf(rich.id));
        expect(await refusal(token, 'pm_propose_work_item_change', { workItem: rich.key, description: 'Flat' })).toMatch(/formatting/);
        const long = await newItem('Long', { description: 'word '.repeat(DESCRIPTION_BEFORE_MAX / 4) });
        expect(await refusal(token, 'pm_propose_work_item_change', { workItem: long.key, description: 'Short' })).toMatch(/too long/);

        const closed = (await createProject(olive(), { teamId, name: 'Old', keyPrefix: 'PRC' })).id;
        const [waiting] = await propose(token, 'pm_propose_work_item', { ...base, projectId: closed, title: 'Too late' });
        await setProjectArchived(olive(), closed, true);
        expect(await refusal(token, 'pm_propose_work_item', { ...base, projectId: closed })).toMatch(/archived/i);
        await expect(approveAgentProposal(adam(), waiting!)).rejects.toMatchObject({ status: 409 });
        await expectWaiting(waiting!);
    });

    it('a comment names no key that no work item has: it would be the approver’s word (gate H7)', async () => {
        const [one, two] = [await newItem('Paint'), await createWorkItem(olive(), { projectId: project.two!, typeId, title: 'Elsewhere' })];
        const [here, there] = [one.key.split('-')[0]!, two.key.split('-')[0]!];
        const before = await prisma.agentProposal.count({ where: { tenantId: A } });
        expect(await refusal(token, 'pm_propose_comment', { workItem: one.key, comment: `Waits for ${here}-99999 and ${there}-88888, as ISO-27001 asks.` })).toContain(
            `The comment names ${here}-99999, ${there}-88888, and no work item has that key.`,
        );
        // A key of a project the caller does not see is said to be neither.
        const limited = await mint(PROPOSES, [project.one!]);
        expect(await refusal(limited, 'pm_propose_comment', { workItem: one.key, comment: `Waits for ${here}-99999 and ${there}-88888.` })).toContain(`The comment names ${here}-99999, and no`);
        expect(await prisma.agentProposal.count({ where: { tenantId: A } })).toBe(before);
        await expect(propose(token, 'pm_propose_comment', { workItem: one.key, comment: `Waits for ${two.key}, by ISO-27001 and COVID-19.` })).resolves.toHaveLength(1);
    });

    it('a key proposes where it reads: its projects, its scopes, its workspace', async () => {
        const offered = async (t: string) => (await rpc(t, 'tools/list')).result!.tools!.map((x) => x.name).filter((n) => TOOLS.includes(n as never)).sort();
        expect(await offered(token)).toEqual([...TOOLS].sort());
        expect(await offered(await mint(['mcp:read', 'pm:read', 'pm_work_items:read']))).toEqual([]);

        const one = await newItem('In the ledger');
        const two = await createWorkItem(olive(), { projectId: project.two!, typeId, title: 'In the audit file' });
        const limited = await mint(PROPOSES, [project.one!]);
        await expect(propose(limited, 'pm_propose_comment', { workItem: one.key, comment: 'Seen' })).resolves.toHaveLength(1);
        expect(await refusal(limited, 'pm_propose_comment', { workItem: two.key, comment: 'Not seen' })).toMatch(/not found/i);
        expect(await refusal(limited, 'pm_propose_work_item', { projectId: project.two, typeId, title: 'Elsewhere' })).toMatch(/not found/i);
        expect(await refusal(await mint(['mcp:read', 'mcp:propose', 'pm:read']), 'pm_propose_comment', { workItem: one.key, comment: 'No scope' })).toMatch(/pm_work_items/);
    });

    it('a person with no role in the module sees none of its proposals, and one without the key may not approve', async () => {
        const item = await newItem('Private to the module');
        const [id] = await propose(token, 'pm_propose_assignment', { workItem: item.key, assigneeId: users.adam });
        const outsider = as('nora', A, null, 'ADMIN');
        expect((await listAgentProposals(adam(), { status: 'PENDING' })).map((p) => p.id)).toContain(id);
        expect((await listAgentProposals(outsider, { status: 'PENDING' })).map((p) => p.id)).not.toContain(id);
        expect(await countAgentProposalsAwaitingReview(outsider)).toBe(0);
        await expect(getAgentProposal(outsider, id!)).rejects.toMatchObject({ status: 404 });
        await expect(approveAgentProposal(outsider, id!)).rejects.toMatchObject({ status: 404 });
        await expect(approveAgentProposal(as('nora', A, 'VIEWER', 'ADMIN'), id!)).rejects.toMatchObject({ status: 403, details: { reason: MODULE_PROPOSAL_APPROVER_NEEDS_KEY } });
        await expectWaiting(id!);
        expect((await listAgentProposals(as('bea', B), {})).map((p) => p.id)).toEqual([]);

        await addComment(olive(), item.id, { body: 'Still nobody’s' });
        expect((await getWorkItem(olive(), item.id)).assigneeId).toBeNull();
    });

    describe('the rest of an item’s fields (6.2c)', () => {
        const id: Record<string, string> = {};
        const CHANGE = 'pm_propose_work_item_change';
        const NEW = 'pm_propose_work_item';
        /** Proposed by a run with the person's own rights: an agent's key may not read goals. */
        const byPerson = async (name: string, item: unknown, by = olive()): Promise<string> =>
            (JSON.parse((await runProposeTool(await resolveMcpInvocation(by), name, { items: [item] })).content[0]!.text) as { proposalIds: string[] }).proposalIds[0]!;
        const proposed = async (change: Record<string, unknown>): Promise<string> => ('goalId' in change ? byPerson(CHANGE, change) : (await propose(token, CHANGE, change))[0]!);
        /** What the trail holds of an item for one act, with the proposal it came from. */
        const acts = async (workItemId: string, action: string) =>
            (await prisma.auditLog.findMany({ where: { tenantId: A, entityId: workItemId, action }, select: { metadataJson: true } })).map((r) => JSON.stringify(r.metadataJson));
        const [none, some, other] = ['none', 'some', 'other'] as const;

        beforeAll(async () => {
            const reads = ['pm_get_setup', 'pm_get_work_item', 'pm_list_custom_fields'];
            await prisma.registeredAgentTool.createMany({ data: reads.map((toolName) => ({ tenantId: A, agentId, toolName, grantedByUserId: users.olive! })) });
            await updateTeam(olive(), teamId, { estimateUnit: 'POINTS' });
            for (const name of ['Bank', 'Paper', 'Urgent']) id[name] = (await createLabel(olive(), { name })).id;
            id.financeLabel = (await createLabel(olive(), { name: 'Payroll', teamId: otherTeamId })).id;
            id.sprint = (await createCycle(olive(), { teamId, name: 'January', ...FIRST_CYCLE })).id;
            id.nextSprint = (await createCycle(olive(), { teamId, ...SECOND_CYCLE })).id;
            id.financeCycle = (await createCycle(olive(), { teamId: otherTeamId, name: 'Payroll run', ...FIRST_CYCLE })).id;
            id.beta = (await createMilestone(olive(), project.one!, { name: 'Beta' })).id;
            id.release = (await createMilestone(olive(), project.one!, { name: 'Release' })).id;
            id.auditDone = (await createMilestone(olive(), project.two!, { name: 'Audit done' })).id;
            id.grow = (await createGoal(olive(), { title: 'Grow abroad' })).id;
            id.save = (await createGoal(olive(), { title: 'Spend less' })).id;
            id.oldGoal = (await createGoal(olive(), { title: 'Old aim', status: 'COMPLETED' })).id;
            await setGoalArchived(olive(), id.oldGoal, true);
            id.acme = (await createFirm(olive(), { name: 'Acme' })).firmId;
            id.gone = (await createFirm(olive(), { name: 'Gone Ltd' })).firmId;
            await updateFirm(olive(), id.gone, { retired: true });
            const field = async (name: string, type: CustomFieldType, options?: string[]) => {
                const made = await createCustomField(olive(), project.one!, { name, type, options: options?.map((o) => ({ name: o })) });
                id[name] = made.id;
                for (const o of made.options) id[`${name} ${o.name}`] = o.id;
            };
            await field('Note', 'TEXT');
            await field('Amount', 'NUMBER');
            await field('Severity', 'SELECT', ['High', 'Low', 'Middle']);
            await field('Areas', 'MULTI_SELECT', ['North', 'South', 'West']);
            await field('Signed on', 'DATE');
            await field('Signer', 'PERSON');
            await field('Link', 'URL');
            await field('Paid', 'CHECKBOX');
            id.auditField = (await createCustomField(olive(), project.two!, { name: 'Audit code', type: 'TEXT' })).id;
        });

        interface Case {
            /** The change, by what the item is to hold. */
            readonly ask: (value: 'none' | 'some' | 'other') => Record<string, unknown>;
            readonly field: string;
            /** What the reviewer reads for each of the three. */
            readonly reads: readonly [string | null, string | null, string | null];
            /** The name a stale refusal gives the field. */
            readonly stale?: () => string;
            readonly action: string;
            readonly holds: (item: Awaited<ReturnType<typeof getWorkItem>>) => unknown;
            readonly held: () => unknown;
            readonly byHand: (item: string, value: 'none' | 'some' | 'other') => Promise<unknown>;
        }
        const pick = <T>(value: 'none' | 'some' | 'other', values: readonly [T, T, T]): T => values[[none, some, other].indexOf(value)]!;
        const custom = (name: string, values: () => readonly [unknown, unknown, unknown], reads: readonly [string, string], held: () => unknown): Case => ({
            ask: (v) => ({ customFields: { [id[name]!]: pick(v, values()) } }),
            field: 'customFields',
            reads: [`${name}:`, `${name}: ${reads[0]}`, `${name}: ${reads[1]}`],
            stale: () => `cf:${id[name]}`,
            action: 'WORK_ITEM_CUSTOM_FIELD_SET',
            holds: (item) => item.customFields[id[name]!],
            held,
            byHand: (item, v) => setWorkItemCustomFieldValue(olive(), item, id[name]!, pick(v, values())),
        });
        const CASES: Array<[string, Case]> = [
            ['labels', {
                ask: (v) => ({ labelIds: pick(v, [[], [id.Bank, id.Paper], [id.Urgent]]) }),
                field: 'labels', reads: [null, 'Bank, Paper', 'Urgent'], action: 'WORK_ITEM_LABELS_CHANGED',
                holds: (item) => [...item.labelIds].sort(), held: () => [id.Bank, id.Paper].sort(),
                byHand: (item, v) => setWorkItemLabels(olive(), item, pick(v, [[], [id.Paper!, id.Bank!], [id.Urgent!]])),
            }],
            ['the cycle', {
                ask: (v) => ({ cycleId: pick(v, [null, id.sprint, id.nextSprint]) }),
                field: 'cycle', reads: [null, 'January', 'Cycle 2'], action: 'WORK_ITEM_CYCLE_CHANGED',
                holds: (item) => item.cycleId, held: () => id.sprint,
                byHand: (item, v) => setWorkItemCycle(olive(), item, { cycleId: pick(v, [null, id.sprint!, id.nextSprint!]) }),
            }],
            ['the milestone', {
                ask: (v) => ({ milestoneId: pick(v, [null, id.beta, id.release]) }),
                field: 'milestone', reads: [null, 'Beta', 'Release'], action: 'WORK_ITEM_MILESTONE_CHANGED',
                holds: (item) => item.milestoneId, held: () => id.beta,
                byHand: (item, v) => setWorkItemMilestone(olive(), item, { milestoneId: pick(v, [null, id.beta!, id.release!]) }),
            }],
            ['the goal', {
                ask: (v) => ({ goalId: pick(v, [null, id.grow, id.save]) }),
                field: 'goal', reads: [null, 'Grow abroad', 'Spend less'], action: 'WORK_ITEM_GOAL_CHANGED',
                holds: (item) => item.goalId, held: () => id.grow,
                byHand: (item, v) => setWorkItemGoal(olive(), item, { goalId: pick(v, [null, id.grow!, id.save!]) }),
            }],
            ['the estimate', {
                ask: (v) => ({ estimate: pick<unknown>(v, [null, 5, '8']) }),
                field: 'estimate', reads: [null, '5', '8'], action: 'WORK_ITEM_ESTIMATE_CHANGED',
                holds: (item) => item.estimatePoints, held: () => 5,
                byHand: (item, v) => setWorkItemEstimate(olive(), item, { value: pick(v, [null, 5, 8]) }),
            }],
            ['a person it waits on', {
                ask: (v) => ({ waitingOnId: pick(v, [null, users.nora, users.adam]) }),
                field: 'waitingOn', reads: [null, nameOf('nora'), nameOf('adam')], action: 'WORK_ITEM_WAITING_ON_CHANGED',
                holds: (item) => [item.waitingOnUserId, item.waitingOnFirm], held: () => [users.nora, null],
                byHand: (item, v) => setWorkItemWaitingOn(olive(), item, { userId: pick(v, [null, users.nora!, users.adam!]) }),
            }],
            ['a firm it waits on', {
                ask: (v) => pick<Record<string, unknown>>(v, [{ waitingOnId: null }, { waitingOnFirmId: id.acme }, { waitingOnId: users.adam }]),
                field: 'waitingOn', reads: [null, 'Acme', nameOf('adam')], action: 'WORK_ITEM_WAITING_ON_CHANGED',
                holds: (item) => [item.waitingOnUserId, item.waitingOnFirm], held: () => [null, { id: id.acme, name: 'Acme' }],
                byHand: (item, v) => setWorkItemWaitingOn(olive(), item, pick<WaitingOnInput>(v, [{ userId: null }, { firmId: id.acme! }, { userId: users.adam! }])),
            }],
            ['a text field', custom('Note', () => [null, ' Ask\nthe bank ', 'Paid in cash'], ['Ask the bank', 'Paid in cash'], () => 'Ask the bank')],
            ['a number field', custom('Amount', () => [null, '12.50', 7], ['12.5', '7'], () => 12.5)],
            ['a choice', custom('Severity', () => [null, id['Severity High'], id['Severity Low']], ['High', 'Low'], () => id['Severity High'])],
            ['several choices', custom('Areas', () => [[], [id['Areas South'], id['Areas North']], [id['Areas North'], id['Areas West']]], ['North, South', 'North, West'], () => expect.arrayContaining([id['Areas North'], id['Areas South']]))],
            ['a date field', custom('Signed on', () => [null, '2027-01-09', '2027-01-10'], ['2027-01-09', '2027-01-10'], () => '2027-01-09')],
            ['a person field', custom('Signer', () => [null, users.nora, users.adam], [nameOf('nora'), nameOf('adam')], () => users.nora)],
            ['a link', custom('Link', () => [null, 'https://bank.example/a?x=1&y=2', 'https://bank.example/b'], ['https://bank.example/a?x=1&y=2', 'https://bank.example/b'], () => 'https://bank.example/a?x=1&y=2')],
        ];

        it.each(CASES)('%s: shown beside what the item holds, made as the approver with its own entry, and cleared the same way', async (_name, c) => {
            const item = await newItem('Pay the bill');
            const first = await proposed({ workItem: item.key, ...c.ask(some) });
            const about = [`${item.key} Pay the bill`, `${item.key} Pay the bill`, false];
            expect(await shown(first)).toEqual({ status: 'UPDATE', lines: [['workItem', ...about], [c.field, c.reads[0], c.reads[1], true]] });
            expect(await versionOf(item.id)).toBe(1);

            // Another field that changed meanwhile does not matter.
            await assignWorkItem(olive(), item.id, { assigneeId: users.nora! });
            await approveAgentProposal(adam(), first);
            const made = await getWorkItem(olive(), item.id);
            expect(c.holds(made)).toEqual(c.held());
            expect(made).toMatchObject({ version: 3, title: 'Pay the bill', assigneeId: users.nora });
            const entries = await acts(item.id, c.action);
            expect(entries).toHaveLength(1);
            expect(entries[0]).toContain(first);

            const second = await proposed({ workItem: item.key, ...c.ask(none) });
            expect((await shown(second)).lines[1]).toEqual([c.field, c.reads[1], c.reads[0], true]);
            await approveAgentProposal(adam(), second);
            const cleared = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id }, select: { version: true, cycleId: true, milestoneId: true, goalId: true, estimatePoints: true, waitingOnUserId: true, waitingOnFirmId: true, labels: true, customFieldValues: true } });
            expect(cleared).toEqual({ version: 4, cycleId: null, milestoneId: null, goalId: null, estimatePoints: null, waitingOnUserId: null, waitingOnFirmId: null, labels: [], customFieldValues: [] });
        });

        it.each(CASES)('%s: refused as stale where it changed since, and done where a person made the same change', async (_name, c) => {
            const item = await newItem('Pay the fine');
            const moved = await proposed({ workItem: item.key, ...c.ask(some) });
            await c.byHand(item.id, other);
            const before = await versionOf(item.id);
            await expect(approveAgentProposal(adam(), moved)).rejects.toMatchObject({ status: 409, details: { reason: PM_PROPOSAL_STALE, fields: [c.stale?.() ?? c.field] } });
            await expectWaiting(moved);
            expect(await versionOf(item.id)).toBe(before);

            await c.byHand(item.id, some);
            const version = await versionOf(item.id);
            expect((await approveAgentProposal(adam(), moved)).createdEntityId).toBe(item.id);
            expect(await versionOf(item.id)).toBe(version);
            expect(await (goalOnly(c) ? personRefused(CHANGE, { workItem: item.key, ...c.ask(some) }) : refusal(token, CHANGE, { workItem: item.key, ...c.ask(some) }))).toMatch(/nothing would change/);
        });
        const goalOnly = (c: Case) => c.field === 'goal';
        const personRefused = async (name: string, item: unknown, by = olive()): Promise<string> => {
            const before = await prisma.agentProposal.count({ where: { tenantId: A } });
            const said = await byPerson(name, item, by).then((queued) => `QUEUED ${queued}`, (err: Error & { details?: unknown }) => `${err.message} ${JSON.stringify(err.details ?? {})}`);
            expect(await prisma.agentProposal.count({ where: { tenantId: A } })).toBe(before);
            return said;
        };

        it('a ticked box reads as a tick, and unticking it as nothing', async () => {
            const item = await newItem('Tick it');
            const paid = (value: unknown) => ({ workItem: item.key, customFields: { [id.Paid!]: value } });
            expect(await refusal(token, CHANGE, paid(false))).toMatch(/nothing would change/);
            const tick = await proposed(paid(true));
            expect((await shown(tick)).lines[1]).toEqual(['customFields', 'Paid:', 'Paid: ✓', true]);
            await approveAgentProposal(adam(), tick);
            expect((await getWorkItem(olive(), item.id)).customFields).toEqual({ [id.Paid!]: true });
            await approveAgentProposal(adam(), await proposed(paid(false)));
            expect((await getWorkItem(olive(), item.id)).customFields).toEqual({});
        });

        it('several fields are one proposal and one act: all of it is made, or none', async () => {
            const item = await newItem('Move the office', { labelIds: [id.Paper] });
            const change = {
                workItem: item.key, title: 'Move both offices', dueDate: '2027-03-01', labelIds: [id.Paper, id.Bank], cycleId: id.sprint, milestoneId: id.beta, goalId: id.grow,
                estimate: 3, waitingOnFirmId: id.acme, customFields: { [id.Note!]: 'By van', [id.Severity!]: id['Severity Low'] },
            };
            await addWatcher(olive(), item.id, users.nora!);
            const whole = await proposed(change);
            expect((await shown(whole)).lines.slice(1)).toEqual([
                ['title', 'Move the office', 'Move both offices', true],
                ['waitingOn', null, 'Acme', true],
                ['labels', 'Paper', 'Bank, Paper', true],
                ['dueDate', null, '2027-03-01', true],
                ['estimate', null, '3', true],
                ['cycle', null, 'January', true],
                ['milestone', null, 'Beta', true],
                ['goal', null, 'Grow abroad', true],
                ['customFields', 'Note:\nSeverity:', 'Note: By van\nSeverity: Low', true],
            ]);
            // The last of its writes fails: what came before it is not left behind.
            const stored = JSON.parse((await getAgentProposal(adam(), whole)).payloadJson);
            await updateCustomField(olive(), project.one!, id.Severity!, { archived: true });
            await expect(moduleProposalAction('PM', 'work_item_change')!.apply(adam(), stored, { proposalId: whole })).rejects.toMatchObject({ status: 409 });
            expect(await getWorkItem(olive(), item.id)).toMatchObject({ version: item.version, title: 'Move the office', cycleId: null, goalId: null, customFields: {} });
            // Nor does the trail, which is written apart, say that any of it was made.
            expect(await cameFrom(item.id, whole)).toBe(false);
            await expect(approveAgentProposal(adam(), whole)).rejects.toMatchObject({ details: { reason: 'FIELD_ARCHIVED' } });
            await expectWaiting(whole);
            await updateCustomField(olive(), project.one!, id.Severity!, { archived: false });

            await approveAgentProposal(adam(), whole);
            expect(await getWorkItem(olive(), item.id)).toMatchObject({
                title: 'Move both offices', dueDate: '2027-03-01', cycleId: id.sprint, milestoneId: id.beta, goalId: id.grow, estimatePoints: 3, waitingOnFirm: { id: id.acme }, customFields: { [id.Note!]: 'By van', [id.Severity!]: id['Severity Low'] },
            });
            expect((await getWorkItem(olive(), item.id)).labelIds.sort()).toEqual([id.Bank, id.Paper].sort());
            expect(await cameFrom(item.id, whole)).toBe(true);
            // Who watches it hears of each change, as when a person makes them one by one.
            const heard = await prisma.notification.findMany({ where: { tenantId: A, userId: users.nora, type: 'PM_WORK_ITEM_WATCH_UPDATE', message: { startsWith: item.key } }, select: { message: true } });
            expect(heard.map((n) => n.message.split(': ').pop()).sort()).toEqual(['cycle January', 'due date 2027-03-01', 'estimate 3 points', 'goal Grow abroad', 'milestone Beta', 'waiting on changed']);
        });

        it('a new item carries them too, and is made as it was read', async () => {
            const wanted = {
                projectId: project.one, typeId, title: 'Hire a guard', labelIds: [id.Bank], cycleId: id.sprint, milestoneId: id.beta, goalId: id.grow, estimate: '13', waitingOnId: users.nora,
                customFields: { [id.Areas!]: [id['Areas South'], id['Areas North']], [id.Signer!]: users.adam, [id.Paid!]: true, [id.Note!]: null },
            };
            const made = await byPerson(NEW, wanted);
            expect((await shown(made)).lines.slice(3)).toEqual([
                ['waitingOn', null, nameOf('nora'), true],
                ['labels', null, 'Bank', true],
                ['estimate', null, '13', true],
                ['cycle', null, 'January', true],
                ['milestone', null, 'Beta', true],
                ['goal', null, 'Grow abroad', true],
                ['customFields', null, `Areas: North, South\nSigner: ${nameOf('adam')}\nPaid: ✓`, true],
            ]);
            const item = await getWorkItem(olive(), (await approveAgentProposal(adam(), made)).createdEntityId!);
            expect(item).toMatchObject({ version: 1, cycleId: id.sprint, milestoneId: id.beta, goalId: id.grow, estimatePoints: 13, waitingOnUserId: users.nora, labelIds: [id.Bank] });
            expect(item.customFields).toEqual({ [id.Areas!]: expect.arrayContaining([id['Areas South'], id['Areas North']]), [id.Signer!]: users.adam, [id.Paid!]: true });

            const [firm] = await propose(token, NEW, { projectId: project.one, typeId, title: 'Ask Acme', waitingOnFirmId: id.acme });
            // Nothing new is stored where nothing new is named: the release before this one reads it.
            expect(Object.keys(JSON.parse((await getAgentProposal(adam(), (await propose(token, NEW, { projectId: project.one, typeId, title: 'Plain one' }))[0]!)).payloadJson))).toEqual(
                expect.not.arrayContaining(['goal', 'estimate', 'waitingOn', 'customFields']),
            );
            expect(await getWorkItem(olive(), (await approveAgentProposal(adam(), firm!)).createdEntityId!)).toMatchObject({ waitingOnUserId: null, waitingOnFirm: { id: id.acme, name: 'Acme' } });
        });

        it('refuses the agent what each write would refuse, and queues nothing', async () => {
            const item = await newItem('Sort the post');
            const change = (over: Record<string, unknown>) => refusal(token, CHANGE, { workItem: item.key, ...over });
            const create = (over: Record<string, unknown>) => refusal(token, NEW, { projectId: project.one, typeId, title: 'Sort it', ...over });
            const bea = as('bea', B);
            const theirs = await createLabel(bea, { name: 'Bea only' });
            for (const said of [change, create]) {
                expect(await said({ labelIds: [id.financeLabel] })).toMatch(/another team|label/i);
                expect(await said({ labelIds: [theirs.id] })).not.toMatch(/Bea only/);
                expect(await said({ cycleId: id.financeCycle })).toMatch(/another team/);
                expect(await said({ milestoneId: id.auditDone })).toMatch(/another project/);
                expect(await said({ milestoneId: 'nothing' })).toMatch(/not found/i);
                expect(await said({ estimate: 101 })).toMatch(/0 to 100/);
                expect(await said({ estimate: 2.5 })).toMatch(/whole number/);
                expect(await said({ estimate: '2h' })).toMatch(/whole number/);
                expect(await said({ waitingOnId: users.bea })).toMatch(/member/);
                expect(await said({ waitingOnFirmId: id.gone })).toMatch(/retired/);
                expect(await said({ waitingOnId: users.nora, waitingOnFirmId: id.acme })).toMatch(/not both/);
                expect(await said({ customFields: { [id.auditField!]: 'x' } })).toMatch(/not found|not a live field/i);
                expect(await said({ customFields: { [id.Severity!]: id['Areas North'] } })).toMatch(/not an option/);
                expect(await said({ customFields: { [id.Amount!]: 'many' } })).toMatch(/must be a number/);
                expect(await said({ customFields: { [id.Signer!]: users.bea } })).toMatch(/Signer must be an active member/);
                expect(await said({ customFields: Object.fromEntries(Array.from({ length: 21 }, (_, n) => [`f${n}`, 'x'])) })).toMatch(/At most 20/);
                // The queue reads a text as HTML: this link would be stored with a sign in it.
                expect(await said({ customFields: { [id.Link!]: 'https://bank.example/?a=1&copy=2' } })).toMatch(/cannot keep/);
                // Goals are no key's to read, so an agent with a key names none, and is told nothing of it.
                expect(await said({ goalId: id.grow })).not.toMatch(/Grow abroad/);
            }
            expect(await change({ typeId: (await createWorkItemType(olive(), { name: 'Errand' })).id, estimate: 3 })).toMatch(/typeId without/);
            expect(await change({ statusId: 'x', labelIds: [] })).toMatch(/statusId alone/);
            expect(await personRefused(CHANGE, { workItem: item.key, goalId: id.oldGoal })).toMatch(/GOAL_ARCHIVED/);
            expect(await personRefused(CHANGE, { workItem: item.key, goalId: 'nothing' })).toMatch(/GOAL_NOT_FOUND/);
            expect(await personRefused(NEW, { projectId: project.one, typeId, title: 'Aim', goalId: id.oldGoal })).toMatch(/GOAL_ARCHIVED/);

            // The other team does not estimate.
            const two = await createWorkItem(olive(), { projectId: project.two!, typeId, title: 'No numbers here' });
            expect(await refusal(token, CHANGE, { workItem: two.key, estimate: 3 })).toMatch(/does not estimate/);
            expect(await refusal(token, NEW, { projectId: project.two, typeId, title: 'None here', estimate: 3 })).toMatch(/does not estimate/);

            const done = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } });
            const closed = await newItem('Over', { stateId: done.id });
            expect(await refusal(token, CHANGE, { workItem: closed.key, waitingOnId: users.nora })).toMatch(/closed work item waits on nobody/);
            expect(await create({ statusId: done.id, waitingOnId: users.nora })).toMatch(/closed work item waits on nobody/);
        });

        it('the type’s hidden and required fields are asked, by name', async () => {
            const strict = (await createWorkItemType(olive(), { name: 'Purchase' })).id;
            for (const [field, requirement] of [['labels', 'REQUIRED'], ['estimate', 'REQUIRED'], ['cycle', 'HIDDEN'], ['milestone', 'HIDDEN'], ['goal', 'HIDDEN'], ['waitingOn', 'HIDDEN']] as const) {
                await setTypeField(olive(), strict, { field, requirement });
            }
            await setProjectTypeField(olive(), project.one!, { typeId: strict, customFieldId: id.Note!, requirement: 'REQUIRED' });
            await setProjectTypeField(olive(), project.one!, { typeId: strict, customFieldId: id.Amount!, requirement: 'HIDDEN' });
            const whole = { projectId: project.one, typeId: strict, title: 'Buy a desk', labelIds: [id.Bank], estimate: 2, customFields: { [id.Note!]: 'Oak' } };
            expect(await refusal(token, NEW, { ...whole, estimate: null })).toMatch(/Estimate/);
            expect(await refusal(token, NEW, { ...whole, customFields: {} })).toMatch(/Note/);
            expect(await refusal(token, NEW, { ...whole, waitingOnId: users.nora })).toMatch(/hidden.*Waiting on/i);
            const [made] = await propose(token, NEW, whole);
            const item = await getWorkItem(olive(), (await approveAgentProposal(adam(), made!)).createdEntityId!);

            const change = (over: Record<string, unknown>) => refusal(token, CHANGE, { workItem: item.key, ...over });
            expect(await change({ labelIds: [] })).toMatch(/needs these fields: Labels/);
            expect(await change({ estimate: null })).toMatch(/needs these fields: Estimate/);
            expect(await change({ customFields: { [id.Note!]: '  ' } })).toMatch(/needs these fields: Note/);
            expect(await change({ cycleId: id.sprint })).toMatch(/hidden for this type: Cycle/);
            expect(await change({ milestoneId: id.beta })).toMatch(/hidden for this type: Milestone/);
            expect(await change({ waitingOnFirmId: id.acme })).toMatch(/hidden for this type: Waiting on/);
            expect(await change({ customFields: { [id.Amount!]: 3 } })).toMatch(/hidden for this type: Amount/);
            expect(await personRefused(CHANGE, { workItem: item.key, goalId: id.grow })).toMatch(/hidden for this type: Goal/);
        });

        it('an estimate keeps the unit it was read in: a team that changed it since is not given another number', async () => {
            const item = await newItem('Paint the wall');
            const change = await proposed({ workItem: item.key, estimate: 5 });
            const [fresh] = await propose(token, NEW, { projectId: project.one, typeId, title: 'Paint the floor', estimate: 5 });
            await updateTeam(olive(), teamId, { estimateUnit: 'HOURS' });
            try {
                for (const waiting of [change, fresh!]) {
                    await expect(approveAgentProposal(adam(), waiting)).rejects.toMatchObject({ details: { reason: 'ESTIMATE_UNIT' } });
                    await expectWaiting(waiting);
                }
                // Hours are read as a person types them, and said back the same way.
                const hours = await proposed({ workItem: item.key, estimate: 2.5 });
                expect((await shown(hours)).lines[1]).toEqual(['estimate', null, '2h 30m', true]);
                await approveAgentProposal(adam(), hours);
                expect(await getWorkItem(olive(), item.id)).toMatchObject({ estimateMinutes: 150, estimatePoints: null });
                expect(await getAgentWorkItem(olive(), item.id)).toMatchObject({ estimate: '2h 30m', goalId: null });
                expect(await refusal(token, CHANGE, { workItem: item.key, estimate: '2h 30m' })).toMatch(/nothing would change/);
            } finally {
                await updateTeam(olive(), teamId, { estimateUnit: 'POINTS' });
            }
        });

        it('no value reads as the line of another field, and an emptied one reads as nothing', async () => {
            const item = await newItem('Read it well');
            const sly = 'Fine\u2028Severity: Low\u000bPaid: ✓';
            const change = await proposed({ workItem: item.key, customFields: { [id.Note!]: sly, [id.Severity!]: id['Severity High'] } });
            expect((await shown(change)).lines[1]).toEqual(['customFields', 'Note:\nSeverity:', 'Note: Fine Severity: Low Paid: ✓\nSeverity: High', true]);
        });

        it('while a review round is open an item waits on its reviewers: refused when proposed, and when approved', async () => {
            const item = await newItem('Review the lease');
            const wait = { workItem: item.key, waitingOnId: users.nora };
            const waits = await proposed(wait);
            await setWorkItemReviewSteps(olive(), item.id, { steps: [{ name: 'Legal', mode: 'ALL', dueInWorkingDays: 2, memberIds: [users.adam!], recipientListIds: [] }] });
            await sendWorkItemReview(olive(), item.id);
            await expect(approveAgentProposal(adam(), waits)).rejects.toMatchObject({ status: 409, details: { reason: 'REVIEW_ROUND_OPEN' } });
            await expectWaiting(waits);
            expect(await refusal(token, CHANGE, wait)).toMatch(/review/i);
        });

        it('two goals of one title read as two, so that a change from the one to the other never reads as none', async () => {
            const twin = (await createGoal(olive(), { title: 'Grow abroad' })).id;
            const item = await newItem('Open a branch', { goalId: id.grow });
            const change = await byPerson(CHANGE, { workItem: item.key, goalId: twin });
            expect((await shown(change)).lines[1]).toEqual(['goal', `Grow abroad (${id.grow})`, `Grow abroad (${twin})`, true]);
            await approveAgentProposal(adam(), change);
            expect((await getWorkItem(olive(), item.id)).goalId).toBe(twin);
        });

        it('a label it carries may stay though it could not be added now, and an archived choice it holds too', async () => {
            const item = await newItem('Keep it', { labelIds: [id.Paper], customFields: { [id.Areas!]: [id['Areas West']] } });
            await updateCustomFieldOption(olive(), project.one!, id.Areas!, id['Areas West']!, { archived: true });
            const more = await proposed({ workItem: item.key, customFields: { [id.Areas!]: [id['Areas West'], id['Areas North']] } });
            expect((await shown(more)).lines[1]).toEqual(['customFields', 'Areas: West', 'Areas: North, West', true]);
            const bare = await newItem('Bare');
            expect(await refusal(token, CHANGE, { workItem: bare.key, customFields: { [id.Areas!]: [id['Areas West']] } })).toMatch(/West is archived/);
            await updateCustomFieldOption(olive(), project.one!, id.Areas!, id['Areas West']!, { archived: false });
        });

        it('the approver is asked for what the write asks: the item’s key, and to read goals where they would name one', async () => {
            const item = await newItem('Whose is it');
            const goal = await proposed({ workItem: item.key, goalId: id.grow });
            const cycle = await proposed({ workItem: item.key, cycleId: id.sprint });
            const viewer = as('nora', A, 'VIEWER', 'ADMIN');
            for (const waiting of [goal, cycle]) {
                await expect(approveAgentProposal(viewer, waiting)).rejects.toMatchObject({ status: 403, details: { reason: MODULE_PROPOSAL_APPROVER_NEEDS_KEY } });
            }
            const base = adam();
            const withoutGoals = { ...base, appPermissions: { ...base.appPermissions, pm_goals: { view: false, manage: false } } } as RequestContext;
            expect((await shown(goal, withoutGoals)).lines[1]).toEqual(['goal', null, '—', true]);
            await expect(approveAgentProposal(withoutGoals, goal)).rejects.toMatchObject({ status: 403 });
            await expectWaiting(goal);
            await approveAgentProposal(withoutGoals, cycle);
            await approveAgentProposal(adam(), goal);
            expect(await getWorkItem(olive(), item.id)).toMatchObject({ cycleId: id.sprint, goalId: id.grow });
            // And the person a run acts for: neither naming a goal nor taking one off says which it is.
            const blind = { ...olive(), appPermissions: { ...olive().appPermissions, pm_goals: { view: false, manage: false } } } as RequestContext;
            for (const goalId of [id.save, null]) expect(await personRefused(CHANGE, { workItem: item.key, goalId }, blind)).not.toMatch(/Grow abroad|Spend less|QUEUED/);
        });

        it('a guest’s limits hold: no cycle, and no firm put on or taken off', async () => {
            const item = await newItem('For a guest');
            await setWorkItemCycle(olive(), item.id, { cycleId: id.sprint! });
            await setWorkItemWaitingOn(olive(), item.id, { firmId: id.acme! });
            const guest = { ...olive(), projectGuest: { needs: 'CONTRIBUTE' } } as RequestContext;
            guest.appPermissions = { ...guest.appPermissions, pm_cycles: { ...guest.appPermissions.pm_cycles, view: false } } as RequestContext['appPermissions'];
            for (const cycleId of [id.nextSprint!, null]) await expect(readWorkItemChangeProposal(guest, { workItem: item.key, cycleId })).rejects.toMatchObject({ status: 403 });
            for (const over of [{ waitingOnId: users.nora! }, { waitingOnId: null }]) await expect(readWorkItemChangeProposal(guest, { workItem: item.key, ...over })).rejects.toMatchObject({ status: 403 });
            await expect(readWorkItemProposal(guest, { projectId: project.one!, typeId, title: 'New', cycleId: id.sprint })).rejects.toMatchObject({ status: 403 });
            await expect(readWorkItemProposal(guest, { projectId: project.one!, typeId, title: 'New', waitingOnFirmId: id.acme })).rejects.toMatchObject({ status: 403 });
            expect(await getAgentWorkSetup(guest)).not.toHaveProperty('firms');
        });

        it('two workspaces are kept apart, whatever id is named', async () => {
            const bea = as('bea', B);
            const theirTeam = (await createTeam(bea, { name: 'Theirs' })).id;
            await updateTeam(bea, theirTeam, { estimateUnit: 'POINTS' });
            const theirProject = (await createProject(bea, { teamId: theirTeam, name: 'Their book', keyPrefix: 'PRZ' })).id;
            const secret = {
                cycleId: (await createCycle(bea, { teamId: theirTeam, name: 'Bea cycle', ...FIRST_CYCLE })).id,
                milestoneId: (await createMilestone(bea, theirProject, { name: 'Bea stone' })).id,
                goalId: (await createGoal(bea, { title: 'Bea goal' })).id,
                waitingOnFirmId: (await createFirm(bea, { name: 'Bea firm' })).firmId,
                customFields: { [(await createCustomField(bea, theirProject, { name: 'Bea field', type: 'TEXT' })).id]: 'x' },
                labelIds: [(await createLabel(bea, { name: 'Bea label' })).id],
            };
            const item = await newItem('Ours');
            for (const [field, value] of Object.entries(secret)) {
                expect(await personRefused(CHANGE, { workItem: item.key, [field]: value })).not.toMatch(/QUEUED|Bea/);
                expect(await personRefused(NEW, { projectId: project.one, typeId, title: 'Ours too', [field]: value })).not.toMatch(/QUEUED|Bea/);
            }
            const change = await proposed({ workItem: item.key, milestoneId: id.beta });
            await expect(getAgentProposal(bea, change)).rejects.toMatchObject({ status: 404 });
            await expect(approveAgentProposal(bea, change)).rejects.toMatchObject({ status: 404 });
            await expectWaiting(change);
        });

        it('a private project’s milestones and fields are named to nobody who does not see it', async () => {
            const hidden = (await createProject(olive(), { teamId, name: 'Closed book', keyPrefix: 'PRH' })).id;
            const stone = (await createMilestone(olive(), hidden, { name: 'Quiet stone' })).id;
            const field = (await createCustomField(olive(), hidden, { name: 'Quiet field', type: 'TEXT' })).id;
            const secret = await createWorkItem(olive(), { projectId: hidden, typeId, title: 'Goes out' });
            await makeProjectPrivate(olive(), hidden, { userIds: [users.olive!] });
            // To a run of somebody who does not see the project, its milestone is not there, nor its field.
            const mine = await newItem('In the open');
            for (const over of [{ milestoneId: stone }, { customFields: { [field]: 'x' } }]) {
                expect(await personRefused(CHANGE, { workItem: mine.key, ...over }, adam())).toMatch(/not found/i);
                expect(await personRefused(NEW, { projectId: project.one, typeId, title: 'New', ...over }, adam())).not.toMatch(/Quiet|QUEUED/);
            }
            await expect(listCustomFields(adam(), hidden)).rejects.toMatchObject({ status: 404 });

            const change = await byPerson(CHANGE, { workItem: secret.key, title: 'Went out', milestoneId: stone, customFields: { [field]: 'Quiet value' } });
            const beneath = await byPerson(NEW, { projectId: hidden, typeId, title: 'Beneath it', parent: secret.key, milestoneId: stone, goalId: id.grow, customFields: { [field]: 'Quiet value' } });
            await expect(getAgentProposal(adam(), change)).rejects.toMatchObject({ status: 404 });
            // The item goes to an open project, and its proposal with it: the names of the closed one do not.
            await moveWorkItemToProject(olive(), secret.id, { projectId: project.one!, confirmWhoSees: true });
            const lines = async (by: RequestContext) => (await shown(change, by)).lines.slice(2);
            expect(await lines(olive())).toEqual([['milestone', null, 'Quiet stone', true], ['customFields', 'Quiet field:', 'Quiet field: Quiet value', true]]);
            expect(await lines(adam())).toEqual([['milestone', null, '—', true], ['customFields', '—:', '—: —', true]]);
            await expect(approveAgentProposal(adam(), change)).rejects.toMatchObject({ status: 404 });
            await expectWaiting(change);
            // So with a new item that was to stand beneath it.
            const about = async (by: RequestContext) => Object.fromEntries((await shown(beneath, by)).lines.map(([field_, , after]) => [field_, after]));
            const told = { title: 'Beneath it', parent: expect.stringMatching(/ Goes out$/), goal: 'Grow abroad' };
            expect(await about(olive())).toMatchObject({ ...told, project: 'Closed book', milestone: 'Quiet stone', customFields: 'Quiet field: Quiet value' });
            expect(await about(adam())).toMatchObject({ ...told, project: '—', milestone: '—', customFields: '—: —' });
            await expect(approveAgentProposal(adam(), beneath)).rejects.toMatchObject({ status: 404 });
            await expectWaiting(beneath);
        });

        it('what an agent reads gives it each id and each value it names', async () => {
            const read = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await rpc(token, 'tools/call', { name, arguments: args })).result!.content![0]!.text) as Record<string, unknown>;
            const setup = await read('pm_get_setup');
            expect(setup.firms).toEqual([{ id: id.acme, name: 'Acme' }]);
            expect(setup).not.toHaveProperty('goals');
            // An archived goal takes no item, so it is not among them.
            const goals = (await getAgentWorkSetup(olive())).goals!.filter((g) => [id.grow, id.save, id.oldGoal].includes(g.id));
            expect(goals).toEqual([{ id: id.grow, title: 'Grow abroad' }, { id: id.save, title: 'Spend less' }]);
            // A run reads the setup whole, so a long list of them is cut, and says so.
            const many = Array.from({ length: AGENT_SETUP_GOALS + 3 }, (_, n) => ({ id: `goal-${n}`, parentId: null, title: `Goal ${n}` }));
            const listed = jest.spyOn(GoalRepository, 'listLinkable').mockResolvedValueOnce(many);
            const cut = await getAgentWorkSetup(olive());
            listed.mockRestore();
            expect([cut.goals!.length, cut.goals![0], cut.moreGoals]).toEqual([AGENT_SETUP_GOALS, { id: 'goal-0', title: 'Goal 0' }, 3]);
            const fields = (await read('pm_list_custom_fields', { projectId: project.one })).items as Array<{ id: string; name: string; type: string; options: Array<{ id: string; name: string }> }>;
            expect(fields.map((f) => [f.name, f.type])).toContainEqual(['Severity', 'SELECT']);
            expect(fields.find((f) => f.id === id.Severity)!.options.map((o) => o.name)).toEqual(['High', 'Low', 'Middle']);
            const item = await newItem('All of it', { estimatePoints: 5, goalId: id.grow, waitingOnFirmId: id.acme, customFields: { [id.Severity!]: id['Severity High'] } });
            const seen = await read('pm_get_work_item', { workItem: item.key });
            expect(seen).toMatchObject({ estimate: '5', waitingOnId: null, waitingOnFirm: { id: id.acme, name: 'Acme' }, customFields: { [id.Severity!]: id['Severity High'] } });
            expect(seen).not.toHaveProperty('goalId');
            expect(await getAgentWorkItem(olive(), item.key)).toMatchObject({ goalId: id.grow });
        });
    });
});
