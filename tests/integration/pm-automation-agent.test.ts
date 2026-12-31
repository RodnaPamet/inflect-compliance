/**
 * A rule that hands its event's work item to an agent (Islestone module 6.3d),
 * against a real database with row-level security live, the agent that runs here
 * admitted by the Platform's own engine:
 *
 *   - the item is handed over with the rights of whoever the rule asks as, as they
 *     are when it runs, and the session, the trail and the bells say a rule did it;
 *   - an item an agent works on, nobody answers for, is closed, or that person does
 *     not see is left alone, which is no failure;
 *   - a person who left or may no longer hand work over, and an agent that is no
 *     longer registered, hold the rule at once; an agent that is stopped does not;
 *   - an event handled twice, two rules at once and a process that dies after the
 *     commit start one session and one run;
 *   - a run the engine refuses is no success;
 *   - of an hour, a rule hands over 20 and the workspace's rules 60 together, also
 *     where a request from outside is what set them off (launch gate H7).
 *
 * Runs are admitted and queued, never executed. The queue is an array the tests
 * drain through the module's own job body.
 */
const envOverride: Record<string, string | undefined> = { AGENT_PROFILES: '1', AGENT_DRIVER_TOOL_RUNNER: '1', PM_INTAKE_PUBLIC_FORMS: '1' };
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (typeof key === 'string' && key in envOverride ? envOverride[key] : Reflect.get(target, key)),
        }),
    };
});
const mockQueue: Array<{ name: string; data: Record<string, string> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (name: string, data: Record<string, string>) => {
        mockQueue.push({ name, data });
        return { id: String(mockQueue.length) };
    },
}));
/** The process dies once the item is handed over, before it asks for the run. */
let mockDies = false;
jest.mock('@/app-layer/usecases/pm/delegate-runs', () => {
    const actual = jest.requireActual('@/app-layer/usecases/pm/delegate-runs') as typeof import('@/app-layer/usecases/pm/delegate-runs');
    return { ...actual, startDelegateRun: (...args: Parameters<typeof actual.startDelegateRun>) => (mockDies ? Promise.resolve('UNKNOWN') : actual.startDelegateRun(...args)) };
});
/** A person who may hand work over and sees no project: no role of today's is both. */
let mockSeesNothing = false;
jest.mock('@/app-layer/usecases/pm/delegate-shared', () => {
    const actual = jest.requireActual('@/app-layer/usecases/pm/delegate-shared') as typeof import('@/app-layer/usecases/pm/delegate-shared');
    return {
        ...actual,
        starterContext: async (...args: Parameters<typeof actual.starterContext>) => {
            const starter = await actual.starterContext(...args);
            return starter && mockSeesNothing ? { ...starter, moduleRoles: { PM: 'GUEST' } } : starter;
        },
    };
});

/** As in the product's own cloud, where a module may be sold by the seat. */
let mockSells = false;
jest.mock('@/lib/billing/billing-mode', () => {
    const actual = jest.requireActual('@/lib/billing/billing-mode') as typeof import('@/lib/billing/billing-mode');
    return { ...actual, getBillingMode: () => (mockSells ? 'SAAS' : actual.getBillingMode()) };
});

import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import { approveAgentProfileVersion, createAgentProfile, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { handleAutomationEvent } from '@/app-layer/usecases/pm/automation-engine';
import { createAutomationRule, getAutomationRule, listAutomationRules, updateAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { delegateWorkItem, getWorkItemDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { askAgentInTx, cleanPrompt } from '@/app-layer/usecases/pm/delegate-ask';
import { starterContext } from '@/app-layer/usecases/pm/delegate-shared';
import { sweepDelegateSessions } from '@/app-layer/usecases/pm/delegated-work';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { submitPublicIntakeRequest } from '@/app-layer/usecases/pm/intake-public';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import type { AppError } from '@/lib/errors/types';
import { runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { solveProofOfWork } from '@/lib/pm/intake/pow';
import { issueFormToken } from '@/lib/pm/intake/public/form-token';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

/** Runs at once: enough that only the cases about that number meet it. */
const MANY = 50;
const SUITE = randomUUID().slice(0, 8);
const A = `pm-aag-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
/** `here` runs here and starts at once; `distant` holds a key of its own and looks for its work. */
const agents: Record<string, string> = {};
let orgId = '';
let projectId = '';
let typeId = '';
let doneStateId = '';

const PEOPLE = { olive: ['OWNER', 'OWNER'], adam: ['ADMIN', 'ADMIN'], max: ['EDITOR', 'MEMBER'], ana: ['EDITOR', 'MEMBER'], vera: ['READER', 'VIEWER'], lee: ['EDITOR', 'MEMBER'] } as const satisfies Record<string, readonly [Role, string]>;
type Person = keyof typeof PEOPLE;

function as(key: Person): RequestContext {
    const [role, pmRole] = PEOPLE[key];
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(role, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}
const refusal = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: AppError) => `${e.status} ${(e.details as { reason?: string } | undefined)?.reason ?? e.code}`,
    );

const TEXT = 'Read the item and say what is missing.';
/** A rule as a row: whose rights the agent has is what its last save wrote. */
const rule = (agent: string, over: Partial<Prisma.PmAutomationRuleUncheckedCreateInput> = {}) =>
    prisma.pmAutomationRule.create({
        data: {
            tenantId: A,
            name: 'Late items to Helper',
            status: 'ENABLED',
            triggerEvent: 'WORK_ITEM_CREATED',
            actionType: 'HAND_TO_AGENT',
            actionConfigJson: encryptField(JSON.stringify({ agentId: agents[agent] ?? agent, text: TEXT })),
            asksAsUserId: users.max!,
            createdByUserId: users.olive!,
            updatedByUserId: users.max!,
            ...over,
        },
    });
let n = 0;
const item = (over: Record<string, unknown> = {}) => createWorkItem(as('olive'), { projectId, typeId, title: `Item ${++n}`, assigneeId: users.ana, ...over } as never);
async function drain(): Promise<void> {
    for (let job = mockQueue.shift(); job; job = mockQueue.shift()) if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
}
const executions = async (ruleId: string) => prisma.pmAutomationExecution.findMany({ where: { tenantId: A, ruleId }, orderBy: { createdAt: 'asc' } });
const ends = async (ruleId: string) => (await executions(ruleId)).map((e) => [e.status, e.failureReason]);
const heldAs = async (id: string) => (await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id } })).holdReason;
const sessions = (workItemId: string) => prisma.delegateSession.findMany({ where: { tenantId: A, workItemId }, orderBy: { createdAt: 'asc' } });
const runs = () => prisma.workflowRun.count({ where: { tenantId: A } });
const nameOf = (id: string) => (Object.keys(users) as Person[]).find((k) => users[k] === id) ?? id;
const rung = async () => (await prisma.notification.findMany({ where: { tenantId: A, type: { in: ['PM_DELEGATE_STARTED', 'PM_DELEGATE_ENDED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_AUTHOR_LEFT'] } } })).map((b) => `${nameOf(b.userId)}: ${b.message}`).sort();
const sweep = async () => sweepDelegateSessions(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-delegate-session-sweep' }), new Date());
const setRole = async (key: Person, role: Role, pmRole: string) => {
    await prisma.tenantMembership.update({ where: { id: memberships[key]! }, data: { role } });
    await prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: users[key], module: 'PM' }, data: { role: pmRole as never } });
};

async function registerAgent(name: string, toolNames: readonly string[]): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Host ${name}`, ownerUserId: users.olive! } });
    const { id } = await prisma.registeredAgent.create({
        data: {
            tenantId: A, aiSystemId: aiSystem.id, name, autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY', ownerUserId: users.olive!, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
        },
    });
    await prisma.registeredAgentTool.createMany({ data: toolNames.map((toolName) => ({ tenantId: A, agentId: id, toolName, grantedByUserId: users.olive! })) });
    return id;
}

describeFn('a rule that hands its item to an agent', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await createTenantWithDek({ id: A, name: A, slug: A, organization: { connect: { id: orgId } } });
        await prisma.tenantSecuritySettings.create({ data: { tenantId: A, agentDriver: 'TOOL_RUNNER', agentMaxConcurrentRuns: MANY } });
        for (const [key, [role, pmRole]] of Object.entries(PEOPLE)) {
            const email = `pm-aag-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } })).id;
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users[key]!, module: 'PM', role: pmRole as never } });
        }
        agents.here = await registerAgent('Helper', ['pm_get_work_item']);
        const created = await createAgentProfile(as('olive'), agents.here, {
            instructions: 'Do the work you are handed.', toolNames: ['pm_get_work_item'], skillRefs: [], modelTier: 'balanced', effort: 'medium', maxTurns: 10,
            outputKind: 'ANSWER_ONLY', allowedTriggers: ['ASK'],
        });
        await submitAgentProfileVersion(as('olive'), agents.here, 1);
        await approveAgentProfileVersion(as('adam'), agents.here, 1, { instructionsHash: created.instructionsHash });
        // Written past the request schema: this holds the rule, whichever release may save the trigger.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "AgentProfileVersion" SET "allowedTriggers" = ARRAY['ASK', 'DELEGATION'] WHERE "profileId" = $1`, created.profileId);
        });
        agents.distant = await registerAgent('Distant', DELEGATE_TOOL_NAMES);
        await createApiKey(as('olive'), { name: 'key Distant', scopes: ['mcp:read', 'pm:read', 'pm_work_items:read'], agentId: agents.distant } as never);
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Site', keyPrefix: 'AAG' })).id;
        doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
        typeId = (await listWorkItemTypes(as('olive')))[0]!.id;
    });

    beforeEach(async () => {
        mockQueue.length = 0;
        mockDies = false;
        mockSeesNothing = false;
        const mine = { where: { tenantId: A } };
        await prisma.delegateSession.updateMany({ where: { tenantId: A, endedAt: null }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date() } });
        await prisma.pmAutomationRule.deleteMany(mine);
        await prisma.automationEvent.deleteMany(mine);
        await prisma.tenantAutomationUsage.deleteMany(mine);
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: A } };
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.workflowRun.deleteMany(mine);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of ['AiDecisionLog', 'AgentProfileVersion', 'AgentProfile']) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, A);
        });
        await prisma.agentKillSwitch.deleteMany(mine);
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.tenantApiKey.deleteMany(mine);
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

    it('starts the agent with the rights of whoever it asks as, and says everywhere that a rule did', async () => {
        const r = await rule('here');
        const before = await runs();
        const made = await item();
        await drain();
        const [session, ...more] = await sessions(made.id);
        expect(more).toEqual([]);
        expect(session).toMatchObject({ agentId: agents.here, invocation: 'AUTOMATION', startedByUserId: users.max, startedByRuleId: r.id, status: 'ACTIVE' });
        expect(await runs()).toBe(before + 1);
        expect(await prisma.workflowRun.findFirstOrThrow({ where: { tenantId: A }, orderBy: { startedAt: 'desc' } })).toMatchObject({ agentId: agents.here, startedByUserId: users.max });
        const [execution] = await executions(r.id);
        expect(execution).toMatchObject({ status: 'SUCCEEDED', failureReason: null, outcomeJson: { workItemId: made.id, agentId: agents.here, delegateSessionId: session!.id } });

        const trail = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'WORK_ITEM_DELEGATED', entityId: made.id } });
        expect(trail).toMatchObject({ actorType: 'JOB', metadataJson: expect.objectContaining({ via: 'automation', ruleId: r.id, invocation: 'AUTOMATION', asUserId: users.max }) });
        expect(JSON.stringify(trail)).not.toContain(TEXT);
        // The assignee alone; the person whose rights the agent has did nothing now, and hears nothing of it.
        expect(await rung()).toEqual([`ana: The rule "Late items to Helper" handed ${made.key} "${made.title}" to the agent Helper.`]);

        const shown = (await getWorkItemDelegate(as('ana'), made.id)).sessions[0]!;
        expect(shown).toMatchObject({ startedByUserId: users.max, startedByRule: { id: r.id, name: 'Late items to Helper' } });
        expect(shown.entries.map((e) => [e.kind, e.text])).toEqual([['PROMPT', TEXT]]);
        // A viewer reads no rules, and is told which one it was, as in the item's Activity.
        expect((await getWorkItemDelegate(as('vera'), made.id)).sessions[0]).toMatchObject({ startedByRule: { id: r.id, name: 'Late items to Helper' } });
        // Unless it is the rule of a project that is closed to them, where the item stood then (8.4b).
        const { teamId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
        const closed = await prisma.project.create({ data: { tenantId: A, teamId, name: 'Tender', keyPrefix: 'AAGT', isPrivate: true } });
        await prisma.pmAutomationRule.update({ where: { id: r.id }, data: { projectId: closed.id } });
        const named = async (who: Person) => (await getWorkItemDelegate(as(who), made.id)).sessions[0]!.startedByRule;
        expect([await named('vera'), await named('olive')]).toEqual([{ id: r.id, name: null }, { id: r.id, name: 'Late items to Helper' }]);
    });

    it('tells the assignee also when the agent works with their own rights, and names no rule where a person hands over', async () => {
        await rule('distant', { asksAsUserId: users.ana! });
        const made = await item();
        await drain();
        expect(await rung()).toEqual([`ana: The rule "Late items to Helper" handed ${made.key} "${made.title}" to the agent Distant.`]);
        await stopDelegate(as('ana'), made.id);
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await delegateWorkItem(as('max'), made.id, { agentId: agents.distant! });
        expect(await rung()).toEqual([`ana: max handed ${made.key} "${made.title}" to the agent Distant.`]);
        expect((await getWorkItemDelegate(as('ana'), made.id)).sessions.map((s) => s.startedByRule?.name ?? null)).toEqual([null, 'Late items to Helper']);
    });

    it('leaves alone an item that is closed, that nobody answers for, that an agent works on or that the person does not see', async () => {
        const r = await rule('distant', { triggerEvent: 'WORK_ITEM_UPDATED' });
        const update = async (id: string, key: string) => {
            const event = await prisma.automationEvent.create({ data: { tenantId: A, event: 'WORK_ITEM_UPDATED', entityType: 'WorkItem', entityId: id, projectId, actorType: 'USER', stableKey: `${key}-${randomUUID()}`, dataJson: {} } as never });
            await handleAutomationEvent(A, event.id);
        };
        const [closed, nobodys, taken, unseen] = [await item({ stateId: doneStateId }), await item({ assigneeId: undefined }), await item(), await item()];
        const byMax = (await delegateWorkItem(as('max'), taken.id, { agentId: agents.distant! })).sessions[0]!;
        await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
        await update(closed.id, 'closed');
        await update(nobodys.id, 'nobodys');
        await update(taken.id, 'taken');
        mockSeesNothing = true;
        await update(unseen.id, 'unseen');
        expect(await ends(r.id)).toEqual([
            ['SKIPPED', 'DELEGATE_ITEM_CLOSED'],
            ['SKIPPED', 'DELEGATE_NEEDS_ASSIGNEE'],
            ['SKIPPED', 'DELEGATE_AT_WORK'],
            ['SKIPPED', 'DELEGATE_ITEM_NOT_SEEN'],
        ]);
        expect((await sessions(taken.id)).map((s) => [s.id, s.status])).toEqual([[byMax.id, 'PENDING']]);
        expect([(await sessions(closed.id)).length, (await sessions(nobodys.id)).length, (await sessions(unseen.id)).length]).toEqual([0, 0, 0]);
        // Nobody was made to answer for the item, and nothing counts towards a hold.
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: nobodys.id } })).toMatchObject({ assigneeId: null, delegateAgentId: null });
        expect(await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ holdReason: null, consecutiveFailures: 0 });
    });

    it('is held at once when the person it asks as may no longer hand work over, or left', async () => {
        await setRole('max', 'READER', 'VIEWER');
        const r = await rule('distant');
        const made = await item();
        await drain();
        await setRole('max', 'EDITOR', 'MEMBER');
        expect(await ends(r.id)).toEqual([['FAILED', 'DELEGATE_ASKER_GONE']]);
        expect(await heldAs(r.id)).toBe('SETTING_GONE');
        expect(await sessions(made.id)).toEqual([]);
        const why = 'The rule "Late items to Helper" is on hold: the person whose rights its agent works with may no longer hand work to agents.';
        expect(await rung()).toEqual([`adam: ${why}`, `olive: ${why}`]);
    });

    it('fails, says why, and is not held at once when that person only lacks a seat (8.1d)', async () => {
        const r = await rule('distant');
        const since = Date.now() - 60_000;
        await prisma.organizationModuleSubscription.create({ data: { organizationId: orgId, offer: 'PM', provider: 'OPERATOR', status: 'ACTIVE', seats: 3, lastEventAt: new Date(since) } });
        const seated = (['olive', 'adam', 'ana'] as const).map((key) => users[key]!);
        await prisma.organizationModuleSeat.createMany({ data: seated.map((userId) => ({ organizationId: orgId, module: 'PM' as const, state: 'CLAIMED' as const, userId, claimedAt: new Date(since) })) });
        mockSells = true;
        try {
            await withModuleOnSale('PM', async () => {
                const made = await item();
                await drain();
                expect(await sessions(made.id)).toEqual([]);
            });
        } finally {
            mockSells = false;
            await prisma.organizationModuleSeat.deleteMany({ where: { organizationId: orgId } });
            await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId: orgId } });
        }
        expect(await ends(r.id)).toEqual([['FAILED', 'PERSON_WITHOUT_SEAT']]);
        expect(await heldAs(r.id)).toBeNull();
        expect(await rung()).toEqual([]);
    });

    it('is not said to go on without a person whose rights its agent has, once they left', async () => {
        await rule('distant', { createdByUserId: users.lee!, asksAsUserId: users.lee! });
        const goesOn = await rule('distant', { name: 'Asks as Max', createdByUserId: users.lee! });
        await removeTenantMember(as('olive'), { membershipId: memberships.lee! });
        const told = 'The person who made the rules "Asks as Max" left this workspace. The rules keep running.';
        expect(await rung()).toEqual([`adam: ${told}`, `olive: ${told}`]);
        const made = await item();
        await drain();
        expect(await ends(goesOn.id)).toEqual([['SUCCEEDED', null]]);
        expect((await sessions(made.id)).map((s) => s.startedByRuleId)).toEqual([goesOn.id]);
        expect((await prisma.pmAutomationRule.findMany({ where: { tenantId: A, heldAt: { not: null } } })).map((x) => [x.asksAsUserId, x.holdReason])).toEqual([[users.lee, 'SETTING_GONE']]);
    });

    it('fails and goes on when its agent is stopped, and is held when the agent is no longer registered', async () => {
        const r = await rule('distant');
        const { id: stop } = await prisma.agentKillSwitch.create({ data: { tenantId: A, agentId: agents.distant!, reason: 'Checking', engagedByUserId: users.olive! } });
        const one = await item();
        await drain();
        expect((await executions(r.id))[0]).toMatchObject({ status: 'FAILED', failureReason: 'DELEGATE_NOT_AVAILABLE', failureDetail: expect.stringContaining('cannot be handed work now') });
        expect(await heldAs(r.id)).toBeNull();
        expect((await getAutomationRule(as('max'), r.id)).agent).toEqual({ id: agents.distant, name: 'Distant', ready: false });

        await prisma.agentKillSwitch.update({ where: { id: stop }, data: { liftedAt: new Date(), liftedByUserId: users.olive! } });
        const two = await item();
        await drain();
        expect([(await sessions(one.id)).length, (await sessions(two.id)).length]).toEqual([0, 1]);

        const gone = await registerAgent('Gone', DELEGATE_TOOL_NAMES);
        await prisma.registeredAgent.update({ where: { id: gone }, data: { deletedAt: new Date() } });
        await prisma.pmAutomationRule.update({ where: { id: r.id }, data: { status: 'DISABLED' } });
        const held = await rule(gone, { name: 'To nobody' });
        await item();
        await drain();
        expect(await ends(held.id)).toEqual([['FAILED', 'SETTING_GONE']]);
        expect(await heldAs(held.id)).toBe('SETTING_GONE');
        expect((await getAutomationRule(as('max'), held.id)).agent).toEqual({ id: gone, name: null, ready: false });
    });

    it('starts one session for an event handled twice, and for two rules at once', async () => {
        const [one, two] = [await rule('distant'), await rule('distant', { name: 'Another' })];
        const made = await item();
        const event = await prisma.automationEvent.findFirstOrThrow({ where: { tenantId: A, event: 'WORK_ITEM_CREATED', entityId: made.id } });
        await Promise.all([handleAutomationEvent(A, event.id), handleAutomationEvent(A, event.id)]);
        // The event as a process that died before it said "handled" leaves it.
        const { dataJson, ...row } = event;
        await prisma.automationEvent.create({ data: { ...row, dataJson: dataJson as Prisma.InputJsonValue } });
        await handleAutomationEvent(A, event.id);
        expect(await sessions(made.id)).toHaveLength(1);
        expect([...(await ends(one.id)), ...(await ends(two.id))]).toEqual([['SUCCEEDED', null], ['SKIPPED', 'DELEGATE_AT_WORK']]);

        // Two events of one item at the same moment: the item's row lets one of them in.
        const other = await item();
        await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
        const events = await Promise.all(['x', 'y'].map((k) => prisma.automationEvent.create({ data: { tenantId: A, event: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: other.id, projectId, actorType: 'USER', stableKey: `${k}-${randomUUID()}`, dataJson: {} } as never })));
        await Promise.all(events.map((e) => handleAutomationEvent(A, e.id)));
        expect(await sessions(other.id)).toHaveLength(1);
        const all = [...(await ends(one.id)), ...(await ends(two.id))].map(([status, reason]) => `${status} ${reason ?? ''}`.trim());
        expect(all.filter((e) => e === 'SUCCEEDED')).toHaveLength(2);
        expect(all.filter((e) => e !== 'SUCCEEDED')).toEqual(Array.from({ length: 4 }, () => 'SKIPPED DELEGATE_AT_WORK'));
    });

    it('starts one run when the process dies between handing over and starting it', async () => {
        await rule('here');
        const before = await runs();
        mockDies = true;
        const made = await item();
        const event = await prisma.automationEvent.findFirstOrThrow({ where: { tenantId: A, event: 'WORK_ITEM_CREATED', entityId: made.id } });
        await drain();
        mockDies = false;
        expect(await runs()).toBe(before);
        const { dataJson, ...row } = event;
        await prisma.automationEvent.create({ data: { ...row, dataJson: dataJson as Prisma.InputJsonValue } });
        await handleAutomationEvent(A, event.id);
        expect(await runs()).toBe(before);
        await sweep();
        await sweep();
        expect(await runs()).toBe(before + 1);
        expect((await sessions(made.id)).map((s) => s.status)).toEqual(['ACTIVE']);
    });

    it('leaves nothing of an ask whose transaction does not commit, and reads the rights it lends as they are now', async () => {
        const { id: ruleId } = await rule('here', { status: 'DISABLED' });
        const made = await item();
        const before = await runs();
        const ctx = as('max');
        const undone = runInPmContext(ctx, async (db) => {
            const asked = await askAgentInTx(db, ctx, await visibleProjects(ctx, db), made.id, { agentId: agents.here!, text: cleanPrompt(TEXT), invocation: 'AUTOMATION', asUserId: users.max!, ruleId });
            expect(asked).toMatchObject({ joined: false, replaced: null });
            throw new Error('undone');
        });
        await expect(undone).rejects.toThrow('undone');
        expect(await sessions(made.id)).toEqual([]);
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: made.id } })).delegateAgentId).toBeNull();
        expect(await runs()).toBe(before);

        expect((await starterContext(A, users.max!))?.userId).toBe(users.max);
        await setRole('max', 'READER', 'VIEWER');
        expect(await starterContext(A, users.max!)).toBeNull();
        await setRole('max', 'EDITOR', 'MEMBER');
        expect(await starterContext(A, users.vera!)).toBeNull();
    });

    it('is no success where the engine refuses the run, and says why; one that waits for a place is', async () => {
        const r = await rule('here');
        // A member of the module by a role of their own, and a reader of everything else.
        await prisma.tenantMembership.update({ where: { id: memberships.max! }, data: { role: 'READER' } });
        const refusedItem = await item();
        await drain();
        await prisma.tenantMembership.update({ where: { id: memberships.max! }, data: { role: 'EDITOR' } });
        expect((await executions(r.id))[0]).toMatchObject({
            status: 'FAILED',
            failureReason: 'DELEGATE_NOT_STARTED',
            failureDetail: 'The item was handed over, but the agent could not start. The person whose rights the agent works with may not start agent runs.',
        });
        expect((await sessions(refusedItem.id))[0]).toMatchObject({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: 'NOT_ALLOWED' });
        expect(await heldAs(r.id)).toBeNull();

        await prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data: { agentMaxConcurrentRuns: 1 } });
        await prisma.workflowRun.updateMany({ where: { tenantId: A }, data: { status: 'ABORTED', completedAt: new Date() } });
        await item();
        await item();
        await drain();
        await prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data: { agentMaxConcurrentRuns: MANY } });
        const waited = (await executions(r.id)).slice(1);
        expect(waited.map((e) => [e.status, (e.outcomeJson as { waitsForPlace?: boolean }).waitsForPlace ?? false])).toEqual([['SUCCEEDED', false], ['SUCCEEDED', true]]);
    });

    describe('of one hour', () => {
        const hourStart = () => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
        /** As if so many had been handed over this hour already. */
        const used = (scope: string, executionCount: number) => prisma.tenantAutomationUsage.create({ data: { tenantId: A, scope, hourStart: hourStart(), executionCount } });
        const counts = async () => Object.fromEntries((await prisma.tenantAutomationUsage.findMany({ where: { tenantId: A, scope: { startsWith: 'agents:' } } })).map((u) => [u.scope, u.executionCount]));
        const handedOver = (ruleId: string) => prisma.delegateSession.count({ where: { tenantId: A, startedByRuleId: ruleId } });
        const told = async () => (await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_AUTOMATION_LIMIT_REACHED' } })).map((b) => `${nameOf(b.userId)}: ${b.message}`).sort();
        const LEFT = ['SKIPPED', 'AGENT_LIMIT_REACHED'];

        it('one rule hands over 20; what is over is recorded, is no failure, and is told once to those who manage rules', async () => {
            const r = await rule('distant');
            // guardrail-allow: n+1 — each item is one event of its own.
            for (let i = 0; i < 22; i++) await item();
            await drain();
            const all = await ends(r.id);
            expect(all.slice(0, 20)).toEqual(Array.from({ length: 20 }, () => ['SUCCEEDED', null]));
            expect(all.slice(20)).toEqual([LEFT, LEFT]);
            expect(await handedOver(r.id)).toBe(20);
            expect(await counts()).toEqual({ [`agents:rule:${r.id}`]: 20, 'agents:workspace': 20 });
            const words = 'The rule "Late items to Helper" has handed 20 work items to an agent within an hour, which is the most a rule may. Until the next hour it hands over no more.';
            expect(await told()).toEqual([`adam: ${words}`, `olive: ${words}`]);
            expect(await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ holdReason: null, consecutiveFailures: 0 });
        });

        it('all rules together hand over 60, and one that the workspace refuses gives its own place back', async () => {
            const r = await rule('distant');
            await used('agents:workspace', 59);
            for (let i = 0; i < 3; i++) await item();
            await drain();
            expect(await ends(r.id)).toEqual([['SUCCEEDED', null], LEFT, LEFT]);
            expect(await counts()).toEqual({ [`agents:rule:${r.id}`]: 1, 'agents:workspace': 60 });
            const words = 'Automation rules have handed 60 work items to agents within an hour, which is the most they may together. Until the next hour they hand over no more.';
            expect(await told()).toEqual([`adam: ${words}`, `olive: ${words}`]);
        });

        it('of several items at the same moment with one place left, one is handed over', async () => {
            const r = await rule('distant');
            await used(`agents:rule:${r.id}`, 19);
            const made = [];
            for (let i = 0; i < 5; i++) made.push(await item());
            const events = await prisma.automationEvent.findMany({ where: { tenantId: A, event: 'WORK_ITEM_CREATED', entityId: { in: made.map((m) => m.id) } } });
            await Promise.all(events.map((e) => handleAutomationEvent(A, e.id)));
            expect((await ends(r.id)).sort()).toEqual([...Array.from({ length: 4 }, () => LEFT), ['SUCCEEDED', null]]);
            expect(await handedOver(r.id)).toBe(1);
            expect(await counts()).toEqual({ [`agents:rule:${r.id}`]: 20, 'agents:workspace': 1 });
        });

        it('an item that is left alone takes no place', async () => {
            const r = await rule('distant');
            await item({ assigneeId: undefined });
            await drain();
            expect(await ends(r.id)).toEqual([['SKIPPED', 'DELEGATE_NEEDS_ASSIGNEE']]);
            expect(await counts()).toEqual({});
        });

        it('holds two rules that a request from outside sets off: every request becomes an item, and no more than the limit reach an agent', async () => {
            await setProjectIntake(as('olive'), projectId, { enabled: true });
            const definition = { intro: 'Tell us.', confirmation: 'We read it.', fields: [], requester: { name: 'OPTIONAL', email: 'OPTIONAL' } };
            const { publicId } = await createIntakeForm(as('olive'), { projectId, name: 'Report', access: 'PUBLIC', definition } as never);
            const makes = await rule('distant', {
                name: 'Requests become items',
                triggerEvent: 'INTAKE_REQUEST_RECEIVED',
                actionType: 'CREATE_WORK_ITEM',
                actionConfigJson: encryptField(JSON.stringify({ projectId, typeId, title: 'From a request', assigneeId: users.ana })),
                asksAsUserId: null,
            });
            const hands = await rule('distant');
            await used(`agents:rule:${hands.id}`, 18);
            const digest = async (s: string) => new Uint8Array(createHash('sha256').update(s).digest());
            for (let i = 0; i < 4; i++) {
                const token = issueFormToken(publicId!, 1, Date.now() - 10_000);
                const proof = await solveProofOfWork(token, digest, { batch: 1 << 30, yieldNow: async () => undefined });
                await submitPublicIntakeRequest(publicId!, { token, proof, request: { title: `Request ${i}` } });
            }
            await drain();
            expect(await ends(makes.id)).toEqual(Array.from({ length: 4 }, () => ['SUCCEEDED', null]));
            expect(await ends(hands.id)).toEqual([['SUCCEEDED', null], ['SUCCEEDED', null], LEFT, LEFT]);
            expect((await executions(hands.id)).map((e) => [e.depth, e.triggeredBy])).toEqual(Array.from({ length: 4 }, () => [1, 'EVENT']));
            expect(await handedOver(hands.id)).toBe(2);
            expect(await told()).toHaveLength(2);
        });
    });

    describe('saved', () => {
        const input = (over: Record<string, unknown> = {}) => ({ name: 'New', triggerEvent: 'WORK_ITEM_CREATED', status: 'ENABLED' as const, actionType: 'HAND_TO_AGENT' as const, actionConfig: { agentId: agents.distant!, text: TEXT }, ...over }) as Parameters<typeof createAutomationRule>[1];
        const asksAs = async (id: string) => nameOf((await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id } })).asksAsUserId ?? 'nobody');

        it('lends the agent the rights of whoever made it, changed it or turned it on last, and of nobody who only stopped it', async () => {
            const made = await createAutomationRule(as('olive'), input({ actionConfig: { agentId: agents.distant!, text: ' <b>Read</b> {title} ' } }));
            // The words are plain text, and a placeholder is not one: it reaches the agent as it was typed.
            expect(made).toMatchObject({ actionConfig: { agentId: agents.distant, text: 'Read {title}' }, asksAsUserId: users.olive, agent: { id: agents.distant, name: 'Distant', ready: true } });
            expect((await listAutomationRules(as('max'))).rules.map((x) => x.agent?.name)).toEqual(['Distant']);
            const handed = await item();
            await drain();
            expect(await sessions(handed.id)).toMatchObject([{ startedByUserId: users.olive, startedByRuleId: made.id, invocation: 'AUTOMATION' }]);

            const renamed = await updateAutomationRule(as('adam'), made.id, { name: 'Renamed' }, made.version);
            expect(await asksAs(made.id)).toBe('adam');
            const off = await updateAutomationRule(as('olive'), made.id, { status: 'DISABLED' }, renamed.version);
            expect(await asksAs(made.id)).toBe('adam');
            const on = await updateAutomationRule(as('olive'), made.id, { status: 'ENABLED' }, off.version);
            expect(await asksAs(made.id)).toBe('olive');
            const other = await updateAutomationRule(as('adam'), made.id, { actionType: 'ADD_COMMENT', actionConfig: { body: 'Hello' } }, on.version);
            expect(other).toMatchObject({ actionType: 'ADD_COMMENT', asksAsUserId: null, agent: null });
        });

        it('takes a rule off hold with the rights of whoever turns it on again', async () => {
            await setRole('max', 'READER', 'VIEWER');
            const r = await rule('distant');
            await item();
            await drain();
            await setRole('max', 'EDITOR', 'MEMBER');
            expect(await heldAs(r.id)).toBe('SETTING_GONE');
            const { version } = await getAutomationRule(as('olive'), r.id);
            await updateAutomationRule(as('olive'), r.id, { status: 'ENABLED' }, version);
            const next = await item();
            await drain();
            expect(await sessions(next.id)).toMatchObject([{ startedByUserId: users.olive, startedByRuleId: r.id }]);
            expect(await heldAs(r.id)).toBeNull();
        });

        it('is refused to whoever may not hand work over, on a new rule and on every change of one but its stop', async () => {
            // Whoever manages rules without the right to hand work to an agent: no role of today's, so its key is taken away.
            const adam = as('adam');
            const { pm_work_items: may, ...rest } = adam.appPermissions as unknown as Record<string, Record<string, boolean>>;
            const without = { ...adam, appPermissions: { ...rest, pm_work_items: { ...may, delegate: false } } } as unknown as RequestContext;
            expect(await refusal(createAutomationRule(without, input()))).toBe('403 ACTION_KEY_MISSING');
            const r = await rule('distant');
            for (const change of [{ name: 'Mine' }, { status: 'ENABLED' as const }, { actionConfig: { agentId: agents.distant!, text: 'Other' } }]) {
                expect(await refusal(updateAutomationRule(without, r.id, change, r.version))).toBe('403 ACTION_KEY_MISSING');
            }
            expect(await asksAs(r.id)).toBe('max');
            await updateAutomationRule(without, r.id, { status: 'DISABLED' }, r.version);
            expect(await asksAs(r.id)).toBe('max');
        });

        it('takes only an agent that can take work now, words that say something, and a trigger about an item', async () => {
            expect(await refusal(createAutomationRule(as('olive'), input({ actionConfig: { agentId: 'none', text: TEXT } })))).toBe('409 DELEGATE_NOT_AVAILABLE');
            for (const actionConfig of [{ agentId: agents.distant!, text: ' ' }, { agentId: agents.distant!, text: '<i></i>' }, { agentId: agents.distant!, text: 'x'.repeat(2_001) }, { agentId: agents.distant!, text: TEXT, asUserId: users.olive }]) {
                expect(await refusal(createAutomationRule(as('olive'), input({ actionConfig })))).toBe('400 ACTION_CONFIG_INVALID');
            }
            expect(await refusal(createAutomationRule(as('olive'), input({ triggerEvent: 'PAGE_EDITED' })))).toMatch(/^400 /);

            // An agent that is stopped: no change of the rule is taken until it can work again, but the rule can be turned off.
            const r = await rule('distant');
            await prisma.registeredAgent.update({ where: { id: agents.distant! }, data: { status: 'SUSPENDED' } });
            try {
                expect((await getAutomationRule(as('max'), r.id)).agent).toEqual({ id: agents.distant, name: 'Distant', ready: false });
                expect(await refusal(updateAutomationRule(as('olive'), r.id, { name: 'Other' }, r.version))).toBe('409 DELEGATE_NOT_AVAILABLE');
                expect(await updateAutomationRule(as('olive'), r.id, { status: 'DISABLED' }, r.version)).toMatchObject({ status: 'DISABLED', asksAsUserId: users.max });
            } finally {
                await prisma.registeredAgent.update({ where: { id: agents.distant! }, data: { status: 'ACTIVE' } });
            }
        });

        it('takes one of two saves at the same moment, and lends the rights of the one it took', async () => {
            const r = await rule('distant');
            const answers = await Promise.allSettled([updateAutomationRule(as('olive'), r.id, { name: 'By Olive' }, r.version), updateAutomationRule(as('adam'), r.id, { name: 'By Adam' }, r.version)]);
            expect(answers.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
            const saved = await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id: r.id } });
            expect([saved.name, nameOf(saved.asksAsUserId!)]).toEqual(answers[0]!.status === 'fulfilled' ? ['By Olive', 'olive'] : ['By Adam', 'adam']);
        });
    });
});
