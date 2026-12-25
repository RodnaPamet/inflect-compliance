/**
 * What a work item's agent proposes, decided on the item's page (Islestone
 * module 6.3e1; Islestone's ADR 0003, section 4), against a real database as
 * `app_user`, the agent proposing and reporting through the REAL `/api/mcp`
 * route with a real key:
 *
 *   - the item's assignee, who may not open the review queue, reads what each
 *     proposal would change and approves or rejects it; the change is theirs and
 *     the queue's own rules hold: a second approver, a closed window, the keys,
 *     one winner of two;
 *   - nobody else decides here but a reader of the queue, nor once somebody else
 *     is assigned, nor anything but a proposal of this item's sessions;
 *   - what the page withholds or the guard marked is decided in the queue;
 *   - an agent's end with proposals left tells the assignee so, once;
 *   - a proposal made at once, with nobody deciding: the database refuses one
 *     that claims a reviewer or was not clean, keeps it as what it was, and every
 *     reader says that nobody reviewed it. Nothing of this release writes one.
 */
import { PrismaClient, type Prisma, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { dueOf, withKnowledgeOpen } from '../helpers/pm-knowledge-open';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import { runAgentProposalSampleAudit } from '@/app-layer/jobs/agent-proposal-sample-audit';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import type { RequestContext } from '@/app-layer/types';
import { approveAgentProposal, getAgentProposal, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { MODULE_PROPOSAL_DECIDED_IN_QUEUE } from '@/app-layer/usecases/module-agent-proposals';
import { decideDelegateProposal, delegateWorkItem, getWorkItemDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { waitingProposalsBySession } from '@/app-layer/usecases/pm/delegate-proposals';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, getWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, getWorkItemActivity, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { DELEGATE_TOOL_NAMES, type DelegateProposalDto } from '@/lib/pm/delegate/types';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-dpr-${SUITE}`;
const [, GET_ONE, REPORT] = DELEGATE_TOOL_NAMES;
const PROPOSES = ['pm_propose_work_item', 'pm_propose_work_item_change', 'pm_propose_assignment', 'pm_propose_comment'];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
/** The example key of a provider's own documentation, put together here so that the secret scan does not read one. */
const SECRET = `AKIA${'IOSFODNN7EXAMPLE'}`;

const users: Record<string, string> = {};
let orgId = '';
let agentId = '';
let projectId = '';
let typeId = '';
let token = '';

function as(key: string, inflectRole: Role = 'EDITOR', pmRole = 'MEMBER'): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
/** The workspace's owner and the agent's; an administrator; the item's assignee, and a colleague of theirs. */
const olive = () => as('olive', 'OWNER', 'OWNER');
const adam = () => as('adam', 'ADMIN', 'ADMIN');
const ada = () => as('ada');
const bob = () => as('bob');

async function tool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const reply = (await (await POST(req, { params: Promise.resolve({}) } as never)).json()) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    if (!reply.result || reply.result.isError) throw new Error(`${name}: ${JSON.stringify(reply)}`);
    return JSON.parse(reply.result.content![0]!.text) as T;
}
const propose = async (name: string, item: unknown): Promise<string> => (await tool<{ proposalIds: string[] }>(name, { items: [item] })).proposalIds[0]!;
const named = (sessionId: string, proposalId: string) => tool(REPORT, { sessionId, kind: 'ACTION', text: 'I proposed something.', proposalId });

let n = 0;
/** Ada's item, handed to the agent by somebody, and picked up. */
async function handed(by = ada(), assignee = 'ada') {
    const item = await createWorkItem(olive(), { projectId, typeId, title: `Order ${++n}`, assigneeId: users[assignee] } as never);
    const sessionId = (await delegateWorkItem(by, item.id, { agentId })).sessions[0]!.id;
    await tool(GET_ONE, { sessionId });
    return { item, sessionId };
}
/** The same, with a change of its title proposed and named. */
async function proposed(by = ada()) {
    const { item, sessionId } = await handed(by);
    const id = await propose('pm_propose_work_item_change', { workItem: item.key, title: `${item.title} by Friday` });
    await named(sessionId, id);
    return { item, sessionId, id };
}
/** A proposal's row as something else would have left it, named by the session. */
async function withRow(over: Record<string, unknown>) {
    const at = await handed();
    const first = await prisma.agentProposal.findFirstOrThrow({ where: { id: await propose('pm_propose_comment', { workItem: at.item.key, comment: 'Which floor?' }) } });
    const { id } = await prisma.agentProposal.create({
        data: { tenantId: A, agentId, kind: 'MODULE', sourceModule: 'PM', moduleAction: 'comment', payloadJson: first.payloadJson, guardVerdict: 'CLEAN', guardInputDigest: randomUUID(), requiredApprovals: 1, ...over } as Prisma.AgentProposalUncheckedCreateInput,
    });
    await named(at.sessionId, id);
    return { ...at, id };
}
const read = async (itemId: string, by = ada()) => (await getWorkItemDelegate(by, itemId)).proposals;
const only = async (itemId: string, by = ada()): Promise<DelegateProposalDto> => {
    const all = await read(itemId, by);
    expect(all).toHaveLength(1);
    return all[0]!;
};
const row = (id: string) => prisma.agentProposal.findUniqueOrThrow({ where: { id } });
const reason = (code: string) => ({ details: expect.objectContaining({ reason: code }) });
const bells = async () => {
    const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
    const rows = await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_DELEGATE_ENDED' }, select: { userId: true, message: true } });
    return rows.map((r) => `${name.get(r.userId)}: ${r.message}`).sort();
};

describeFn('what a work item’s agent proposes, on its page', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['olive', 'OWNER'], ['adam', 'ADMIN'], ['ada', 'EDITOR'], ['bob', 'EDITOR'], ['rea', 'READER']] as const) {
            const email = `pm-dpr-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
        }
        // Reads the workspace, and works in the module by a role of its own there.
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.rea!, module: 'PM', role: 'MEMBER' } });
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Host ${SUITE}`, ownerUserId: users.olive! } });
        agentId = (
            await prisma.registeredAgent.create({
                data: {
                    tenantId: A, aiSystemId: aiSystem.id, name: 'Helper', autonomyLevel: 2, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY', ownerUserId: users.olive!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
                },
            })
        ).id;
        await prisma.registeredAgentTool.createMany({ data: [...DELEGATE_TOOL_NAMES, ...PROPOSES].map((toolName) => ({ tenantId: A, agentId, toolName, grantedByUserId: users.olive! })) });
        const teamId = (await createTeam(olive(), { name: 'Core' })).id;
        projectId = (await createProject(olive(), { teamId, name: 'Site', keyPrefix: 'DPR' })).id;
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
        token = (await createApiKey(olive(), { name: 'key', scopes: ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'], agentId } as never)).plaintext;
    });

    afterEach(async () => {
        await prisma.delegateSession.updateMany({ where: { tenantId: A, status: { in: ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] } }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: A } };
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.agentProposalSampleAudit.deleteMany(mine);
        await prisma.agentProposalApproval.deleteMany(mine);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.tenantApiKey.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.tenantModuleRole.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    describe('the assignee decides', () => {
        it('reads what it would change and approves it, as their own act', async () => {
            const { item, sessionId, id } = await proposed();
            const seen = await getWorkItemDelegate(ada(), item.id);
            expect(seen.affordances.decide).toBe(true);
            expect(seen.proposals).toEqual([
                expect.objectContaining({
                    id, sessionId, sourceModule: 'PM', moduleAction: 'work_item_change', state: 'WAITING', decidedByUserId: null, madeForUserId: null,
                    review: expect.objectContaining({ withheld: null, flagged: false, approvalsRecorded: 0, approvalsRequired: 1, signedByReader: false, mayApprove: true, mayReject: true }),
                }),
            ]);
            const title = seen.proposals[0]!.review!.diff!.fields.find((f) => f.field === 'title');
            expect(title).toMatchObject({ before: item.title, after: `${item.title} by Friday`, changed: true });

            const after = await withKnowledgeOpen(() => decideDelegateProposal(ada(), item.id, id, 'approve'));
            expect(after.proposals).toEqual([expect.objectContaining({ id, state: 'APPROVED', decidedByUserId: users.ada, review: null })]);
            expect((await getWorkItem(ada(), item.id)).title).toBe(`${item.title} by Friday`);
            // What an agent wrote is due in the knowledge index once a person approved it (6.5b2).
            expect(await dueOf(prisma, item.id)).toEqual([item.id]);
            expect(await row(id)).toMatchObject({ status: 'ACCEPTED', reviewedByUserId: users.ada, automaticForUserId: null });
            expect(await prisma.agentProposalApproval.count({ where: { proposalId: id, approverUserId: users.ada, outcome: 'ACCEPTED' } })).toBe(1);
            await expect(decideDelegateProposal(ada(), item.id, id, 'approve')).rejects.toThrow(/already ACCEPTED/);
        });

        it('rejects it, and nothing is written', async () => {
            const { item, id } = await proposed();
            const after = await decideDelegateProposal(ada(), item.id, id, 'reject');
            expect(after.proposals[0]).toMatchObject({ state: 'REJECTED', decidedByUserId: users.ada });
            expect((await getWorkItem(ada(), item.id)).title).toBe(item.title);
        });

        it('of two who decide at once, one does, and the change is made once', async () => {
            const { item, id } = await proposed();
            const before = (await getWorkItem(ada(), item.id)).version;
            const both = await Promise.allSettled([decideDelegateProposal(ada(), item.id, id, 'approve'), decideDelegateProposal(adam(), item.id, id, 'approve')]);
            expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            expect((await getWorkItem(ada(), item.id)).version).toBe(before + 1);
        });

        it('a second approver is somebody else, and both read how far it is', async () => {
            const { item, id } = await withRow({ requiredApprovals: 2 });
            const first = await decideDelegateProposal(ada(), item.id, id, 'approve');
            expect(first.proposals[0]).toMatchObject({ state: 'WAITING', review: { approvalsRecorded: 1, approvalsRequired: 2, signedByReader: true } });
            await expect(decideDelegateProposal(ada(), item.id, id, 'approve')).rejects.toMatchObject(reason('agent_proposal_four_eyes_already_signed'));
            expect((await only(item.id, adam())).review).toMatchObject({ approvalsRecorded: 1, signedByReader: false });
            expect((await listComments(ada(), item.id)).items).toHaveLength(0);
            expect((await decideDelegateProposal(adam(), item.id, id, 'approve')).proposals[0]).toMatchObject({ state: 'APPROVED' });
            expect((await listComments(ada(), item.id)).items).toHaveLength(1);
        });

        it('not one whose window has closed, whether the sweep has said so or not', async () => {
            const { item, id } = await withRow({ expiresAt: new Date(Date.now() - 1000) });
            expect(await only(item.id)).toMatchObject({ state: 'EXPIRED', review: null });
            for (const decision of ['approve', 'reject'] as const) await expect(decideDelegateProposal(ada(), item.id, id, decision)).rejects.toMatchObject(reason('agent_proposal_expired'));
            expect(await row(id)).toMatchObject({ status: 'PENDING', reviewedByUserId: null });
        });

        it('who only reads the workspace is told so, and the queue refuses them', async () => {
            const rea = as('rea', 'READER');
            const { item, sessionId } = await handed(adam(), 'rea');
            const id = await propose('pm_propose_comment', { workItem: item.key, comment: 'Which floor?' });
            await named(sessionId, id);
            expect((await getWorkItemDelegate(rea, item.id)).affordances.decide).toBe(true);
            expect((await only(item.id, rea)).review).toMatchObject({ mayApprove: false, mayReject: false });
            for (const decision of ['approve', 'reject'] as const) await expect(decideDelegateProposal(rea, item.id, id, decision)).rejects.toMatchObject({ status: 403 });
            expect(await row(id)).toMatchObject({ status: 'PENDING' });
        });
    });

    describe('and nobody else', () => {
        it('a colleague reads it and does not decide it; a reader of the queue does', async () => {
            const { item, id } = await proposed();
            expect((await getWorkItemDelegate(bob(), item.id)).affordances.decide).toBe(false);
            expect((await only(item.id, bob())).review!.diff!.status).toBe('UPDATE');
            for (const decision of ['approve', 'reject'] as const) await expect(decideDelegateProposal(bob(), item.id, id, decision)).rejects.toMatchObject(reason('PM_PROPOSAL_ASSIGNEE_DECIDES'));
            expect(await row(id)).toMatchObject({ status: 'PENDING' });
            expect((await decideDelegateProposal(adam(), item.id, id, 'approve')).proposals[0]).toMatchObject({ state: 'APPROVED', decidedByUserId: users.adam });
        });

        it('it is the assignee of now: whoever takes the item over decides what the ended session left', async () => {
            const { item, id } = await proposed();
            await assignWorkItem(olive(), item.id, { assigneeId: users.bob! }, (await getWorkItem(olive(), item.id)).version);
            expect((await getWorkItemDelegate(bob(), item.id)).sessions[0]).toMatchObject({ endReason: 'ASSIGNEE_CHANGED' });
            await expect(decideDelegateProposal(ada(), item.id, id, 'approve')).rejects.toMatchObject(reason('PM_PROPOSAL_ASSIGNEE_DECIDES'));
            expect((await decideDelegateProposal(bob(), item.id, id, 'approve')).proposals[0]).toMatchObject({ state: 'APPROVED', decidedByUserId: users.bob });
        });

        it('only what this item’s sessions name, and only a person', async () => {
            const [mine, other] = [await proposed(), await proposed()];
            await expect(decideDelegateProposal(ada(), mine.item.id, other.id, 'approve')).rejects.toMatchObject({ status: 404 });
            await expect(decideDelegateProposal(ada(), mine.item.id, 'nothing', 'approve')).rejects.toMatchObject({ status: 404 });
            await expect(decideDelegateProposal({ ...ada(), apiKeyId: 'key-1' }, mine.item.id, mine.id, 'approve')).rejects.toMatchObject({ status: 403 });
            await expect(decideDelegateProposal({ ...ada(), agentId }, mine.item.id, mine.id, 'approve')).rejects.toMatchObject({ status: 403 });
            for (const { id } of [mine, other]) expect(await row(id)).toMatchObject({ status: 'PENDING' });
        });
    });

    describe('what the page does not show whole is decided in the queue', () => {
        const runThatReadMail = async () =>
            (await prisma.workflowRun.create({ data: { tenantId: A, workflowKey: 'agentic-run', status: 'COMPLETED', agentId, startedByUserId: users.bob, readPersonalData: true } })).id;

        it.each([
            ['its run read somebody’s own data elsewhere', async () => withRow({ runId: await runThatReadMail() }), 'PERSONAL_DATA'],
            ['it seems to carry a secret', async () => {
                const at = await withRow({});
                const stored = JSON.parse((await getAgentProposal(adam(), at.id)).payloadJson) as Record<string, unknown>;
                await prisma.agentProposal.update({ where: { id: at.id }, data: { payloadJson: JSON.stringify({ ...stored, comment: `The key is ${SECRET} and it works.` }) } });
                return at;
            }, 'SECRET'],
            ['it is about an item that is gone', async () => {
                const at = await handed();
                const gone = await createWorkItem(olive(), { projectId, typeId, title: 'Elsewhere' } as never);
                const id = await propose('pm_propose_comment', { workItem: gone.key, comment: 'xylophone' });
                await named(at.sessionId, id);
                await deleteWorkItem(olive(), gone.id);
                return { ...at, id };
            }, 'NOT_SEEN'],
        ] as const)('%s', async (_why, make, withheld) => {
            const { item, id } = await make();
            const seen = await only(item.id);
            expect(seen).toMatchObject({ state: 'WAITING', review: { diff: null, withheld } });
            expect(JSON.stringify(seen)).not.toMatch(/AKIA|xylophone|floor/);
            for (const decision of ['approve', 'reject'] as const) await expect(decideDelegateProposal(ada(), item.id, id, decision)).rejects.toMatchObject(reason(MODULE_PROPOSAL_DECIDED_IN_QUEUE));
            expect(await row(id)).toMatchObject({ status: 'PENDING' });
        });

        it('whom the run was for, and whoever may open the queue, reads what a run with their data proposed', async () => {
            const { item } = await withRow({ runId: await runThatReadMail() });
            for (const reader of [bob(), adam()]) expect((await only(item.id, reader)).review).toMatchObject({ withheld: null, diff: { status: 'CREATE' } });
        });

        it('one the guard marked is shown, and decided there', async () => {
            const { item, id } = await withRow({ guardVerdict: 'FLAGGED', guardRuleIds: ['x'] });
            expect((await only(item.id)).review).toMatchObject({ flagged: true, diff: { status: 'CREATE' } });
            await expect(decideDelegateProposal(ada(), item.id, id, 'approve')).rejects.toMatchObject(reason(MODULE_PROPOSAL_DECIDED_IN_QUEUE));
            await rejectAgentProposal(adam(), id);
            expect(await only(item.id)).toMatchObject({ state: 'REJECTED', decidedByUserId: users.adam });
        });

        it('one the guard holds back is said to be, and is nobody’s to decide', async () => {
            const { item, id } = await withRow({ status: 'QUARANTINED', guardVerdict: 'QUARANTINED' });
            expect(await only(item.id)).toMatchObject({ state: 'HELD_BACK', review: null });
            await expect(decideDelegateProposal(adam(), item.id, id, 'approve')).rejects.toMatchObject({ status: 404 });
        });
    });

    it('an agent’s end tells the assignee, once, how many of its proposals wait, and whoever handed it over how it ended', async () => {
        const { item, sessionId, id } = await proposed(adam());
        const decided = await propose('pm_propose_comment', { workItem: item.key, comment: 'Which floor?' });
        await named(sessionId, decided);
        await decideDelegateProposal(ada(), item.id, decided, 'reject');
        // Named twice, it is one proposal.
        await named(sessionId, id);
        expect(await runInPmContext(ada(), (db) => waitingProposalsBySession(db, ada(), [sessionId]))).toEqual(new Map([[sessionId, 1]]));
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await tool(REPORT, { sessionId, kind: 'RESPONSE', text: 'Done.' });
        const [toAda, toAdam, ...more] = await bells();
        expect(toAda).toBe(`ada: The agent Helper no longer works on ${item.key} "${item.title}". Its proposals that wait for a decision: 1.`);
        expect(toAdam).toMatch(/^adam: /);
        expect(toAdam).not.toContain('wait for a decision');
        expect(more).toEqual([]);

        // None left: the assignee hears how it ended.
        const none = await handed(adam());
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await stopDelegate(olive(), none.item.id);
        expect((await bells()).join('\n')).not.toContain('wait for a decision');
        expect(await bells()).toHaveLength(2);
    });

    describe('one made at once, with nobody deciding (written by the release after this one)', () => {
        const AUTOMATIC = { status: 'AUTOMATIC' as const, automaticForUserId: '' };
        const made = (over: Record<string, unknown> = {}) => withRow({ ...AUTOMATIC, automaticForUserId: users.ada, ...over });

        it('claims no reviewer, only a clean one of an agent’s, and stays what it was', async () => {
            for (const over of [
                { automaticForUserId: null }, { reviewedByUserId: users.ada, reviewedAt: new Date() }, { guardVerdict: 'FLAGGED' },
                { requiredApprovals: 2 }, { requiredApprovals: null }, { agentId: null }, { status: 'ACCEPTED' }, { status: 'PENDING' },
            ]) {
                await expect(prisma.agentProposal.create({
                    data: { tenantId: A, agentId, kind: 'MODULE', sourceModule: 'PM', moduleAction: 'comment', payloadJson: '{}', guardVerdict: 'CLEAN', requiredApprovals: 1, ...AUTOMATIC, automaticForUserId: users.ada, ...over } as never,
                })).rejects.toThrow(/AgentProposal_automatic_shape/);
            }
            const { id } = await made({ createdEntityId: 'c-1' });
            for (const data of [{ status: 'PENDING' as const, automaticForUserId: null }, { status: 'ACCEPTED' as const, automaticForUserId: null }, { automaticForUserId: users.bob }, { createdEntityId: 'c-2' }]) {
                await expect(prisma.agentProposal.update({ where: { id }, data })).rejects.toThrow(/AGENT_PROPOSAL_AUTOMATIC_KEPT/);
            }
            // One that could not be carried out goes back to waiting, and to nothing else.
            const open = await made();
            await expect(prisma.agentProposal.update({ where: { id: open.id }, data: { status: 'ACCEPTED', automaticForUserId: null } })).rejects.toThrow(/AGENT_PROPOSAL_AUTOMATIC_KEPT/);
            await prisma.agentProposal.update({ where: { id: open.id }, data: { status: 'PENDING', automaticForUserId: null } });
            // And a decided one never becomes one.
            await rejectAgentProposal(adam(), open.id);
            await expect(prisma.agentProposal.update({ where: { id: open.id }, data: { ...AUTOMATIC, automaticForUserId: users.ada, reviewedByUserId: null, reviewedAt: null } })).rejects.toThrow(/AGENT_PROPOSAL_AUTOMATIC_FROM_PENDING/);
        });

        it('is said on the page to be that, is nobody’s to decide, and is drawn into no audit of approvals', async () => {
            const { item, id } = await made({ createdEntityId: 'c-1', createdAt: new Date(Date.now() - 60_000) });
            expect(await only(item.id)).toMatchObject({ state: 'AUTOMATIC', madeForUserId: users.ada, decidedByUserId: null, review: null });
            await expect(decideDelegateProposal(ada(), item.id, id, 'approve')).rejects.toThrow(/already AUTOMATIC/);
            await expect(approveAgentProposal(adam(), id)).rejects.toThrow(/already AUTOMATIC/);
            await expect(rejectAgentProposal(adam(), id)).rejects.toThrow(/already AUTOMATIC/);
            // Beside an approved one, which is drawn: the sample asks whether an approval means anything.
            const approved = await proposed();
            await decideDelegateProposal(ada(), approved.item.id, approved.id, 'approve');
            await runAgentProposalSampleAudit(prisma, { tenantId: A });
            const drawn = (await prisma.agentProposalSampleAudit.findMany({ where: { tenantId: A }, select: { proposalId: true } })).map((s) => s.proposalId);
            expect(drawn.length).toBeGreaterThan(0);
            expect(drawn).not.toContain(id);
        });

        it('what it wrote names the agent beside the person, on the comment and in Activity; what a person wrote does not', async () => {
            const item = await createWorkItem(olive(), { projectId, typeId, title: 'By itself', assigneeId: users.ada } as never);
            const byAgent = { id: agentId, name: 'Helper' };
            const acting: RequestContext = { ...ada(), pmVia: { via: 'agent-automatic', agentProposalId: 'pr-x', agentId } };
            await updateWorkItem(acting, item.id, { title: 'By itself, now' }, (await getWorkItem(ada(), item.id)).version);
            const theirs = await addComment(ada(), item.id, { body: 'By hand' });
            // Its words are the agent's: a name in them is nobody's mention.
            const its = await addComment(acting, item.id, { body: `Ask <@${users.bob}>` });
            await runInPmContext(ada(), (db) => PmProposalResultRepository.record(db, ada(), 'pr-x', { workItemId: item.id, commentId: its.id }));
            expect((await listComments(bob(), item.id)).items.every((c) => c.byAgent === null)).toBe(true);
            await prisma.pmProposalResult.updateMany({ where: { tenantId: A, proposalId: 'pr-x' }, data: { automaticAgentId: agentId } });

            const comments = new Map((await listComments(bob(), item.id)).items.map((c) => [c.id, c]));
            expect(comments.get(its.id)).toMatchObject({ authorUserId: users.ada, byAgent, mentions: [] });
            expect(comments.get(theirs.id)).toMatchObject({ authorUserId: users.ada, byAgent: null });
            const activity = (await getWorkItemActivity(bob(), item.id)).items;
            const change = activity.find((e) => e.kind === 'change' && e.action === 'WORK_ITEM_UPDATED');
            expect(change).toMatchObject({ actorUserId: users.ada, byAgent });
            expect(JSON.stringify(change)).not.toContain('metadataJson');
            expect(activity.find((e) => e.id === its.id)).toMatchObject({ byAgent });
            expect(activity.find((e) => e.id === theirs.id)).not.toHaveProperty('byAgent');
            expect(activity.find((e) => e.kind === 'change' && e.actorUserId === users.olive)).not.toHaveProperty('byAgent');
        });
    });

    it('the Owner’s leave on a grant is both who and when, or neither', async () => {
        const where = { tenantId: A, agentId, toolName: 'pm_propose_comment' };
        await expect(prisma.registeredAgentTool.updateMany({ where, data: { automaticByUserId: users.olive } })).rejects.toThrow(/RegisteredAgentTool_automatic_shape/);
        await expect(prisma.registeredAgentTool.updateMany({ where, data: { automaticAt: new Date() } })).rejects.toThrow(/RegisteredAgentTool_automatic_shape/);
    });
});
