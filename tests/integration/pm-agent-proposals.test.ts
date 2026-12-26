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
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { openAnswerTool } from '../helpers/pm-answer-cases';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import type { RequestContext } from '@/app-layer/types';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import {
    approveAgentProposal,
    countAgentProposalsAwaitingReview,
    getAgentProposal,
    listAgentProposals,
    MODULE_PROPOSAL_APPROVER_NEEDS_KEY,
    rejectAgentProposal,
} from '@/app-layer/usecases/agent-proposals';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { PM_PROPOSAL_STALE } from '@/app-layer/usecases/pm/agent-proposals';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, getWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkItemType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { MCP_MODULE_PROPOSE_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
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
const TOOLS = [...MCP_MODULE_PROPOSE_TOOL_NAMES.PM];
const PROPOSES = ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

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

    // Every tool the module proposes with, the one behind a skill too.
    let closeAnswerTool: () => void = () => undefined;
    beforeAll(async () => {
        closeAnswerTool = openAnswerTool();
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
        closeAnswerTool();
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
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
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
});
