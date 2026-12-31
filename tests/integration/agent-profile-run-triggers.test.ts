/**
 * A PROFILE VERSION'S `allowedTriggers` IS HELD ON EVERY START PATH (#5367).
 *
 * `resolveRunDefinition` checked the version's triggers only when its caller
 * named one, and only the Test-run usecase did. So a version that allowed only
 * TEST_RUN ran from an automation rule's `INVOKE_AGENT`, from the generic
 * `POST /agent-runs` (a person or a key) and from the Ask path. Now a profile
 * key requires a trigger, each path names its own, and the version decides.
 *
 * One cell per path, each with its positive control where the path has a
 * trigger: the same path with a version that allows it starts a run, so a
 * refusal below cannot pass for a path that never reached admission. Runs are
 * admitted and enqueued, never executed — admission is the subject.
 */
const envOverride: Record<string, string | undefined> = {
    // This file starts more runs than it ends; the number at once is `run-concurrency-cap-is-exact.test.ts`'s matter.
    AGENT_DEFAULT_CONCURRENT_RUNS: '50',
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    AGENT_INTERACTIVE_RUNS: '1',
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
// The route's own authentication is not the subject: its context is handed in.
const tenantCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getTenantCtx: (...a: unknown[]) => tenantCtx(...a),
}));

import { NextRequest } from 'next/server';
import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { startInteractiveRun } from '@/app-layer/usecases/interactive-agent-runs';
import { askChosenAgent, listAskableAgents } from '@/app-layer/usecases/askable-agents';
import { readAdHocQuestionResult } from '@/app-layer/usecases/ad-hoc-question-result';
import { runAgentInvokeDispatch } from '@/app-layer/jobs/agent-invoke-dispatch';
import { POST as START_RUN } from '@/app/api/t/[tenantSlug]/agent-runs/route';
import {
    approveAgentProfileVersion,
    createAgentProfile,
    createAgentProfileVersion,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { resolvePinnedRunDefinition } from '@/app-layer/usecases/agent-profile-runs';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import { profileRunKey, type WritableProfileTrigger } from '@/lib/agentic/agent-profile';
import { profileFollowKey } from '@/lib/agentic/profile-rule-target';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `aprt-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${SUITE}`;
const USERS = { author: `u-author-${SUITE}`, reviewer: `u-reviewer-${SUITE}` };
/** One agent per allowed-trigger set; the agent's name says what its version allows. */
const AGENTS = {
    testRunOnly: `ag-test-${SUITE}`,
    automation: `ag-auto-${SUITE}`,
    ask: `ag-ask-${SUITE}`,
} as const;
const KEYS: Record<keyof typeof AGENTS, string> = { testRunOnly: '', automation: '', ask: '' };
const PROFILE_IDS: Record<keyof typeof AGENTS, string> = { testRunOnly: '', automation: '', ask: '' };

const ctxFor = (role: Role, userId: string, over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId: TENANT, tenantSlug: TENANT, userId, ...over });
const author = () => ctxFor('OWNER', USERS.author);
const reviewer = (over: Partial<RequestContext> = {}) => ctxFor('ADMIN', USERS.reviewer, over);

const version = (allowedTriggers: WritableProfileTrigger[]): AgentProfileVersionInput => ({
    instructions: 'Summarise the open risks for the weekly review in one sentence.',
    toolNames: ['list_risks'],
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    // Read-only, so the Ask path's read authority is never what refuses.
    outputKind: 'ANSWER_ONLY',
    allowedTriggers,
});

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const details = (err as { details?: { reason?: string } }).details;
        return details?.reason ?? (err instanceof Error ? err.message.split(':')[0] : String(err));
    }
    throw new Error('expected a refusal');
}

const runsOf = (key: string) => prisma.workflowRun.count({ where: { tenantId: TENANT, workflowKey: key } });

async function designateForAsk(agentId: string): Promise<void> {
    await prisma.tenantSecuritySettings.update({ where: { tenantId: TENANT }, data: { interactiveAgentId: agentId } });
}

async function postStart(ctx: RequestContext, workflowKey: string): Promise<{ status: number; body: { error?: { message?: string } | string; message?: string } }> {
    tenantCtx.mockResolvedValue(ctx);
    const req = new NextRequest(`http://localhost/api/t/${TENANT}/agent-runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workflowKey }),
    });
    const res = await START_RUN(req, { params: Promise.resolve({ tenantSlug: TENANT }) } as never);
    return { status: res.status, body: (await res.json().catch(() => ({}))) as never };
}

const invoke = (agentId: string, workflowKey: string) =>
    runAgentInvokeDispatch({
        tenantId: TENANT,
        ownerUserId: USERS.author,
        agentId,
        workflowKey,
        inputMapping: {},
        parentExecutionId: `exec-${SUITE}`,
        triggerEvent: 'RISK_CREATED',
        data: {},
        depth: 1,
    });

async function cleanup(): Promise<void> {
    await prisma.workflowStep.deleteMany({ where: { tenantId: TENANT } });
    await prisma.aiDecisionLog.deleteMany({ where: { tenantId: TENANT } });
    await prisma.workflowRun.deleteMany({ where: { tenantId: TENANT } });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "AgentProfileVersion" WHERE "tenantId" = $1`, TENANT);
        await tx.$executeRawUnsafe(`DELETE FROM "AgentProfile" WHERE "tenantId" = $1`, TENANT);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, TENANT);
    });
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: TENANT } });
    await prisma.registeredAgentTool.deleteMany({ where: { tenantId: TENANT } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: TENANT } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: TENANT } });
    await deleteAuditRowsForTenants(prisma, TENANT);
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS) } } });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
}

describeFn("a profile version's allowedTriggers decides every start path (real DB)", () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        await createTenantWithDek({ id: TENANT, name: TENANT, slug: TENANT });
        for (const [id, role] of [[USERS.author, 'OWNER'], [USERS.reviewer, 'ADMIN']] as const) {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId: TENANT, userId: id, role, status: 'ACTIVE' } });
        }
        await prisma.tenantSecuritySettings.create({ data: { tenantId: TENANT, agentDriver: 'TOOL_RUNNER' } });

        const triggers: Record<keyof typeof AGENTS, WritableProfileTrigger[]> = {
            testRunOnly: ['TEST_RUN'],
            automation: ['AUTOMATION'],
            ask: ['ASK'],
        };
        for (const [name, id] of Object.entries(AGENTS) as Array<[keyof typeof AGENTS, string]>) {
            const sys = await prisma.aiSystem.create({ data: { tenantId: TENANT, name: `sys-${id}` } });
            await prisma.registeredAgent.create({
                data: {
                    id,
                    tenantId: TENANT,
                    aiSystemId: sys.id,
                    name: `agent ${id}`,
                    autonomyLevel: 1,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: USERS.author,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            });
            await prisma.registeredAgentTool.create({
                data: { tenantId: TENANT, agentId: id, toolName: 'list_risks', grantedByUserId: USERS.author },
            });
            const created = await createAgentProfile(author(), id, version(triggers[name]));
            await submitAgentProfileVersion(author(), id, 1);
            await approveAgentProfileVersion(reviewer(), id, 1, { instructionsHash: created.instructionsHash });
            KEYS[name] = profileRunKey(created.profileId, 1);
            PROFILE_IDS[name] = created.profileId;
        }
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    describe('an automation rule (INVOKE_AGENT) is the AUTOMATION trigger', () => {
        it('a version that does not allow AUTOMATION is refused, before any run row', async () => {
            expect(await reasonOf(invoke(AGENTS.testRunOnly, KEYS.testRunOnly))).toBe('PROFILE_TRIGGER_NOT_ALLOWED');
            expect(await runsOf(KEYS.testRunOnly)).toBe(0);
        });

        it('a version that allows it starts a run', async () => {
            const out = await invoke(AGENTS.automation, KEYS.automation);
            expect(out.refusal).toBeNull();
            expect(out.runId).not.toBeNull();
            expect(await runsOf(KEYS.automation)).toBe(1);
        });
    });

    describe('the Ask path is the ASK trigger', () => {
        it('a version that does not allow ASK is refused, before any run row', async () => {
            await designateForAsk(AGENTS.testRunOnly);
            expect(await reasonOf(startInteractiveRun(reviewer(), KEYS.testRunOnly))).toBe('PROFILE_TRIGGER_NOT_ALLOWED');
            expect(await runsOf(KEYS.testRunOnly)).toBe(0);
        });

        it('a version that allows it starts a run', async () => {
            await designateForAsk(AGENTS.ask);
            const started = await startInteractiveRun(reviewer(), KEYS.ask);
            expect(await prisma.workflowRun.findUniqueOrThrow({ where: { id: started.runId }, select: { workflowKey: true } }))
                .toEqual({ workflowKey: KEYS.ask });
        });
    });

    describe('POST /agent-runs is no trigger, so it starts no profile', () => {
        it('a person is refused PROFILE_TRIGGER_REQUIRED, whatever the version allows', async () => {
            for (const name of Object.keys(AGENTS) as Array<keyof typeof AGENTS>) {
                const before = await runsOf(KEYS[name]);
                const res = await postStart(reviewer({ agentId: AGENTS[name] }), KEYS[name]);
                expect(res.status).toBe(400);
                expect(JSON.stringify(res.body)).toContain('PROFILE_TRIGGER_REQUIRED');
                expect(await runsOf(KEYS[name])).toBe(before);
            }
        });

        it('an API key with mcp:orchestrate, bound to the agent, is refused the same way', async () => {
            const key = reviewer({
                agentId: AGENTS.automation,
                apiKeyId: `key-${SUITE}`,
                apiKeyScopes: ['mcp:orchestrate', 'risks:read'],
            });
            const before = await runsOf(KEYS.automation);
            const res = await postStart(key, KEYS.automation);
            expect(res.status).toBe(400);
            expect(JSON.stringify(res.body)).toContain('PROFILE_TRIGGER_REQUIRED');
            expect(await runsOf(KEYS.automation)).toBe(before);
        });
    });

    describe('a question to an agent the person chose', () => {
        const reader = (over: Partial<RequestContext> = {}) => ctxFor('READER', USERS.reviewer, over);
        const names = async (ctx: RequestContext) => (await listAskableAgents(ctx)).agents.map((a) => a.id);

        it('offers the agents that take questions, by name only, and the Ask agent whatever its version allows', async () => {
            await designateForAsk(AGENTS.ask);
            expect(await listAskableAgents(reader())).toEqual({
                agents: [{ id: AGENTS.ask, name: `agent ${AGENTS.ask}` }],
                truncated: false,
            });
            await designateForAsk(AGENTS.testRunOnly);
            expect((await names(reader())).sort()).toEqual([AGENTS.ask, AGENTS.testRunOnly].sort());
        });

        it('starts a read-only run that carries the question, as the asker, whom alone it answers', async () => {
            const { runId } = await askChosenAgent(reader(), AGENTS.ask, '  Which controls cover backups?  ');
            const run = await prisma.workflowRun.findUniqueOrThrow({
                where: { id: runId },
                select: { id: true, workflowKey: true, profileVersionId: true, profileInstructionsHash: true, startedByUserId: true, agentId: true },
            });
            expect(run).toMatchObject({ workflowKey: `${KEYS.ask}:question`, startedByUserId: USERS.reviewer, agentId: AGENTS.ask });
            // What the worker executes: the question declared as the one input, and nothing it may propose.
            const def = await resolvePinnedRunDefinition(author(), run);
            expect(def).toMatchObject({ readOnly: true, requiredInput: ['question'], longTextInput: ['question'] });

            expect(await readAdHocQuestionResult(reader(), runId)).toMatchObject({ runId, status: 'RUNNING', answer: null });
            await expect(readAdHocQuestionResult(ctxFor('READER', USERS.author), runId)).rejects.toThrow('RUN_NOT_READABLE');
            // A run of the profile that was no question stays the register's.
            const plain = await startInteractiveRun(reviewer(), KEYS.ask).catch(() => null);
            if (plain) await expect(readAdHocQuestionResult(reader(), plain.runId)).rejects.toThrow('RUN_NOT_READABLE');
        });

        it('refuses an agent that takes none, one that is not active and one this workspace does not hold, before any run row', async () => {
            await designateForAsk(AGENTS.ask);
            const before = await prisma.workflowRun.count({ where: { tenantId: TENANT } });
            for (const id of [AGENTS.testRunOnly, AGENTS.automation, 'agent-of-another-workspace']) {
                await expect(askChosenAgent(reader(), id, 'Hello?')).rejects.toThrow('AGENT_NOT_ASKABLE');
            }
            await prisma.registeredAgent.update({ where: { id: AGENTS.ask }, data: { status: 'SUSPENDED' } });
            try {
                expect(await names(reader())).toEqual([]);
                await expect(askChosenAgent(reader(), AGENTS.ask, 'Hello?')).rejects.toThrow('AGENT_NOT_ASKABLE');
            } finally {
                await prisma.registeredAgent.update({ where: { id: AGENTS.ask }, data: { status: 'ACTIVE' } });
            }
            expect(await prisma.workflowRun.count({ where: { tenantId: TENANT } })).toBe(before);
        });

        it('asks the kill switch', async () => {
            const kill = await prisma.agentKillSwitch.create({
                data: { tenantId: TENANT, agentId: AGENTS.ask, reason: 'test', engagedByUserId: USERS.author },
            });
            try {
                await expect(askChosenAgent(reader(), AGENTS.ask, 'Hello?')).rejects.toThrow('AGENT_KILL_SWITCHED');
            } finally {
                await prisma.agentKillSwitch.delete({ where: { id: kill.id } });
            }
        });

        it('is for a person, on a deployment that takes questions', async () => {
            for (const over of [{ apiKeyId: `key-${SUITE}` }, { agentId: AGENTS.automation }, { actorType: 'JOB' as const }]) {
                expect(await names(reader(over))).toEqual([]);
                await expect(askChosenAgent(reader(over), AGENTS.ask, 'Hello?')).rejects.toThrow('NOT_A_PERSON');
            }
            envOverride.AGENT_INTERACTIVE_RUNS = undefined;
            try {
                expect(await names(reader())).toEqual([]);
                await expect(askChosenAgent(reader(), AGENTS.ask, 'Hello?')).rejects.toThrow('DEPLOYMENT_NOT_ENABLED');
            } finally {
                envOverride.AGENT_INTERACTIVE_RUNS = '1';
            }
        });

        it('no other start path uses its key', async () => {
            const res = await postStart(reviewer({ agentId: AGENTS.ask }), `${KEYS.ask}:question`);
            expect(res.status).toBe(400);
            expect(JSON.stringify(res.body)).toContain('PROFILE_QUESTION_KEY');
            expect(await reasonOf(invoke(AGENTS.automation, `${KEYS.automation}:question`))).toBe('PROFILE_QUESTION_KEY');
        });
    });

    // Phases 5.2 and 5.6 of docs/ai-architecture/langflow.md: the Tool Runner
    // performs a drawn flow's read, propose and synthesis steps, and a
    // `subagent` step names one of the version's own sub-agents. Each cell is admission through a real start path, and the
    // worker's own re-resolution of what admission pinned.
    describe('a drawn flow (Phase 5.2)', () => {
        const flowVersion = (nodes: unknown[], edges: unknown[], extra: Partial<AgentProfileVersionInput> = {}): AgentProfileVersionInput =>
            ({ ...version(['AUTOMATION']), toolNames: undefined, flow: { nodes, edges }, ...extra }) as unknown as AgentProfileVersionInput;
        const RATER = {
            name: 'rater',
            instructions: 'Rate each risk from one to five.',
            toolNames: ['list_risks'],
            skillRefs: [],
            maxTurns: 3,
        };
        const approveNext = async (input: AgentProfileVersionInput): Promise<string> => {
            const created = await createAgentProfileVersion(author(), AGENTS.automation, input);
            await submitAgentProfileVersion(author(), AGENTS.automation, created.version);
            await approveAgentProfileVersion(reviewer(), AGENTS.automation, created.version, {
                instructionsHash: created.instructionsHash,
            });
            return profileRunKey(PROFILE_IDS.automation, created.version);
        };

        it('a flow of read and synthesis steps starts a run on the Tool Runner, and the worker re-resolves it', async () => {
            const key = await approveNext(
                flowVersion(
                    [
                        { key: 'risks', kind: 'read', label: 'Gather the open risks', tool: 'list_risks' },
                        { key: 'answer', kind: 'synthesis', label: 'Summarise by owner' },
                    ],
                    [{ from: 'risks', to: 'answer' }],
                ),
            );
            const out = await invoke(AGENTS.automation, key);
            expect(out.refusal).toBeNull();
            expect(out.runId).not.toBeNull();
            const run = await prisma.workflowRun.findUniqueOrThrow({
                where: { id: out.runId! },
                select: { id: true, workflowKey: true, profileVersionId: true, profileInstructionsHash: true, driver: true },
            });
            expect(run.driver).toBe('TOOL_RUNNER');
            // What the worker executes: the pinned version, flow and all, not nothing.
            const def = await resolvePinnedRunDefinition(author(), run);
            expect(def?.profile?.flow?.stepsSpec.map((st) => st.kind)).toEqual(['READ', 'SYNTHESIS']);
            expect(def?.readOnly).toBe(true);
        });

        it("a flow with a step naming the version's own sub-agent starts a run, and the worker re-resolves both (5.6)", async () => {
            const key = await approveNext(
                flowVersion(
                    [
                        { key: 'risks', kind: 'read', label: 'Gather the open risks', tool: 'list_risks' },
                        { key: 'rate', kind: 'subagent', label: 'Ask the rater to rate them', subagent: 'rater' },
                    ],
                    [{ from: 'risks', to: 'rate' }],
                    { subagents: [RATER] },
                ),
            );
            const out = await invoke(AGENTS.automation, key);
            expect(out.refusal).toBeNull();
            expect(out.runId).not.toBeNull();
            const run = await prisma.workflowRun.findUniqueOrThrow({
                where: { id: out.runId! },
                select: { id: true, workflowKey: true, profileVersionId: true, profileInstructionsHash: true, driver: true },
            });
            expect(run.driver).toBe('TOOL_RUNNER');
            const def = await resolvePinnedRunDefinition(author(), run);
            expect(def?.profile?.flow?.stepsSpec.map((st) => [st.kind, st.subagent ?? null])).toEqual([
                ['READ', null],
                ['SUBAGENT', 'rater'],
            ]);
            expect(def?.profile?.subagents?.map((s) => s.name)).toEqual(['rater']);
        });
    });

    // Phase 5.3 (owner decision 2026-12-11): a rule FOLLOWS its profile's
    // version in force. It names the profile; the run records the version.
    describe('an automation rule follows the version in force (Phase 5.3)', () => {
        const approveNextPlain = async (): Promise<number> => {
            const created = await createAgentProfileVersion(author(), AGENTS.automation, version(['AUTOMATION']));
            await submitAgentProfileVersion(author(), AGENTS.automation, created.version);
            await approveAgentProfileVersion(reviewer(), AGENTS.automation, created.version, {
                instructionsHash: created.instructionsHash,
            });
            return created.version;
        };
        const runKeyOf = async (runId: string) =>
            (await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId }, select: { workflowKey: true } })).workflowKey;

        it('the version-free key starts the version in force, and the run records that version', async () => {
            const inForce = await approveNextPlain();
            const out = await invoke(AGENTS.automation, profileFollowKey(PROFILE_IDS.automation));
            expect(out.refusal).toBeNull();
            expect(await runKeyOf(out.runId!)).toBe(profileRunKey(PROFILE_IDS.automation, inForce));
        });

        it('a rule saved with a superseded version follows too, instead of being refused', async () => {
            const inForce = await approveNextPlain();
            expect(inForce).toBeGreaterThan(1);
            const out = await invoke(AGENTS.automation, profileRunKey(PROFILE_IDS.automation, 1));
            expect(out.refusal).toBeNull();
            expect(await runKeyOf(out.runId!)).toBe(profileRunKey(PROFILE_IDS.automation, inForce));
        });

        it('following does not widen the trigger: a version in force that does not allow AUTOMATION is refused', async () => {
            const follow = profileFollowKey(PROFILE_IDS.testRunOnly);
            expect(await reasonOf(invoke(AGENTS.testRunOnly, follow))).toBe('PROFILE_TRIGGER_NOT_ALLOWED');
            expect(await runsOf(KEYS.testRunOnly)).toBe(0);
        });

        it('a profile this workspace does not hold is refused by name, before any run row', async () => {
            expect(await reasonOf(invoke(AGENTS.automation, profileFollowKey('nosuchprofile')))).toBe('PROFILE_NOT_FOUND');
        });

        it('another agent\'s profile is refused: a profile runs as its own agent', async () => {
            expect(await reasonOf(invoke(AGENTS.ask, profileFollowKey(PROFILE_IDS.automation)))).toBe('PROFILE_AGENT_MISMATCH');
        });
    });

    describe('a stored MESSAGE trigger is read (Agent 365 Step 6a)', () => {
        // No request can store MESSAGE yet (the writable list leaves it out
        // until the messaging endpoint ships), so the row is changed directly,
        // past the version-freeze trigger. The CHECK is not a trigger, so it
        // still applies: it is what admits MESSAGE and refuses anything else.
        const setTriggers = (agentId: string, triggers: string[]) =>
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(
                    `UPDATE "AgentProfileVersion" SET "allowedTriggers" = $1::text[]
                       WHERE "tenantId" = $2 AND "profileId" = (SELECT "id" FROM "AgentProfile" WHERE "tenantId" = $2 AND "agentId" = $3)`,
                    triggers,
                    TENANT,
                    agentId,
                );
            });

        afterAll(async () => {
            await setTriggers(AGENTS.ask, ['ASK']);
        });

        it('the database admits MESSAGE and refuses a value no build knows', async () => {
            await expect(setTriggers(AGENTS.ask, ['ASK', 'MESSAGE'])).resolves.toBeUndefined();
            await expect(setTriggers(AGENTS.ask, ['ASK', 'NOT_A_TRIGGER'])).rejects.toThrow(/AgentProfileVersion_triggers_allowed/);
        });

        it('a version allowing ASK and MESSAGE still compiles, so the Ask path starts it', async () => {
            await setTriggers(AGENTS.ask, ['ASK', 'MESSAGE']);
            await designateForAsk(AGENTS.ask);
            const started = await startInteractiveRun(reviewer(), KEYS.ask);
            expect(await prisma.workflowRun.findUniqueOrThrow({ where: { id: started.runId }, select: { workflowKey: true } }))
                .toEqual({ workflowKey: KEYS.ask });
        });
    });
});
