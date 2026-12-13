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
const mockTx = { externalWriteJournal: { updateMany: jest.fn() } };
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockTx)),
}));

import { sendWorkIqWriteInRun } from '@/app-layer/usecases/external-write-work-iq';

const ctx = { tenantId: 'tnt_1' } as never;
const transport = { url: 'https://workiq.svc.cloud.microsoft/mcp', authorization: 'Bearer obo' };
const input = { journalId: 'jrn_1', transport, advertisedToolName: 'do_action', args: { action: 'send' } };

beforeEach(() => {
    jest.clearAllMocks();
    mockTx.externalWriteJournal.updateMany.mockResolvedValue({ count: 1 });
});

it('claims the row only while it is PENDING and unclaimed, then sends and settles APPLIED', async () => {
    callToolMock.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    await expect(sendWorkIqWriteInRun(ctx, input)).resolves.toEqual({ outcome: 'APPLIED' });
    expect(mockTx.externalWriteJournal.updateMany).toHaveBeenCalledWith({
        where: { id: 'jrn_1', tenantId: 'tnt_1', outcome: 'PENDING', claimedAt: null },
        data: { claimedAt: expect.any(Date) },
    });
    expect(callToolMock).toHaveBeenCalledWith(transport, 'do_action', { action: 'send' });
    expect(settleWriteMock).toHaveBeenCalledWith(ctx, 'jrn_1', 'APPLIED', null);
});

it('sends nothing when the claim is lost', async () => {
    mockTx.externalWriteJournal.updateMany.mockResolvedValue({ count: 0 });
    await expect(sendWorkIqWriteInRun(ctx, input)).resolves.toEqual({ outcome: 'NOT_SENT' });
    expect(callToolMock).not.toHaveBeenCalled();
    expect(settleWriteMock).not.toHaveBeenCalled();
});

it('settles a send that threw INDETERMINATE, never FAILED', async () => {
    callToolMock.mockRejectedValue(new Error('socket hang up'));
    const out = await sendWorkIqWriteInRun(ctx, input);
    expect(out.outcome).toBe('INDETERMINATE');
    expect(settleWriteMock.mock.calls[0][2]).toBe('INDETERMINATE');
});

it('settles an MCP error result INDETERMINATE, with Work IQ\'s own words', async () => {
    callToolMock.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'Mutations are blocked by policy.' }] });
    const out = await sendWorkIqWriteInRun(ctx, input);
    expect(out).toEqual({ outcome: 'INDETERMINATE', detail: expect.stringContaining('Mutations are blocked by policy.') });
});

it('refuses any address but Work IQ\'s before it claims anything', async () => {
    const out = await sendWorkIqWriteInRun(ctx, { ...input, transport: { url: 'https://mcp.example.com', authorization: 'Bearer x' } });
    expect(out).toEqual({ outcome: 'NOT_SENT' });
    expect(mockTx.externalWriteJournal.updateMany).not.toHaveBeenCalled();
    expect(callToolMock).not.toHaveBeenCalled();
});
