/**
 * The static run driver walking a hand-written step list over mocked tools and
 * a mocked run row: where it stops (a pause, a lost lease, a cap, a context it
 * cannot trust, an unknown step kind), how an isolated step failure is
 * recorded, and how a finished run's summary and tool payloads are read.
 */
import { strictMock } from '../../helpers/strict-mock';

type Row = {
    status: string;
    costTokens: number | null;
    contextJson: string | null;
    contextHash: string | null;
    leaseHolder: string | null;
    summary?: string | null;
    stepCount?: number;
    errorMessage?: string;
};

let mockRow: Row;
const mockUpdateRun = jest.fn<Promise<boolean>, [unknown, string, Record<string, unknown>]>();
const mockFailRun = jest.fn<Promise<string>, [unknown, string, string]>();
const mockHaltAtCap = jest.fn<Promise<string>, [unknown, string, { kind: string }, number | null]>();
const mockRecordStep = jest.fn<Promise<void>, [unknown, string, number, string, Record<string, unknown>, number]>();
const mockReadTool = jest.fn<Promise<unknown>, [unknown, string, Record<string, unknown>]>();
const mockProposeTool = jest.fn<Promise<unknown>, [unknown, string, unknown, unknown]>();
let mockInvocation: { policyCard?: { inForce: { value: { maxActionsPerRun: number; maxTokensPerRun?: number } } } };
const mockOpen = jest.fn();
const mockSeal = jest.fn();

jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), { appendAuditEntry: jest.fn() }),
);
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (_c: unknown, fn: (db: unknown) => unknown) =>
        fn({ workflowStep: { aggregate: async () => ({ _max: { contextSeq: null } }) } }),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/lib/agentic/drivers/run-store', () => ({
    getRunRow: async () => ({ ...mockRow }),
    proposedItemsSoFar: async () => 0,
}));
jest.mock('@/lib/agentic/drivers/run-settlement', () => ({
    updateRun: (c: unknown, r: string, d: Record<string, unknown>) => mockUpdateRun(c, r, d),
    failRun: (c: unknown, r: string, m: string) => mockFailRun(c, r, m),
    haltRunAtCap: (c: unknown, r: string, h: { kind: string }, n: number | null) => mockHaltAtCap(c, r, h, n),
}));
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: (c: unknown, r: string, s: number, k: string, rec: Record<string, unknown>, cs: number) =>
        mockRecordStep(c, r, s, k, rec, cs),
}));
jest.mock('@/lib/mcp/auth', () => ({ resolveMcpInvocation: async () => mockInvocation }));
jest.mock('@/lib/mcp/tools/registry', () => ({
    runReadTool: (i: unknown, t: string, a: Record<string, unknown>) => mockReadTool(i, t, a),
}));
jest.mock('@/lib/mcp/tools/propose-tools', () => ({
    runProposeTool: (i: unknown, t: string, a: unknown, o: unknown) => mockProposeTool(i, t, a, o),
}));
jest.mock('@/lib/agentic/context-integrity', () => ({
    ...jest.requireActual('@/lib/agentic/context-integrity'),
    openSealedContext: (p: unknown) => mockOpen(p),
    sealContext: (p: unknown) => mockSeal(p),
}));

import { appendAuditEntry } from '@/lib/audit';
import { makeRequestContext } from '../../helpers/make-context';
import { runStaticDriver } from '@/lib/agentic/drivers/static-driver';
import { ContextIntegrityError } from '@/lib/agentic/context-integrity';
import type { WorkflowDefinition, WorkflowStepDef } from '@/lib/agentic/workflow-types';

const actualIntegrity = jest.requireActual<typeof import('@/lib/agentic/context-integrity')>(
    '@/lib/agentic/context-integrity',
);
const mockedAudit = jest.mocked(appendAuditEntry);

const TENANT = 'tenant-georgi';
const RUN = 'run-static-1';
const ctx = (over: Parameters<typeof makeRequestContext>[1] = {}) =>
    makeRequestContext('OWNER', { tenantId: TENANT, userId: 'user-maria', ...over });

function def(steps: WorkflowStepDef[]): WorkflowDefinition {
    return { key: 'static-test', name: 'Static test', description: 'driver test', steps };
}

const textResult = (value: unknown) => ({ content: [{ text: JSON.stringify(value) }] });

beforeEach(() => {
    jest.clearAllMocks();
    const sealed = actualIntegrity.sealContext({
        tenantId: TENANT, runId: RUN, seq: 0, previousHash: null, context: { input: {}, outputs: {} },
    });
    mockRow = { status: 'RUNNING', costTokens: null, contextJson: sealed.json, contextHash: sealed.hash, leaseHolder: null };
    mockInvocation = {};
    mockOpen.mockImplementation((p: Parameters<typeof actualIntegrity.openSealedContext>[0]) => actualIntegrity.openSealedContext(p));
    mockSeal.mockImplementation((p: Parameters<typeof actualIntegrity.sealContext>[0]) => actualIntegrity.sealContext(p));
    mockUpdateRun.mockImplementation(async (_c, _r, data) => {
        Object.assign(mockRow, data);
        return true;
    });
    mockFailRun.mockResolvedValue('FAILED');
    mockHaltAtCap.mockResolvedValue('FAILED');
    mockRecordStep.mockResolvedValue(undefined);
    mockedAudit.mockResolvedValue(undefined as never);
});

describe('a run that finishes', () => {
    it('skips an empty proposal, reads payloads it can and cannot parse, and keeps the synthesis text as the summary', async () => {
        mockReadTool
            .mockResolvedValueOnce({ content: [] })
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce(textResult({ open: 3 }));
        const steps: WorkflowStepDef[] = [
            { kind: 'READ', label: 'empty', tool: 'get_compliance_posture' },
            { kind: 'READ', label: 'shapeless', tool: 'get_compliance_posture' },
            { kind: 'READ', label: 'posture', tool: 'get_compliance_posture', args: () => ({ scope: 'all' }) },
            { kind: 'PROPOSE', label: 'none', tool: 'propose_controls', buildItems: () => [] },
            { kind: 'SYNTHESIS', label: 'summary', synthesize: () => ({ text: 'Three open findings' }) },
        ];

        const outcome = await runStaticDriver(ctx(), RUN, def(steps), 0, Date.now());

        expect(outcome).toEqual({ status: 'COMPLETED', stepFailures: 0 });
        expect(mockRow.summary).toBe('Three open findings');
        expect(mockReadTool).toHaveBeenLastCalledWith(mockInvocation, 'get_compliance_posture', { scope: 'all' });
        const records = mockRecordStep.mock.calls.map((c) => [c[3], c[4]]);
        expect(records[0]).toEqual(['READ', expect.objectContaining({ label: 'empty', output: null })]);
        expect(records[1]).toEqual(['READ', expect.objectContaining({ label: 'shapeless', output: null })]);
        expect(records[2]).toEqual(['READ', expect.objectContaining({ output: { open: 3 } })]);
        expect(records[3]).toEqual(['PROPOSE', { toolCalled: 'propose_controls', status: 'SKIPPED', label: 'none' }]);
        expect(mockProposeTool).not.toHaveBeenCalled();
    });

    it('completes a synthesis-only run under a card that allows no tool calls', async () => {
        mockInvocation = { policyCard: { inForce: { value: { maxActionsPerRun: 0 } } } };

        const outcome = await runStaticDriver(
            ctx(), RUN, def([{ kind: 'SYNTHESIS', label: 's', synthesize: () => ({ text: 'Done' }) }]), 0, Date.now(),
        );

        expect(outcome.status).toBe('COMPLETED');
        expect(mockRow.status).toBe('COMPLETED');
        expect(mockHaltAtCap).not.toHaveBeenCalled();
    });
});

describe('where a run stops', () => {
    const oneRead: WorkflowStepDef[] = [{ kind: 'READ', label: 'r', tool: 'get_compliance_posture' }];

    it('returns a pause requested between steps and runs nothing', async () => {
        mockRow.status = 'PAUSED';

        expect(await runStaticDriver(ctx(), RUN, def(oneRead), 0, Date.now())).toEqual({ status: 'PAUSED', stepFailures: 0 });
        expect(mockReadTool).not.toHaveBeenCalled();
    });

    it('stops as ABORTED when another worker holds the run', async () => {
        mockRow.leaseHolder = 'lease-other';

        const outcome = await runStaticDriver(ctx({ runLeaseToken: 'lease-mine' }), RUN, def(oneRead), 0, Date.now());

        expect(outcome).toEqual({ status: 'ABORTED', stepFailures: 0 });
        expect(mockReadTool).not.toHaveBeenCalled();
        expect(mockUpdateRun).not.toHaveBeenCalled();
    });

    it('halts on the tool-call cap before a proposal is sent', async () => {
        mockInvocation = { policyCard: { inForce: { value: { maxActionsPerRun: 0 } } } };
        const steps: WorkflowStepDef[] = [
            { kind: 'PROPOSE', label: 'p', tool: 'propose_controls', buildItems: () => [{ title: 'Backups' }] },
        ];

        const outcome = await runStaticDriver(ctx(), RUN, def(steps), 0, Date.now());

        expect(outcome.status).toBe('FAILED');
        expect(mockHaltAtCap).toHaveBeenCalledWith(expect.anything(), RUN, expect.objectContaining({ kind: 'TOOL_CALLS' }), 1);
        expect(mockProposeTool).not.toHaveBeenCalled();
    });

    it('keeps a step that spent past the token cap and halts before the next one', async () => {
        mockInvocation = { policyCard: { inForce: { value: { maxActionsPerRun: 1_000_000, maxTokensPerRun: 1 } } } };
        mockReadTool.mockResolvedValue(textResult({ notes: 'a long enough answer to spend several tokens' }));
        const steps: WorkflowStepDef[] = [
            { kind: 'READ', label: 'r1', tool: 'get_compliance_posture' },
            { kind: 'READ', label: 'r2', tool: 'get_compliance_posture' },
        ];

        const outcome = await runStaticDriver(ctx(), RUN, def(steps), 0, Date.now());

        expect(outcome.status).toBe('FAILED');
        expect(mockReadTool).toHaveBeenCalledTimes(1);
        expect(mockRow.stepCount).toBe(1);
        expect(mockHaltAtCap).toHaveBeenCalledWith(expect.anything(), RUN, expect.objectContaining({ kind: 'TOKENS' }), 1);
    });

    it('fails a run whose definition carries a step kind it cannot execute', async () => {
        const unknown = { kind: 'TELEPORT', label: 'x' } as unknown as WorkflowStepDef;

        const outcome = await runStaticDriver(ctx(), RUN, def([unknown]), 0, Date.now());

        expect(outcome.status).toBe('FAILED');
        expect(mockFailRun).toHaveBeenCalledWith(
            expect.anything(), RUN, 'unsupported_step_kind: the static driver cannot execute TELEPORT steps',
        );
    });
});

describe('a context it cannot trust', () => {
    const synth: WorkflowStepDef[] = [{ kind: 'SYNTHESIS', label: 's', synthesize: () => ({ text: 'x' }) }];

    it('halts an unsealed run and audits the halt with the key and agent that ran it', async () => {
        mockRow.contextJson = null;

        const outcome = await runStaticDriver(ctx({ apiKeyId: 'key-1', agentId: 'agent-1' }), RUN, def(synth), 0, Date.now());

        expect(outcome).toEqual({ status: 'FAILED', stepFailures: 0 });
        expect(mockRow.status).toBe('FAILED');
        expect(mockedAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'WORKFLOW_CONTEXT_INTEGRITY_HALTED',
            actorType: 'API_KEY',
            detailsJson: expect.objectContaining({ code: 'CONTEXT_UNSEALED' }),
            metadataJson: { apiKeyId: 'key-1', agentId: 'agent-1' },
        }));
    });

    it('leaves an operator\'s abort standing when the halt cannot be written', async () => {
        mockRow.contextJson = null;
        mockUpdateRun.mockResolvedValue(false);

        expect(await runStaticDriver(ctx(), RUN, def(synth), 0, Date.now())).toEqual({ status: 'ABORTED', stepFailures: 0 });
        expect(mockedAudit).not.toHaveBeenCalled();
    });

    it('lets an error that is not an integrity finding escape the first open', async () => {
        const boom = new TypeError('decoder broke');
        mockOpen.mockImplementationOnce(() => {
            throw boom;
        });

        await expect(runStaticDriver(ctx(), RUN, def(synth), 0, Date.now())).rejects.toBe(boom);
    });

    it('halts when the context re-read before a step no longer verifies', async () => {
        mockOpen
            .mockImplementationOnce((p: Parameters<typeof actualIntegrity.openSealedContext>[0]) => actualIntegrity.openSealedContext(p))
            .mockImplementationOnce(() => {
                throw new ContextIntegrityError('CONTEXT_CHAIN_BROKEN', { seq: 0 });
            });

        const outcome = await runStaticDriver(ctx(), RUN, def(synth), 0, Date.now());

        expect(outcome.status).toBe('FAILED');
        expect(mockRow.errorMessage).toEqual(expect.stringContaining('CONTEXT_CHAIN_BROKEN'));
        expect(mockRecordStep).not.toHaveBeenCalled();
    });

    it('lets an unexpected error from the re-read escape', async () => {
        const boom = new RangeError('bad row');
        mockOpen
            .mockImplementationOnce((p: Parameters<typeof actualIntegrity.openSealedContext>[0]) => actualIntegrity.openSealedContext(p))
            .mockImplementationOnce(() => {
                throw boom;
            });

        await expect(runStaticDriver(ctx(), RUN, def(synth), 0, Date.now())).rejects.toBe(boom);
    });

    it('halts instead of completing when the final context cannot be sealed', async () => {
        mockSeal
            .mockImplementationOnce((p: Parameters<typeof actualIntegrity.sealContext>[0]) => actualIntegrity.sealContext(p))
            .mockImplementationOnce(() => {
                throw new ContextIntegrityError('CONTEXT_SIZE_CAP_EXCEEDED', { seq: 2, bytes: 9, cap: 1 });
            });

        const outcome = await runStaticDriver(ctx(), RUN, def(synth), 0, Date.now());

        expect(outcome.status).toBe('FAILED');
        expect(mockRow.status).toBe('FAILED');
        expect(mockedAudit).toHaveBeenCalledWith(expect.objectContaining({
            detailsJson: expect.objectContaining({ code: 'CONTEXT_SIZE_CAP_EXCEEDED', bytes: 9, cap: 1 }),
        }));
    });

    it('lets an unexpected error from the final seal escape', async () => {
        const boom = new Error('serializer failed');
        mockSeal
            .mockImplementationOnce((p: Parameters<typeof actualIntegrity.sealContext>[0]) => actualIntegrity.sealContext(p))
            .mockImplementationOnce(() => {
                throw boom;
            });

        await expect(runStaticDriver(ctx(), RUN, def(synth), 0, Date.now())).rejects.toBe(boom);
    });
});

describe('an isolated step failure', () => {
    it('records a thrown non-Error, audits it as the API key, and carries on', async () => {
        mockReadTool.mockRejectedValueOnce('directory timed out');
        const steps: WorkflowStepDef[] = [
            { kind: 'READ', label: 'flaky', tool: 'get_compliance_posture', continueOnFailure: true },
            { kind: 'SYNTHESIS', label: 's', synthesize: () => ({ text: 'Partial' }) },
        ];

        const outcome = await runStaticDriver(ctx({ apiKeyId: 'key-2' }), RUN, def(steps), 0, Date.now());

        expect(outcome).toEqual({ status: 'COMPLETED', stepFailures: 1 });
        expect(mockRecordStep).toHaveBeenCalledWith(
            expect.anything(), RUN, 0, 'READ',
            { status: 'FAILED', label: 'flaky', output: { error: 'directory timed out' } }, 0,
        );
        expect(mockedAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'WORKFLOW_STEP_ISOLATED_FAILURE',
            actorType: 'API_KEY',
            metadataJson: { agentId: null },
        }));
        expect(mockRow.summary).toBe('Partial');
    });
});
