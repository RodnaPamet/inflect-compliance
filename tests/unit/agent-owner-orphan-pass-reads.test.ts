/**
 * The read half of the owner-orphan pass's record (#3670, #4903): the passes
 * a tenant ran, and the names of the agents they decided about.
 *
 * A pass records agent ids only, so the page asks `orphanPassAgentNames` for
 * the names. These tests hold what that read takes from a stored
 * `resultJson` (a malformed or empty one reads nothing, and never queries)
 * and how the list read bounds its page.
 */
const mockDb = {
    registeredAgent: { findMany: jest.fn() },
    integrationExecution: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn((_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));

import { listOrphanPasses, orphanPassAgentNames } from '@/app-layer/usecases/agent-owner-orphan-pass';
import { ORPHAN_PASS_AUTOMATION_KEY } from '@/lib/agentic/owner-orphan';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('orphanPassAgentNames', () => {
    it('reads nothing when no pass names an agent', async () => {
        const names = await orphanPassAgentNames(ctx, [
            { resultJson: null },
            { resultJson: { decisions: 'not a list' } },
            { resultJson: { decisions: [] } },
            { resultJson: { decisions: [null, { agentId: 7 }, { agentId: '' }, {}] } },
        ]);

        expect(names).toEqual({});
        expect(mockDb.registeredAgent.findMany).not.toHaveBeenCalled();
    });

    it('reads each named agent once, in this tenant, and leaves out one the register no longer holds', async () => {
        mockDb.registeredAgent.findMany.mockResolvedValue([
            { id: 'agent-a', name: 'Invoice reader' },
            { id: 'agent-b', name: 'Ticket triage' },
        ]);

        const names = await orphanPassAgentNames(ctx, [
            { resultJson: { decisions: [{ agentId: 'agent-a' }, { agentId: 'agent-b' }] } },
            { resultJson: { decisions: [{ agentId: 'agent-a' }, { agentId: 'agent-gone' }] } },
            { resultJson: null },
        ]);

        expect(names).toEqual({ 'agent-a': 'Invoice reader', 'agent-b': 'Ticket triage' });
        expect(mockDb.registeredAgent.findMany).toHaveBeenCalledTimes(1);
        const args = mockDb.registeredAgent.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: 'tenant-1', id: { in: ['agent-a', 'agent-b', 'agent-gone'] } });
        expect(args.take).toBe(3);
    });
});

describe('listOrphanPasses', () => {
    beforeEach(() => {
        mockDb.integrationExecution.findMany.mockResolvedValue([]);
    });

    function take(): number {
        return mockDb.integrationExecution.findMany.mock.calls[0][0].take;
    }

    it("reads this tenant's passes, newest first, sixty by default", async () => {
        await listOrphanPasses(ctx);

        const args = mockDb.integrationExecution.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: 'tenant-1', automationKey: ORPHAN_PASS_AUTOMATION_KEY });
        expect(args.orderBy).toEqual({ executedAt: 'desc' });
        expect(args.take).toBe(60);
    });

    it('honours a smaller limit', async () => {
        await listOrphanPasses(ctx, { limit: 5 });
        expect(take()).toBe(5);
    });

    it('never reads fewer than one pass', async () => {
        await listOrphanPasses(ctx, { limit: 0 });
        expect(take()).toBe(1);
    });

    it('never reads more than sixty, whatever is asked', async () => {
        await listOrphanPasses(ctx, { limit: 500 });
        expect(take()).toBe(60);
    });
});
