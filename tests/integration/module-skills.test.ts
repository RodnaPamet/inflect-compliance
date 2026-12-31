/**
 * A MODULE'S SKILL AND THE TOOL BEHIND IT, END TO END (Islestone module 6.6e).
 *
 * Real database, real usecases, the real `/api/mcp` route with a real agent
 * key, the worker's own body. Two things are made up: the skill, written into a
 * directory that stands in for PM's, and the model, a `fetch` that answers from
 * a list. `pm_propose_comment` stands in for a tool that stands behind the
 * skill. Workspace A holds PM; B has the same agent and does not.
 *
 *   1. Before the record: no agent may be given the tool, the builder does not
 *      show it, and an agent granted it all the same is neither shown it at
 *      `/api/mcp` nor served it. After: each of these, and one queued proposal.
 *   2. A saves the skill on an agent's version, a run pins it, is taught it and
 *      is offered the tool. B is refused it when the version is saved.
 *   3. A run is refused, not run without the skill, when A gave the module up
 *      after approving, before or after the run was queued, and when the worker
 *      that picks it up does not have the skill yet.
 *   4. While A has the tool PAUSED, because people there refused most of what it
 *      proposed (H7): `/api/mcp` neither shows nor serves it, no run that is taught
 *      the skill starts, and a run at work goes on without it. Grants, the builder and
 *      what waits stay as they are, and a lift opens all of it again.
 */
const envOverride: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-integration-faux-key', // pragma: allowlist secret -- a placeholder; the fake fetch answers every request
};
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
jest.mock('@/lib/agentic/module-proposal-catalogue', () => {
    const real = jest.requireActual('@/lib/agentic/module-proposal-catalogue');
    return {
        ...real,
        MODULE_PROPOSAL_ACTION_ENTRIES: real.MODULE_PROPOSAL_ACTION_ENTRIES.map((e: { toolName: string }) =>
            e.toolName === 'pm_propose_comment' ? { ...e, behindSkill: 'pm-made-up-skill' } : e,
        ),
    };
});

import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { MODULE_SKILL_TEXT, moduleSkillDirectory } from '../helpers/module-skill-fixture';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import type { RequestContext } from '@/app-layer/types';
import { getAgentBuilder } from '@/app-layer/usecases/agent-builder';
import { approveAgentProfileVersion, createAgentProfile, startAgentProfileTestRun, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { grantAgentTool, listAgentTools } from '@/app-layer/usecases/agent-tool-exposure';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { startModuleAgentRun } from '@/app-layer/usecases/module-agent-runs';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { executeQueuedWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { skillContentHash } from '@/lib/agentic/flue/skills/evaluation-record';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `msk-a-${SUITE}`;
const B = `msk-b-${SUITE}`;
const TENANTS = [A, B];
const SKILL = 'pm-made-up-skill';
const TOOL = 'pm_propose_comment';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const originalFetch = global.fetch;

const users: Record<string, string> = {};
const agent: Record<string, string> = {};
let orgId = '';
let workItemKey = '';
let pm: ReturnType<typeof moduleSkillDirectory>;

function as(key: string, tenantId: string, role: Role, held: GrantedModuleId[]): RequestContext {
    const moduleRoles = held.includes('PM') ? { PM: role } : {};
    return makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: held,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}
const olive = () => as('olive', A, 'OWNER', ['PM']);
const adam = (held: GrantedModuleId[] = ['PM']) => as('adam', A, 'ADMIN', held);
const bea = () => as('bea', B, 'OWNER', []);

const version = (over: Partial<AgentProfileVersionInput> = {}): AgentProfileVersionInput => ({
    instructions: 'Say what the work item needs. Read the skills you have before you answer.',
    toolNames: ['list_risks', TOOL],
    skillRefs: [{ origin: 'repository', name: SKILL }],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    outputKind: 'ANSWER_AND_PROPOSALS',
    allowedTriggers: ['DELEGATION', 'TEST_RUN'],
    ...over,
});

async function refusalOf(p: Promise<unknown>): Promise<{ reason?: string; message: string }> {
    try {
        await p;
    } catch (err) {
        return { reason: (err as { details?: { reason?: string } }).details?.reason, message: (err as Error).message };
    }
    throw new Error('expected a refusal');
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
    return (await (await POST(req, { params: Promise.resolve({}) } as never)).json()) as Reply;
}

/** The model: answers from a list, then ends; what it was asked is kept. */
let asked: Array<{ system?: unknown; tools?: Array<{ name: string }>; messages?: unknown }> = [];
function installFakeModel(script: unknown[][]): void {
    asked = [];
    global.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const n = asked.push(JSON.parse(String(init?.body))) - 1;
        const content = script[n] ?? [{ type: 'text', text: 'Nothing is missing.' }];
        const body = { id: `msg_${n}`, type: 'message', role: 'assistant', model: 'm', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content, stop_reason: script[n] ? 'tool_use' : 'end_turn' };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
}
const runOf = (id: string) => prisma.workflowRun.findUniqueOrThrow({ where: { id }, select: { status: true, errorMessage: true, mountedSkills: true } });

describeFn('a module’s skill and the tool behind it', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        pm = moduleSkillDirectory('PM');
        orgId = (await prisma.organization.create({ data: { name: `msk-${SUITE}`, slug: `msk-${SUITE}` } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const id of TENANTS) await createTenantWithDek({ id, name: id, slug: id });
        await prisma.tenant.update({ where: { id: A }, data: { organizationId: orgId } });
        for (const [key, tenantId, role] of [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['bea', B, 'OWNER']] as Array<[string, string, Role]>) {
            const email = `msk-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        for (const [tenantId, ownerUserId] of [[A, users.olive!], [B, users.bea!]] as const) {
            const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `Helper host ${SUITE}`, ownerUserId } });
            const row = await prisma.registeredAgent.create({
                data: {
                    ...{ tenantId, aiSystemId: aiSystem.id, name: `Helper ${SUITE}`, ownerUserId, status: 'ACTIVE' },
                    ...{ autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY' },
                    ...{ riskTier: 'LOW', riskTierScoredAt: new Date() },
                },
            });
            agent[tenantId] = row.id;
            await prisma.tenantSecuritySettings.create({ data: { tenantId, agentDriver: 'TOOL_RUNNER' } });
        }
        const teamId = (await createTeam(olive(), { name: 'Platform' })).id;
        const projectId = (await createProject(olive(), { teamId, name: 'Ledger', keyPrefix: 'MSK' })).id;
        const typeId = (await listWorkItemTypes(olive()))[0]!.id;
        workItemKey = (await createWorkItem(olive(), { projectId, typeId, title: 'Close the year' })).key;
    });

    afterAll(async () => {
        global.fetch = originalFetch;
        pm.restore();
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: { in: TENANTS } } };
        await prisma.workflowStep.deleteMany(mine);
        await prisma.aiDecisionLog.deleteMany(mine);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of ['AgentProfileVersion', 'AgentProfile']) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
        });
        await prisma.moduleSkillPause.deleteMany(mine);
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.tenantApiKey.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenantSecuritySettings.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('the tool is given, shown and served once a model has passed the skill, and not before', async () => {
        const grant = () => grantAgentTool(olive(), agent[A]!, { toolName: TOOL });
        const shown = async () => ({
            grantable: (await listAgentTools(olive(), agent[A]!)).available.includes(TOOL),
            builder: (await getAgentBuilder(olive())).tools.map((t) => t.name).includes(TOOL),
        });
        const token = (await createApiKey(olive(), { name: 'helper', scopes: ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'], agentId: agent[A]! } as never)).plaintext;
        const listed = async () => (await rpc(token, 'tools/list')).result!.tools!.map((t) => t.name).includes(TOOL);
        const call = () => rpc(token, 'tools/call', { name: TOOL, arguments: { items: [{ workItem: workItemKey, comment: 'The bank file is missing.' }] } });
        const queued = () => prisma.agentProposal.count({ where: { tenantId: A } });

        pm.write(SKILL, { record: 'none', tools: TOOL });
        expect(await shown()).toEqual({ grantable: false, builder: false });
        expect(await refusalOf(grant())).toEqual({
            reason: 'SKILL_NOT_EVALUATED',
            message: `"${TOOL}" is granted once a model has passed the evaluation of the skill it stands behind, and none has yet.`,
        });
        expect(await prisma.registeredAgentTool.count({ where: { agentId: agent[A] } })).toBe(0);

        // A grant from before the skill's text was changed opens nothing either.
        await prisma.registeredAgentTool.create({ data: { tenantId: A, agentId: agent[A]!, toolName: TOOL, grantedByUserId: users.olive! } });
        expect(await listed()).toBe(false);
        const unknown = await rpc(token, 'tools/call', { name: 'pm_propose_nothing', arguments: { items: [] } });
        const closed = await call();
        expect(closed.result).toBeUndefined();
        expect({ ...closed.error, message: closed.error!.message.replace(TOOL, 'X') }).toEqual({ ...unknown.error, message: unknown.error!.message.replace('pm_propose_nothing', 'X') });
        expect(await queued()).toBe(0);
        await prisma.registeredAgentTool.deleteMany({ where: { agentId: agent[A] } });

        pm.write(SKILL, { tools: TOOL });
        expect(await shown()).toEqual({ grantable: true, builder: true });
        expect(await listed()).toBe(false);
        await grant();
        expect(await listed()).toBe(true);
        expect((await call()).result?.isError).not.toBe(true);
        expect(await queued()).toBe(1);
        // B is told of the module, not of the skill.
        expect((await refusalOf(grantAgentTool(bea(), agent[B]!, { toolName: TOOL }))).reason).toBe('MODULE_NOT_HELD');
    });

    it('a version may name the skill where the module is, once it passes; elsewhere it is refused by name', async () => {
        await prisma.registeredAgentTool.create({ data: { tenantId: A, agentId: agent[A]!, toolName: 'list_risks', grantedByUserId: users.olive! } });
        pm.write(SKILL, { record: 'none', tools: TOOL });
        expect(await refusalOf(createAgentProfile(olive(), agent[A]!, version()))).toMatchObject({ reason: 'SKILL_UNKNOWN', message: expect.stringContaining(`repository:${SKILL}`) });
        pm.write(SKILL, { tools: TOOL });
        expect(await refusalOf(createAgentProfile(bea(), agent[B]!, version({ toolNames: [] })))).toEqual({
            reason: 'SKILL_UNKNOWN',
            message: `"${SKILL}" is a skill of the PM module, which this workspace does not hold. A module's skills are given only where the module is.`,
        });
        const { instructionsHash } = await createAgentProfile(olive(), agent[A]!, version());
        await submitAgentProfileVersion(olive(), agent[A]!, 1);
        await approveAgentProfileVersion(adam(), agent[A]!, 1, { instructionsHash });
    });

    it('a run pins the skill, is taught it, and is offered the tool', async () => {
        installFakeModel([[{ type: 'tool_use', id: 'toolu_0', name: 'activate_skill', input: { name: SKILL } }]]);
        // As a work item handed to the agent starts it: the one start that may propose and holds the module.
        const started = await startModuleAgentRun(olive(), { id: randomUUID(), module: 'PM', subjectId: 'item', agentId: agent[A]!, asUserId: users.olive!, text: 'Say what it needs.' });
        const { runId } = started as Extract<typeof started, { started: true }>;
        expect((await runOf(runId)).mountedSkills).toEqual([{ name: SKILL, version: '1', contentHash: skillContentHash(MODULE_SKILL_TEXT) }]);
        expect(await executeQueuedWorkflowRun(A, runId)).toMatchObject({ status: 'COMPLETED' });
        expect(asked).toHaveLength(2);
        expect(JSON.stringify(asked[0]!.system)).toContain(`${SKILL}: `);
        expect(asked[0]!.tools!.map((t) => t.name).sort()).toEqual(['activate_skill', 'list_risks', TOOL]);
        expect(JSON.stringify(asked[1]!.messages)).toContain(MODULE_SKILL_TEXT);
    });

    it('while the workspace has it paused, the tool is in no list, is refused when called, and no run that is taught the skill starts', async () => {
        const token = (await createApiKey(olive(), { name: 'paused', scopes: ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'], agentId: agent[A]! } as never)).plaintext;
        const listed = async () => (await rpc(token, 'tools/list')).result!.tools!.map((t) => t.name).includes(TOOL);
        const item = { workItem: workItemKey, comment: 'The bank file is missing.' };
        const call = () => rpc(token, 'tools/call', { name: TOOL, arguments: { items: [item] } });
        const proposals = () => prisma.agentProposal.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' }, select: { id: true, status: true } });
        const start = () => startModuleAgentRun(olive(), { id: randomUUID(), module: 'PM', subjectId: randomUUID(), agentId: agent[A]!, asUserId: users.olive!, text: 'Say what it needs.' });
        const pause = () => prisma.moduleSkillPause.create({ data: { tenantId: A, module: 'PM', skill: 'comment', decided: 20, refused: 11 } });
        const lift = () => prisma.moduleSkillPause.updateMany({ where: { tenantId: A, liftedAt: null }, data: { liftedAt: new Date(), liftedByUserId: users.olive! } });
        expect(await listed()).toBe(true);
        const waiting = await proposals();
        const runs = () => prisma.workflowRun.count({ where: { tenantId: A } });

        // Two runs from before the pause. One is at work when it comes: its next call of the tool is refused, and it goes on.
        const atWork = (await start()) as { started: true; runId: string };
        const queued = (await start()) as { started: true; runId: string };
        const calls = [{ type: 'tool_use', id: 'toolu_0', name: TOOL, input: { items: [item] } }];
        installFakeModel([calls]);
        const answers = global.fetch;
        global.fetch = (async (...sent: Parameters<typeof fetch>) => {
            if (asked.length === 0) await pause();
            return answers(...sent);
        }) as typeof fetch;
        expect(await executeQueuedWorkflowRun(A, atWork.runId)).toMatchObject({ status: 'COMPLETED' });
        expect(asked[0]!.tools!.map((t) => t.name)).toContain(TOOL);
        expect(JSON.stringify(asked[1]!.messages)).toContain('is paused in this workspace');
        // The other had not begun: it works without the tool.
        installFakeModel([]);
        expect(await executeQueuedWorkflowRun(A, queued.runId)).toMatchObject({ status: 'COMPLETED' });
        expect(asked[0]!.tools!.map((t) => t.name).sort()).toEqual(['activate_skill', 'list_risks']);

        expect(await listed()).toBe(false);
        const refused = await call();
        expect(JSON.stringify(refused)).toContain('is paused in this workspace');
        const denials = async () => (await prisma.auditLog.findMany({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: TOOL }, orderBy: { createdAt: 'asc' }, select: { detailsJson: true } })).map((r) => (r.detailsJson as { reason: string }).reason);
        expect((await denials()).slice(-1)).toEqual(['skill_paused']);
        // Whoever may not propose at all is told that, and nothing of the pause.
        const reads = (await createApiKey(olive(), { name: 'reads', scopes: ['mcp:read', 'pm:read', 'pm_work_items:read'], agentId: agent[A]! } as never)).plaintext;
        const kept = await rpc(reads, 'tools/call', { name: TOOL, arguments: { items: [item] } });
        expect(JSON.stringify(kept)).not.toContain('paused');
        expect((await denials()).slice(-1)).toEqual(['capability_denied']);

        const before = await runs();
        expect(await start()).toEqual({ started: false, refusal: 'NOT_RUNNABLE' });
        expect(await runs()).toBe(before);
        // A test run hands in nothing, so there it may still be tried.
        installFakeModel([]);
        const tried = await startAgentProfileTestRun(adam(), agent[A]!, 1);
        expect(await executeQueuedWorkflowRun(A, tried.runId)).toMatchObject({ status: 'COMPLETED' });

        // Nothing was taken apart.
        expect(await proposals()).toEqual(waiting);
        expect(await prisma.registeredAgentTool.count({ where: { agentId: agent[A], toolName: TOOL } })).toBe(1);
        expect((await getAgentBuilder(olive())).tools.map((t) => t.name)).toContain(TOOL);

        await lift();
        expect(await listed()).toBe(true);
        expect((await call()).result?.isError).not.toBe(true);
        const again = (await start()) as { started: true; runId: string };
        expect(again).toMatchObject({ started: true });
        expect(await executeQueuedWorkflowRun(A, again.runId)).toMatchObject({ status: 'COMPLETED' });
        expect(asked.at(-1)!.tools!.map((t) => t.name)).toContain(TOOL);
    });

    it('a run is refused when the module or the skill is not there, and never runs without it', async () => {
        installFakeModel([]);
        const before = await prisma.workflowRun.count({ where: { tenantId: A } });
        expect(await refusalOf(startAgentProfileTestRun(adam([]), agent[A]!, 1))).toEqual({
            reason: 'SKILL_NOT_MOUNTABLE',
            message: `skill_not_mountable: Skill "${SKILL}": belongs to the PM module, which this workspace, or whoever started the run, does not hold`,
        });
        expect(await prisma.workflowRun.count({ where: { tenantId: A } })).toBe(before);

        // A worker one release behind: it was queued by a container that has the skill.
        const behind = await startAgentProfileTestRun(adam(), agent[A]!, 1);
        const pinned = (await runOf(behind.runId)).mountedSkills;
        pm.restore();
        try {
            expect(await executeQueuedWorkflowRun(A, behind.runId)).toMatchObject({ status: 'FAILED' });
        } finally {
            pm = moduleSkillDirectory('PM');
            pm.write(SKILL, { tools: TOOL });
        }
        const failed = await runOf(behind.runId);
        expect(failed.errorMessage).toMatch(new RegExp(`^skill_not_mountable: Skill "${SKILL}": .*not in the shipped corpus`));
        expect(failed.mountedSkills).toEqual(pinned);

        // The module withdrawn while the run waited.
        const late = await startAgentProfileTestRun(adam(), agent[A]!, 1);
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgId } });
        try {
            expect(await executeQueuedWorkflowRun(A, late.runId)).toMatchObject({ status: 'FAILED' });
        } finally {
            await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        }
        expect((await runOf(late.runId)).errorMessage).toContain('belongs to the PM module');
        expect(asked).toHaveLength(0);
    });
});
