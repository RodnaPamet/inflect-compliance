/**
 * P11.3c3 — A MODULE'S PROPOSAL THROUGH THE ONE PROPOSAL QUEUE (Inflect
 * Business, U25).
 *
 * `crm_propose_task` is read in `tests/unit/module-agent-proposals.test.ts`
 * with its usecases mocked. Against a real database, in a workspace holding
 * CRM alone (EXPLICIT policy: ERP, GRC and Audit are off), this proves:
 *
 *   1. PROPOSING queues one PENDING `MODULE` row per item, naming the module
 *      and its action, and creates no task; the reviewer's diff shows the
 *      account, deal and due date by name;
 *   2. APPROVING runs `createCrmTask` as the approver: one CRM task, keyed by
 *      the proposal, theirs to do; a retried apply opens no second task, and a
 *      second approval is refused;
 *   3. THE APPROVER needs the key the record asks for
 *      (`MODULE_PROPOSAL_APPROVER_NEEDS_KEY`), and edits are refused
 *      (`MODULE_PROPOSAL_NOT_EDITABLE`), each leaving the row PENDING;
 *   4. A PRIVATE ACCOUNT cannot be named in a proposal, and nothing is queued;
 *   5. A WORKSPACE WITHOUT CRM is offered no module tool and cannot store one;
 *   6. A WORKSPACE THAT STOPS HOLDING CRM no longer lists, reads or approves
 *      the proposal it queued while it held it;
 *   7. THE BRAKE (`MODULE_PROPOSALS_IMPLEMENTED`), set back to false, refuses
 *      proposing and approving and withdraws the tool, while the queue still
 *      reads the row.
 *
 * The brake ships false in this release (deploy 1 of 2), so the suite forces it
 * through a getter on the leaf module: the bodies under test are the real ones.
 */
let mockModuleBrake = true;
jest.mock('@/lib/agentic/proposal-kind-rollout', () => {
    const actual = jest.requireActual('@/lib/agentic/proposal-kind-rollout');
    // defineProperty, not a getter in an object literal beside a spread: the
    // spread compiles to Object.assign, which reads the getter once and keeps
    // the value, and the brake could then never be moved.
    return Object.defineProperty(
        {
            ...actual,
            withheldProposalDiff: (kind: string) =>
                actual.withheldProposalDiff(kind, actual.PROCESS_MAP_PROPOSALS_IMPLEMENTED, mockModuleBrake),
        },
        'MODULE_PROPOSALS_IMPLEMENTED',
        { enumerable: true, get: () => mockModuleBrake },
    );
});

import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import {
    MODULE_PROPOSAL_APPROVER_NEEDS_KEY,
    MODULE_PROPOSAL_NOT_EDITABLE,
    MODULE_PROPOSAL_NOT_HELD,
    MODULE_PROPOSALS_NOT_AVAILABLE,
    approveAgentProposal,
    createAgentProposal,
    getAgentProposal,
    listAgentProposals,
    rejectAgentProposal,
} from '@/app-layer/usecases/agent-proposals';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import { loadableProposeTools, runProposeTool } from '@/lib/mcp/tools/propose-tools';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { verifyApiKey } from '@/lib/auth/api-key-auth';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cap-a-${SUITE}`;
const ORG_B = `cap-b-${SUITE}`;
/** CRM alone: EXPLICIT policy, CRM granted, nothing else. */
const T1 = `cap-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cap-t2-${SUITE}`;
const TENANTS = [T1, T2];
const TOOL = 'crm_propose_task';
const MODULE_ACTION = { module: 'CRM', action: 'task' } as const;

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user = { owner: '', seller: '', seller2: '', owner2: '' };
const fixture = { accountId: '', dealId: '', privateAccountId: '' };

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function refusal(p: Promise<unknown>): Promise<{ status?: number; reason?: unknown; message: string }> {
    try {
        await p;
    } catch (e) {
        const err = e as { status?: number; message: string; details?: { reason?: unknown } };
        return { status: err.status, reason: err.details?.reason, message: err.message };
    }
    throw new Error('expected a refusal, and the call succeeded');
}

const item = (over: Record<string, unknown> = {}) => ({
    accountId: fixture.accountId,
    dealId: fixture.dealId,
    title: 'Call about the renewal',
    due: { kind: 'DATE', on: '2027-01-15', timeZone: 'Europe/Sofia' },
    ...over,
});

async function proposeAs(ctx: RequestContext, over: Record<string, unknown> = {}): Promise<string> {
    const r = await createAgentProposal(ctx, {
        kind: 'MODULE',
        moduleAction: { ...MODULE_ACTION },
        payload: item(over),
        policyCardVersion: 0,
    });
    return r.id;
}

/** The row stayed PENDING, unsigned, and created nothing. */
async function expectUntouched(id: string): Promise<void> {
    const row = await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { status: true, createdEntityId: true } });
    expect(row).toEqual({ status: 'PENDING', createdEntityId: null });
    expect(await prisma.agentProposalApproval.count({ where: { proposalId: id } })).toBe(0);
    expect(await prisma.task.count({ where: { tenantId: T1, createKey: `crm:agent-proposal-${id}` } })).toBe(0);
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_A], module: 'CRM' } });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    for (const tenantId of TENANTS) {
        await prisma.tenantSecuritySettings.create({ data: { tenantId, requireRegisteredAgent: false, aiGuardMode: 'AUDIT' } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cap-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CAP ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
        ],
    });

    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Albatross Holdings' });
    fixture.accountId = account.id;
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Albatross renewal', amount: '1250' })).deal.id;
    const hidden = await createCrmAccount(seller, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateAccountId = hidden.id;
});

afterEach(() => {
    mockModuleBrake = true;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.agentProposalApproval.deleteMany(inTenants);
    await prisma.agentProposal.deleteMany(inTenants);
    await prisma.registeredAgentTool.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.registeredAgent.deleteMany(inTenants);
    await prisma.aiSystem.deleteMany(inTenants);
    await prisma.notification.deleteMany(inTenants);
    await prisma.taskComment.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenantSecuritySettings.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('proposing', () => {
    it('the tool queues one PENDING module row per item, and creates no task', async () => {
        const seller = await ctxOf(T1, user.seller);
        const inv = await resolveMcpInvocation(seller);
        expect(loadableProposeTools(inv).map((t) => t.name)).toContain(TOOL);
        await runProposeTool(inv, TOOL, { items: [item(), item({ title: 'Send the revised quote', dealId: null, due: null })] });

        const rows = await prisma.agentProposal.findMany({
            where: { tenantId: T1, kind: 'MODULE' },
            select: { id: true, status: true, operation: true, sourceModule: true, moduleAction: true },
            orderBy: { createdAt: 'asc' },
        });
        expect(rows.map((r) => [r.status, r.operation, r.sourceModule, r.moduleAction])).toEqual([
            ['PENDING', 'CREATE', 'CRM', 'task'],
            ['PENDING', 'CREATE', 'CRM', 'task'],
        ]);
        expect(await prisma.task.count({ where: { tenantId: T1, sourceModule: 'CRM' } })).toBe(0);

        // The reviewer reads names, never ids alone.
        const read = await getAgentProposal(await ctxOf(T1, user.owner), rows[0].id);
        const diff = (await buildProposalDiffs(await ctxOf(T1, user.owner), [read])).get(rows[0].id)!;
        expect(diff.status).toBe('CREATE');
        expect(diff.fields.map((f) => [f.field, f.after])).toEqual([
            ['title', 'Call about the renewal'],
            ['account', 'Albatross Holdings'],
            ['deal', 'Albatross renewal'],
            ['due', '2027-01-15 (Europe/Sofia)'],
        ]);
    });

    it('an agent’s own key proposes: it reads CRM and holds nothing that writes there', async () => {
        const owner = await ctxOf(T1, user.owner);
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: T1, name: `CAP host ${SUITE}`, ownerUserId: user.owner } });
        const agent = await prisma.registeredAgent.create({
            data: {
                tenantId: T1,
                aiSystemId: aiSystem.id,
                name: `CAP ${SUITE}`,
                autonomyLevel: 2,
                dataAccessScope: 'READ_TENANT_DATA',
                reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY',
                ownerUserId: user.owner,
                status: 'ACTIVE',
                riskTier: 'LOW',
                riskTierScoredAt: new Date(),
            },
        });
        await prisma.registeredAgentTool.create({ data: { tenantId: T1, agentId: agent.id, toolName: TOOL, grantedByUserId: user.owner } });
        const { plaintext } = await createApiKey(owner, { name: 'CAP key', scopes: ['mcp:read', 'mcp:propose', 'crm:read'], agentId: agent.id });
        const verified = await verifyApiKey(plaintext, null);
        if (!verified.valid) throw new Error(verified.reason);
        expect(verified.ctx.appPermissions.crm.accounts_manage).toBe(false);

        const reply = await runProposeTool(await resolveMcpInvocation(verified.ctx), TOOL, { items: [item({ title: 'Asked by an agent' })] });
        const [id] = (JSON.parse(reply.content[0].text) as { proposalIds: string[] }).proposalIds;
        expect((await approveAgentProposal(owner, id)).status).toBe('ACCEPTED');
        const task = await prisma.task.findFirstOrThrow({ where: { tenantId: T1, createKey: `crm:agent-proposal-${id}` }, select: { title: true, createdByUserId: true } });
        expect(task).toEqual({ title: 'Asked by an agent', createdByUserId: user.owner });
    });

    it('a private account cannot be named, and nothing is queued', async () => {
        const seller = await ctxOf(T1, user.seller);
        const before = await prisma.agentProposal.count({ where: { tenantId: T1 } });
        const r = await refusal(proposeAs(seller, { accountId: fixture.privateAccountId, dealId: null }));
        expect([r.status, r.reason]).toEqual([403, 'CRM_PROPOSAL_NEEDS_TEAM_ACCOUNT']);
        expect(await prisma.agentProposal.count({ where: { tenantId: T1 } })).toBe(before);
    });

    it('a workspace without CRM is offered no module tool and cannot store one', async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        expect(loadableProposeTools(await resolveMcpInvocation(owner2)).map((t) => t.name)).not.toContain(TOOL);
        const r = await refusal(proposeAs(owner2));
        expect([r.status, r.reason]).toEqual([403, MODULE_PROPOSAL_NOT_HELD]);
        expect(await prisma.agentProposal.count({ where: { tenantId: T2 } })).toBe(0);
    });
});

describe('approving', () => {
    it('creates one CRM task as the approver, keyed by the proposal', async () => {
        const id = await proposeAs(await ctxOf(T1, user.seller));
        const owner = await ctxOf(T1, user.owner);
        const outcome = await approveAgentProposal(owner, id);
        expect(outcome.status).toBe('ACCEPTED');

        const tasks = await prisma.task.findMany({
            where: { tenantId: T1, createKey: `crm:agent-proposal-${id}` },
            select: { id: true, title: true, sourceModule: true, createdByUserId: true, assigneeUserId: true, dueOn: true },
        });
        expect(tasks).toHaveLength(1);
        const [task] = tasks;
        expect(outcome.createdEntityId).toBe(task.id);
        expect([task.title, task.sourceModule, task.createdByUserId, task.assigneeUserId]).toEqual([
            'Call about the renewal',
            'CRM',
            user.owner,
            user.owner,
        ]);
        expect(task.dueOn?.toISOString().slice(0, 10)).toBe('2027-01-15');

        // A retried apply (a crash after the task, before the claim settled)
        // replays the same task; a second approval is refused.
        const stored = JSON.parse((await getAgentProposal(owner, id)).payloadJson);
        const again = await moduleProposalAction('CRM', 'task')!.apply(owner, stored, { proposalId: id });
        expect(again.entityId).toBe(task.id);
        await expect(approveAgentProposal(owner, id)).rejects.toThrow(/already ACCEPTED/);
        expect(await prisma.task.count({ where: { tenantId: T1, createKey: `crm:agent-proposal-${id}` } })).toBe(1);
    });

    it('an approver without the record’s key is refused, and the row stays PENDING', async () => {
        const id = await proposeAs(await ctxOf(T1, user.seller));
        const owner = await ctxOf(T1, user.owner);
        const withoutKey: RequestContext = {
            ...owner,
            appPermissions: { ...owner.appPermissions, crm: { ...owner.appPermissions.crm, accounts_manage: false } },
        };
        const r = await refusal(approveAgentProposal(withoutKey, id));
        expect([r.status, r.reason]).toEqual([403, MODULE_PROPOSAL_APPROVER_NEEDS_KEY]);
        await expectUntouched(id);
    });

    it('an account that is gone is refused before the approval is signed, and the row stays PENDING', async () => {
        const seller = await ctxOf(T1, user.seller);
        const account = await createCrmAccount(seller, { name: 'Short-lived Ltd' });
        const id = await proposeAs(seller, { accountId: account.id, dealId: null });
        await prisma.crmAccount.update({ where: { id: account.id }, data: { visibility: 'PRIVATE' } });
        const r = await refusal(approveAgentProposal(await ctxOf(T1, user.seller2), id));
        expect([r.status, r.reason]).toEqual([404, 'CRM_ACCOUNT_NOT_FOUND']);
        await expectUntouched(id);
        // Its own keeper may still act on it.
        expect((await approveAgentProposal(seller, id)).status).toBe('ACCEPTED');
    });

    it('edits are refused: a module proposal is approved exactly as proposed', async () => {
        const id = await proposeAs(await ctxOf(T1, user.seller));
        const r = await refusal(approveAgentProposal(await ctxOf(T1, user.owner), id, { edits: { title: 'Renamed' } }));
        expect([r.status, r.reason]).toEqual([400, MODULE_PROPOSAL_NOT_EDITABLE]);
        await expectUntouched(id);
    });
});

describe('the brake, set back to false', () => {
    it('refuses proposing and approving and withdraws the tool, while the queue still reads the row', async () => {
        const seller = await ctxOf(T1, user.seller);
        const id = await proposeAs(seller);
        mockModuleBrake = false;

        expect(loadableProposeTools(await resolveMcpInvocation(seller)).map((t) => t.name)).not.toContain(TOOL);
        const proposing = await refusal(proposeAs(seller));
        expect(proposing.reason).toBe(MODULE_PROPOSALS_NOT_AVAILABLE);

        const owner = await ctxOf(T1, user.owner);
        const approving = await refusal(approveAgentProposal(owner, id));
        expect(approving.reason).toBe(MODULE_PROPOSALS_NOT_AVAILABLE);
        await expectUntouched(id);

        const read = await getAgentProposal(owner, id);
        expect(read.status).toBe('PENDING');
        const diff = (await buildProposalDiffs(owner, [read])).get(id)!;
        expect(diff.status).toBe('KIND_NOT_APPROVABLE');
        // It can still be rejected.
        await rejectAgentProposal(owner, id);
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id }, select: { status: true } })).status).toBe('REJECTED');
    });
});

describe('a workspace that stops holding CRM', () => {
    it('no longer lists, reads or approves the proposal it queued while it held CRM', async () => {
        const id = await proposeAs(await ctxOf(T1, user.seller));
        await prisma.tenantModuleOptOut.create({ data: { tenantId: T1, module: 'CRM' } });
        try {
            const owner = await ctxOf(T1, user.owner);
            expect(owner.heldModules ?? []).not.toContain('CRM');
            const listed = await listAgentProposals(owner, { status: 'PENDING' });
            expect(listed.map((p: { id: string }) => p.id)).not.toContain(id);
            expect((await refusal(getAgentProposal(owner, id))).status).toBe(404);
            expect((await refusal(approveAgentProposal(owner, id))).status).toBe(404);
            await expectUntouched(id);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: T1, module: 'CRM' } });
        }
    });
});
