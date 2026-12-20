/**
 * THE `run_code` TOOL (agent code execution, Step 3,
 * `docs/agent-code-execution-design.md`), end to end through the funnel, over a
 * real database and the stateful fake OpenShell gateway that the real gRPC
 * transport talks to over the wire.
 *
 * Engine-neutral: the "engine" here is the identity `ToolBuilder`. Every call
 * goes `offerToolSet` → `runGuardedTool` (the REAL guard) → `runReadTool` (the
 * REAL gate) → the arm, as an engine's would. The step's "done when":
 *
 *   - an input reference to another run is refused, and nothing is staged;
 *   - an output carrying a planted secret is flagged before the model reads it;
 *   - an unreachable gateway is a refused call with nothing run locally;
 *
 * and the cases around them: the brake, capacity (the second per-workspace and
 * the third deployment-wide sandbox refused), an over-cap output cut and
 * flagged, artefacts encrypted at rest and readable only in their own tenant,
 * a flagged ledger step refused as an input, a stopped gateway that cannot be
 * started refused, and the close at settle.
 *
 * Step 4 (the keys): the arm also asks the code-execution switch on every
 * call. Every case below runs with the deployment's override ON
 * (`AGENT_CODE_EXECUTION=1`), except the one that proves the switch itself:
 * unset leaves it to the workspace's own column, and a veto refuses whatever
 * the workspace says.
 */
let mockBrakeOn = true;
jest.mock('@/lib/agentic/code-execution/brake', () => ({
    get CODE_EXECUTION_ACTIVE() {
        return mockBrakeOn;
    },
}));

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { FakeOpenShellGateway } from '../helpers/fake-openshell-gateway';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { grpcSandboxTransport } from '@/lib/agentic/openshell/grpc-transport';
import { CODE_STREAM_LIMIT_BYTES } from '@/lib/agentic/openshell/code-staging';
import { unconfiguredTransport, type SandboxTransport } from '@/lib/agentic/openshell/transport';
import { codeSandboxTransportSpec } from '@/lib/agentic/code-execution/session';
import { CODE_SANDBOX_OWNER_JOB } from '@/lib/agentic/code-execution/sandbox-ledger';
import {
    CODE_SANDBOX_LIFETIME_MS,
    openCodeExecutionRun,
    RUN_CODE_TOOL_NAME,
    type CodeExecutionRun,
} from '@/lib/agentic/code-execution/run-code-tool';
import { offerToolSet, type OfferedTool, type OfferedToolSet } from '@/lib/agentic/engine-tools';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { listCodeArtefacts } from '@/app-layer/integrations/code-execution-artefacts';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import type { StartResult } from '@/lib/sandbox-runtime/gateway-start';
import type { RequestContext } from '@/app-layer/types';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `rcx-${randomUUID().slice(0, 8)}`;
const TENANTS = ['a', 'b', 'c'].map((k) => `t-${SUITE}-${k}`);
const [TA, TB, TC] = TENANTS;
const USER = `u-${SUITE}`;
const AWS_KEY = `AKIA${'IOSFODNN7'}EXAMPLE`;

let gateway: FakeOpenShellGateway;
let transport: SandboxTransport;

interface Harness {
    readonly ctx: RequestContext;
    readonly runId: string;
    readonly code: CodeExecutionRun;
    readonly offered: OfferedToolSet<OfferedTool>;
    /** Call one offered tool as an engine would, recording its TOOL_CALL step. */
    call(name: string, args: Record<string, unknown>, verdict?: 'CLEAN' | 'FLAGGED'): Promise<{ toolUseId: string; text: string }>;
    /** The id of the last call made, returned or not (Step 5: a flagged call records nothing). */
    lastToolUseId(): string;
}

async function harness(
    tenantId: string,
    opts: { transport?: SandboxTransport; start?: () => Promise<StartResult | null>; now?: () => number } = {},
): Promise<Harness> {
    const lease = randomUUID();
    const run = await prisma.workflowRun.create({
        data: {
            tenantId,
            workflowKey: 'agent-profile:p@v1',
            status: 'RUNNING',
            driver: 'TOOL_RUNNER',
            leaseHolder: lease,
            leaseExpiresAt: new Date(Date.now() + 10 * 60_000),
        },
        select: { id: true },
    });
    const ctx = makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: USER, runLeaseToken: lease });
    let seq = 0;
    let last = '';
    const origins = new Map<string, number>();
    const code = openCodeExecutionRun({
        ctx,
        runId: run.id,
        nextSeq: () => ++seq,
        transport: async () => opts.transport ?? transport,
        startGateway: opts.start ?? (async () => null),
        ...(opts.now ? { now: opts.now } : {}),
    });
    const base = await resolveMcpInvocation(ctx, { runId: run.id, externalCatalogues: 'NOT_READ' });
    // What the Tool Runner does for a profile that holds every key (Step 4): the manifest lists the tool.
    const inv = { ...base, codeExecution: code.binding, offeredTools: [...base.offeredTools, RUN_CODE_TOOL_NAME] };
    const offered = offerToolSet<OfferedTool>(inv, (o) => o, {
        sourcePrefix: 'conformance',
        originFor: (id) => (origins.has(id) ? { runId: run.id, stepSeq: origins.get(id)! } : undefined),
    });
    return {
        ctx,
        runId: run.id,
        code,
        offered,
        async call(name, args, verdict = 'CLEAN') {
            const tool = offered.tools.find((t) => t.tool.name === name);
            if (!tool) throw new Error(`${name} was not offered; got ${offered.tools.map((t) => t.tool.name).join(', ')}`);
            const toolUseId = `toolu_${randomUUID().replace(/-/g, '')}`;
            last = toolUseId;
            const at = ++seq;
            origins.set(toolUseId, at);
            const text = await tool.run(args, toolUseId);
            await recordStep(ctx, run.id, at, 'TOOL_CALL', {
                toolCalled: name,
                status: 'DONE',
                label: name,
                guardVerdict: verdict,
                guardRuleIds: [],
                input: args,
            });
            return { toolUseId, text };
        },
        lastToolUseId: () => last,
    };
}

const resultOf = (text: string): Record<string, unknown> => JSON.parse(text.slice(0, text.indexOf('\n}') + 2));
const runCode = (h: Harness, code: string, inputs?: Array<{ name: string; toolUseId: string }>) =>
    h.call(RUN_CODE_TOOL_NAME, { language: 'python', code, ...(inputs ? { inputs } : {}) });
const codeLeases = (tenantId: string) =>
    prisma.openShellSandboxLease.findMany({ where: { tenantId, ownerJob: CODE_SANDBOX_OWNER_JOB } });

describeFn('the run_code tool', () => {
    const open: Harness[] = [];
    const tracked = async (tenantId: string, opts?: Parameters<typeof harness>[1]) => {
        const h = await harness(tenantId, opts);
        open.push(h);
        return h;
    };

    beforeAll(async () => {
        for (const t of TENANTS) await createTenantWithDek({ id: t, name: t, slug: t });
        await prisma.user.create({ data: { id: USER, email: `${USER}@example.test`, emailHash: hashForLookup(`${USER}@example.test`) } });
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
    });

    const priorSwitch = process.env.AGENT_CODE_EXECUTION;

    beforeEach(() => {
        mockBrakeOn = true;
        process.env.AGENT_CODE_EXECUTION = '1';
        gateway.unreachable = false;
        gateway.deletes = 'COMPLETED';
    });

    afterEach(async () => {
        // Every harness closes as its run would settle, so no slot outlives its test.
        for (const h of open.splice(0)) await h.code.close('RUN_SETTLED');
        await prisma.workflowRun.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'COMPLETED' } });
    });

    afterAll(async () => {
        if (priorSwitch === undefined) delete process.env.AGENT_CODE_EXECUTION;
        else process.env.AGENT_CODE_EXECUTION = priorSwitch;
        await gateway.stop();
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.openShellSandboxLease.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.workflowRun.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await deleteAuditRowsForUsers(prisma, [USER]);
        for (const t of TENANTS) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.delete({ where: { id: USER } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('is offered beside the read tools, and refuses every call by name while the brake is on', async () => {
        mockBrakeOn = false;
        const h = await tracked(TA);
        expect(h.offered.tools.map((t) => t.tool.name)).toContain(RUN_CODE_TOOL_NAME);
        const created = gateway.created.length;
        await expect(runCode(h, 'print hello')).rejects.toThrow(/^CODE_EXECUTION_OFF/);
        expect(gateway.created.length).toBe(created);
        expect(await codeLeases(TA)).toHaveLength(0);
    });

    it('asks the switch on every call: unset leaves it to the workspace, a veto refuses whatever it says', async () => {
        // The brake is released here, so only the switch stands between the
        // call and the gateway.
        delete process.env.AGENT_CODE_EXECUTION;
        const h = await tracked(TA);
        const created = gateway.created.length;

        // No row: the workspace's default is off.
        await expect(runCode(h, 'print hello')).rejects.toThrow(/^CODE_EXECUTION_OFF: .*turned off for this workspace/);
        expect(gateway.created.length).toBe(created);

        // The owner's choice decides while the operator leaves it unset.
        await prisma.tenantSecuritySettings.upsert({
            where: { tenantId: TA },
            create: { tenantId: TA, codeExecutionEnabled: true },
            update: { codeExecutionEnabled: true },
        });
        expect(resultOf((await runCode(h, 'print hello')).text).exitCode).toBe(0);

        // Another workspace, whose owner chose nothing, is unaffected.
        const other = await tracked(TB);
        await expect(runCode(other, 'print hello')).rejects.toThrow(/^CODE_EXECUTION_OFF/);
        expect(gateway.created.filter((c) => c.labels['inflect.dev/run'] === other.runId)).toHaveLength(0);

        // A veto refuses the next call of the same run, whatever the workspace says.
        process.env.AGENT_CODE_EXECUTION = '0';
        await expect(runCode(h, 'print again')).rejects.toThrow(/^CODE_EXECUTION_OFF: .*every workspace/);

        await prisma.tenantSecuritySettings.update({ where: { tenantId: TA }, data: { codeExecutionEnabled: false } });
    });

    it('copies in a result this run\'s own tool returned, runs the program and keeps its files encrypted', async () => {
        const h = await tracked(TA);
        const earlier = await h.call('list_controls', {});
        const { text, toolUseId } = await runCode(
            h,
            ['cat in/controls.json', 'write chart.csv a,b', 'eprint done'].join('\n'),
            [{ name: 'controls', toolUseId: earlier.toolUseId }],
        );
        const r = resultOf(text);
        // Step 5: what the engine records as the step's output, once, exactly
        // what the model was shown, and nothing for any other call.
        const released = h.code.binding.takeReleasedResult(toolUseId);
        expect(released).toMatchObject({ exitCode: 0, stderr: 'done\n', runnerRefused: false, filesRefusedCount: 0 });
        expect(released?.stdout).toBe(r.stdout);
        expect(released?.files.map((f) => f.name)).toEqual(['chart.csv']);
        expect(released).not.toHaveProperty('sandboxLifetimeRemainingMs');
        expect(h.code.binding.takeReleasedResult(toolUseId)).toBeUndefined();
        expect(h.code.binding.takeReleasedResult(earlier.toolUseId)).toBeUndefined();
        expect(r.exitCode).toBe(0);
        // The staged file is exactly what the model read, under the tool's name.
        expect(JSON.parse(r.stdout as string)).toEqual({ tool: 'list_controls', text: earlier.text });
        expect(r.stderr).toBe('done\n');
        const files = r.files as Array<{ name: string; size: number; sha256: string; artefactId: string }>;
        expect(files.map((f) => f.name)).toEqual(['chart.csv']);

        // At rest: ciphertext, never the bytes or the name.
        const raw = await prisma.$queryRaw<Array<{ codeFileName: string; codeFileContent: string; stepSeq: number | null }>>`
            SELECT "codeFileName", "codeFileContent", "stepSeq" FROM "AgentRunCodeArtefact" WHERE "runId" = ${h.runId}`;
        expect(raw).toHaveLength(1);
        expect(raw[0].codeFileName).toMatch(/^v2:/);
        expect(raw[0].codeFileContent).toMatch(/^v2:/);
        expect(raw[0].codeFileContent).not.toContain(Buffer.from('a,b').toString('base64'));
        expect(raw[0].stepSeq).toBeGreaterThan(0);

        // Readable in its own tenant, decrypted; invisible from another's.
        const own = await runInTenantContext(h.ctx, (db) => listCodeArtefacts(db, { tenantId: TA, runId: h.runId }));
        expect(own.map((a) => [a.name, a.content.toString('utf8')])).toEqual([['chart.csv', 'a,b']]);
        const other = makeRequestContext('OWNER', { tenantId: TB, tenantSlug: TB, userId: USER });
        const seen = await runInTenantContext(other, (db) => db.agentRunCodeArtefact.findMany({ where: { runId: h.runId } }));
        expect(seen).toHaveLength(0);

        // A second call reuses the sandbox and stores the unchanged file once.
        const again = resultOf((await runCode(h, 'print again')).text);
        expect((again.files as unknown[]).length).toBe(1);
        expect(await prisma.agentRunCodeArtefact.count({ where: { runId: h.runId } })).toBe(1);
        expect(gateway.created.filter((c) => c.labels['inflect.dev/run'] === h.runId)).toHaveLength(1);
    });

    it('refuses an input reference to another run\'s tool call, before anything is staged', async () => {
        const other = await tracked(TA);
        const theirs = await other.call('list_controls', {});
        await other.code.close('RUN_SETTLED');
        await prisma.workflowRun.update({ where: { id: other.runId }, data: { status: 'COMPLETED' } });

        const h = await tracked(TA);
        const created = gateway.created.length;
        const execs = gateway.execs.length;
        await expect(runCode(h, 'cat in/x.json', [{ name: 'x', toolUseId: theirs.toolUseId }])).rejects.toThrow(
            /^INPUT_NOT_THIS_RUN/,
        );
        await expect(runCode(h, 'cat in/x.json', [{ name: 'x', toolUseId: 'toolu_nobody_issued' }])).rejects.toThrow(
            /^INPUT_NOT_THIS_RUN/,
        );
        expect(gateway.created.length).toBe(created);
        expect(gateway.execs.length).toBe(execs);
    });

    it('refuses a result whose ledger step the guard did not pass clean', async () => {
        const h = await tracked(TA);
        const flagged = await h.call('list_controls', {}, 'FLAGGED');
        const created = gateway.created.length;
        await expect(runCode(h, 'cat in/x.json', [{ name: 'x', toolUseId: flagged.toolUseId }])).rejects.toThrow(
            /^INPUT_FLAGGED_BY_GUARD/,
        );
        expect(gateway.created.length).toBe(created);
    });

    it('flags an output carrying a planted secret before the model reads it', async () => {
        const h = await tracked(TA);
        // The program text carries only hex, so it is the OUTPUT the guard catches.
        const planted = Buffer.from(`aws_access_key_id = ${AWS_KEY}`, 'utf8').toString('hex');
        await expect(runCode(h, `unhex ${planted}`)).rejects.toThrow(/ai_guard/);
        // Step 5: a flagged result is never recorded as the step's output.
        expect(h.code.binding.takeReleasedResult(h.lastToolUseId())).toBeUndefined();
        expect(h.offered.review.required).toBe(true);
        expect(h.offered.review.flags[0]).toMatchObject({ tool: RUN_CODE_TOOL_NAME, slice: 'result' });
        // And the latch holds for the rest of the run.
        await expect(runCode(h, 'print hello')).rejects.toThrow(/ai_guard_review_required/);
    });

    it('cuts an over-cap output at the limit and says so', async () => {
        const h = await tracked(TA);
        const r = resultOf((await runCode(h, `big ${CODE_STREAM_LIMIT_BYTES + 1000}`)).text);
        expect(r.stdoutTruncated).toBe(true);
        expect((r.stdout as string).length).toBe(CODE_STREAM_LIMIT_BYTES);
        expect(r.stderrTruncated).toBe(false);
    });

    it('refuses the call when the gateway is unreachable, and runs nothing anywhere', async () => {
        gateway.unreachable = true;
        const h = await tracked(TA);
        const execs = gateway.execs.length;
        await expect(runCode(h, 'print hello')).rejects.toThrow(/^SANDBOX_UNREACHABLE/);
        expect(gateway.execs.length).toBe(execs);
        expect(await codeLeases(TA)).toHaveLength(0);
        // No gateway identity at all is the same refusal: there is no local arm.
        const none = await tracked(TA, { transport: unconfiguredTransport });
        await expect(runCode(none, 'print hello')).rejects.toThrow(/^SANDBOX_UNREACHABLE/);
        const claims = await prisma.workflowRun.count({ where: { id: { in: [h.runId, none.runId] }, codeSandboxClaimedAt: { not: null } } });
        expect(claims).toBe(0);
    });

    it('refuses the call when a stopped gateway cannot be started, and releases its claim', async () => {
        const h = await tracked(TA, { start: async () => ({ outcome: 'not-permitted', waitedMs: 3 }) });
        const created = gateway.created.length;
        await expect(runCode(h, 'print hello')).rejects.toThrow(/^SANDBOX_UNREACHABLE.*not-permitted/);
        expect(gateway.created.length).toBe(created);
        const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: h.runId }, select: { codeSandboxClaimedAt: true } });
        expect(row.codeSandboxClaimedAt).toBeNull();
    });

    it('refuses the second sandbox in one workspace and the third in the deployment, never queuing them', async () => {
        const a1 = await tracked(TA);
        expect(resultOf((await runCode(a1, 'print a1')).text).exitCode).toBe(0);

        const a2 = await tracked(TA);
        await expect(runCode(a2, 'print a2')).rejects.toThrow(/^CODE_SANDBOX_CAPACITY.*workspace/);

        const b1 = await tracked(TB);
        expect(resultOf((await runCode(b1, 'print b1')).text).exitCode).toBe(0);

        const c1 = await tracked(TC);
        const created = gateway.created.length;
        await expect(runCode(c1, 'print c1')).rejects.toThrow(/^CODE_SANDBOX_CAPACITY.*deployment/);
        expect(gateway.created.length).toBe(created);

        // A slot frees when its run settles: the workspace's next run is admitted.
        await a1.code.close('RUN_SETTLED');
        await prisma.workflowRun.update({ where: { id: a1.runId }, data: { status: 'COMPLETED' } });
        expect(resultOf((await runCode(a2, 'print a2')).text).exitCode).toBe(0);
    });

    it('refuses a call once the run\'s sandbox reached its lifetime, and deletes the sandbox', async () => {
        let clock = Date.now();
        const h = await tracked(TA, { now: () => clock });
        const first = resultOf((await runCode(h, 'print first')).text);
        expect(first.sandboxLifetimeRemainingMs).toBeGreaterThan(CODE_SANDBOX_LIFETIME_MS - 60_000);
        clock += CODE_SANDBOX_LIFETIME_MS + 1;
        await expect(runCode(h, 'print late')).rejects.toThrow(/^CODE_SANDBOX_LIFETIME_EXCEEDED/);
        expect(await codeLeases(TA)).toHaveLength(0);
        // And it stays refused: the segment never makes a second sandbox.
        const created = gateway.created.length;
        await expect(runCode(h, 'print later')).rejects.toThrow(/^CODE_SANDBOX_LIFETIME_EXCEEDED/);
        expect(gateway.created.length).toBe(created);
    });

    it('deletes the run\'s sandbox at settle and leaves no lease; a segment that made none closes as a no-op', async () => {
        const h = await harness(TA);
        await runCode(h, 'print hello');
        expect(await codeLeases(TA)).toHaveLength(1);
        expect(await h.code.close('RUN_SETTLED')).toEqual({ deleted: 1, failed: 0 });
        expect(await codeLeases(TA)).toHaveLength(0);

        const idle = await harness(TA);
        const deletes = gateway.deleteCalls.length;
        expect(await idle.code.close('RUN_SETTLED')).toEqual({ deleted: 0, failed: 0 });
        expect(gateway.deleteCalls.length).toBe(deletes);
    });
});
