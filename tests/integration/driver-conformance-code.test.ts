/**
 * THE CODE HALF OF THE DRIVER CONFORMANCE SUITE, FOR EVERY ENGINE THAT RUNS
 * CODE (agent code execution, Step 7: "the driver conformance suite's code
 * scenarios pass for every engine whose `RUNS_CODE` entry is true").
 *
 * Each engine runs the scenarios of `tests/helpers/driver-conformance-code.ts`
 * over a real database, its real driver (the worker's own body, admission,
 * the funnel and the ledger), the real kill switch and the fake OpenShell
 * gateway that the real gRPC transport talks to over the wire. Only the model
 * is faked: a fake Messages API for the Tool Runner, the faux Anthropic
 * workspace for Managed Agents (`tests/helpers/managed-agents-faux.ts`), whose
 * agent the real approval provisioned with `run_code` declared.
 *
 * An engine whose `RUNS_CODE` entry is true and that has no adapter here fails
 * the first test, so turning code on for an engine brings its scenarios with it.
 */
const envOverride: Record<string, string | undefined> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    AGENT_MANAGED_AGENTS: '1',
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
import { ManagedAgentsFaux } from '../helpers/managed-agents-faux';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import {
    describeCodeConformance,
    type CodeConformanceAdapter,
    type CodeConformanceObservation,
    type CodeConformanceRun,
    type CodeScriptedTurn,
} from '../helpers/driver-conformance-code';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { executeQueuedWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import {
    approveAgentProfileVersion,
    createAgentProfile,
    startAgentProfileTestRun,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { engageKillSwitch, liftKillSwitch } from '@/app-layer/usecases/agent-kill-switch';
import { AGENT_DRIVERS, type AgentDriver } from '@/lib/agentic/agent-driver';
import { runsCode } from '@/lib/agentic/agent-profile';
import { grpcSandboxTransport } from '@/lib/agentic/openshell/grpc-transport';
import { CODE_RUNNER_ENTRYPOINT } from '@/lib/agentic/openshell/code-staging';
import type { SandboxTransport } from '@/lib/agentic/openshell/transport';
import { CODE_SANDBOX_RUN_LABEL, codeSandboxTransportSpec } from '@/lib/agentic/code-execution/session';
import { CODE_SANDBOX_OWNER_JOB } from '@/lib/agentic/code-execution/sandbox-ledger';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import type { RequestContext } from '@/app-layer/types';
import { prisma as appPrisma } from '@/lib/prisma';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `cxc7-${randomUUID().slice(0, 8)}`;
type Engine = Extract<AgentDriver, 'tool-runner' | 'managed-agents'>;
const SETUP: Record<Engine, { tenant: string; author: string; reviewer: string; agent: string; mode: 'TOOL_RUNNER' | 'MANAGED_AGENTS' }> = {
    'tool-runner': { tenant: `tr-${SUITE}`, author: `utr-a-${SUITE}`, reviewer: `utr-r-${SUITE}`, agent: `agtr-${SUITE}`, mode: 'TOOL_RUNNER' },
    'managed-agents': { tenant: `ma-${SUITE}`, author: `uma-a-${SUITE}`, reviewer: `uma-r-${SUITE}`, agent: `agma-${SUITE}`, mode: 'MANAGED_AGENTS' },
};
const TENANTS = Object.values(SETUP).map((s) => s.tenant);
const USERS = Object.values(SETUP).flatMap((s) => [s.author, s.reviewer]);
const KEY = 'sk-ant-faux-workspace-key-for-code'; // pragma: allowlist secret -- a placeholder for the faux

const ctxOf = (e: Engine, who: 'author' | 'reviewer'): RequestContext =>
    makeRequestContext(who === 'author' ? 'OWNER' : 'ADMIN', {
        tenantId: SETUP[e].tenant,
        tenantSlug: SETUP[e].tenant,
        userId: SETUP[e][who],
    });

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
let faux: ManagedAgentsFaux;

// ─── The Tool Runner's fake Messages API ────────────────────────────

const messages = { turns: [] as readonly CodeScriptedTurn[], bodies: [] as Array<Record<string, unknown>>, calls: [] as Array<{ id: string; name: string }> };

async function fakeMessages(init?: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const n = messages.bodies.length;
    messages.bodies.push(body);
    const turn = messages.turns[n] ?? { text: 'Done.' };
    const content: Array<Record<string, unknown>> = [];
    if (turn.text !== undefined) content.push({ type: 'text', text: turn.text });
    for (const [i, call] of (turn.toolCalls ?? []).entries()) {
        const id = `toolu_${n}_${i}`;
        const input = call.argsFrom ? call.argsFrom(messages.calls.map((c) => c.id)) : (call.args ?? {});
        messages.calls.push({ id, name: call.name });
        content.push({ type: 'tool_use', id, name: call.name, input });
    }
    return new Response(
        JSON.stringify({
            id: `msg_${n}`,
            type: 'message',
            role: 'assistant',
            model: String(body.model),
            stop_sequence: null,
            content,
            stop_reason: (turn.toolCalls ?? []).length > 0 ? 'tool_use' : 'end_turn',
            usage: { input_tokens: 500, output_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
    );
}

/** The text each `run_code` call was answered with, read from the requests that carried it back. */
function toolRunnerCodeResults(): string[] {
    const ids = new Set(messages.calls.filter((c) => c.name === 'run_code').map((c) => c.id));
    const out: string[] = [];
    for (const body of messages.bodies) {
        const last = (body.messages as Array<{ role: string; content: unknown }>).at(-1);
        if (last?.role !== 'user' || !Array.isArray(last.content)) continue;
        for (const block of last.content as Array<Record<string, unknown>>) {
            if (block.type === 'tool_result' && ids.has(String(block.tool_use_id))) out.push(JSON.stringify(block.content));
        }
    }
    return out;
}

// ─── Shared observation ─────────────────────────────────────────────

async function waitFor(what: string, test: () => boolean | Promise<boolean>, timeoutMs = 30_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (!(await test())) {
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 50));
    }
}

const isProgram = (command: readonly string[]): boolean => command[0] === CODE_RUNNER_ENTRYPOINT && command[1] === 'run';

async function runScenario(engine: Engine, run: CodeConformanceRun, codeResults: () => string[]): Promise<CodeConformanceObservation> {
    const s = SETUP[engine];
    const started = await startAgentProfileTestRun(ctxOf(engine, 'reviewer'), s.agent, 1);
    const runId = started.runId;
    const sandboxesOfRun = () => gateway.created.filter((c) => c.labels[CODE_SANDBOX_RUN_LABEL] === runId).map((c) => c.name);
    const programs = () => gateway.execs.filter((e) => sandboxesOfRun().includes(e.sandbox) && isProgram(e.command)).length;

    const running = executeQueuedWorkflowRun(s.tenant, runId);
    let programsAtKill = 0;
    let killId: string | null = null;
    if (run.killWhileCodeRuns) {
        await waitFor('a program held in its sandbox', () => sandboxesOfRun().some((name) => gateway.hanging.has(name)));
        programsAtKill = programs();
        const kill = await engageKillSwitch(
            ctxOf(engine, 'author'),
            { agentId: s.agent, reason: 'Step 7 conformance: stop the code run' },
            {
                deleteSandbox: async (sandboxName) => {
                    await transport.deleteSandbox({ sandboxName });
                },
            },
        );
        killId = kill.id;
    }
    const outcome = (await running) as { status: string };
    if (killId) await liftKillSwitch(ctxOf(engine, 'author'), killId, { liftReason: 'Step 7 conformance: done' });

    const created = sandboxesOfRun();
    const openLeases = await prisma.openShellSandboxLease.count({ where: { runId, ownerJob: CODE_SANDBOX_OWNER_JOB } });
    return {
        status: outcome.status,
        codeResults: codeResults(),
        sandboxesCreated: created,
        sandboxesLeft: created.filter((name) => gateway.sandboxes.has(name)),
        sandboxesDeleted: gateway.deleteCalls.filter((name) => created.includes(name)),
        openLeases,
        programsRun: programs(),
        programsAfterKill: run.killWhileCodeRuns ? programs() - programsAtKill : 0,
    };
}

const ADAPTERS: Record<Engine, CodeConformanceAdapter> = {
    'tool-runner': {
        engine: 'tool-runner',
        run: async (run) => {
            messages.turns = run.turns;
            messages.bodies = [];
            messages.calls = [];
            return runScenario('tool-runner', run, toolRunnerCodeResults);
        },
    },
    'managed-agents': {
        engine: 'managed-agents',
        run: async (run) => {
            faux.script(run.turns.map((t) => ({ text: t.text, toolCalls: t.toolCalls?.map((c) => ({ name: c.name, args: c.args ?? {}, argsFrom: c.argsFrom })) })));
            const calls = faux.customCalls.length;
            const results = faux.toolResults.length;
            return runScenario('managed-agents', run, () => {
                const ids = new Set(faux.customCalls.slice(calls).filter((c) => c.name === 'run_code').map((c) => c.id));
                return faux.toolResults.slice(results).filter((r) => ids.has(r.id)).map((r) => r.text);
            });
        },
    },
};

async function cleanup(): Promise<void> {
    await prisma.openShellSandboxLease.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.agentRunCodeArtefact.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.workflowStep.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.aiDecisionLog.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.workflowRun.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of ['AgentKillSwitch', 'Notification', 'AgentProfileVersion', 'AgentProfile', 'TenantMembership', 'ManagedAgentsCleanup', 'WorkflowRunCheckpoint']) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
        }
    });
    await prisma.agentProfileProvision.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.integrationConnection.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.registeredAgentTool.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS).catch(() => undefined);
    await deleteAuditRowsForUsers(prisma, USERS).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: USERS } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

describeFn('agent code execution: the driver conformance suite\'s code scenarios (real DB, fake gateway and model)', () => {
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

        // One fetch for both models: the Tool Runner's Messages calls, and the
        // faux workspace for everything Managed Agents sends.
        faux = new ManagedAgentsFaux();
        faux.install();
        const fauxFetch = global.fetch;
        global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
            return url.pathname.endsWith('/v1/messages') ? fakeMessages(init) : fauxFetch(input, init);
        }) as typeof fetch;

        for (const engine of ['tool-runner', 'managed-agents'] as const) {
            const s = SETUP[engine];
            await createTenantWithDek({ id: s.tenant, name: s.tenant, slug: s.tenant });
            for (const [id, role] of [[s.author, 'OWNER'], [s.reviewer, 'ADMIN']] as const) {
                const email = `${id}@example.test`;
                await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
                await prisma.tenantMembership.create({ data: { tenantId: s.tenant, userId: id, role: role as Role, status: 'ACTIVE' } });
            }
            const sys = await prisma.aiSystem.create({ data: { tenantId: s.tenant, name: `sys-${s.agent}` } });
            await prisma.registeredAgent.create({
                data: {
                    id: s.agent,
                    tenantId: s.tenant,
                    aiSystemId: sys.id,
                    name: `agent ${s.agent}`,
                    autonomyLevel: 1,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: s.author,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            });
            for (const toolName of ['list_risks', 'run_code']) {
                await prisma.registeredAgentTool.create({ data: { tenantId: s.tenant, agentId: s.agent, toolName, grantedByUserId: s.author } });
            }
            if (engine === 'managed-agents') {
                await prisma.integrationConnection.create({
                    data: {
                        tenantId: s.tenant,
                        provider: 'anthropic-workspace',
                        name: 'Anthropic workspace',
                        configJson: { workspaceId: 'wrkspc_codeConformance' },
                        secretEncrypted: encryptField(JSON.stringify({ apiKey: KEY })),
                    },
                });
            }
            await prisma.tenantSecuritySettings.create({ data: { tenantId: s.tenant, agentDriver: s.mode } });
            // Approved by a second person: on Managed Agents the approval
            // provisions the version's agent, with `run_code` declared.
            const v1 = await createAgentProfile(ctxOf(engine, 'author'), s.agent, version());
            await submitAgentProfileVersion(ctxOf(engine, 'author'), s.agent, 1);
            await approveAgentProfileVersion(ctxOf(engine, 'reviewer'), s.agent, 1, { instructionsHash: v1.instructionsHash });
        }
    });

    afterAll(async () => {
        faux.uninstall();
        await gateway.stop();
        await cleanup();
        await appPrisma.$disconnect();
        await prisma.$disconnect();
        __resetAuditStreamForTests();
    });

    it('every engine whose RUNS_CODE entry is true has an adapter here', () => {
        const running = AGENT_DRIVERS.filter((d) => runsCode(d));
        expect(running.length).toBeGreaterThan(0);
        expect(running.filter((d) => !(d in ADAPTERS))).toEqual([]);
    });

    it('Managed Agents: the approval provisioned the agent declaring run_code, as the Tool Runner offers it', () => {
        if (!runsCode('managed-agents')) return;
        const created = faux.agentWrites.filter((w) => w.op === 'create');
        expect(created).toHaveLength(1);
        const tools = (created[0].body.tools as Array<{ name: string; type: string }>).map((t) => [t.type, t.name]);
        expect(tools).toEqual([
            ['custom', 'list_risks'],
            ['custom', 'run_code'],
        ]);
    });

    for (const engine of AGENT_DRIVERS.filter((d) => runsCode(d))) {
        if (engine in ADAPTERS) describeCodeConformance(ADAPTERS[engine as Engine]);
    }
});
