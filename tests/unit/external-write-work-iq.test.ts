/**
 * A Work IQ write sent inside its run (Agent 365 Step 5b4): claimed with the
 * dispatch pass's own conditional claim, sent on the run's transport, and
 * settled with the pass's rules.
 */
const callToolMock = jest.fn();
jest.mock('@/app-layer/integrations/mcp/client', () => ({
    callTool: (...a: unknown[]) => callToolMock(...a),
}));
const settleWriteMock = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('@/app-layer/usecases/external-write-journal', () => ({
    settleWrite: (...a: unknown[]) => settleWriteMock(...a),
}));
const resolveKillStateMock = jest.fn();
jest.mock('@/lib/agentic/kill-switch', () => ({
    resolveKillState: (...a: unknown[]) => resolveKillStateMock(...a),
}));
const readBreakerLatchMock = jest.fn();
jest.mock('@/lib/agentic/circuit-breaker-store', () => ({
    readBreakerLatch: (...a: unknown[]) => readBreakerLatchMock(...a),
}));
const mockTx = {
    externalWriteJournal: { findFirst: jest.fn(), updateMany: jest.fn() },
    registeredAgent: { findFirst: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockTx)),
}));

import { sendWorkIqWrite } from '@/app-layer/usecases/external-write-work-iq';

const ctx = { tenantId: 'tnt_1' } as never;
const transport = { url: 'https://workiq.svc.cloud.microsoft/mcp', authorization: 'Bearer obo' };
const input = { journalId: 'jrn_1', transport, advertisedToolName: 'do_action', args: { action: 'send' } };

beforeEach(() => {
    jest.clearAllMocks();
    mockTx.externalWriteJournal.updateMany.mockResolvedValue({ count: 1 });
    mockTx.externalWriteJournal.findFirst.mockResolvedValue({
        agentId: 'agt_1',
        mode: 'AUTOMATIC',
        advertisedToolName: 'do_action',
    });
    mockTx.registeredAgent.findFirst.mockResolvedValue({ status: 'ACTIVE' });
    resolveKillStateMock.mockResolvedValue(null);
    readBreakerLatchMock.mockResolvedValue(null);
});

it('claims the row only while it is PENDING and unclaimed, then sends and settles APPLIED', async () => {
    callToolMock.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'APPLIED' });
    expect(mockTx.externalWriteJournal.updateMany).toHaveBeenCalledWith({
        where: { id: 'jrn_1', tenantId: 'tnt_1', outcome: 'PENDING', claimedAt: null },
        data: { claimedAt: expect.any(Date) },
    });
    expect(callToolMock).toHaveBeenCalledWith(transport, 'do_action', { action: 'send' });
    expect(settleWriteMock).toHaveBeenCalledWith(ctx, 'jrn_1', 'APPLIED', null);
});

it('sends nothing when the claim is lost', async () => {
    mockTx.externalWriteJournal.updateMany.mockResolvedValue({ count: 0 });
    await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'NOT_SENT' });
    expect(callToolMock).not.toHaveBeenCalled();
    expect(settleWriteMock).not.toHaveBeenCalled();
});

it('settles a send that threw INDETERMINATE, never FAILED', async () => {
    callToolMock.mockRejectedValue(new Error('socket hang up'));
    const out = await sendWorkIqWrite(ctx, input);
    expect(out.outcome).toBe('INDETERMINATE');
    expect(settleWriteMock.mock.calls[0][2]).toBe('INDETERMINATE');
});

it('settles an MCP error result INDETERMINATE, with Work IQ\'s own words', async () => {
    callToolMock.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'Mutations are blocked by policy.' }] });
    const out = await sendWorkIqWrite(ctx, input);
    expect(out).toEqual({ outcome: 'INDETERMINATE', detail: expect.stringContaining('Mutations are blocked by policy.') });
});

it('refuses any address but Work IQ\'s before it claims anything', async () => {
    const out = await sendWorkIqWrite(ctx, { ...input, transport: { url: 'https://mcp.example.com', authorization: 'Bearer x' } });
    expect(out).toEqual({ outcome: 'NOT_SENT' });
    expect(mockTx.externalWriteJournal.updateMany).not.toHaveBeenCalled();
    expect(callToolMock).not.toHaveBeenCalled();
});

describe('a stopped agent sends nothing', () => {
    const notSent = () => {
        expect(callToolMock).not.toHaveBeenCalled();
        expect(mockTx.externalWriteJournal.updateMany).not.toHaveBeenCalled();
    };

    it.each(['PLATFORM', 'TENANT', 'AGENT'])('a %s kill holds an unattended write', async (scope) => {
        resolveKillStateMock.mockResolvedValue({ scope, switchId: 'k', engagedAt: new Date() });
        await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'NOT_SENT' });
        notSent();
        expect(settleWriteMock).toHaveBeenCalledWith(ctx, 'jrn_1', 'FAILED', expect.stringContaining(scope));
    });

    it('an agent that is no longer active holds an unattended write', async () => {
        mockTx.registeredAgent.findFirst.mockResolvedValue({ status: 'SUSPENDED' });
        await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'NOT_SENT' });
        notSent();
        expect(settleWriteMock.mock.calls[0][2]).toBe('FAILED');
    });

    it('an open circuit breaker holds an unattended write', async () => {
        readBreakerLatchMock.mockResolvedValue({ state: 'OPEN' });
        await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'NOT_SENT' });
        notSent();
        expect(settleWriteMock).toHaveBeenCalledWith(ctx, 'jrn_1', 'FAILED', expect.stringContaining('circuit breaker'));
    });

    it('a write a person approved leaves under an agent kill, and not under a workspace kill', async () => {
        mockTx.externalWriteJournal.findFirst.mockResolvedValue({
            agentId: 'agt_1',
            mode: 'PROPOSE_ONLY',
            advertisedToolName: 'do_action',
        });
        callToolMock.mockResolvedValue({ content: [] });
        resolveKillStateMock.mockResolvedValue({ scope: 'TENANT', switchId: 'k', engagedAt: new Date() });
        await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'NOT_SENT' });
        notSent();
        resolveKillStateMock.mockResolvedValue({ scope: 'AGENT', switchId: 'k', engagedAt: new Date() });
        await expect(sendWorkIqWrite(ctx, input)).resolves.toEqual({ outcome: 'APPLIED' });
    });

    it.each([
        ['kill state', resolveKillStateMock],
        ['circuit breaker', readBreakerLatchMock],
    ])('a %s that cannot be read sends nothing and settles nothing', async (_name, read) => {
        read.mockRejectedValue(new Error('unreachable'));
        await expect(sendWorkIqWrite(ctx, input)).rejects.toThrow('unreachable');
        notSent();
        expect(settleWriteMock).not.toHaveBeenCalled();
    });
});
