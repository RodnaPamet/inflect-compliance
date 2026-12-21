/**
 * AGENT CODE EXECUTION, TURNED ON (Step 6, `docs/agent-code-execution-design.md`):
 * the step's "done when", over a real database, the real Tool Runner (the
 * worker's own body, admission, funnel, ledger), the real kill switch and the
 * real capacity claim. The model is a fake `fetch` answering Anthropic's
 * Messages API; the gateway is the stateful fake the real gRPC transport talks
 * to over the wire.
 *
 *   • a kill during a code call deletes the sandbox and the run settles
 *     ABORTED, with no model call after it: an AGENT kill (which reaches that
 *     agent's code sandboxes through the lease's run) and a TENANT kill;
 *   • the kill commits even when the deletion is slower than the kill's own
 *     transaction could have waited (the sweep runs after the commit);
 *   • a call is refused at capacity: another workspace's when the deployment's
 *     sandboxes are taken, and a second one in the same workspace.
 *
 * The brake is mocked ON so this proof does not depend on the commit that
 * flips it, and the operator's override is ON so the plan and the owner's
 * toggle are not what is tested here (`code-execution-keys.test.ts` is).
 */
const envOverride: Record<string, string | undefined> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    AGENT_CODE_EXECUTION: '1',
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
jest.mock('@/lib/agentic/code-execution/brake', () => ({ CODE_EXECUTION_ACTIVE: true }));
// The run's gateway is the fake; a stopped VM is never started here.
let mockTransport: unknown = null;
jest.mock('@/lib/agentic/code-execution/from-env', () => ({
    codeSandboxTransportFromEnv: async () => mockTransport,
    startCodeGatewayFromEnv: async () => null,
}));

import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { FakeOpenShellGateway } from '../helpers/fake-openshell-gateway';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { executeQueuedWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { createAgentProfile, startAgentProfileTestRun, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { engageKillSwitch } from '@/app-layer/usecases/agent-kill-switch';
import { grpcSandboxTransport } from '@/lib/agentic/openshell/grpc-transport';
import type { SandboxTransport } from '@/lib/agentic/openshell/transport';
import { codeSandboxTransportSpec } from '@/lib/agentic/code-execution/session';
import { CODE_SANDBOX_OWNER_JOB } from '@/lib/agentic/code-execution/sandbox-ledger';
import { CODE_SANDBOX_MAX_DEPLOYMENT, CODE_SANDBOX_MAX_PER_WORKSPACE } from '@/lib/agentic/code-execution/capacity';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `cxs6-${randomUUID().slice(0, 8)}`;
const TENANTS = { A: `ta-${SUITE}`, B: `tb-${SUITE}`, C: `tc-${SUITE}` } as const;
type Tenant = keyof typeof TENANTS;
const USERS = {
    A: { author: `ua-author-${SUITE}`, reviewer: `ua-reviewer-${SUITE}` },
    B: { author: `ub-author-${SUITE}`, reviewer: `ub-reviewer-${SUITE}` },
    C: { author: `uc-author-${SUITE}`, reviewer: `uc-reviewer-${SUITE}` },
} as const;
const AGENTS = { A: `ag-a-${SUITE}`, B: `ag-b-${SUITE}`, C: `ag-c-${SUITE}` } as const;

const ctx = (t: Tenant, who: 'author' | 'reviewer'): RequestContext =>
    makeRequestContext(who === 'author' ? 'OWNER' : 'ADMIN', { tenantId: TENANTS[t], tenantSlug: TENANTS[t], userId: USERS[t][who] });

const version = (): AgentProfileVersionInput => ({
    instructions: 'Answer questions about the open risks.',
    toolNames: ['list_risks', 'run_code'],
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    outputKind: 'ANSWER_ONLY',
    allowedTriggers: ['TEST_RUN'],
});

let gateway: FakeOpenShellGateway;
let transport: SandboxTransport;

// ─── The fake model ─────────────────────────────────────────────────

const wire = { bodies: [] as Array<Record<string, unknown>> };
const originalFetch = global.fetch;

/** One `run_code` call with `program`, then an answer for every request after it. */
function installFakeModel(program: string): void {
    wire.bodies = [];
    global.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const n = wire.bodies.length;
        wire.bodies.push(body);
        const answer =
            n === 0
                ? {
                      content: [{ type: 'tool_use', id: 'toolu_code_0', name: 'run_code', input: { language: 'python', code: program } }],
                      stop_reason: 'tool_use',
                      usage: { input_tokens: 500, output_tokens: 5 },
                  }
                : { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: { input_tokens: 500, output_tokens: 5 } };
        return new Response(
            JSON.stringify({ id: `msg_${n}`, type: 'message', role: 'assistant', model: String(body.model), stop_sequence: null, ...answer }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }) as typeof fetch;
}

/** The kill's deleter: the real transport, by NAME, as production's does. */
const deleteByName = (delayMs = 0) => async (sandboxName: string): Promise<void> => {
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    await transport.deleteSandbox({ sandboxName });
};

const codeLeases = (tenantId: string) =>
    prisma.openShellSandboxLease.findMany({ where: { tenantId, ownerJob: CODE_SANDBOX_OWNER_JOB }, select: { runId: true } });

async function waitFor(what: string, test: () => boolean | Promise<boolean>, timeoutMs = 30_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (!(await test())) {
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 50));
    }
}

async function startRun(t: Tenant, program: string): Promise<string> {
    installFakeModel(program);
    const started = await startAgentProfileTestRun(ctx(t, 'reviewer'), AGENTS[t], 1);
    return started.runId;
}

/** A RUNNING run in `t` holding a live code lease: a sandbox somebody else's call already occupies. */
async function occupySlot(t: Tenant): Promise<string> {
    const run = await prisma.workflowRun.create({
        data: { tenantId: TENANTS[t], workflowKey: 'agent-profile:p@v1', status: 'RUNNING', driver: 'TOOL_RUNNER' },
        select: { id: true },
    });
    const id = randomUUID();
    await prisma.openShellSandboxLease.create({
        data: {
            tenantId: TENANTS[t],
            runId: run.id,
            sandboxId: id,
            sandboxName: `occupied-${id}`,
            providerName: null,
            ownerJob: CODE_SANDBOX_OWNER_JOB,
        },
    });
    return run.id;
}

async function cleanup(): Promise<void> {
    const tenants = Object.values(TENANTS);
    await prisma.openShellSandboxLease.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.agentRunCodeArtefact.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.workflowStep.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.aiDecisionLog.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.workflowRun.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of ['AgentKillSwitch', 'Notification', 'AgentProfileVersion', 'AgentProfile', 'TenantMembership']) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, tenants);
        }
    });
    await prisma.registeredAgentTool.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } });
    await deleteAuditRowsForTenants(prisma, tenants);
    const users = Object.values(USERS).flatMap((u) => [u.author, u.reviewer]);
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
}

describeFn('agent code execution, turned on (Step 6: real DB, real Tool Runner, fake gateway and model)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        gateway = new FakeOpenShellGateway();
        const client = await gateway.start();
        transport = grpcSandboxTransport({
            endpoint: 'fake',
            caCertPath: 'fake',
            clientCertPath: 'fake',
            clientKeyPath: 'fake',
            workspace: 'default',
            ...codeSandboxTransportSpec(),
            clientForTests: client,
        });
        mockTransport = transport;
        for (const t of ['A', 'B', 'C'] as const) {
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
            const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${AGENTS[t]}` } });
            await prisma.registeredAgent.create({
                data: {
                    id: AGENTS[t],
                    tenantId,
                    aiSystemId: sys.id,
                    name: `agent ${AGENTS[t]}`,
                    autonomyLevel: 1,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: USERS[t].author,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            });
            for (const toolName of ['list_risks', 'run_code']) {
                await prisma.registeredAgentTool.create({ data: { tenantId, agentId: AGENTS[t], toolName, grantedByUserId: USERS[t].author } });
            }
            await prisma.tenantSecuritySettings.create({ data: { tenantId, agentDriver: 'TOOL_RUNNER' } });
            await createAgentProfile(ctx(t, 'author'), AGENTS[t], version());
            await submitAgentProfileVersion(ctx(t, 'author'), AGENTS[t], 1);
        }
    });

    afterAll(async () => {
        global.fetch = originalFetch;
        await gateway.stop();
        await cleanup();
        await prisma.$disconnect();
    });

    it.each([
        ['AGENT', 'A', 0],
        // A deletion slower than the kill's own transaction could wait (5 s):
        // the kill must still commit, because the sweep runs after it.
        ['TENANT', 'B', 6_000],
    ] as const)('a %s kill during a code call deletes the sandbox, and the run settles ABORTED', async (scope, t, delayMs) => {
        const runId = await startRun(t, 'hang');
        const running = executeQueuedWorkflowRun(TENANTS[t], runId);

        // The program is running in its sandbox: the exec is held open.
        await waitFor('the code call to reach the sandbox', () =>
            gateway.created.some((c) => c.labels['inflect.dev/run'] === runId && gateway.hanging.has(c.name)),
        );
        const sandbox = gateway.created.find((c) => c.labels['inflect.dev/run'] === runId)!;
        expect(await codeLeases(TENANTS[t])).toEqual([{ runId }]);

        const kill = await engageKillSwitch(
            ctx(t, 'author'),
            { agentId: scope === 'AGENT' ? AGENTS[t] : null, reason: 'Step 6 proof: stop the code run' },
            { deleteSandbox: deleteByName(delayMs) },
        );
        expect(await prisma.agentKillSwitch.count({ where: { id: kill.id, liftedAt: null } })).toBe(1);

        expect(await running).toMatchObject({ status: 'ABORTED' });
        // The sandbox is gone, asked for by NAME, and its lease is closed.
        expect(gateway.sandboxes.has(sandbox.name)).toBe(false);
        expect(gateway.deleteCalls).toContain(sandbox.name);
        expect(await codeLeases(TENANTS[t])).toEqual([]);
        // Nothing went to the model after the kill: the one request is the call.
        expect(wire.bodies).toHaveLength(1);
        const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });
        expect(run.status).toBe('ABORTED');

        // What the kill reached, written after the commit, verbatim.
        const swept = await prisma.auditLog.findMany({
            where: { tenantId: TENANTS[t], action: 'AGENT_KILL_SANDBOX_SWEEP', entityId: kill.id },
            select: { detailsJson: true },
        });
        expect(swept).toHaveLength(1);
        expect(swept[0].detailsJson).toMatchObject({
            after: {
                killScope: scope,
                sandboxesAttempted: 1,
                sandboxesDeleted: 1,
                sandboxesFailed: 0,
                sandboxCoverage: scope === 'AGENT' ? 'agent-code-sandboxes-only' : 'running-work-only',
            },
        });
    });

    it('the capacity constants are Step 6\'s: two sandboxes across the deployment, one per workspace', () => {
        expect(CODE_SANDBOX_MAX_DEPLOYMENT).toBe(2);
        expect(CODE_SANDBOX_MAX_PER_WORKSPACE).toBe(1);
    });

    async function refusedRun(t: Tenant): Promise<string> {
        const runId = await startRun(t, 'print hello');
        const created = gateway.created.length;
        // The call is refused; the model reads the refusal and answers.
        expect(await executeQueuedWorkflowRun(TENANTS[t], runId)).toMatchObject({ status: 'COMPLETED' });
        expect(gateway.created.length).toBe(created);
        // What the model read back for its call: the refusal, by name.
        expect(wire.bodies).toHaveLength(2);
        return JSON.stringify(wire.bodies[1].messages);
    }

    it("another workspace's call is refused while the deployment's sandboxes are taken", async () => {
        const occupied = [await occupySlot('A'), await occupySlot('B')];
        try {
            expect(await refusedRun('C')).toMatch(/CODE_SANDBOX_CAPACITY.*deployment/);
        } finally {
            await prisma.openShellSandboxLease.deleteMany({ where: { runId: { in: occupied } } });
            await prisma.workflowRun.updateMany({ where: { id: { in: occupied } }, data: { status: 'COMPLETED' } });
        }
    });

    it('a second sandbox in one workspace is refused, and the deployment has room for it elsewhere', async () => {
        const occupied = await occupySlot('C');
        try {
            expect(await refusedRun('C')).toMatch(/CODE_SANDBOX_CAPACITY.*workspace/);
        } finally {
            await prisma.openShellSandboxLease.deleteMany({ where: { runId: occupied } });
            await prisma.workflowRun.update({ where: { id: occupied }, data: { status: 'COMPLETED' } });
        }
    });
});
