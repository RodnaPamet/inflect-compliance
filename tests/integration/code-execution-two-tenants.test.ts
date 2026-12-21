/**
 * TWO WORKSPACES RUNNING CODE AT ONCE (agent code execution, Step H,
 * `docs/agent-code-execution-design.md`).
 *
 * The other code-execution suites prove each rule one run at a time. This one
 * runs the runs CONCURRENTLY, because that is when a partition that holds in
 * sequence can leak: a shared slot, a sandbox reused across runs, a staged
 * input read from the wrong ledger, a lease claimed under the other tenant.
 *
 * Three workspaces each read their own control (a marker only that workspace
 * holds) and call `run_code` at the same moment, against a deployment capacity
 * of two. Asserted:
 *
 *   - exactly two are admitted and one is refused `CODE_SANDBOX_CAPACITY`,
 *     whichever loses the race, and the loser created no sandbox;
 *   - each admitted program sees its OWN workspace's marker and no other's;
 *   - each has its own sandbox, labelled with its own run, and its own lease
 *     row in its own tenant;
 *   - a file written at the SAME path in both sandboxes reads back as each
 *     program's own content, so no sandbox is shared;
 *   - each workspace reads only its own files at rest;
 *   - a run that names the other workspace's tool call as an input is refused
 *     before anything is staged;
 *   - both sandboxes are deleted when the runs settle, and no lease is left.
 *
 * Over a real database and the stateful fake gateway the real gRPC transport
 * talks to over the wire; the engine is the identity `ToolBuilder`, so every
 * call goes `offerToolSet` → `runGuardedTool` → `runReadTool` → the arm.
 */
jest.mock('@/lib/agentic/code-execution/brake', () => ({ CODE_EXECUTION_ACTIVE: true }));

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
import type { SandboxTransport } from '@/lib/agentic/openshell/transport';
import { CODE_SANDBOX_RUN_LABEL, codeSandboxTransportSpec } from '@/lib/agentic/code-execution/session';
import { CODE_SANDBOX_OWNER_JOB } from '@/lib/agentic/code-execution/sandbox-ledger';
import { CODE_SANDBOX_MAX_DEPLOYMENT } from '@/lib/agentic/code-execution/capacity';
import { openCodeExecutionRun, RUN_CODE_TOOL_NAME, type CodeExecutionRun } from '@/lib/agentic/code-execution/run-code-tool';
import { offerToolSet, type OfferedTool, type OfferedToolSet } from '@/lib/agentic/engine-tools';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { listCodeArtefacts } from '@/app-layer/integrations/code-execution-artefacts';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import type { RequestContext } from '@/app-layer/types';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `rc2-${randomUUID().slice(0, 8)}`;
const TENANTS = ['a', 'b', 'c'].map((k) => `t-${SUITE}-${k}`);
const USER = `u-${SUITE}`;
/** The control each workspace holds, and nobody else. */
const markerOf = (tenantId: string) => `marker-${tenantId}`;

let gateway: FakeOpenShellGateway;
let transport: SandboxTransport;

interface Harness {
    readonly tenantId: string;
    readonly ctx: RequestContext;
    readonly runId: string;
    readonly code: CodeExecutionRun;
    readonly offered: OfferedToolSet<OfferedTool>;
    call(name: string, args: Record<string, unknown>): Promise<{ toolUseId: string; text: string }>;
}

async function harness(tenantId: string): Promise<Harness> {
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
    const origins = new Map<string, number>();
    const code = openCodeExecutionRun({
        ctx,
        runId: run.id,
        nextSeq: () => ++seq,
        transport: async () => transport,
        startGateway: async () => null,
    });
    const base = await resolveMcpInvocation(ctx, { runId: run.id, externalCatalogues: 'NOT_READ' });
    const inv = { ...base, codeExecution: code.binding, offeredTools: [...base.offeredTools, RUN_CODE_TOOL_NAME] };
    const offered = offerToolSet<OfferedTool>(inv, (o) => o, {
        sourcePrefix: 'conformance',
        originFor: (id) => (origins.has(id) ? { runId: run.id, stepSeq: origins.get(id)! } : undefined),
    });
    return {
        tenantId,
        ctx,
        runId: run.id,
        code,
        offered,
        async call(name, args) {
            const tool = offered.tools.find((t) => t.tool.name === name);
            if (!tool) throw new Error(`${name} was not offered`);
            const toolUseId = `toolu_${randomUUID().replace(/-/g, '')}`;
            const at = ++seq;
            origins.set(toolUseId, at);
            const text = await tool.run(args, toolUseId);
            await recordStep(ctx, run.id, at, 'TOOL_CALL', {
                toolCalled: name,
                status: 'DONE',
                label: name,
                guardVerdict: 'CLEAN',
                guardRuleIds: [],
                input: args,
            });
            return { toolUseId, text };
        },
    };
}

const resultOf = (text: string): Record<string, unknown> => JSON.parse(text.slice(0, text.indexOf('\n}') + 2));
const runCode = (h: Harness, code: string, inputs?: Array<{ name: string; toolUseId: string }>) =>
    h.call(RUN_CODE_TOOL_NAME, { language: 'python', code, ...(inputs ? { inputs } : {}) });

describeFn('two workspaces running code at once', () => {
    const priorSwitch = process.env.AGENT_CODE_EXECUTION;

    beforeAll(async () => {
        process.env.AGENT_CODE_EXECUTION = '1';
        await prisma.user.create({ data: { id: USER, email: `${USER}@example.test`, emailHash: hashForLookup(`${USER}@example.test`) } });
        for (const t of TENANTS) {
            await createTenantWithDek({ id: t, name: t, slug: t });
            await prisma.control.create({ data: { tenantId: t, name: markerOf(t) } });
        }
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

    afterAll(async () => {
        if (priorSwitch === undefined) delete process.env.AGENT_CODE_EXECUTION;
        else process.env.AGENT_CODE_EXECUTION = priorSwitch;
        await gateway.stop();
        await prisma.agentRunCodeArtefact.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.openShellSandboxLease.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.workflowRun.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.control.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await deleteAuditRowsForUsers(prisma, [USER]);
        for (const t of TENANTS) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.delete({ where: { id: USER } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('admits two, refuses the third by name, and keeps every admitted run to its own workspace', async () => {
        expect(CODE_SANDBOX_MAX_DEPLOYMENT).toBe(2);
        const runs = await Promise.all(TENANTS.map((t) => harness(t)));
        // Each run reads its own workspace's controls first, through the funnel.
        const reads = await Promise.all(runs.map((h) => h.call('list_controls', {})));
        runs.forEach((h, i) => {
            expect(reads[i].text).toContain(markerOf(h.tenantId));
            for (const other of TENANTS.filter((t) => t !== h.tenantId)) expect(reads[i].text).not.toContain(markerOf(other));
        });

        const createdBefore = gateway.created.length;
        // All three at once: the program prints what was staged and writes a
        // file at a path every program shares.
        const settled = await Promise.allSettled(
            runs.map((h, i) =>
                runCode(h, ['cat in/controls.json', `write mine.txt ${markerOf(h.tenantId)}`].join('\n'), [
                    { name: 'controls', toolUseId: reads[i].toolUseId },
                ]),
            ),
        );

        const admitted = runs.filter((_, i) => settled[i].status === 'fulfilled');
        const refused = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason as Error] : []));
        expect(admitted).toHaveLength(2);
        expect(refused).toHaveLength(1);
        expect(refused[0].message).toMatch(/^CODE_SANDBOX_CAPACITY.*deployment/);
        // The loser made no sandbox: exactly one per admitted run.
        expect(gateway.created.length - createdBefore).toBe(2);
        const loser = runs.find((h) => !admitted.includes(h))!;
        expect(gateway.created.filter((c) => c.labels[CODE_SANDBOX_RUN_LABEL] === loser.runId)).toHaveLength(0);

        // Each admitted program saw its own marker, and no other workspace's.
        admitted.forEach((h) => {
            const i = runs.indexOf(h);
            const r = resultOf((settled[i] as PromiseFulfilledResult<{ text: string }>).value.text);
            expect(r.exitCode).toBe(0);
            expect(r.stdout).toContain(markerOf(h.tenantId));
            for (const other of TENANTS.filter((t) => t !== h.tenantId)) expect(r.stdout).not.toContain(markerOf(other));
        });

        // Its own sandbox, labelled with its own run, and its own lease in its own tenant.
        const sandboxes = admitted.map((h) => gateway.created.filter((c) => c.labels[CODE_SANDBOX_RUN_LABEL] === h.runId));
        expect(sandboxes.map((s) => s.length)).toEqual([1, 1]);
        expect(new Set(sandboxes.map((s) => s[0].name)).size).toBe(2);
        for (const h of admitted) {
            const leases = await prisma.openShellSandboxLease.findMany({ where: { ownerJob: CODE_SANDBOX_OWNER_JOB, runId: h.runId } });
            expect(leases.map((l) => l.tenantId)).toEqual([h.tenantId]);
        }

        // Same path, two sandboxes: each reads back its own content.
        const reread = await Promise.all(admitted.map((h) => runCode(h, 'cat out/mine.txt')));
        reread.forEach((r, k) => expect(resultOf(r.text).stdout).toBe(markerOf(admitted[k].tenantId)));

        // At rest each workspace reads only its own files.
        for (const h of admitted) {
            const own = await runInTenantContext(h.ctx, (db) =>
                listCodeArtefacts(db, { tenantId: h.tenantId, runId: h.runId }),
            );
            expect(own.map((a) => a.content.toString('utf8'))).toEqual([markerOf(h.tenantId)]);
            const other = admitted.find((o) => o !== h)!;
            const seen = await runInTenantContext(h.ctx, (db) =>
                db.agentRunCodeArtefact.findMany({ where: { runId: other.runId } }),
            );
            expect(seen).toHaveLength(0);
        }

        // Naming the other workspace's tool call as an input is refused before anything is staged.
        const [first, second] = admitted;
        const execs = gateway.execs.length;
        await expect(
            runCode(first, 'cat in/x.json', [{ name: 'x', toolUseId: reads[runs.indexOf(second)].toolUseId }]),
        ).rejects.toThrow(/^INPUT_NOT_THIS_RUN/);
        expect(gateway.execs.length).toBe(execs);

        // Both settle: both sandboxes deleted, no lease left in any workspace.
        const closed = await Promise.all(admitted.map((h) => h.code.close('RUN_SETTLED')));
        expect(closed).toEqual([{ deleted: 1, failed: 0 }, { deleted: 1, failed: 0 }]);
        await loser.code.close('RUN_SETTLED');
        expect(
            await prisma.openShellSandboxLease.count({ where: { tenantId: { in: TENANTS }, ownerJob: CODE_SANDBOX_OWNER_JOB } }),
        ).toBe(0);
        await prisma.workflowRun.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'COMPLETED' } });
    });
});
