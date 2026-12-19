/**
 * A RUN'S CODE SANDBOX (agent code execution, Step 2,
 * `docs/agent-code-execution-design.md`), over a real database and a fake
 * OpenShell gateway that the real gRPC transport talks to over the wire
 * (`tests/helpers/fake-openshell-gateway.ts`).
 *
 * The step's "done when", and the cases around it:
 *
 *   - a run's two calls share ONE sandbox, created with the code policy and the
 *     pinned image;
 *   - a settled run leaves no lease and no sandbox, and its ledger says so;
 *   - a second run never sees the first one's files;
 *   - a parked run's sandbox is deleted;
 *   - a retried segment gets a NEW sandbox, and the old one is deleted first;
 *   - a delete that fails records SANDBOX_DELETE_FAILED and keeps the lease,
 *     and the daily reconciliation later removes it;
 *   - the reconciliation never touches a running run's sandbox or a collector's;
 *   - an unreachable gateway is a named refusal and nothing is created;
 *   - the CHECK refuses a collector lease without a provider.
 */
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
import { PINNED_CODE_RUNNER_IMAGE } from '@/lib/agentic/openshell/code-runner-image';
import { CODE_WORK_DIR } from '@/lib/agentic/openshell/code-policy';
import type { SandboxTransport } from '@/lib/agentic/openshell/transport';
import {
    CODE_SANDBOX_RUN_LABEL,
    CodeSandboxRefusedError,
    codeSandboxTransportSpec,
    openCodeSandboxSession,
    runLedgerForCodeSandbox,
    type CodeSandboxSession,
} from '@/lib/agentic/code-execution/session';
import { CODE_SANDBOX_OWNER_JOB, CODE_SANDBOX_STEP_LABEL } from '@/lib/agentic/code-execution/sandbox-ledger';
import { openSandboxLease } from '@/app-layer/integrations/openshell-sandbox-leases';
import { reconcileCodeSandboxes } from '@/app-layer/usecases/code-sandbox-reconcile';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `cxs-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${SUITE}`;
const USER = `u-${SUITE}`;
const ctx = () => makeRequestContext('OWNER', { tenantId: TENANT, tenantSlug: TENANT, userId: USER });

let gateway: FakeOpenShellGateway;
let transport: SandboxTransport;
const seqs = new Map<string, number>();

async function newRun(status: 'RUNNING' | 'COMPLETED' = 'RUNNING'): Promise<string> {
    const run = await prisma.workflowRun.create({
        data: { tenantId: TENANT, workflowKey: 'agent-profile:p@v1', status, driver: 'TOOL_RUNNER' },
        select: { id: true },
    });
    return run.id;
}

function sessionFor(runId: string): CodeSandboxSession {
    return openCodeSandboxSession({
        ctx: ctx(),
        runId,
        transport,
        ledger: runLedgerForCodeSandbox(ctx(), runId, () => {
            const next = (seqs.get(runId) ?? 0) + 1;
            seqs.set(runId, next);
            return next;
        }),
    });
}

const run = (s: CodeSandboxSession, ...command: string[]) =>
    s.exec({ file: command[0], args: command.slice(1), signal: new AbortController().signal });

const leaseOf = (runId: string) => prisma.openShellSandboxLease.findMany({ where: { runId } });

/** The run's sandbox steps, decrypted, in order. */
async function sandboxSteps(runId: string): Promise<Array<{ status: string; input: Record<string, unknown> }>> {
    const rows = await runInTenantContext(ctx(), (db) =>
        db.workflowStep.findMany({ where: { tenantId: TENANT, runId }, orderBy: { seq: 'asc' }, select: { status: true, inputJson: true } }),
    );
    return rows
        .map((r) => ({ status: r.status, input: JSON.parse(r.inputJson ?? '{}') as Record<string, unknown> }))
        .filter((r) => typeof r.input.lifecycle === 'string');
}

describeFn('a run\'s code sandbox', () => {
    beforeAll(async () => {
        await createTenantWithDek({ id: TENANT, name: TENANT, slug: TENANT });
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

    beforeEach(() => {
        gateway.unreachable = false;
        gateway.deletes = 'COMPLETED';
    });

    afterAll(async () => {
        await gateway.stop();
        await prisma.openShellSandboxLease.deleteMany({ where: { tenantId: TENANT } });
        await prisma.workflowStep.deleteMany({ where: { tenantId: TENANT } });
        await prisma.workflowRun.deleteMany({ where: { tenantId: TENANT } });
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        await deleteAuditRowsForUsers(prisma, [USER]);
        await prisma.tenant.delete({ where: { id: TENANT } });
        await prisma.user.delete({ where: { id: USER } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('two calls of one run share one sandbox, created with the code policy and the pinned image', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        const before = gateway.created.length;
        expect((await run(s, 'write', '/work/a', 'hello')).exitCode).toBe(0);
        const second = await run(s, 'read', '/work/a');
        expect(second.exitCode).toBe(0);
        expect(second.stdout).toBe('hello');
        expect(gateway.created.length - before).toBe(1);

        const sbx = gateway.created[gateway.created.length - 1];
        expect(s.current?.sandboxName).toBe(sbx.name);
        expect(sbx.labels[CODE_SANDBOX_RUN_LABEL]).toBe(runId);
        // The policy decoded by the contract: no network rule at all, /work the one writable path.
        const policy = sbx.policy as Record<string, unknown>;
        expect(policy.network_policies ?? {}).toEqual({});
        expect((policy.filesystem as { read_write: string[] }).read_write).toEqual([CODE_WORK_DIR]);
        expect((sbx.template as { image: string }).image).toContain(PINNED_CODE_RUNNER_IMAGE.digest);

        // The lease names the run and no provider; SANDBOX_CREATED was written before any exec.
        const [lease] = await leaseOf(runId);
        expect(lease).toMatchObject({ ownerJob: CODE_SANDBOX_OWNER_JOB, providerName: null, sandboxName: sbx.name, sandboxId: sbx.id });
        const steps = await sandboxSteps(runId);
        expect(steps.map((x) => x.input.lifecycle)).toEqual(['SANDBOX_CREATED']);
        await s.close('RUN_SETTLED');
    });

    it('a settled run leaves no lease and no sandbox, and its ledger records the deletion', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        await run(s, 'write', '/work/x', '1');
        const name = s.current!.sandboxName;
        expect(await s.close('RUN_SETTLED')).toEqual({ deleted: 1, failed: 0 });

        expect(gateway.sandboxes.has(name)).toBe(false);
        expect(await leaseOf(runId)).toHaveLength(0);
        const steps = await sandboxSteps(runId);
        expect(steps.map((x) => [x.input.lifecycle, x.input.reason ?? null, x.status])).toEqual([
            ['SANDBOX_CREATED', null, 'DONE'],
            ['SANDBOX_DELETED', 'RUN_SETTLED', 'DONE'],
        ]);
        // A closed session runs nothing more.
        await expect(run(s, 'ls')).rejects.toMatchObject({ reason: 'SANDBOX_SESSION_CLOSED' });
    });

    it('a second run never sees the first one\'s files', async () => {
        const first = sessionFor(await newRun());
        const second = sessionFor(await newRun());
        await run(first, 'write', '/work/secret.txt', 'tenant data');
        const read = await run(second, 'read', '/work/secret.txt');
        expect(read.exitCode).toBe(1);
        expect((await run(second, 'ls')).stdout).toBe('');
        expect(second.current!.sandboxName).not.toBe(first.current!.sandboxName);
        await first.close('RUN_SETTLED');
        await second.close('RUN_SETTLED');
    });

    it('a parked run\'s sandbox is deleted, and the step names the park', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        await run(s, 'ls');
        const name = s.current!.sandboxName;
        await s.close('RUN_PARKED');
        expect(gateway.sandboxes.has(name)).toBe(false);
        expect(await leaseOf(runId)).toHaveLength(0);
        expect((await sandboxSteps(runId)).at(-1)?.input.reason).toBe('RUN_PARKED');
    });

    it('a retried segment gets a new sandbox, after the earlier one is deleted', async () => {
        const runId = await newRun();
        const crashed = sessionFor(runId);
        await run(crashed, 'write', '/work/half-done', 'x');
        const oldName = crashed.current!.sandboxName;
        // The first segment's worker died: nothing closed its session.

        const retried = sessionFor(runId);
        expect((await run(retried, 'read', '/work/half-done')).exitCode).toBe(1);
        expect(retried.current!.sandboxName).not.toBe(oldName);
        expect(gateway.sandboxes.has(oldName)).toBe(false);
        const leases = await leaseOf(runId);
        expect(leases.map((l) => l.sandboxName)).toEqual([retried.current!.sandboxName]);

        const steps = await sandboxSteps(runId);
        expect(steps.map((x) => [x.input.lifecycle, x.input.reason ?? null, x.input.sandboxName])).toEqual([
            ['SANDBOX_CREATED', null, oldName],
            ['SANDBOX_DELETED', 'SEGMENT_RETRIED', oldName],
            ['SANDBOX_CREATED', null, retried.current!.sandboxName],
        ]);
        await retried.close('RUN_SETTLED');
    });

    it('a segment that ran no code still sweeps an earlier segment\'s sandbox at close', async () => {
        const runId = await newRun();
        const crashed = sessionFor(runId);
        await run(crashed, 'ls');
        const oldName = crashed.current!.sandboxName;
        expect(await sessionFor(runId).close('RUN_SETTLED')).toEqual({ deleted: 1, failed: 0 });
        expect(gateway.sandboxes.has(oldName)).toBe(false);
        expect(await leaseOf(runId)).toHaveLength(0);
    });

    it('a retried segment whose earlier sandbox cannot be deleted is refused, and creates nothing', async () => {
        const runId = await newRun();
        const crashed = sessionFor(runId);
        await run(crashed, 'ls');
        gateway.deletes = 'FAIL';
        const before = gateway.created.length;
        await expect(run(sessionFor(runId), 'ls')).rejects.toMatchObject({ reason: 'PREVIOUS_SANDBOX_NOT_DELETED' });
        expect(gateway.created.length).toBe(before);
        gateway.deletes = 'COMPLETED';
        await sessionFor(runId).close('RUN_SETTLED');
    });

    it('an ACCEPTED delete is awaited before the lease closes', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        await run(s, 'ls');
        const name = s.current!.sandboxName;
        gateway.deletes = 'ACCEPTED';
        expect(await s.close('RUN_SETTLED')).toEqual({ deleted: 1, failed: 0 });
        expect(gateway.sandboxes.has(name)).toBe(false);
        expect(await leaseOf(runId)).toHaveLength(0);
        expect((await sandboxSteps(runId)).at(-1)?.input).toMatchObject({
            lifecycle: 'SANDBOX_DELETED',
            outcome: 'DELETION_OUTCOME_ACCEPTED',
        });
    });

    it('a delete that fails records SANDBOX_DELETE_FAILED, and the reconciliation later removes it', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        await run(s, 'ls');
        const name = s.current!.sandboxName;
        gateway.deletes = 'FAIL';
        expect(await s.close('RUN_SETTLED')).toEqual({ deleted: 0, failed: 1 });
        expect(gateway.sandboxes.has(name)).toBe(true);
        expect(await leaseOf(runId)).toHaveLength(1);
        const failed = (await sandboxSteps(runId)).at(-1)!;
        expect(failed.status).toBe('FAILED');
        expect(failed.input).toMatchObject({ lifecycle: 'SANDBOX_DELETE_FAILED', reason: 'RUN_SETTLED' });

        // The run settles; the next day's pass finds the lease.
        await prisma.workflowRun.update({ where: { id: runId }, data: { status: 'COMPLETED' } });
        gateway.deletes = 'COMPLETED';
        const tally = await reconcileCodeSandboxes({ transport: async () => transport });
        expect(tally.deleted).toBeGreaterThanOrEqual(1);
        expect(gateway.sandboxes.has(name)).toBe(false);
        expect(await leaseOf(runId)).toHaveLength(0);
        const last = (await sandboxSteps(runId)).at(-1)!;
        expect(last.input).toMatchObject({ lifecycle: 'SANDBOX_DELETED', reason: 'RECONCILED', sandboxName: name });
    });

    it('the reconciliation never touches a running run\'s sandbox or a collector\'s', async () => {
        const runId = await newRun('RUNNING');
        const s = sessionFor(runId);
        await run(s, 'ls');
        const name = s.current!.sandboxName;
        await runInTenantContext(ctx(), (db) =>
            openSandboxLease(db, {
                tenantId: TENANT,
                sandboxId: `collector-id-${SUITE}`,
                sandboxName: `collector-name-${SUITE}`,
                providerName: 'inflect-collector',
                ownerJob: 'gcp-posture-collect',
            }),
        );
        const deletesBefore = gateway.deleteCalls.length;
        await reconcileCodeSandboxes({ transport: async () => transport });
        expect(gateway.deleteCalls.slice(deletesBefore)).not.toContain(name);
        expect(gateway.deleteCalls.slice(deletesBefore)).not.toContain(`collector-name-${SUITE}`);
        expect(gateway.sandboxes.has(name)).toBe(true);
        expect(await prisma.openShellSandboxLease.count({ where: { sandboxName: `collector-name-${SUITE}` } })).toBe(1);
        await prisma.openShellSandboxLease.deleteMany({ where: { sandboxName: `collector-name-${SUITE}` } });
        await s.close('RUN_SETTLED');
    });

    it('without a gateway identity the reconciliation deletes nothing and says so', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        await run(s, 'ls');
        gateway.deletes = 'FAIL';
        await s.close('RUN_SETTLED');
        await prisma.workflowRun.update({ where: { id: runId }, data: { status: 'FAILED' } });
        gateway.deletes = 'COMPLETED';
        const tally = await reconcileCodeSandboxes({ transport: async () => null });
        expect(tally.notAttempted).toBeGreaterThanOrEqual(1);
        expect(await leaseOf(runId)).toHaveLength(1);
        await reconcileCodeSandboxes({ transport: async () => transport });
        expect(await leaseOf(runId)).toHaveLength(0);
    });

    it('an unreachable gateway is a named refusal, and nothing is created or leased', async () => {
        const runId = await newRun();
        gateway.unreachable = true;
        const before = gateway.created.length;
        const s = sessionFor(runId);
        const err = await run(s, 'ls').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(CodeSandboxRefusedError);
        expect((err as CodeSandboxRefusedError).reason).toBe('SANDBOX_UNREACHABLE');
        expect(gateway.created.length).toBe(before);
        expect(await leaseOf(runId)).toHaveLength(0);
        expect(await sandboxSteps(runId)).toEqual([]);
    });

    describe('the CHECK OpenShellSandboxLease_code_sandbox_shape', () => {
        const base = () => ({ tenantId: TENANT, sandboxId: `chk-${randomUUID()}`, sandboxName: `chk-${randomUUID()}` });

        it('refuses a collector lease without a provider', async () => {
            await expect(
                prisma.openShellSandboxLease.create({ data: { ...base(), ownerJob: 'gcp-posture-collect', providerName: null } }),
            ).rejects.toThrow(/OpenShellSandboxLease_code_sandbox_shape/);
        });

        it('refuses a collector lease that names a run', async () => {
            await expect(
                prisma.openShellSandboxLease.create({
                    data: { ...base(), ownerJob: 'gcp-posture-collect', providerName: 'inflect-collector', runId: `r-${randomUUID()}` },
                }),
            ).rejects.toThrow(/OpenShellSandboxLease_code_sandbox_shape/);
        });

        it('refuses a code lease with a provider, or without a run', async () => {
            await expect(
                prisma.openShellSandboxLease.create({
                    data: { ...base(), ownerJob: CODE_SANDBOX_OWNER_JOB, providerName: 'inflect-collector', runId: `r-${randomUUID()}` },
                }),
            ).rejects.toThrow(/OpenShellSandboxLease_code_sandbox_shape/);
            await expect(
                prisma.openShellSandboxLease.create({ data: { ...base(), ownerJob: CODE_SANDBOX_OWNER_JOB, providerName: null } }),
            ).rejects.toThrow(/OpenShellSandboxLease_code_sandbox_shape/);
        });

        it('admits a code lease naming a run and no provider, and only one per run', async () => {
            const runId = `r-${randomUUID()}`;
            await prisma.openShellSandboxLease.create({ data: { ...base(), ownerJob: CODE_SANDBOX_OWNER_JOB, providerName: null, runId } });
            await expect(
                prisma.openShellSandboxLease.create({ data: { ...base(), ownerJob: CODE_SANDBOX_OWNER_JOB, providerName: null, runId } }),
            ).rejects.toThrow();
            await prisma.openShellSandboxLease.deleteMany({ where: { runId } });
        });
    });

    it('labels the step it writes as the sandbox step', async () => {
        const runId = await newRun();
        const s = sessionFor(runId);
        await run(s, 'ls');
        await s.close('RUN_SETTLED');
        const labels = await runInTenantContext(ctx(), (db) =>
            db.workflowStep.findMany({ where: { tenantId: TENANT, runId }, select: { kind: true } }),
        );
        expect(labels.every((l) => l.kind === 'SYNTHESIS')).toBe(true);
        expect(CODE_SANDBOX_STEP_LABEL).toBe('code-execution-sandbox');
    });
});
