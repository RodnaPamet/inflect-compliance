/**
 * The agent's and the project's monthly token budgets, where a run starts
 * (Islestone module 6.3f), and the workspace's with them (launch gate H7), on
 * real rows with row-level security live: the module's sessions, the Platform's
 * admission and the sums over both.
 *
 *   - of two starts at once on a remainder that fits one run, one starts, for
 *     an agent and for a project alike;
 *   - what a finished run did not use is free, and what a run may still use is
 *     held, by one that waits for a person for days too;
 *   - a run is charged to the project its item was in when it started;
 *   - the month is the calendar's in UTC; a budget lowered under what is used
 *     stops the next start and not the run at work; 0 stops every one;
 *   - an agent's budget holds for a run no module asked for;
 *   - another workspace's runs, and another group's, never count;
 *   - a refusal leaves no run, ends the session and says which budget it was, in
 *     the execution of a rule as well;
 *   - what the plan includes for a month (8.1c) holds nobody today. With a stand-in
 *     amount it stops the next start and no run at work, and those who look after the
 *     module hear once that most of it is used;
 *   - the workspace's budget holds as the two others do, and the default number of
 *     runs at once does so for starts that arrive together.
 *
 * Runs are admitted and queued, never executed: a run's end is written as the
 * engines write it. What the live ones are counted at is `WorkflowRun.tokenCap`.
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
let mockMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockMode }));
const mockQueue: Array<{ name: string; data: Record<string, string> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (name: string, data: Record<string, string>) => {
        mockQueue.push({ name, data });
        return { id: String(mockQueue.length) };
    },
}));

import { Prisma, type PrismaClient, type Role, type WorkflowRunStatus } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { approveAgentProfileVersion, createAgentProfile, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { getRegisteredAgent, setAgentMonthlyTokenBudget } from '@/app-layer/usecases/agent-registry';
import { deliverModuleAgentRunResults } from '@/app-layer/usecases/module-agent-run-results';
import { readModuleGroupRunUse, readModuleSubjectRunTokens, startModuleAgentRun } from '@/app-layer/usecases/module-agent-runs';
import { delegateWorkItem, getWorkItemDelegate, listDelegateOptions, promptDelegate } from '@/app-layer/usecases/pm/delegate';
import { sweepDelegateSessions } from '@/app-layer/usecases/pm/delegated-work';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getProjectTokenBudget, setProjectTokenBudget } from '@/app-layer/usecases/pm/project-token-budget';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { startWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { monthStartUtc } from '@/lib/agentic/monthly-budget';
import { spentThisMonth } from '@/lib/agentic/monthly-budget-policy';
import { agentMonthlyUse, assertWithinWorkspaceBudget } from '@/lib/agentic/run-budgets-policy';
import { registerWorkflow } from '@/lib/agentic/workflow-registry';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { translateErrorMessage } from '@/lib/error-i18n/translate';
import type { AppError } from '@/lib/errors/types';
import { runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { withAiAllowance } from '../helpers/module-ai-allowance';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `agb-a-${SUITE}`;
const B = `agb-b-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
/** Parks at a checkpoint at once, on the static engine: a run no module asks for, that stays open. */
const PARKS = `agb-wf-${SUITE}`;
/** What a run without a policy card may use: the engine's ceiling. */
const CAP = 200_000;
/** Runs at once: enough that no test but the one about that number meets it. */
const MANY = 50;
const users: Record<string, string> = {};
/** `one` and `two` run here; `narrow` too, under a card of 50,000 tokens a run; `other` is workspace B's. */
const agents: Record<string, string> = {};
const projects: Record<string, string> = {};
let orgId = '';
let typeId = '';

const PEOPLE = { olive: ['OWNER', 'OWNER'], adam: ['ADMIN', 'ADMIN'], max: ['EDITOR', 'MEMBER'] } as const satisfies Record<string, readonly [Role, string]>;
function as(key: keyof typeof PEOPLE, over: Partial<RequestContext> = {}): RequestContext {
    const [role, pmRole] = PEOPLE[key];
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(role, {
        tenantId: A, tenantSlug: A, userId: users[key], heldModules: ['PM'], moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
        ...over,
    });
}
const max = () => as('max');

let n = 0;
const newItem = (project = 'site') => createWorkItem(as('olive'), { projectId: projects[project], typeId, title: `Item ${++n}`, assigneeId: users.max } as never);
const hand = async (itemId: string, agent = 'one') => (await delegateWorkItem(max(), itemId, { agentId: agents[agent]! })).sessions[0]!;
const session = async (itemId: string) => (await getWorkItemDelegate(max(), itemId)).sessions[0]!;
// Both set as a person sets them (6.3f2): by whoever holds the register, and by whoever may edit the project.
const agentBudget = (agent: string, budget: number | null) => setAgentMonthlyTokenBudget(as('adam'), agents[agent]!, { budget });
const projectBudget = (project: string, budget: number | null) => setProjectTokenBudget(max(), projects[project]!, { budget });
const workspace = (data: { agentMonthlyTokenBudget?: number | null; agentMaxConcurrentRuns?: number | null }) => prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data });
const runsOf = (agent: string) => prisma.workflowRun.findMany({ where: { tenantId: A, agentId: agents[agent] }, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }] });
const newest = async (agent = 'one') => (await runsOf(agent)).at(-1)!;
/** A run's end, or where it stands, as the engines write it. */
const settle = (id: string, costTokens: number, status: WorkflowRunStatus = 'COMPLETED') => prisma.workflowRun.update({ where: { id }, data: { status, costTokens, ...(status === 'COMPLETED' || status === 'FAILED' ? { completedAt: new Date() } : {}) } });
const refusal = (p: Promise<unknown>) => p.then(() => 'started', (e: AppError) => (e.details as { reason?: string } | undefined)?.reason ?? String(e));
/** A run of the agent that no module asked for: as a key bound to it starts one. */
const startAlone = (agent = 'one', over: Partial<RequestContext> = {}) => refusal(startWorkflowRun(as('olive', { agentId: agents[agent], ...over }), PARKS, {}));
/** The job that starts the runs that waited. */
const sweep = async () => sweepDelegateSessions(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-delegate-sessions' }));
const groupUse = (project: string) => runInTenantContext(as('olive'), (db) => readModuleGroupRunUse(db, as('olive'), 'PM', projects[project]!));
const drain = async () => {
    for (let job = mockQueue.shift(); job; job = mockQueue.shift()) if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
};

async function registerAgent(tenantId: string, name: string): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `Host ${name}`, ownerUserId: users.olive! } });
    const { id } = await prisma.registeredAgent.create({
        data: {
            tenantId, aiSystemId: aiSystem.id, name, autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY', ownerUserId: users.olive!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
        },
    });
    return id;
}

/** An agent of A that a work item may start here. */
async function delegatedAgent(name: string): Promise<string> {
    const id = await registerAgent(A, name);
    await prisma.registeredAgentTool.create({ data: { tenantId: A, agentId: id, toolName: 'pm_get_work_item', grantedByUserId: users.olive! } });
    const created = await createAgentProfile(as('olive'), id, {
        instructions: 'Do the work you are handed.', toolNames: ['pm_get_work_item'], skillRefs: [], modelTier: 'balanced', effort: 'medium', maxTurns: 10,
        outputKind: 'ANSWER_ONLY', allowedTriggers: ['ASK'],
    });
    await submitAgentProfileVersion(as('olive'), id, 1);
    await approveAgentProfileVersion(as('adam'), id, 1, { instructionsHash: created.instructionsHash });
    // Written past the request schema: whichever release may save the trigger.
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`UPDATE "AgentProfileVersion" SET "allowedTriggers" = ARRAY['ASK', 'DELEGATION'] WHERE "profileId" = $1`, created.profileId);
    });
    return id;
}

/** The agent's card, one version further, with this many tokens a run. */
async function cardOf(agent: string, maxTokensPerRun: number): Promise<void> {
    const agentId = agents[agent]!;
    const held = await prisma.agentPolicyCard.findUnique({ where: { tenantId_agentId: { tenantId: A, agentId } } });
    const version = (held?.currentVersion ?? 0) + 1;
    const card = held ?? (await prisma.agentPolicyCard.create({ data: { tenantId: A, agentId, currentVersion: version } }));
    await prisma.agentPolicyCardVersion.create({
        data: {
            tenantId: A, cardId: card.id, version, permittedTools: ['pm_get_work_item'], maxDataScope: 'READ_TENANT_DATA', maxAutonomyLevel: 1,
            maxActionsPerRun: 25, maxActionsPerDay: 500, maxTokensPerRun, escalationTriggers: [], approvalRung: 'SINGLE_APPROVER', createdByUserId: users.olive!,
        },
    });
    await prisma.agentPolicyCard.update({ where: { id: card.id }, data: { currentVersion: version } });
}

describeFn('the monthly budgets of an agent and of a project', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const id of [A, B]) await createTenantWithDek({ id, name: id, slug: id, organization: { connect: { id: orgId } } });
        await prisma.tenantSecuritySettings.create({ data: { tenantId: A, agentDriver: 'TOOL_RUNNER', agentMaxConcurrentRuns: MANY } });
        for (const [key, [role, pmRole]] of Object.entries(PEOPLE)) {
            const email = `agb-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users[key]!, module: 'PM', role: pmRole as never } });
        }
        for (const name of ['one', 'two', 'narrow']) agents[name] = await delegatedAgent(name);
        agents.other = await registerAgent(B, 'other');
        await cardOf('narrow', 50_000);
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projects.site = (await createProject(as('olive'), { teamId, name: 'Site', keyPrefix: 'AGB' })).id;
        projects.shop = (await createProject(as('olive'), { teamId, name: 'Shop', keyPrefix: 'AGS' })).id;
        typeId = (await listWorkItemTypes(as('olive')))[0]!.id;
        registerWorkflow({
            key: PARKS, name: 'Parks at a checkpoint', description: 'Stays open.',
            steps: [
                { kind: 'HUMAN_CHECKPOINT', label: 'review', approvalWindow: '24h' },
                { kind: 'SYNTHESIS', label: 'summary', synthesize: () => ({ text: 'done' }) },
            ],
        });
    });

    // Every test starts with a month nobody used and no budget set.
    beforeEach(async () => {
        mockQueue.length = 0;
        const mine = { where: { tenantId: { in: [A, B] } } };
        await prisma.delegateSession.updateMany({ where: { tenantId: A, endedAt: null }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date() } });
        await prisma.pmAutomationRule.deleteMany(mine);
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowStep.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await prisma.registeredAgent.updateMany({ ...mine, data: { monthlyTokenBudget: null } });
        await prisma.project.updateMany({ ...mine, data: { agentMonthlyTokenBudget: null } });
        await workspace({ agentMonthlyTokenBudget: null, agentMaxConcurrentRuns: MANY });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = [A, B];
        const mine = { where: { tenantId: { in: both } } };
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowStep.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of ['AiDecisionLog', 'AgentProfileVersion', 'AgentProfile', 'AgentPolicyCardVersion', 'AgentPolicyCard']) {
                await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1)`, both);
            }
        });
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenantSecuritySettings.deleteMany(mine);
        await prisma.pmAutomationRule.deleteMany(mine);
        await deleteAuditRowsForTenants(prisma, both);
        await prisma.tenant.updateMany({ where: { id: { in: both } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.tenantModuleRole.deleteMany(mine);
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: both } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('two starts at once', () => {
        it("on what is left of an agent's budget for one run start one, of eight as well", async () => {
            await agentBudget('one', 2 * CAP);
            // Without the lock each would sum before the others' rows are committed.
            const outcomes = await Promise.all(Array.from({ length: 8 }, () => startAlone()));
            expect(outcomes.filter((o) => o === 'started')).toHaveLength(2);
            expect(outcomes.filter((o) => o === 'AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED')).toHaveLength(6);
            // A refused start leaves no row behind.
            expect(await runsOf('one')).toHaveLength(2);
        });

        it("on what is left of a project's budget start one, of eight by two agents as well", async () => {
            const group = { id: projects.site!, monthlyTokenBudget: 2 * CAP };
            const ask = (i: number) => startModuleAgentRun(as('olive'), { id: randomUUID(), module: 'PM', subjectId: randomUUID(), agentId: agents[i % 2 ? 'one' : 'two']!, asUserId: users.max!, text: 'Go on.', group });
            const outcomes = await Promise.all(Array.from({ length: 8 }, (_, i) => ask(i)));
            expect(outcomes.filter((o) => o.started)).toHaveLength(2);
            expect(outcomes.filter((o) => !o.started && o.refusal === 'GROUP_BUDGET')).toHaveLength(6);
            expect(await groupUse('site')).toEqual({ used: 0, held: 2 * CAP });
            expect(await prisma.workflowRun.count({ where: { tenantId: A } })).toBe(2);
        });

        it("on two items of a project with room for one: one works, the other's session says why not", async () => {
            await projectBudget('site', CAP);
            const [first, second] = [await newItem(), await newItem()];
            const sessions = await Promise.all([hand(first.id, 'one'), hand(second.id, 'two')]);
            expect(sessions.filter((s) => s.run !== null)).toHaveLength(1);
            expect(sessions.filter((s) => s.startRefusal !== null)).toEqual([expect.objectContaining({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'GROUP_BUDGET' })]);
            expect([...(await runsOf('one')), ...(await runsOf('two'))]).toHaveLength(1);
            // The refused request is gone with its run, so its item can be handed over again.
            expect(await prisma.moduleAgentRun.count({ where: { tenantId: A } })).toBe(1);
        });
    });

    describe("the workspace's own budget (launch gate H7)", () => {
        const spent = () => spentThisMonth(as('olive'), new Date());
        const refused = (over: Partial<RequestContext> = {}) => startWorkflowRun(as('olive', { agentId: agents.one, ...over }), PARKS, {}).then(() => 'started', (e: AppError) => e.message);

        it('of eight starts at once, by two agents and by none, admits the two there is room for', async () => {
            await workspace({ agentMonthlyTokenBudget: 2 * CAP });
            const by = [agents.one, agents.two, undefined];
            const outcomes = await Promise.all(Array.from({ length: 8 }, (_, i) => startAlone('one', { agentId: by[i % 3] })));
            expect(outcomes.filter((o) => o === 'started')).toHaveLength(2);
            expect(outcomes.filter((o) => o === 'MONTHLY_TOKEN_BUDGET_HELD')).toHaveLength(6);
            expect(await prisma.workflowRun.count({ where: { tenantId: A } })).toBe(2);
        });

        it('holds what a live run may still use, though nothing of it is recorded, and lets go of the rest when it ends', async () => {
            await workspace({ agentMonthlyTokenBudget: CAP + 60_000 });
            expect(await startAlone()).toBe('started');
            const run = await newest();
            // It waits for a person. What is recorded says that the month is unused, which is all the check at the door knows.
            expect(run).toMatchObject({ status: 'AWAITING_APPROVAL', costTokens: 0 });
            expect(await spent()).toBe(0);
            expect(await startAlone('two')).toBe('MONTHLY_TOKEN_BUDGET_HELD');
            await settle(run.id, 45_000, 'RUNNING');
            expect(await startAlone('two')).toBe('MONTHLY_TOKEN_BUDGET_HELD');
            // More than another run would leave room for: the end of this one no longer helps.
            await settle(run.id, 60_001, 'RUNNING');
            expect(await startAlone('two')).toBe('MONTHLY_TOKEN_BUDGET_EXCEEDED');
            await settle(run.id, 45_000, 'RUNNING');
            // The figure the pages show stays what was used.
            expect(await spent()).toBe(45_000);
            await settle(run.id, 60_000);
            expect(await startAlone('two')).toBe('started');
        });

        it('counts a run at its own cap, and no run of another workspace or of the month before', async () => {
            await workspace({ agentMonthlyTokenBudget: CAP + 50_000 });
            await prisma.workflowRun.create({ data: { tenantId: B, workflowKey: PARKS, costTokens: 5 * CAP, status: 'COMPLETED', tokenCap: CAP } });
            await prisma.workflowRun.create({ data: { tenantId: A, workflowKey: PARKS, costTokens: 0, status: 'PAUSED', tokenCap: CAP, startedAt: new Date(monthStartUtc(new Date()).getTime() - 1) } });
            const item = await newItem();
            expect((await hand(item.id, 'narrow')).run).not.toBeNull();
            expect(await startAlone()).toBe('started');
            expect(await startAlone('two')).toBe('MONTHLY_TOKEN_BUDGET_HELD');
        });

        it("a module's start waits while the runs still open only hold it, and starts when they gave back what they did not use", async () => {
            await workspace({ agentMonthlyTokenBudget: CAP });
            const [first, second] = [await newItem(), await newItem()];
            const sessions = [await hand(first.id, 'one'), await hand(second.id, 'two')];
            expect(sessions[0]!.run).not.toBeNull();
            expect(sessions[1]).toMatchObject({ endReason: null, run: null, startRefusal: 'BUSY' });
            expect(await prisma.moduleAgentRun.count({ where: { tenantId: A } })).toBe(1);
            // The job asks again: as long as nothing ended, in vain.
            await sweep();
            expect(await prisma.moduleAgentRun.count({ where: { tenantId: A } })).toBe(1);
            await settle((await newest()).id, 0);
            await sweep();
            expect(await prisma.moduleAgentRun.count({ where: { tenantId: A } })).toBe(2);
        });

        it("ends a module's start as the door does where the budget is used up: the session says which it was, and nothing is left", async () => {
            await workspace({ agentMonthlyTokenBudget: CAP });
            await hand((await newItem()).id, 'one');
            await settle((await newest()).id, 1);
            expect(await hand((await newItem()).id, 'two')).toMatchObject({ run: null, status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'BUDGET' });
            expect(await prisma.moduleAgentRun.count({ where: { tenantId: A } })).toBe(1);
        });

        it('says what is used up and what to do about it, in both languages and without a code', async () => {
            await workspace({ agentMonthlyTokenBudget: 0 });
            const none = await refused();
            await workspace({ agentMonthlyTokenBudget: CAP + 60_000 });
            await startAlone();
            const run = await newest();
            await settle(run.id, 45_000, 'PAUSED');
            const held = await refused();
            await settle(run.id, 60_001);
            const used = await refused();
            expect([none, held, used]).toEqual([
                'No agent run can start in this workspace, because its monthly token budget is set to 0. An administrator can change it on the Agents page.',
                'The agents of this workspace have used 45000 of their 260000 tokens for this month, and runs that are still open may use 155000 more, which leaves too little for another run. Try again when one has ended, or ask an administrator to raise the budget on the Agents page.',
                'The agents of this workspace have used 60001 of their 260000 tokens for this month, which leaves too little for another run. The budget starts again on the first day of next month (UTC), and an administrator can raise it on the Agents page.',
            ]);
            expect([none, held, used].map((m) => translateErrorMessage('bg', m))).toEqual([
                expect.stringMatching(/^В това работно пространство не може да започне изпълнение на агент, защото месечният му бюджет/),
                expect.stringMatching(/^Агентите .* 45000 от своите 260000 токена .* още 155000, /),
                expect.stringMatching(/^Агентите .* 60001 от своите 260000 токена .* се подновява на първия ден/),
            ]);
        });

        it('that nobody set costs no sum', async () => {
            const db = { $queryRaw: () => { throw new Error('summed'); } } as unknown as PrismaTx;
            const run = { tokenCap: CAP, startedAt: new Date() };
            await expect(assertWithinWorkspaceBudget(db, as('olive'), null, run)).resolves.toBeUndefined();
            await expect(assertWithinWorkspaceBudget(db, as('olive'), CAP, run)).rejects.toThrow('summed');
        });
    });

    it('two runs at once are the most of a workspace that set no number, of eight that arrive together as well', async () => {
        await workspace({ agentMaxConcurrentRuns: null });
        const ask = () => startModuleAgentRun(as('olive'), { id: randomUUID(), module: 'PM', subjectId: randomUUID(), agentId: agents.one!, asUserId: users.max!, text: 'Go on.' });
        const outcomes = await Promise.all(Array.from({ length: 8 }, ask));
        expect(outcomes.filter((o) => o.started)).toHaveLength(2);
        // Busy is a wait and no failure: the module asks again for what a person wanted.
        expect(outcomes.filter((o) => !o.started && o.refusal === 'BUSY')).toHaveLength(6);
        expect(await prisma.workflowRun.findMany({ where: { tenantId: A }, select: { status: true } })).toEqual([{ status: 'RUNNING' }, { status: 'RUNNING' }]);
        // One that ended, or that waits for a person now, makes room.
        await settle((await newest()).id, 0, 'AWAITING_APPROVAL');
        expect(await ask()).toMatchObject({ started: true });
    });

    describe('what a run counts for', () => {
        it('is the most it may use while it is open, whatever it has spent, and what it used once it ended', async () => {
            await agentBudget('one', CAP + 60_000);
            expect(await startAlone()).toBe('started');
            const run = await newest();
            expect(run).toMatchObject({ status: 'AWAITING_APPROVAL', tokenCap: CAP });
            // It waits for a person, for days if need be, and may go on: it holds the rest.
            await prisma.workflowRun.update({ where: { id: run.id }, data: { costTokens: 45_000 } });
            expect(await startAlone()).toBe('AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED');
            for (const status of ['RUNNING', 'PAUSED'] as const) {
                await settle(run.id, 45_000, status);
                expect(await startAlone()).toBe('AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED');
            }
            expect((await getRegisteredAgent(as('olive'), agents.one!)).monthlyTokens).toEqual({ budget: CAP + 60_000, used: 45_000, held: CAP - 45_000 });

            await settle(run.id, 60_000);
            expect((await getRegisteredAgent(as('olive'), agents.one!)).monthlyTokens).toEqual({ budget: CAP + 60_000, used: 60_000, held: 0 });
            // Exactly the budget is inside it.
            expect(await startAlone()).toBe('started');
        });

        it('is what one the reaper closed had recorded, and more than its cap where its last call passed it', async () => {
            await agentBudget('one', 2 * CAP);
            expect(await startAlone()).toBe('started');
            await settle((await newest()).id, CAP, 'FAILED');
            expect(await startAlone()).toBe('started');
            await settle((await newest()).id, 1, 'FAILED');
            expect(await startAlone()).toBe('AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED');
            await agentBudget('two', 2 * CAP);
            expect(await startAlone('two')).toBe('started');
            await prisma.workflowRun.update({ where: { id: (await newest('two')).id }, data: { costTokens: CAP + 1 } });
            expect(await startAlone('two')).toBe('AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED');
        });

        it("is its agent's card as it was when it started, and the engine's ceiling where none was recorded", async () => {
            await agentBudget('narrow', CAP);
            const items = await Promise.all([newItem(), newItem(), newItem(), newItem(), newItem()]);
            for (const item of items.slice(0, 4)) expect((await hand(item.id, 'narrow')).run).not.toBeNull();
            expect((await runsOf('narrow')).map((r) => r.tokenCap)).toEqual([50_000, 50_000, 50_000, 50_000]);
            expect((await hand(items[4]!.id, 'narrow')).startRefusal).toBe('AGENT_BUDGET');

            // One an older release started, beside this one.
            await agentBudget('two', 2 * CAP - 1);
            expect(await startAlone('two')).toBe('started');
            await prisma.workflowRun.updateMany({ where: { tenantId: A, agentId: agents.two }, data: { tokenCap: null } });
            expect(await startAlone('two')).toBe('AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED');
        });

        it('counts in the month it started in, by UTC, to the millisecond', async () => {
            await agentBudget('one', CAP);
            await projectBudget('site', CAP);
            const [item, next, last] = [await newItem(), await newItem(), await newItem()];
            await hand(item.id);
            const start = monthStartUtc(new Date());
            const run = await newest();
            // The last instant of the month before: neither budget knows it, though it still works.
            await prisma.workflowRun.update({ where: { id: run.id }, data: { startedAt: new Date(start.getTime() - 1) } });
            expect(await groupUse('site')).toEqual({ used: 0, held: 0 });
            expect((await hand(next.id)).run).not.toBeNull();
            const second = await newest();
            await settle(second.id, 0);
            // The first instant of this one: both do.
            await prisma.workflowRun.update({ where: { id: run.id }, data: { startedAt: start } });
            expect(await groupUse('site')).toEqual({ used: 0, held: CAP });
            expect((await hand(last.id)).startRefusal).toBe('AGENT_BUDGET');
            await agentBudget('one', null);
            expect((await hand(last.id)).startRefusal).toBe('GROUP_BUDGET');
        });
    });

    describe('a budget', () => {
        it('lowered under what is used stops the next start and not the run at work', async () => {
            await agentBudget('one', 3 * CAP);
            await projectBudget('site', 3 * CAP);
            const [done, item, next] = [await newItem(), await newItem(), await newItem()];
            await hand(done.id);
            await settle((await newest()).id, 180_000);
            await hand(item.id);
            const run = await newest();
            await prisma.workflowRun.update({ where: { id: run.id }, data: { costTokens: 150_000 } });
            await agentBudget('one', CAP);
            await projectBudget('site', CAP);
            expect(await getProjectTokenBudget(max(), projects.site!)).toEqual({ budget: CAP, used: 330_000, held: 50_000 });
            expect(await session(item.id)).toMatchObject({ status: 'ACTIVE', run: { state: 'WORKING' }, tokensUsed: 150_000 });
            expect(await newest()).toMatchObject({ id: run.id, status: 'RUNNING', tokenCap: CAP });
            expect((await hand(next.id)).startRefusal).toBe('AGENT_BUDGET');
            await agentBudget('one', null);
            expect((await hand(next.id)).startRefusal).toBe('GROUP_BUDGET');
        });

        it('of 0 stops every run; none at all stops none', async () => {
            await agentBudget('one', 0);
            expect(await startAlone()).toBe('AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED');
            const item = await newItem();
            expect((await hand(item.id)).startRefusal).toBe('AGENT_BUDGET');
            await projectBudget('site', 0);
            expect((await hand(item.id, 'two')).startRefusal).toBe('GROUP_BUDGET');
            // No budget of its own for the other agent, nor for the other project.
            const elsewhere = await newItem('shop');
            expect((await hand(elsewhere.id, 'two')).run).not.toBeNull();
            expect(await startAlone('two')).toBe('started');
            // A run nobody lent an agent to has no agent's budget.
            expect(await startAlone('one', { agentId: undefined })).toBe('started');
        });

        it("of an agent holds for the runs no module asked for, and those count in the module's", async () => {
            await agentBudget('one', CAP);
            expect(await startAlone()).toBe('started');
            const item = await newItem();
            expect((await hand(item.id)).startRefusal).toBe('AGENT_BUDGET');
            // The project's counts only what was started on its items.
            expect(await groupUse('site')).toEqual({ used: 0, held: 0 });
        });

        it('counts no run of another workspace, though it names the same group', async () => {
            const run = await prisma.workflowRun.create({ data: { tenantId: B, workflowKey: PARKS, agentId: agents.other, costTokens: 5 * CAP, status: 'COMPLETED', tokenCap: CAP } });
            await prisma.moduleAgentRun.create({
                data: { id: randomUUID(), tenantId: B, module: 'PM', subjectId: randomUUID(), agentId: agents.other!, asUserId: users.olive!, runId: run.id, groupId: projects.site },
            });
            await projectBudget('site', CAP);
            await agentBudget('one', CAP);
            expect(await groupUse('site')).toEqual({ used: 0, held: 0 });
            const item = await newItem();
            expect((await hand(item.id)).run).not.toBeNull();
        });
    });

    describe('what the plan includes for a month (8.1c)', () => {
        /** The organization buys four seats of the module: max, who hands items over, has one, and so have the two who are told (somebody without a seat is told nothing). */
        beforeAll(async () => {
            await prisma.organizationModuleSubscription.create({ data: { organizationId: orgId, offer: 'PM', provider: 'OPERATOR', status: 'ACTIVE', seats: 4, lastEventAt: new Date() } });
            await prisma.organizationModuleSeat.createMany({ data: ['max', 'adam', 'olive'].map((name) => ({ organizationId: orgId, module: 'PM' as const, userId: users[name]!, state: 'CLAIMED' as const, claimedAt: new Date() })) });
        });
        beforeEach(() => prisma.notification.deleteMany({ where: { tenantId: A } }));
        afterEach(() => { mockMode = 'SELFHOSTED'; });
        afterAll(async () => {
            await prisma.organizationModuleSeat.deleteMany({ where: { organizationId: orgId } });
            await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId: orgId } });
        });

        const told = async () => {
            const names = new Map(Object.entries(users).map(([name, id]) => [id, name]));
            const rows = await prisma.notification.findMany({ where: { tenantId: A, dedupeKey: { startsWith: 'MODULE_AI_NEAR_LIMIT:' } } });
            return rows.map((r) => ({ to: names.get(r.userId)!, type: r.type, title: r.title, message: r.message, linkUrl: r.linkUrl })).sort((a, b) => a.to.localeCompare(b.to));
        };
        /** Hand a new item over, and settle the run it starts at `tokens`, as the engine and the job do. */
        const work = async (tokens: number) => {
            const item = await newItem();
            const shown = await hand(item.id);
            expect(shown.startRefusal).toBeNull();
            await settle((await newest()).id, tokens);
            await deliverModuleAgentRunResults({ tenantId: A });
        };

        it('stops the next start and not the run at work, says why, and begins again with the month', async () => {
            mockMode = 'SAAS';
            await withModuleOnSale('PM', () => withAiAllowance('PM', 25_000, async () => {
                await work(79_999);
                expect(await told()).toEqual([]);
                const goesOn = await newItem();
                await hand(goesOn.id);
                const atWork = await newest();
                await settle(atWork.id, 20_001, 'RUNNING');

                // Who would hand it an item is told before, and the start says the same.
                const offered = async () => (await listDelegateOptions(as('max'))).find((o) => o.id === agents.one);
                expect(await offered()).toMatchObject({ runsHere: true, monthUsedUp: true });
                const late = await newItem();
                expect(await hand(late.id)).toMatchObject({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'MODULE_ALLOWANCE', run: null });
                expect(await prisma.workflowRun.findUniqueOrThrow({ where: { id: atWork.id } })).toMatchObject({ status: 'RUNNING' });
                expect(await session(goesOn.id)).toMatchObject({ status: 'ACTIVE' });
                // An answer would start it too, so who may answer is told; words for a run at work start nothing now, and a reader alone is told nothing.
                const answers = async (over: Partial<RequestContext> = {}) => (await getWorkItemDelegate(as('max', over), goesOn.id)).monthUsedUp;
                const live = await prisma.delegateSession.findFirstOrThrow({ where: { workItemId: goesOn.id, endedAt: null } });
                const setLive = (data: Prisma.DelegateSessionUncheckedUpdateInput) => prisma.delegateSession.update({ where: { id: live.id }, data });
                expect(await answers()).toBeUndefined();
                await setLive({ status: 'AWAITING_INPUT', runRequestId: null });
                expect(await answers()).toBe(true);
                expect(await answers({ appPermissions: withModuleRoles(getPermissionsForRole('READER'), { PM: 'VIEWER' }) })).toBeUndefined();
                await setLive({ status: 'ACTIVE', runRequestId: live.runRequestId });
                // Nothing is left of the refused start, so the item can be handed over again.
                expect(await prisma.moduleAgentRun.count({ where: { tenantId: A } })).toBe(2);

                // The amount is reached by one token, and one token less is not.
                await prisma.workflowRun.update({ where: { id: atWork.id }, data: { costTokens: 20_000 } });
                expect(await offered()).not.toHaveProperty('monthUsedUp');
                const last = await newItem();
                expect((await hand(last.id)).run).not.toBeNull();

                // What was used before the month began is not this month's.
                await prisma.workflowRun.updateMany({ where: { tenantId: A }, data: { costTokens: 500_000, startedAt: new Date(monthStartUtc(new Date()).getTime() - 1) } });
                expect((await hand(late.id)).run).not.toBeNull();
            }));
        });

        it('is told once a month to the module’s Owners and Admins, with where to look and when it is whole again', async () => {
            mockMode = 'SAAS';
            await withModuleOnSale('PM', () => withAiAllowance('PM', 25_000, async () => {
                await work(80_000);
                const now = new Date();
                const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
                const news = {
                    type: 'GENERAL',
                    title: 'Most of the AI for Islestone is used',
                    message: `Islestone has used 80 percent or more of the AI that the plan includes this month. Once it is used up, no new agent run, draft or suggestion starts until ${first}. Everything else goes on.`,
                    linkUrl: `/t/${A}/admin/pm/ai-use`,
                };
                const both = [{ to: 'adam', ...news }, { to: 'olive', ...news }];
                expect(await told()).toEqual(both);
                await work(1_000);
                expect(await told()).toEqual(both);
            }));
        });

        it('holds nobody today, whoever pays for how many seats, nor ever a server its operator runs', async () => {
            const muchUsed = () => prisma.workflowRun.create({ data: { tenantId: A, workflowKey: 'much', status: 'COMPLETED', costTokens: 2_000_000, agentId: agents.one } }).then((run) =>
                prisma.moduleAgentRun.create({ data: { id: randomUUID(), tenantId: A, module: 'PM', subjectId: randomUUID(), agentId: agents.one!, asUserId: users.max!, runId: run.id, groupId: projects.site } }));
            await muchUsed();
            mockMode = 'SAAS';
            await withModuleOnSale('PM', () => work(10));
            mockMode = 'SELFHOSTED';
            await withModuleOnSale('PM', () => withAiAllowance('PM', 1, () => work(10)));
            expect(await told()).toEqual([]);
        });
    });

    describe('a project', () => {
        it('is charged for what was started on its items, also once they moved on', async () => {
            await projectBudget('site', CAP);
            await projectBudget('shop', CAP);
            const item = await newItem();
            await hand(item.id);
            const run = await newest();
            await moveWorkItemToProject(as('olive'), item.id, { projectId: projects.shop! });
            expect(await groupUse('site')).toEqual({ used: 0, held: CAP });
            expect(await groupUse('shop')).toEqual({ used: 0, held: 0 });

            await prisma.aiDecisionLog.create({
                data: { tenantId: A, feature: 'agentic-run:delegation', provider: 'anthropic', model: 'claude-opus-5-5', inputDigest: 'd'.repeat(64), outputSummary: 'QUESTION: oak or pine?', sessionRef: run.id },
            });
            await settle(run.id, 120_000);
            await deliverModuleAgentRunResults({ tenantId: A });
            // The next run of the same session is the project's its item is in now.
            await promptDelegate(max(), item.id, { text: 'Oak' });
            expect(await groupUse('site')).toEqual({ used: 120_000, held: 0 });
            expect(await groupUse('shop')).toEqual({ used: 0, held: CAP });
            await prisma.workflowRun.update({ where: { id: (await newest()).id }, data: { costTokens: 1_000 } });
            // What the page says of the session is all of it.
            expect(await session(item.id)).toMatchObject({ tokensUsed: 121_000, status: 'ACTIVE' });
        });

        it('without a budget is still charged, so that one set later counts the month', async () => {
            const item = await newItem();
            await hand(item.id);
            await settle((await newest()).id, 30_000);
            await projectBudget('site', CAP);
            const next = await newItem();
            expect((await hand(next.id)).startRefusal).toBe('GROUP_BUDGET');
            expect(await groupUse('site')).toEqual({ used: 30_000, held: 0 });
        });
    });

    it('is summed by an index that knows the month, never over the workspace’s history', async () => {
        const ctx = as('olive');
        const now = new Date();
        const plans: string[] = [];
        const rolledBack = new Error('rolled back');
        const explained = prisma.$transaction(async (tx) => {
            // Three years of one workspace's runs, by forty agents and for thirty groups, in a transaction that never commits.
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`
                INSERT INTO "WorkflowRun" ("id", "tenantId", "workflowKey", "agentId", "status", "startedAt", "updatedAt")
                SELECT 'agb-' || g, ${A}, 'k', 'agent-' || (g % 40), 'COMPLETED', now() - (g % 1095) * interval '1 day', now() FROM generate_series(1, 20000) g`;
            await tx.$executeRaw`
                INSERT INTO "ModuleAgentRun" ("id", "tenantId", "module", "subjectId", "agentId", "asUserId", "runId", "groupId", "createdAt")
                SELECT 'agb-' || g, ${A}, 'PM', 'subject-' || g, 'agent-' || (g % 40), 'u', 'agb-' || g, 'group-' || (g % 30), now() - (g % 1095) * interval '1 day' FROM generate_series(1, 20000) g`;
            await tx.$executeRawUnsafe('ANALYZE "WorkflowRun", "ModuleAgentRun"');
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'origin'`);
            // As a request reads: under row-level security some comparisons are no index condition, an enum's among them.
            await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
            await tx.$executeRaw`SELECT set_config('app.tenant_id', ${A}, true)`;
            const explains = {
                $queryRaw: async (sql: Prisma.Sql) => {
                    const lines = await tx.$queryRaw<{ 'QUERY PLAN': string }[]>(Prisma.sql`EXPLAIN (COSTS OFF) ${sql}`);
                    plans.push(lines.map((l) => l['QUERY PLAN']).join('\n'));
                    return [];
                },
            } as unknown as PrismaTx;
            await agentMonthlyUse(explains, A, 'agent-3', now);
            await readModuleGroupRunUse(explains, ctx, 'PM', 'group-4', now);
            await readModuleSubjectRunTokens(explains, ctx, 'PM', ['subject-5', 'subject-6']);
            throw rolledBack;
        });
        await expect(explained).rejects.toBe(rolledBack);
        const [ofAgent, ofGroup, ofSubjects] = plans;
        expect(ofAgent).toMatch(/Index Cond: .*"agentId" = .*"startedAt" >=/);
        expect(ofGroup).toMatch(/Index Cond: .*"groupId" = .*"createdAt" >=/);
        expect(ofSubjects).toMatch(/Index Cond: .*"subjectId" = ANY/);
        expect(plans.filter((p) => p.includes('Seq Scan'))).toEqual([]);
    });

    describe('a refusal', () => {
        it('says which budget it was in a rule’s execution too, and the item stays handed over', async () => {
            const rule = await prisma.pmAutomationRule.create({
                data: {
                    tenantId: A, name: 'New items to one', status: 'ENABLED', triggerEvent: 'WORK_ITEM_CREATED', actionType: 'HAND_TO_AGENT',
                    actionConfigJson: encryptField(JSON.stringify({ agentId: agents.one, text: 'Say what is missing.' })),
                    asksAsUserId: users.max!, createdByUserId: users.olive!, updatedByUserId: users.max!,
                },
            });
            const said = async () => (await prisma.pmAutomationExecution.findMany({ where: { tenantId: A, ruleId: rule.id }, orderBy: { createdAt: 'asc' } })).map((e) => [e.status, e.failureReason, e.failureDetail]);
            await agentBudget('one', 0);
            const first = await newItem();
            await drain();
            await agentBudget('one', null);
            await projectBudget('site', 0);
            await newItem();
            await drain();
            expect(await said()).toEqual([
                ['FAILED', 'DELEGATE_NOT_STARTED', "The item was handed over, but the agent could not start. The agent's own token budget for this month has no room for another run: it is used up, or held by runs that are still open."],
                ['FAILED', 'DELEGATE_NOT_STARTED', "The item was handed over, but the agent could not start. The project's token budget for agents has no room for another run this month: it is used up, or held by runs that are still open."],
            ]);
            expect((await getWorkItemDelegate(max(), first.id)).delegate).toMatchObject({ id: agents.one });
            expect(await prisma.workflowRun.count({ where: { tenantId: A } })).toBe(0);
        });

        it('leaves the request free: asked again with the same id, once there is room, it is one run', async () => {
            const request = { id: randomUUID(), module: 'PM' as const, subjectId: randomUUID(), agentId: agents.one!, asUserId: users.max!, text: 'Go on.', group: { id: projects.site!, monthlyTokenBudget: CAP - 1 } };
            expect(await startModuleAgentRun(as('olive'), request)).toEqual({ started: false, refusal: 'GROUP_BUDGET' });
            const room = { ...request, group: { ...request.group, monthlyTokenBudget: CAP } };
            const started = await startModuleAgentRun(as('olive'), room);
            expect(started).toMatchObject({ started: true });
            // Asked once more it is the same run, and no second one is held to the budget.
            expect(await startModuleAgentRun(as('olive'), room)).toEqual(started);
            expect(await groupUse('site')).toEqual({ used: 0, held: CAP });
        });
    });
});
