/**
 * R14 at the send (#5317): a journal row whose run was started by an INBOUND
 * principal never leaves — a peer's run and a host consumer's run alike. The
 * tool refuses both through `ctx.a2aInbound`; the send-time backstop asked only
 * about `inboundPeerId`, so a host-consumer-started run's row passed it.
 */
const settleWrite = jest.fn(async () => undefined);
const runRow: { current: { inboundPeerId: string | null; inboundHostConsumerId: string | null } | null } = {
    current: null,
};
const agentRow: { current: { status: string } | null } = { current: null };

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({
            workflowRun: { findFirst: jest.fn(async () => runRow.current) },
            registeredAgent: { findFirst: jest.fn(async () => agentRow.current) },
        }),
    ),
}));
const resolveKillState = jest.fn();
jest.mock('@/lib/agentic/kill-switch', () => ({ resolveKillState: (...a: unknown[]) => resolveKillState(...a) }));
const readBreakerLatch = jest.fn();
jest.mock('@/lib/agentic/circuit-breaker-store', () => ({
    readBreakerLatch: (...a: unknown[]) => readBreakerLatch(...a),
}));
jest.mock('@/app-layer/usecases/external-write-journal', () => ({
    ...jest.requireActual('@/app-layer/usecases/external-write-journal'),
    settleWrite: (...args: unknown[]) => settleWrite(...(args as [])),
}));

import { sendA2aJournalRow } from '@/app-layer/usecases/a2a-outbound';
import { makeRequestContext } from '../helpers/make-context';

const row = {
    id: 'journal-1',
    toolName: 'a2a_send__conn-1',
    mode: 'AUTOMATIC',
    argumentsJson: '{}',
    priorStateJson: '{}',
    parameterSetLabel: null,
    agentId: 'agent-1',
    runId: 'run-1',
};
const connection = { id: 'conn-1', configJson: { peerId: 'peer-1' }, secretEncrypted: null };

beforeEach(() => {
    settleWrite.mockClear();
    runRow.current = null;
    agentRow.current = { status: 'ACTIVE' };
    resolveKillState.mockReset().mockResolvedValue(null);
    readBreakerLatch.mockReset().mockResolvedValue(null);
});

describe('a stopped agent sends no task', () => {
    const detailOf = async (over: Partial<typeof row> = {}) => {
        const outcome = await sendA2aJournalRow(makeRequestContext('ADMIN'), { ...row, ...over }, connection);
        expect(outcome).toBe('FAILED');
        return String((settleWrite.mock.calls[0] as unknown[])[3]);
    };

    it('refuses an unattended task whose agent is not active any more', async () => {
        agentRow.current = { status: 'SUSPENDED' };
        expect(await detailOf()).toMatch(/not active/);
    });

    it('refuses an unattended task whose agent\'s circuit breaker is open', async () => {
        readBreakerLatch.mockResolvedValue({ state: 'OPEN' });
        expect(await detailOf()).toMatch(/circuit breaker is open/);
    });

    it('an agent kill holds an approved task too, because it goes in that agent\'s name', async () => {
        resolveKillState.mockResolvedValue({ scope: 'AGENT', switchId: 'k', engagedAt: new Date() });
        expect(await detailOf({ mode: 'PROPOSE_ONLY' })).toMatch(/AGENT kill switch/);
    });
});

describe('the send-time R14 backstop', () => {

    it('refuses a row whose run a HOST CONSUMER started', async () => {
        runRow.current = { inboundPeerId: null, inboundHostConsumerId: 'hc-1' };
        const outcome = await sendA2aJournalRow(makeRequestContext('ADMIN'), row, connection);
        expect(outcome).toBe('FAILED');
        expect(settleWrite).toHaveBeenCalledWith(
            expect.anything(),
            'journal-1',
            'FAILED',
            expect.stringMatching(/may not send to a peer/),
        );
    });

    it('still refuses a row whose run a PEER started', async () => {
        runRow.current = { inboundPeerId: 'peer-9', inboundHostConsumerId: null };
        const outcome = await sendA2aJournalRow(makeRequestContext('ADMIN'), row, connection);
        expect(outcome).toBe('FAILED');
        expect(settleWrite).toHaveBeenCalledWith(
            expect.anything(),
            'journal-1',
            'FAILED',
            expect.stringMatching(/may not send to a peer/),
        );
    });
});
