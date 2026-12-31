/**
 * AN AGENT, AND A PERSON'S ASSISTANT, PROPOSE A PLAN (Islestone module 7.1b).
 *
 * Real database, real usecases, the builder, the worker's own body, the real
 * `/api/mcp` route with a real agent key and the real assistant loop. Two things
 * are made up: the evaluation record of the planning skill, which only a paid
 * run of a model can give (the skill's text is the shipped one, in a directory
 * that stands in for PM's), and the model, which does what a script says.
 *
 *   1. WITHOUT A RECORD the tool is given to no agent, shown nowhere and unknown at
 *      `/api/mcp`; the planner template is not shown and the assistant is told
 *      nothing of plans.
 *   2. OPEN, the builder makes a planner whose version has the skill, and the
 *      person who approves it sees that.
 *   3. A WORK ITEM HANDED TO IT starts a run that is taught the skill and sends a
 *      plan; the refusal names every fault, the second try is queued, a person
 *      approves, and the project has the plan.
 *   4. THE ASSISTANT does the same for a person, who decides on the card.
 *   5. A key without the scope, a person without one of the three keys and a
 *      workspace without the module are offered nothing.
 */
const envOverride: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-integration-faux-key', // pragma: allowlist secret -- a placeholder; the scripted model answers every request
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

import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { moduleSkillDirectory } from '../helpers/module-skill-fixture';
import { moduleTextDirectory } from '../helpers/module-text-fixture';
import { call, resultsIn, ScriptedModel } from '../helpers/scripted-model';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import type { ProviderTurn } from '@/app-layer/ai/assistant/tool-loop';
import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import type { RequestContext } from '@/app-layer/types';
import { approveBuilderAgentVersion, buildAgent, getAgentBuilder, getBuilderAgent, saveBuilderBehaviour } from '@/app-layer/usecases/agent-builder';
import { approveAgentProposal, getAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { grantAgentTool } from '@/app-layer/usecases/agent-tool-exposure';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { askAssistant } from '@/app-layer/usecases/assistant';
import { delegateWorkItem } from '@/app-layer/usecases/pm/delegate';
import { createProject } from '@/app-layer/usecases/pm/project';
import { decideSuggestion } from '@/app-layer/usecases/pm/suggestions';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { executeQueuedWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { loadSkill } from '@/lib/agentic/flue/skills';
import { skillContentHash } from '@/lib/agentic/flue/skills/evaluation-record';
import { MODULE_SKILL_DIRECTORIES } from '@/lib/modules/agent-skills';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { ASSISTANT_PLAN_ITEMS } from '@/lib/pm/plan/in-an-answer';
import type { PlanRequestItem } from '@/lib/pm/plan/request';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `ppt-a-${SUITE}`;
/** The same organization's other workspace, which does not have the module. */
const B = `ppt-b-${SUITE}`;
const TENANTS = [A, B];
const SKILL = 'pm-project-planning';
const TOOL = 'pm_propose_plan';
const TEMPLATE = 'PM:planner';
const SHIPPED = {
    document: fs.readFileSync(path.join(MODULE_SKILL_DIRECTORIES.PM, SKILL, 'SKILL.md'), 'utf8'),
    text: loadSkill(SKILL).instructions,
};
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const savedKey = process.env.ANTHROPIC_API_KEY;

const users: Record<string, string> = {};
const model = new ScriptedModel();
let orgId = '';
let teamId = '';
let typeId = '';
let typeName = '';
let planner = '';
let prefix = 0;
let pm: ReturnType<typeof moduleSkillDirectory>;
let texts: ReturnType<typeof moduleTextDirectory>;

/** A model has passed the shipped text. */
const open = () => pm.write(SKILL, SHIPPED);
/** None has: the text is there without a record, as it is committed. */
const close = () => pm.write(SKILL, { ...SHIPPED, record: 'none' });

function as(key: string, role: Role = 'OWNER', pmRole: string | null = role, held: GrantedModuleId[] = ['PM'], tenantId = A): RequestContext {
    const moduleRoles = pmRole && held.includes('PM') ? { PM: pmRole } : {};
    return makeRequestContext(role, {
        requestId: randomUUID(),
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: held,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}
const olive = () => as('olive');
const adam = () => as('adam', 'ADMIN');

const newProject = async (name: string) => (await createProject(olive(), { teamId, name, keyPrefix: `PP${String.fromCharCode(65 + prefix++)}` })).id;

const plan = (projectId: string): PlanRequestItem => ({
    projectId,
    title: 'Move the shop to the new hall',
    milestones: [{ key: 'm1', name: 'The hall is ready' }],
    items: [
        { key: 'a1', title: 'Choose the shelves', description: 'Done when the order is signed.', type: typeName, days: 3, milestone: 'm1' },
        { key: 'a2', title: 'Put the shelves up', type: typeName, days: 5, milestone: 'm1', waitsFor: ['a1'], estimate: 8 },
        { key: 'a3', title: 'Move the stock', type: typeName, days: 2, waitsFor: ['a2'] },
    ],
    assumptions: ['The hall is empty.'],
    openQuestions: ['Who decides on the shelves?'],
});
/** The same plan with one fault on each item, and what the refusal has to say of each. */
const faulty = (projectId: string): PlanRequestItem => {
    const [a1, a2, a3] = plan(projectId).items as [PlanRequestItem['items'][number], PlanRequestItem['items'][number], PlanRequestItem['items'][number]];
    return { ...plan(projectId), items: [{ ...a1, type: 'Epic' }, { ...a2, labels: ['heavy'] }, { ...a3, days: null }] };
};
const FAULTS = ['a1: there is no type', 'a2: there is no label', 'a3: it needs days'];

/** What the workspace's module holds of a project beside what was there. */
const holds = async (projectId: string) => ({
    items: (await prisma.workItem.findMany({ where: { tenantId: A, projectId }, select: { title: true }, orderBy: { createdAt: 'asc' } })).map((i) => i.title),
    milestones: await prisma.milestone.count({ where: { tenantId: A, projectId } }),
    plans: await prisma.pmPlanResult.count({ where: { projectId } }),
});
const PLANNED = ['Choose the shelves', 'Move the stock', 'Put the shelves up'];
/** The plans that wait for one project. The payload is stored encrypted, so each is read as a person reads it. */
async function waiting(projectId: string) {
    const rows = await prisma.agentProposal.findMany({ where: { tenantId: A, moduleAction: 'plan', status: 'PENDING' } });
    const read = await Promise.all(rows.map(async (row) => ({ row, payload: (await getAgentProposal(adam(), row.id)).payloadJson })));
    return read.filter((p) => p.payload.includes(projectId)).map((p) => p.row);
}

async function refusalOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason ?? (err as Error).message;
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
const listed = async (token: string) => (await rpc(token, 'tools/list')).result!.tools!.map((t) => t.name).includes(TOOL);
const mint = async (scopes: string[], agentId: string) => (await createApiKey(olive(), { name: `planner ${randomUUID()}`, scopes, agentId } as never)).plaintext;
const SCOPES = ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'];

/** One turn of the assistant that does `script`; what it was told and offered is kept. */
async function ask(ctx: RequestContext, script: ProviderTurn[]) {
    forgetEarlierQuestions();
    const seen: Array<{ system: string; tools: string[]; messages: string }> = [];
    const said = await askAssistant(
        ctx,
        { question: 'Make me a plan for the move.', pageContext: { route: `/t/${A}/pm/projects` } },
        {
            turnProvider: () => ({
                complete: async (request: { system: string; tools: ReadonlyArray<{ name: string }>; messages?: unknown }) => {
                    seen.push({ system: request.system, tools: request.tools.map((t) => t.name), messages: JSON.stringify(request) });
                    return script.shift() ?? { text: 'Done.', toolCalls: [], stopReason: 'end' };
                },
            }),
        } as never,
    );
    return { said, seen };
}
const calls = (item: PlanRequestItem): ProviderTurn => ({ text: null, toolCalls: [{ id: randomUUID(), name: TOOL, args: { items: [item] } }], stopReason: 'tool_use' });

describeFn('an agent, and a person’s assistant, propose a plan', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        process.env.ANTHROPIC_API_KEY = 'test-only';
        pm = moduleSkillDirectory('PM');
        texts = moduleTextDirectory();
        orgId = (await prisma.organization.create({ data: { name: `ppt-${SUITE}`, slug: `ppt-${SUITE}` } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const id of TENANTS) await createTenantWithDek({ id, name: id, slug: id });
        await prisma.tenant.update({ where: { id: A }, data: { organizationId: orgId } });
        for (const [key, tenantId, role] of [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['nora', A, 'EDITOR'], ['bea', B, 'OWNER']] as Array<[string, string, Role]>) {
            const email = `ppt-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        for (const tenantId of TENANTS) await prisma.tenantSecuritySettings.create({ data: { tenantId, agentDriver: 'TOOL_RUNNER' } });
        teamId = (await createTeam(olive(), { name: 'Shop' })).id;
        await updateTeam(olive(), teamId, { estimateUnit: 'POINTS' });
        ({ id: typeId, name: typeName } = (await listWorkItemTypes(olive()))[0]!);
    });
    beforeEach(() => close());

    afterAll(async () => {
        model.restore();
        pm.restore();
        texts.restore();
        for (const [name, value] of [['MODULE_PREVIEW_PM_TENANTS', savedFlag], ['ANTHROPIC_API_KEY', savedKey]] as const) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        const mine = { where: { tenantId: { in: TENANTS } } };
        await prisma.workflowStep.deleteMany(mine);
        await prisma.aiDecisionLog.deleteMany(mine);
        await prisma.agentProposalApproval.deleteMany(mine);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of ['AgentProfileVersion', 'AgentProfile', 'RegisteredAgentTool', 'TenantApiKey', 'RegisteredAgent', 'AiSystem']) {
                await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
            }
        });
        await prisma.tenantSecuritySettings.deleteMany(mine);
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('once a model has passed the skill and the template’s text, the builder makes a planner taught it, and its approver sees that', async () => {
        const offered = async () => {
            const page = await getAgentBuilder(olive());
            return { tool: page.tools.some((t) => t.name === TOOL), template: page.templates.some((t) => t.key === TEMPLATE), skills: page.skills.map((s) => s.name) };
        };
        expect(await offered()).toEqual({ tool: false, template: false, skills: [] });
        open();
        // The template has a text of its own, which a model has to have passed as well.
        expect(await offered()).toEqual({ tool: true, template: false, skills: [SKILL] });
        texts.record('pm-agent-planner');
        expect(await offered()).toEqual({ tool: true, template: true, skills: [SKILL] });

        const template = (await getAgentBuilder(olive())).templates.find((t) => t.key === TEMPLATE)!;
        expect(template.skillNames).toEqual([SKILL]);
        const { instructions, toolNames, allowedTriggers } = template;
        const behaviour = { instructions, toolNames, allowedTriggers, skillRefs: [{ origin: 'repository', name: SKILL }] };
        const classification = { prohibitedPractice: null, isAnnexIProductSafetyComponent: false, annexIIIArea: null, transparencyCase: null };
        const input = { name: `Planner ${SUITE}`, templateKey: TEMPLATE, classification, behaviour };
        // A skill nobody may mount is refused before anything is written.
        expect(await refusalOf(buildAgent(olive(), { ...input, behaviour: { ...behaviour, skillRefs: [{ origin: 'repository', name: 'pm-nothing' }] } }))).toBe('SKILL_UNKNOWN');
        expect(await prisma.registeredAgent.count({ where: { tenantId: A } })).toBe(0);

        planner = (await buildAgent(olive(), input)).agentId;
        const [version] = (await getBuilderAgent(adam(), planner)).profile.versions;
        expect(version).toMatchObject({ version: 1, status: 'SUBMITTED', canDecide: true, outputKind: 'ANSWER_AND_PROPOSALS', skillRefs: [{ origin: 'repository', name: SKILL }] });
        await approveBuilderAgentVersion(adam(), planner, 1, { instructionsHash: version!.instructionsHash });
        await prisma.registeredAgent.update({ where: { id: planner }, data: { status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date() } });

        // Closed again: the version that names the skill is refused when it is saved anew.
        close();
        expect(await refusalOf(saveBuilderBehaviour(olive(), planner, { ...behaviour, toolNames: ['pm_get_setup'], instructions: 'Read the setup.' }))).toBe('SKILL_UNKNOWN');
    });

    it('a work item handed to it becomes a plan the project has, after one refusal that names every fault', async () => {
        open();
        const projectId = await newProject('Hall');
        const item = await createWorkItem(olive(), { projectId, typeId, title: 'Move the shop', description: 'We rent a new hall. The shop has to open there.' });
        model.play(
            [
                [call('t1', 'activate_skill', { name: SKILL })],
                [call('t2', 'pm_get_setup')],
                [call('t3', TOOL, { items: [faulty(projectId)] })],
                [call('t4', TOOL, { items: [plan(projectId)] })],
            ],
            'I proposed a plan with 3 work items. It waits for approval.',
        );
        await delegateWorkItem(olive(), item.id, { agentId: planner });
        const { runId } = await prisma.moduleAgentRun.findFirstOrThrow({ where: { tenantId: A, agentId: planner }, orderBy: { createdAt: 'desc' }, select: { runId: true } });
        expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId! } })).mountedSkills).toEqual([{ name: SKILL, version: '1', contentHash: skillContentHash(SHIPPED.text) }]);
        expect(await executeQueuedWorkflowRun(A, runId!)).toMatchObject({ status: 'COMPLETED' });

        expect(model.bodies).toHaveLength(5);
        const answers = model.bodies.map((body) => JSON.stringify(resultsIn(body)));
        expect(answers[1]).toContain('A milestone is a state somebody outside the team would notice');
        expect(answers[2]).toMatch(/estimateUnit\W+POINTS/);
        // One refusal, every fault, and nothing queued by it.
        for (const fault of FAULTS) expect(answers[3]).toContain(fault);
        const [proposal, ...more] = await waiting(projectId);
        expect(more).toEqual([]);
        expect(answers[4]).toContain(proposal!.id);
        expect(proposal).toMatchObject({ agentId: planner, runId, guardVerdict: 'CLEAN', sourceModule: 'PM' });
        expect(await holds(projectId)).toEqual({ items: ['Move the shop'], milestones: 0, plans: 0 });

        await approveAgentProposal(adam(), proposal!.id);
        const made = await holds(projectId);
        expect({ ...made, items: made.items.sort() }).toEqual({ items: [...PLANNED, 'Move the shop'].sort(), milestones: 1, plans: 1 });
    });

    it('the assistant corrects a refused plan in the same answer, and the person who asked decides on its card', async () => {
        const projectId = await newProject('Stock');
        // Without a record: neither offered nor spoken of, and a call by name proposes nothing.
        const closed = await ask(olive(), [calls(plan(projectId))]);
        expect(closed.seen[0]!.tools).toContain('pm_propose_comment');
        expect(closed.seen[0]!.tools).not.toContain(TOOL);
        expect(closed.seen[0]!.system).not.toMatch(/pm_propose_plan|plan of a project/);
        expect(await waiting(projectId)).toEqual([]);

        open();
        const { said, seen } = await ask(olive(), [calls(faulty(projectId)), calls(plan(projectId)), { text: 'I proposed 3 work items.', toolCalls: [], stopReason: 'end' }]);
        expect(seen[0]!.tools).toContain(TOOL);
        expect(seen[0]!.system).toContain(`at most ${ASSISTANT_PLAN_ITEMS} work items`);
        for (const fault of FAULTS) expect(seen[1]!.messages).toContain(fault);
        expect(said.proposals).toEqual([{ id: expect.any(String), kind: 'MODULE', status: 'PENDING', module: 'PM' }]);

        const id = said.proposals![0]!.id;
        const [done] = (await decideSuggestion(olive(), id, 'approve')).suggestions;
        expect(done).toMatchObject({ state: 'APPROVED', made: true, project: { id: projectId } });
        const made = await holds(projectId);
        expect({ ...made, items: made.items.sort() }).toEqual({ items: PLANNED, milestones: 1, plans: 1 });
    });

    it('is offered by the assistant only to a person who holds all three keys', async () => {
        open();
        const seenBy = async (ctx: RequestContext) => (await ask(ctx, [])).seen[0]!;
        const withKeys = (over: Record<string, Record<string, boolean>>): RequestContext => {
            const ctx = as('nora', 'EDITOR', 'MEMBER');
            const appPermissions = { ...ctx.appPermissions } as unknown as Record<string, Record<string, boolean>>;
            for (const [group, keys] of Object.entries(over)) appPermissions[group] = { ...appPermissions[group], ...keys };
            return { ...ctx, appPermissions } as unknown as RequestContext;
        };
        const all = { pm_work_items: { create: true, edit: true }, pm_projects: { edit: true } };
        expect((await seenBy(withKeys(all))).tools).toContain(TOOL);
        for (const [group, key] of [['pm_work_items', 'create'], ['pm_work_items', 'edit'], ['pm_projects', 'edit']] as const) {
            const without = await seenBy(withKeys({ ...all, [group]: { ...all[group], [key]: false } }));
            expect(without.tools).not.toContain(TOOL);
            expect(without.system).not.toContain(TOOL);
        }
    });

    it('at /api/mcp it is unknown until the record is there, and then takes the scope and the module', async () => {
        const projectId = await newProject('Outside');
        const sendWith = (token: string) => rpc(token, 'tools/call', { name: TOOL, arguments: { items: [plan(projectId)] } });
        open();
        // A grant given while the tool was open: the planner has it.
        const token = await mint(SCOPES, planner);
        const narrow = await mint(SCOPES.filter((s) => s !== 'pm_work_items:read'), planner);
        close();
        expect(await listed(token)).toBe(false);
        const unknown = await rpc(token, 'tools/call', { name: 'pm_propose_nothing', arguments: { items: [] } });
        expect((await sendWith(token)).error).toEqual({ ...unknown.error, message: unknown.error!.message.replace('pm_propose_nothing', TOOL) });
        expect(await refusalOf(grantAgentTool(olive(), planner, { toolName: TOOL }))).toBe('SKILL_NOT_EVALUATED');
        expect(await waiting(projectId)).toEqual([]);

        open();
        const refused = await sendWith(narrow);
        expect(JSON.stringify(refused)).toMatch(/pm_work_items/);
        expect(await waiting(projectId)).toEqual([]);

        expect(await listed(token)).toBe(true);
        const sent = await sendWith(token);
        expect(sent.result?.isError).not.toBe(true);
        expect(await waiting(projectId)).toHaveLength(1);
    });

    it('a workspace without the module is offered none of it, whatever the record says', async () => {
        open();
        const bea = as('bea', 'OWNER', null, [], B);
        expect(await getAgentBuilder(bea)).toMatchObject({ tools: [], skills: [], templates: [] });
        const { seen } = await ask(bea, []);
        expect(seen[0]!.tools).not.toContain(TOOL);
        expect(seen[0]!.system).not.toContain('PROJECT MANAGEMENT');
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: B, name: `Host ${SUITE}`, ownerUserId: users.bea! } });
        const agent = await prisma.registeredAgent.create({
            data: {
                ...{ tenantId: B, aiSystemId: aiSystem.id, name: 'Helper', ownerUserId: users.bea!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date() },
                ...{ autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY' },
            },
        });
        expect(await refusalOf(grantAgentTool(bea, agent.id, { toolName: TOOL }))).toBe('MODULE_NOT_HELD');
    });
});
