/**
 * A DRAWN FLOW'S CHECKPOINT PARKS THE TOOL RUNNER RUN (canvas Phase 5.1 of
 * `docs/ai-architecture/langflow.md`, owner decisions 2026-12-10).
 *
 * Real database, the real admission, worker body, engine, resume, abort and
 * nightly sweep; the model is a fake `fetch` answering Anthropic's Messages API.
 * The flow is `risks (list_risks) → gate (checkpoint) → controls (list_controls)
 * → answer`, so `list_controls` is in the segment after the checkpoint.
 *
 *   • A: the run is offered `list_risks` and `checkpoint` and NOT
 *     `list_controls`; calling `checkpoint` parks it AWAITING_APPROVAL on a
 *     CHECKPOINT deferral with a seven-day window and nothing sent after it. A
 *     person's Resume approves it: the resumed request continues the same
 *     conversation, answers the call with the approval and offers
 *     `list_controls`. A second `checkpoint` call, past the last, is refused by
 *     name.
 *   • B: Abort rejects a parked checkpoint and ends the run; a checkpoint left
 *     past its window is failed by the nightly sweep, and cannot be resumed.
 *   • Neither tenant's instructions reach the other's model.
 *
 * `RUNS_FLOW_STEPS` performs CHECKPOINT on no engine until deploy 2 flips the
 * Tool Runner's entry, so this suite runs the engine with that one entry on
 * (the mock below); everything else is the build's own.
 */
const envOverride: Record<string, string | undefined> = {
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
const enqueued: Array<{ name: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (name: string, payload: Record<string, unknown>) => {
        enqueued.push({ name, payload });
        return undefined;
    }),
}));
// Deploy 2's flip, for this suite only: the Tool Runner performs CHECKPOINT.
jest.mock('@/lib/agentic/agent-profile', () => {
    const actual = jest.requireActual('@/lib/agentic/agent-profile') as typeof import('@/lib/agentic/agent-profile');
    return {
        ...actual,
        flowStepKindsNotRun: (driver: Parameters<typeof actual.flowStepKindsNotRun>[0], flow: Parameters<typeof actual.flowStepKindsNotRun>[1]) =>
            actual.flowStepKindsNotRun(
                driver,
                driver === 'tool-runner' ? { stepsSpec: flow.stepsSpec.filter((s) => s.kind !== 'CHECKPOINT') } : flow,
            ),
    };
});

import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import {
    abortWorkflowRun,
    executeQueuedWorkflowRun,
    resumeWorkflowRun,
    startWorkflowRun,
} from '@/app-layer/usecases/workflow-runs';
import { approveAgentProfileVersion, createAgentProfile, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { CHECKPOINT_EXPIRED_MESSAGE } from '@/app-layer/usecases/workflow-run-deferrals';
import { runAgentProposalExpiry } from '@/app-layer/jobs/agent-proposal-expiry';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import type { RequestContext } from '@/app-layer/types';
import { profileRunKey } from '@/lib/agentic/agent-profile';
import { FLOW_CHECKPOINT_WINDOW_MS } from '@/lib/agentic/drivers/deferral-store';
import { checkpointApprovedResult, NO_CHECKPOINT_REMAINS } from '@/lib/agentic/tool-runner/checkpoint';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `trck-${randomUUID().slice(0, 8)}`;
const TENANTS = { A: `ta-${SUITE}`, B: `tb-${SUITE}` } as const;
const USERS = {
    A: { author: `ua-author-${SUITE}`, reviewer: `ua-reviewer-${SUITE}` },
    B: { author: `ub-author-${SUITE}`, reviewer: `ub-reviewer-${SUITE}` },
} as const;
const AGENTS = { A: `ag-a-${SUITE}`, B: `ag-b-${SUITE}` } as const;
const MARK = { A: 'aquamarine-gatehouse', B: 'vermilion-gatehouse' } as const;

type Tenant = 'A' | 'B';
const ctx = (t: Tenant, who: 'author' | 'reviewer', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(who === 'author' ? 'OWNER' : 'ADMIN', {
        tenantId: TENANTS[t],
        tenantSlug: TENANTS[t],
        userId: USERS[t][who],
        ...over,
    });

const version = (t: Tenant): AgentProfileVersionInput =>
    ({
        instructions: `Review the open risks, then the controls, for the ${MARK[t]} programme.`,
        flow: {
            nodes: [
                { key: 'risks', kind: 'read', label: 'Gather the open risks', tool: 'list_risks' },
                { key: 'gate', kind: 'checkpoint', label: 'A person confirms the risks are the right ones' },
                { key: 'controls', kind: 'read', label: 'Read the controls', tool: 'list_controls' },
                { key: 'answer', kind: 'synthesis', label: 'Summarise' },
            ],
            edges: [
                { from: 'risks', to: 'gate' },
                { from: 'gate', to: 'controls' },
                { from: 'controls', to: 'answer' },
            ],
        },
        skillRefs: [],
        modelTier: 'balanced',
        effort: 'medium',
        maxTurns: 10,
        outputKind: 'ANSWER_ONLY',
        allowedTriggers: ['ASK'],
    }) as AgentProfileVersionInput;

// ─── The fake model ─────────────────────────────────────────────────

type Answer = Record<string, unknown>;
const wire = { bodies: [] as Array<Record<string, unknown>>, script: [] as Answer[] };
const originalFetch = global.fetch;

const call = (id: string, name: string): Answer => ({
    content: [{ type: 'tool_use', id, name, input: {} }],
    stop_reason: 'tool_use',
    usage: { input_tokens: 300, output_tokens: 10 },
});
const done: Answer = { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: { input_tokens: 400, output_tokens: 5 } };

function script(answers: Answer[]): void {
    wire.bodies = [];
    wire.script = [...answers];
    global.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const n = wire.bodies.length;
        wire.bodies.push(body);
        const answer = wire.script.shift() ?? done;
        return new Response(
            JSON.stringify({ id: `msg_${n}`, type: 'message', role: 'assistant', model: String(body.model), stop_sequence: null, ...answer }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }) as typeof fetch;
}

const toolNamesOf = (body: Record<string, unknown>): string[] => (body.tools as Array<{ name: string }>).map((t) => t.name);

async function cleanup(): Promise<void> {
    const tenants = Object.values(TENANTS);
    await prisma.workflowRunDeferral.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.workflowRunCheckpoint.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of ['AgentProfileVersion', 'AgentProfile', 'TenantMembership']) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, tenants);
        }
    });
    await prisma.workflowStep.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.aiDecisionLog.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.workflowRun.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.registeredAgentTool.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } });
    await deleteAuditRowsForTenants(prisma, tenants);
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS).flatMap((u) => Object.values(u)) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
}

const profileIds: Record<Tenant, string> = { A: '', B: '' };

async function startAsk(t: Tenant): Promise<string> {
    const started = await startWorkflowRun(ctx(t, 'reviewer', { agentId: AGENTS[t] }), profileRunKey(profileIds[t], 1), {}, { profileTrigger: 'ASK' });
    return started.runId;
}

/** Start a run and drive it to its checkpoint: `list_risks`, then `checkpoint`. */
async function parkAtCheckpoint(t: Tenant): Promise<{ runId: string; bodies: Array<Record<string, unknown>> }> {
    script([call(`toolu_${t}_risks`, 'list_risks'), call(`toolu_${t}_gate`, 'checkpoint')]);
    const runId = await startAsk(t);
    const outcome = await executeQueuedWorkflowRun(TENANTS[t], runId);
    expect(outcome).toMatchObject({ status: 'AWAITING_APPROVAL' });
    // The start's own enqueue is the first segment, already executed above.
    enqueued.length = 0;
    return { runId, bodies: [...wire.bodies] };
}

const deferralOf = (runId: string) => prisma.workflowRunDeferral.findFirstOrThrow({ where: { runId }, orderBy: { stepSeq: 'desc' } });
const stepsOf = (runId: string) =>
    prisma.workflowStep.findMany({ where: { runId }, orderBy: { seq: 'asc' }, select: { seq: true, kind: true, toolCalled: true, status: true } });

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        return (err as Error).message;
    }
    return 'NO_REFUSAL';
}

describeFn('a drawn checkpoint parks the Tool Runner run until a person decides (real DB, fake model)', () => {
    const allBodies: Record<Tenant, Array<Record<string, unknown>>> = { A: [], B: [] };

    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of ['A', 'B'] as const) {
            const tenantId = TENANTS[t];
            await createTenantWithDek({ id: tenantId, name: tenantId, slug: tenantId });
            for (const [id, role] of [
                [USERS[t].author, 'OWNER'],
                [USERS[t].reviewer, 'ADMIN'],
            ] as const) {
                const email = `${id}@example.test`;
                await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
                await prisma.tenantMembership.create({ data: { tenantId, userId: id, role: role as Role, status: 'ACTIVE' } });
            }
            await prisma.tenantSecuritySettings.create({ data: { tenantId, agentDriver: 'TOOL_RUNNER', aiGuardMode: 'BALANCED' } });
            const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${AGENTS[t]}` } });
            await prisma.registeredAgent.create({
                data: {
                    id: AGENTS[t],
                    tenantId,
                    aiSystemId: sys.id,
                    name: `agent ${AGENTS[t]}`,
                    autonomyLevel: 2,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: USERS[t].author,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            });
            for (const toolName of ['list_risks', 'list_controls']) {
                await prisma.registeredAgentTool.create({ data: { tenantId, agentId: AGENTS[t], toolName, grantedByUserId: USERS[t].author } });
            }
            const created = await createAgentProfile(ctx(t, 'author'), AGENTS[t], version(t));
            await submitAgentProfileVersion(ctx(t, 'author'), AGENTS[t], 1);
            await approveAgentProfileVersion(ctx(t, 'reviewer'), AGENTS[t], 1, { instructionsHash: created.instructionsHash });
            profileIds[t] = created.profileId;
        }
    });

    beforeEach(() => {
        enqueued.length = 0;
    });

    afterAll(async () => {
        global.fetch = originalFetch;
        await cleanup();
        await prisma.$disconnect();
    });

    it('A: the later tool is held back, the checkpoint parks the run, and a Resume continues the same conversation with it offered', async () => {
        const parkedAt = Date.now();
        const { runId, bodies } = await parkAtCheckpoint('A');
        allBodies.A.push(...bodies);

        // Two requests, none after the checkpoint call; neither offers list_controls.
        expect(bodies).toHaveLength(2);
        for (const body of bodies) {
            expect(toolNamesOf(body)).toEqual(expect.arrayContaining(['list_risks', 'checkpoint']));
            expect(toolNamesOf(body)).not.toContain('list_controls');
        }
        // The drawn steps reach the model in the operator's block, the checkpoint naming its tool.
        expect(JSON.stringify(bodies[0].system)).toContain('[CHECKPOINT] A person confirms the risks are the right ones (call checkpoint');

        const deferral = await deferralOf(runId);
        expect(deferral).toMatchObject({
            kind: 'CHECKPOINT',
            checkpointKey: 'gate',
            proposalId: null,
            status: 'WAITING',
            toolCalled: 'checkpoint',
            toolUseId: 'toolu_A_gate',
        });
        const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true, approvalExpiresAt: true } });
        expect(run.status).toBe('AWAITING_APPROVAL');
        const window = run.approvalExpiresAt!.getTime() - parkedAt;
        expect(window).toBeGreaterThan(FLOW_CHECKPOINT_WINDOW_MS - 60_000);
        expect(window).toBeLessThan(FLOW_CHECKPOINT_WINDOW_MS + 60_000);
        expect((await stepsOf(runId)).map((s) => [s.kind, s.toolCalled, s.status])).toEqual([
            ['MODEL_CALL', null, 'DONE'],
            ['TOOL_CALL', 'list_risks', 'DONE'],
            ['MODEL_CALL', null, 'DONE'],
            ['TOOL_CALL', 'checkpoint', 'DONE'],
            ['HUMAN_CHECKPOINT', null, 'PENDING'],
        ]);

        // THE APPROVAL: the run page's Resume, by a person.
        expect(await resumeWorkflowRun(ctx('A', 'reviewer'), runId)).toEqual({ status: 'RUNNING', stepFailures: 0 });
        expect(enqueued.map((e) => e.name)).toEqual(['agent-run-execute']);
        expect(await deferralOf(runId)).toMatchObject({ status: 'DECIDED', decision: 'ACCEPTED', decidedByUserId: USERS.A.reviewer });

        // The resumed segment: list_controls, then `checkpoint` again (none left), then the answer.
        script([call('toolu_A_controls', 'list_controls'), call('toolu_A_again', 'checkpoint')]);
        expect(await executeQueuedWorkflowRun(TENANTS.A, runId)).toMatchObject({ status: 'COMPLETED' });
        const resumed = [...wire.bodies];
        allBodies.A.push(...resumed);

        // The same conversation: the stored tools in their order, the opened one appended.
        expect(toolNamesOf(resumed[0])).toEqual([...toolNamesOf(bodies[1]), 'list_controls']);
        const messages = resumed[0].messages as Array<{ role: string; content: unknown }>;
        expect(messages[messages.length - 1]).toEqual({
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu_A_gate', content: checkpointApprovedResult(['list_controls']).content }],
        });

        const steps = await stepsOf(runId);
        expect(steps.find((s) => s.kind === 'HUMAN_CHECKPOINT')?.status).toBe('DONE');
        expect(steps.filter((s) => s.kind === 'TOOL_CALL').map((s) => [s.toolCalled, s.status])).toEqual([
            ['list_risks', 'DONE'],
            ['checkpoint', 'DONE'],
            ['list_controls', 'DONE'],
            ['checkpoint', 'FAILED'],
        ]);
        const refused = await prisma.workflowStep.findFirstOrThrow({
            where: { runId, kind: 'TOOL_CALL', toolCalled: 'checkpoint', status: 'FAILED' },
            select: { seq: true },
        });
        expect(refused.seq).toBeGreaterThan(0);
        expect(await deferralOf(runId)).toMatchObject({ status: 'RESUMED', transcriptJson: null });
        expect(NO_CHECKPOINT_REMAINS).toBe('NO_CHECKPOINT_REMAINS');
    });

    it('B: Abort rejects a parked checkpoint and ends the run', async () => {
        const { runId, bodies } = await parkAtCheckpoint('B');
        allBodies.B.push(...bodies);
        await abortWorkflowRun(ctx('B', 'reviewer'), runId);
        expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe('ABORTED');
        expect(await deferralOf(runId)).toMatchObject({ status: 'SETTLED', decision: 'NOT_RESUMED', transcriptJson: null });
        expect(enqueued).toEqual([]);
    });

    it('B: a checkpoint nobody approves within its window fails the run at the nightly sweep, and is never resumed', async () => {
        const { runId, bodies } = await parkAtCheckpoint('B');
        allBodies.B.push(...bodies);
        // Before the window closes the sweep leaves it alone.
        await runAgentProposalExpiry(prisma, { tenantId: TENANTS.B });
        expect(await deferralOf(runId)).toMatchObject({ status: 'WAITING' });

        await prisma.workflowRun.update({ where: { id: runId }, data: { approvalExpiresAt: new Date(Date.now() - 1_000) } });
        // Past the window, a late Resume is refused by the run's own clock.
        expect(await reasonOf(resumeWorkflowRun(ctx('B', 'reviewer'), runId))).toContain('approval_window_closed');
        const swept = await runAgentProposalExpiry(prisma, { tenantId: TENANTS.B });
        expect(swept.deferralsSettled).toBe(1);
        const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
        expect(run.status).toBe('FAILED');
        expect(run.errorMessage).toBe(CHECKPOINT_EXPIRED_MESSAGE);
        expect(await deferralOf(runId)).toMatchObject({ status: 'SETTLED', decision: 'EXPIRED', transcriptJson: null });
        expect((await stepsOf(runId)).find((s) => s.kind === 'HUMAN_CHECKPOINT')?.status).toBe('SKIPPED');
        expect(enqueued).toEqual([]);
    });

    it("two tenants: neither tenant's instructions reach the other's model", () => {
        expect(JSON.stringify(allBodies.A)).toContain(MARK.A);
        expect(JSON.stringify(allBodies.A)).not.toContain(MARK.B);
        expect(JSON.stringify(allBodies.B)).toContain(MARK.B);
        expect(JSON.stringify(allBodies.B)).not.toContain(MARK.A);
    });
});
