/**
 * A work item handed to an agent that runs here, through both ends of the seam
 * (Islestone module 6.3c): the module's sessions and the Platform's requests,
 * engine admission and result job, on real rows with row-level security live.
 *
 * `pm-delegate-runs.test.ts` stands in for the Platform and
 * `module-agent-runs.test.ts` for the module; this holds that they fit. Runs are
 * admitted and queued, never executed: a run's end is written as the engines
 * write it, a status on its row and an answer in the decision log.
 */
const envOverride: Record<string, string | undefined> = { AGENT_PROFILES: '1', AGENT_DRIVER_TOOL_RUNNER: '1' };
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (typeof key === 'string' && key in envOverride ? envOverride[key] : Reflect.get(target, key)),
        }),
    };
});
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async () => undefined),
}));

import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { approveAgentProfileVersion, createAgentProfile, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { deliverModuleAgentRunResults } from '@/app-layer/usecases/module-agent-run-results';
import { getAgentWorkItem } from '@/app-layer/usecases/pm/agent-reads';
import { delegateWorkItem, getWorkItemDelegate, listDelegateOptions, promptDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { sweepDelegateSessions } from '@/app-layer/usecases/pm/delegated-work';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { rebuildRunContext } from '@/app-layer/usecases/workflow-runs';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

/** Runs at once: enough that only the cases about that number meet it. */
const MANY = 50;
const SUITE = randomUUID().slice(0, 8);
const A = `pm-drp-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const users: Record<string, string> = {};
let orgId = '';
let agentId = '';
let projectId = '';
let typeId = '';
let doneStateId = '';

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
const olive = () => as('olive', 'OWNER', 'OWNER');
const max = () => as('max');
const results = () => deliverModuleAgentRunResults({ tenantId: A });
const sweep = async () => sweepDelegateSessions(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-delegate-session-sweep' }), new Date());

let n = 0;
const newItem = () => createWorkItem(olive(), { projectId, typeId, title: `Item ${++n}`, description: 'Mind the xylophone', assigneeId: users.max } as never);
/** The runs of an agent, the newest first. */
const runs = () => prisma.workflowRun.findMany({ where: { tenantId: A }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }] });
const newest = async () => (await runs())[0]!;
/** What a run was told: its one input, read back under the workspace's own key. */
async function toldTo(run: { id: string }): Promise<string> {
    const row = await runInTenantContext(olive(), (db) => db.workflowRun.findFirstOrThrow({ where: { id: run.id }, select: { contextJson: true } }));
    return (JSON.parse(row.contextJson!) as { input: { task: string } }).input.task;
}
async function finish(runId: string, answer: string | null, status: 'COMPLETED' | 'FAILED' = 'COMPLETED') {
    if (answer !== null) {
        await prisma.aiDecisionLog.create({
            data: { tenantId: A, feature: 'agentic-run:delegation', provider: 'anthropic', model: 'claude-opus-5-5', inputDigest: 'd'.repeat(64), outputSummary: answer, sessionRef: runId },
        });
    }
    await prisma.workflowRun.update({ where: { id: runId }, data: { status, completedAt: new Date() } });
}
const session = async (itemId: string) => (await getWorkItemDelegate(max(), itemId)).sessions[0]!;

beforeAll(async () => {
    process.env.MODULE_PREVIEW_PM_TENANTS = A;
    orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
    await createTenantWithDek({ id: A, name: A, slug: A, organization: { connect: { id: orgId } } });
    await prisma.tenantSecuritySettings.create({ data: { tenantId: A, agentDriver: 'TOOL_RUNNER', agentMaxConcurrentRuns: MANY } });
    for (const [key, role] of [['olive', 'OWNER'], ['adam', 'ADMIN'], ['max', 'EDITOR']] as const) {
        const email = `pm-drp-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
    }
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Host ${SUITE}`, ownerUserId: users.olive! } });
    agentId = (
        await prisma.registeredAgent.create({
            data: {
                tenantId: A, aiSystemId: aiSystem.id, name: 'Helper', autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY', ownerUserId: users.olive!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
            },
        })
    ).id;
    await prisma.registeredAgentTool.create({ data: { tenantId: A, agentId, toolName: 'pm_get_work_item', grantedByUserId: users.olive! } });
    const created = await createAgentProfile(as('olive', 'OWNER', 'OWNER'), agentId, {
        instructions: 'Do the work you are handed.', toolNames: ['pm_get_work_item'], skillRefs: [], modelTier: 'balanced', effort: 'medium', maxTurns: 10,
        outputKind: 'ANSWER_ONLY', allowedTriggers: ['ASK'],
    });
    await submitAgentProfileVersion(as('olive', 'OWNER', 'OWNER'), agentId, 1);
    await approveAgentProfileVersion(as('adam', 'ADMIN'), agentId, 1, { instructionsHash: created.instructionsHash });
    // Written past the request schema: this holds the seam, whichever release may save the trigger.
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`UPDATE "AgentProfileVersion" SET "allowedTriggers" = ARRAY['ASK', 'DELEGATION'] WHERE "profileId" = $1`, created.profileId);
    });
    const teamId = (await createTeam(olive(), { name: 'Core' })).id;
    projectId = (await createProject(olive(), { teamId, name: 'Site', keyPrefix: 'DRP' })).id;
    doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
    typeId = (await listWorkItemTypes(olive()))[0]!.id;
});

afterAll(async () => {
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
    const mine = { where: { tenantId: A } };
    await prisma.moduleAgentRun.deleteMany(mine);
    await prisma.agentProposal.deleteMany(mine);
    await prisma.workflowRun.deleteMany(mine);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of ['AiDecisionLog', 'AgentProfileVersion', 'AgentProfile']) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, A);
    });
    await prisma.registeredAgentTool.deleteMany(mine);
    await prisma.registeredAgent.deleteMany(mine);
    await prisma.aiSystem.deleteMany(mine);
    await prisma.tenantSecuritySettings.deleteMany(mine);
    await deleteAuditRowsForTenants(prisma, [A]);
    await prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } });
    await prisma.notification.deleteMany(mine);
    await prisma.notificationOutbox.deleteMany(mine);
    await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
    await prisma.tenantModuleRole.deleteMany(mine);
    await prisma.tenantMembership.deleteMany(mine);
    await prisma.tenant.deleteMany({ where: { id: A } });
    await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, Object.values(users));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
    await prisma.$disconnect();
});

describe('a work item handed to an agent that runs here', () => {
    it('starts a run that reads the item, waits on its question, and finishes with its next answer', async () => {
        expect(await listDelegateOptions(max())).toEqual([{ id: agentId, name: 'Helper', ownerUserId: users.olive, runsHere: true }]);
        const item = await newItem();
        const handed = await delegateWorkItem(max(), item.id, { agentId, text: 'Order the boards' });
        const first = await newest();
        expect(first).toMatchObject({ status: 'RUNNING', agentId, startedByUserId: users.max });
        expect(handed.sessions[0]).toMatchObject({ status: 'ACTIVE', runsHere: true, run: { state: 'WORKING' }, startRefusal: null });
        expect(await toldTo(first)).toContain(item.key);
        expect(await toldTo(first)).toContain('Order the boards');
        expect(await toldTo(first)).not.toContain('xylophone');

        // The context the worker rebuilds reads the item, as the person who handed it over.
        const worker = await rebuildRunContext(first as never);
        expect(await getAgentWorkItem(worker!, item.key)).toMatchObject({ key: item.key });

        await finish(first.id, 'QUESTION: oak or pine?');
        expect(await results()).toMatchObject({ due: 1, delivered: 1 });
        expect(await session(item.id)).toMatchObject({ status: 'AWAITING_INPUT', run: null });
        expect((await session(item.id)).entries.map((e) => [e.kind, e.text])).toEqual([['PROMPT', 'Order the boards'], ['QUESTION', 'oak or pine?']]);

        await promptDelegate(max(), item.id, { text: 'Oak' });
        const second = await newest();
        expect(second.id).not.toBe(first.id);
        expect(await toldTo(second)).toContain('Oak');
        expect(await toldTo(second)).toContain('oak or pine?');
        const { id: proposalId } = await prisma.agentProposal.create({ data: { tenantId: A, agentId, runId: second.id, kind: 'RISK', payloadJson: '{"title":"x"}', rationale: 'The boards need a budget.' } });
        await finish(second.id, 'Oak boards are ordered.');
        expect(await results()).toMatchObject({ due: 1, delivered: 1 });
        const done = await session(item.id);
        expect(done).toMatchObject({ status: 'COMPLETE', endReason: 'FINISHED', run: null });
        expect(done.entries.slice(2).map((e) => [e.kind, e.text, e.proposalId])).toEqual([
            ['PROMPT', 'Oak', null],
            ['ACTION', 'The boards need a budget.', proposalId],
            ['RESPONSE', 'Oak boards are ordered.', null],
        ]);
        expect(await prisma.moduleAgentRun.count({ where: { tenantId: A, closedAt: null } })).toBe(0);
    });

    it('a person who stops the agent stops its run, and the run’s end changes nothing after', async () => {
        const item = await newItem();
        await delegateWorkItem(max(), item.id, { agentId });
        const run = await newest();
        await stopDelegate(max(), item.id);
        expect(await newest()).toMatchObject({ id: run.id, status: 'ABORTED' });
        await results();
        expect(await session(item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', run: null });
    });

    it('a closed item’s run is stopped by the job', async () => {
        const item = await newItem();
        await delegateWorkItem(max(), item.id, { agentId });
        const run = await newest();
        await setWorkItemState(olive(), item.id, { stateId: doneStateId } as never);
        expect(await newest()).toMatchObject({ id: run.id, status: 'RUNNING' });
        await sweep();
        expect(await newest()).toMatchObject({ id: run.id, status: 'ABORTED' });
        expect(await session(item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'ITEM_CLOSED' });
        await results();
    });

    it('a run that fails ends the session as failed', async () => {
        const item = await newItem();
        await delegateWorkItem(max(), item.id, { agentId });
        await finish((await newest()).id, null, 'FAILED');
        await results();
        expect(await session(item.id)).toMatchObject({ status: 'ERROR', endReason: 'RUN_FAILED' });
    });

    it('while the workspace runs as many agents as it may, the session waits and the job starts it later', async () => {
        await prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data: { agentMaxConcurrentRuns: 1 } });
        const [one, two] = [await newItem(), await newItem()];
        await delegateWorkItem(max(), one.id, { agentId });
        const busy = await newest();
        const waits = await delegateWorkItem(max(), two.id, { agentId, text: 'Then this' });
        expect(waits.sessions[0]).toMatchObject({ status: 'PENDING', run: null, startRefusal: 'BUSY' });
        await sweep();
        expect((await newest()).id).toBe(busy.id);

        await finish(busy.id, 'Done.');
        await results();
        await sweep();
        const next = await newest();
        expect(next.id).not.toBe(busy.id);
        expect(await toldTo(next)).toContain('Then this');
        expect(await session(two.id)).toMatchObject({ status: 'ACTIVE', run: { state: 'WORKING' }, startRefusal: null });
        await stopDelegate(max(), two.id);
        await prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data: { agentMaxConcurrentRuns: MANY } });
        await results();
    });

    it('in a workspace that keeps its AI inside the deployment no run is made, and the session says that it cannot run here (H6)', async () => {
        const residency = (aiResidency: 'LOCAL_ONLY' | 'EXTERNAL') => prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data: { aiResidency } });
        await residency('LOCAL_ONLY');
        try {
            const item = await newItem();
            const before = (await runs()).length;
            const answer = await delegateWorkItem(max(), item.id, { agentId, text: 'Order the boards' });
            // Not "the run failed", which is all a person heard while the engine was the one to refuse.
            expect(answer.sessions[0]).toMatchObject({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'NOT_RUNNABLE', run: null });
            expect(await runs()).toHaveLength(before);
        } finally {
            await residency('EXTERNAL');
        }
    });

    it('a person who may not start runs is told so on the session', async () => {
        // A member of the module by a role of their own, and a reader of everything else.
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.max!, module: 'PM', role: 'MEMBER' } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.max }, data: { role: 'READER' } });
        const item = await newItem();
        const answer = await delegateWorkItem(as('max', 'READER'), item.id, { agentId });
        expect(answer.sessions[0]).toMatchObject({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'NOT_ALLOWED' });
        await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.max }, data: { role: 'EDITOR' } });
    });
});
